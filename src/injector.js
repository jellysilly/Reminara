// Reminara — context injection: summary prompt, smart memory retrieval, Memory Inspector records.

import { PROMPT_KEY_SUMMARY, PROMPT_KEY_MEMORIES } from './constants.js';
import { cfg, settings } from './settings.js';
import { getChatState, listMemories } from './state.js';
import { renderMemoryContent } from './lorebook.js';
import { containment, ctx, findKeyMatch, roughTokens, terms, truncate } from './utils.js';
import { t } from './i18n.js';

let lastInspection = null;
const inspectorListeners = new Set();
export const onInspection = fn => { inspectorListeners.add(fn); return () => inspectorListeners.delete(fn); };
export const getInspection = () => lastInspection;
function publish(patch) {
    lastInspection = { ...(lastInspection || {}), ...patch, ts: Date.now() };
    for (const fn of inspectorListeners) { try { fn(lastInspection); } catch { /* ignore */ } }
}

function trimToTokens(text, tokens) {
    const s = String(text || '');
    const maxChars = Math.max(200, Math.round(tokens * 3.5));
    if (s.length <= maxChars) return s;
    // Keep the end of the story (most recent developments) and the beginning sentence.
    const head = s.slice(0, Math.round(maxChars * 0.25));
    const tail = s.slice(s.length - Math.round(maxChars * 0.7));
    return `${head.replace(/\s+\S*$/, '')} … ${tail.replace(/^\S*\s+/, '')}`;
}

export function buildSummaryText(state = getChatState(false)) {
    if (!state) return '';
    const story = trimToTokens(state.summary.story, cfg('storyBudget') || 1500);
    const scene = trimToTokens(state.summary.scene, cfg('shortTermBudget') || 500);
    if (!story && !scene) return '';
    let text = (settings().summaryTemplate || '{{story}}\n\n{{scene}}')
        .replace('{{story}}', story || '—')
        .replace('{{scene}}', scene || '—');
    if (state.summary.protectedFacts?.length) {
        text += `\n\n[Key facts]\n${state.summary.protectedFacts.map(f => `- ${f}`).join('\n')}`;
    }
    return text.trim();
}

/** Refreshes the summary extension prompt for the current chat. */
export function updateSummaryInjection() {
    const c = ctx();
    const state = getChatState(false);
    const active = state?.enabled && settings().enabledGlobally && cfg('mode') !== 'lorebook';
    const text = active ? buildSummaryText(state) : '';
    c.setExtensionPrompt(PROMPT_KEY_SUMMARY, text, Number(settings().summaryPosition), Number(settings().summaryDepth), false, Number(settings().summaryRole));
    if (!active || cfg('injectionEngine') !== 'smart') c.setExtensionPrompt(PROMPT_KEY_MEMORIES, '', 1, 0);
    return text;
}

export function clearInjections() {
    const c = ctx();
    c.setExtensionPrompt(PROMPT_KEY_SUMMARY, '', 0, 0);
    c.setExtensionPrompt(PROMPT_KEY_MEMORIES, '', 1, 0);
}

function currentSpeaker() {
    const c = ctx();
    return c.name2 || '';
}

function knowsMemory(m, speaker) {
    if (!settings().awarenessFilter || !m.knownBy?.length || !speaker || !ctx().groupId) return true;
    const s = speaker.toLowerCase();
    return m.knownBy.some(k => {
        const a = k.toLowerCase();
        return a === s || s.startsWith(a + ' ') || a.startsWith(s + ' ');
    });
}

/**
 * Smart retrieval: picks relevant memories for the upcoming generation, with reasons.
 * @param {object[]} chat chat messages passed to the generation (oldest → newest)
 */
export function selectMemories(chat) {
    const state = getChatState(false);
    if (!state) return { picked: [], skipped: [] };
    const depth = Math.max(1, Number(settings().smartScanDepth) || 6);
    const recent = (chat || []).filter(m => !m.is_system).slice(-depth);
    const scanText = recent.map(m => m.mes).join('\n');
    const scanTerms = terms(scanText);
    const summaryTerms = settings().dedupeWithSummary && cfg('mode') === 'hybrid' ? terms(`${state.summary.story} ${state.summary.scene}`) : [];
    const speaker = currentSpeaker();

    const candidates = [];
    const skipped = [];
    for (const m of listMemories(state, { includeArchived: false })) {
        if (!knowsMemory(m, speaker)) { skipped.push({ m, reason: t('insp.unknownTo', { name: speaker }) }); continue; }
        let score = 0;
        const reasons = [];
        if (m.pinned) { score += 1000; reasons.push(t('insp.pinned')); }
        const hit = findKeyMatch(m.keys, scanText);
        if (hit) {
            score += 100 + (m.importance || 3) * 10;
            reasons.push(t('insp.key', { key: hit.match }));
            if (m.secondaryKeys?.length && findKeyMatch(m.secondaryKeys, scanText)) { score += 15; reasons.push(t('insp.secondary')); }
        }
        if (settings().smartSemantic && !hit && !m.pinned) {
            const sim = containment(terms(`${m.title} ${m.content}`), scanTerms);
            if (sim >= 0.3) { score += Math.round(sim * 80) + (m.importance || 3) * 5; reasons.push(t('insp.semantic', { pct: Math.round(sim * 100) })); }
        }
        if (m.state === 'open' && (m.importance || 3) >= 4) { score += 20; if (!reasons.length) reasons.push(t('insp.openThread')); }
        if (!score) continue;
        if (summaryTerms.length && !m.pinned && containment(terms(m.content), summaryTerms) > 0.8) {
            skipped.push({ m, reason: t('insp.inSummary') });
            continue;
        }
        candidates.push({ m, score, reason: reasons.join(' · ') });
    }
    candidates.sort((a, b) => b.score - a.score);

    const summaryTokens = roughTokens(buildSummaryText(state));
    const budget = Math.max(0, Math.min(Number(cfg('longTermBudget')) || 1500, (Number(settings().totalBudget) || 3500) - summaryTokens));
    const max = Math.max(1, Number(settings().smartMaxEntries) || 12);
    const picked = [];
    let used = 0;
    for (const c of candidates) {
        const text = renderMemoryContent(c.m);
        const cost = roughTokens(text) + 4;
        if (picked.length >= max) { skipped.push({ m: c.m, reason: t('insp.limit') }); continue; }
        if (used + cost > budget && !c.m.pinned) { skipped.push({ m: c.m, reason: t('insp.budget') }); continue; }
        picked.push({ ...c, text, tokens: cost });
        used += cost;
    }
    return { picked, skipped, used, budget };
}

/** Generate interceptor registered in manifest.json — runs right before every generation. */
export async function interceptor(chat, _contextSize, _abort, type) {
    try {
        if (type === 'quiet') return;
        const state = getChatState(false);
        const c = ctx();
        if (!state?.enabled || !settings().enabledGlobally) {
            clearInjections();
            return;
        }
        const summaryText = updateSummaryInjection();
        const inspection = {
            summary: { text: summaryText, tokens: roughTokens(summaryText), position: settings().summaryPosition },
            memories: [],
            skipped: [],
            engine: cfg('injectionEngine'),
            lorebook: lastInspection?.lorebook || [],
        };
        if (cfg('mode') !== 'summary' && cfg('injectionEngine') === 'smart') {
            const { picked, skipped, used, budget } = selectMemories(chat);
            const text = picked.length ? `[Memories]\n${picked.map(p => `- ${p.text}`).join('\n')}` : '';
            c.setExtensionPrompt(PROMPT_KEY_MEMORIES, text, Number(settings().smartPosition), Number(settings().smartDepth), false, 0);
            inspection.memories = picked.map(p => ({ id: p.m.id, title: p.m.title, reason: p.reason, tokens: p.tokens }));
            inspection.skipped = skipped.slice(0, 30).map(s => ({ id: s.m.id, title: s.m.title, reason: s.reason }));
            inspection.used = used;
            inspection.budget = budget;
        }
        publish(inspection);
    } catch (err) {
        console.error('[Reminara] interceptor failed', err);
    }
}

/** Handles WORLD_INFO_ACTIVATED: records which Reminara lorebook entries fired and why. */
export function onWorldInfoActivated(entries) {
    const state = getChatState(false);
    const book = state?.lorebook?.name;
    if (!book || !Array.isArray(entries)) return;
    const chat = ctx().chat || [];
    const scan = chat.filter(m => !m.is_system).slice(-8).map(m => m.mes).join('\n');
    const rows = entries.filter(e => e.world === book).map(e => {
        let reason;
        if (e.constant) reason = t('insp.constant');
        else {
            const hit = findKeyMatch(e.key, scan);
            reason = hit ? t('insp.key', { key: hit.match }) : t('insp.wiOther');
        }
        return { uid: e.uid, id: e.reminaraId || null, title: truncate(e.comment || e.content, 60), reason, tokens: roughTokens(e.content) };
    });
    publish({ lorebook: rows });
}
