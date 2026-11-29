// Reminara — memory pipeline: incremental analysis, Living Memory operations, review, scheduling.

import { cfg, settings, enabledCategories, allCategories, logError } from './settings.js';
import {
    getChatState, listMemories, addMemory, updateMemory, saveState, emitChange, normalizeMemory, removeMemory,
} from './state.js';
import { request } from './llm.js';
import { getPrompt, fillPrompt } from './prompts.js';
import { detectChatLanguage, resolveLanguage, INFLECTED, looksLikeSceneBreak, looksSignificant } from './language.js';
import { saveSnapshot, rangeHash, checkIntegrity } from './rollback.js';
import { syncLorebook, ensureLorebook } from './lorebook.js';
import { t } from './i18n.js';
import {
    ctx, escapeHtml, findKeyMatch, jaccard, roughTokens, terms, truncate, uid, uniq, wordCount, containment,
} from './utils.js';

// ───────────────────────────── Status (for indicators) ─────────────────────────────

const status = { busy: false, label: '', done: 0, total: 0, controller: null };
const statusListeners = new Set();
export const onStatus = fn => { statusListeners.add(fn); return () => statusListeners.delete(fn); };
export const getStatus = () => ({ ...status });
function setStatus(patch) {
    Object.assign(status, patch);
    for (const fn of statusListeners) { try { fn(getStatus()); } catch { /* ignore */ } }
}

export function stopAnalysis() {
    status.controller?.abort();
}

// ───────────────────────────── Helpers ─────────────────────────────

function cleanMessage(text) {
    return String(text || '')
        .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
        .replace(/<[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function participants() {
    const c = ctx();
    const names = new Set();
    if (c.name1) names.add(c.name1);
    if (c.groupId) {
        const group = c.groups?.find(g => g.id == c.groupId);
        for (const avatar of group?.members || []) {
            const ch = c.characters.find(x => x.avatar === avatar);
            if (ch) names.add(ch.name);
        }
    } else if (c.name2) {
        names.add(c.name2);
    }
    return [...names];
}

function formatMessages(from, to) {
    const chat = ctx().chat || [];
    const lines = [];
    for (let i = from; i <= to; i++) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        const text = cleanMessage(m.mes);
        if (!text) continue;
        lines.push(`#${i} ${m.name || (m.is_user ? 'User' : 'Character')}: ${text}`);
    }
    return lines.join('\n\n');
}

/** Splits [from, to] into chunks limited by message count and token estimate. */
function chunkRange(from, to) {
    const chat = ctx().chat || [];
    const maxMsgs = Math.max(2, Number(settings().batchMessages) || 30);
    const maxTokens = Math.max(1000, Number(settings().batchTokens) || 6000);
    const chunks = [];
    let start = from, tokens = 0;
    for (let i = from; i <= to; i++) {
        tokens += roughTokens(chat[i]?.mes || '');
        const count = i - start + 1;
        if (count >= maxMsgs || tokens >= maxTokens || i === to) {
            chunks.push([start, i]);
            start = i + 1;
            tokens = 0;
        }
    }
    return chunks;
}

/** Index of the last message that can be processed (skips a message still being generated). */
function lastProcessableIndex() {
    const c = ctx();
    const chat = c.chat || [];
    let last = chat.length - 1;
    if (generationActive && last >= 0 && !chat[last].is_user) last -= 1;
    return last;
}

let generationActive = false;
export function setGenerationActive(v) { generationActive = !!v; }

/** Picks existing memories to show the analyzer, prioritising relevance to the new messages. */
function selectContextMemories(state, chunkText, budgetTokens) {
    const active = listMemories(state, { includeArchived: false });
    const chunkTerms = terms(chunkText);
    const scored = active.map(m => {
        let score = (m.importance || 3) + (m.pinned ? 5 : 0) + (m.state === 'open' ? 3 : 0);
        if (findKeyMatch(m.keys, chunkText)) score += 20;
        score += containment(terms(`${m.title} ${m.keys.join(' ')}`), chunkTerms) * 10;
        score += (m.lastMessage || 0) / Math.max(1, ctx().chat.length) * 3;
        return { m, score };
    }).sort((a, b) => b.score - a.score);
    const chosen = [];
    let used = 0;
    for (const { m } of scored) {
        const cost = roughTokens(m.content) + 30;
        if (used + cost > budgetTokens && chosen.length) continue;
        chosen.push(m);
        used += cost;
    }
    return chosen;
}

function categoriesText() {
    return enabledCategories().map(c => `- ${c.id}: ${c.custom ? (c.description || c.label) : t(`catdesc.${c.id}`)}`).join('\n');
}

function detailText(level) {
    return { brief: 'brief, only the essentials', normal: 'balanced', detailed: 'detailed, keep secondary details' }[level] || 'balanced';
}

function tasksFor(mode, state) {
    const lines = [];
    const sceneWords = settings().sceneLength || 120;
    const storyWords = cfg('summaryLength') || 350;
    if (mode !== 'lorebook') {
        lines.push(`- "scene": rewrite the short-term memory of the CURRENT scene (location, time, who is present, recent actions, emotions, circumstances) in ${resolveLanguage(cfg('summaryLanguage'), state.language)}, max ${sceneWords} words. Set "ended": true if the scene clearly finished (time skip, location change, scene break).`);
        if (state.summary.locked) {
            lines.push('- "story": the story summary is locked by the user; return "story": null.');
        } else {
            lines.push(`- "story": return the UPDATED long-range story summary in ${resolveLanguage(cfg('summaryLanguage'), state.language)}: integrate the new events into the previous summary without re-telling everything; keep cause and effect, relationship development, conflicts and finished scenes; drop trivia. Detail: ${detailText(cfg('summaryDetail'))}. Max ${storyWords} words. Return null if nothing important changed.`);
        }
    }
    if (mode !== 'summary') {
        lines.push('- "operations": create/update/merge/archive memory entries (long-term memory) following the rules below.');
        lines.push('- "contradictions": list facts in the new messages that contradict existing entries (empty if none).');
    }
    lines.push('- "significant": true if a major story event happened (confession, betrayal, death, promise, revelation).');
    return lines.join('\n');
}

function validateResult(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'expected a JSON object';
    if (data.operations !== undefined && !Array.isArray(data.operations)) return '"operations" must be an array';
    return null;
}

// ───────────────────────────── Analysis of a chunk ─────────────────────────────

async function analyzeChunk(state, from, to, { mode, signal }) {
    const messages = formatMessages(from, to);
    if (!messages.trim()) return { result: {}, aliases: new Map() };
    const contextMemories = mode === 'summary' ? [] : selectContextMemories(state, messages, settings().memoryContextBudget || 2500);
    const aliases = new Map();
    const memoryLines = contextMemories.map((m, i) => {
        const alias = `e${i + 1}`;
        aliases.set(alias, m.id);
        const flags = [m.locked ? '[locked]' : '', m.pinned ? '[pinned]' : ''].filter(Boolean).join(' ');
        return `[${alias}]${flags ? ' ' + flags : ''} ${m.category} | ${m.title} | ${m.state || '-'} | ${m.knownBy.join(', ') || '-'} | ${truncate(m.content, 400)}`;
    });
    const lorebookLanguage = resolveLanguage(cfg('lorebookLanguage'), state.language);
    const inflected = INFLECTED.has(state.language) || INFLECTED.has(cfg('lorebookLanguage'));
    const regexHint = settings().useRegexKeys && inflected
        ? 'The language is inflected: for names and key nouns you may add a regex key written as /stem\\w*/i (e.g. "/Кристиан\\w*/i") so declined forms still match. Keep regexes simple.'
        : 'Include common nicknames and alternative spellings.';

    const vars = {
        participants: participants().join(', ') || '—',
        user: ctx().name1 || 'User',
        story: state.summary.story || '(empty)',
        scene: state.summary.scene || '(empty)',
        memories: memoryLines.join('\n') || '(none yet)',
        range: `messages #${from}–#${to}`,
        messages,
        tasks: tasksFor(mode, state),
        categories: categoriesText(),
        minImportance: settings().importanceThreshold || 2,
        maxWords: settings().maxEntryWords || 90,
        lorebookLanguage,
        regexHint,
    };
    const result = await request([
        { role: 'system', content: getPrompt('system') },
        { role: 'user', content: fillPrompt(getPrompt('analyze'), vars) },
    ], { json: true, validate: validateResult, signal, task: 'analyze' });
    return { result, aliases };
}

// ───────────────────────────── Applying operations ─────────────────────────────

function resolveId(ref, aliases, state) {
    if (!ref) return null;
    const key = String(ref).replace(/^\[|\]$/g, '').trim();
    if (aliases.has(key)) return aliases.get(key);
    if (state.memories[key]) return key;
    return null;
}

function normalizeCategory(cat) {
    const all = enabledCategories();
    const id = String(cat || '').toLowerCase().trim().replace(/[\s-]+/g, '_');
    if (all.some(c => c.id === id)) return id;
    const aliases = { relationship: 'relationships', character: 'characters', location: 'locations', item: 'items', promise: 'promises', secret: 'secrets', preference: 'preferences', plot: 'plot_threads', plot_thread: 'plot_threads', quote: 'quotes', emotion: 'emotional', emotional_memory: 'emotional', state: 'character_state', world: 'world_facts', world_fact: 'world_facts', goal: 'goals', event: 'events' };
    const mapped = aliases[id];
    if (mapped && all.some(c => c.id === mapped)) return mapped;
    return null;
}

function findDuplicate(state, data) {
    const title = String(data.title || '').toLowerCase().trim();
    const contentTerms = terms(`${data.title} ${data.content}`);
    for (const m of listMemories(state, { includeArchived: false })) {
        if (m.category !== data.category) continue;
        if (title && m.title.toLowerCase().trim() === title) return m;
        if (jaccard(contentTerms, terms(`${m.title} ${m.content}`)) > 0.55) return m;
    }
    return null;
}

function clampSources(sources, from, to) {
    const list = (Array.isArray(sources) ? sources : [sources]).map(x => parseInt(String(x).replace(/[^\d]/g, ''), 10)).filter(Number.isInteger);
    return list.filter(n => n >= 0 && n <= to);
}

/**
 * Turns raw model operations into validated change proposals (no state mutation).
 * Each proposal: { kind, id?, ids?, data, before?, reason, blocked? }
 */
function buildProposals(state, result, aliases, from, to) {
    const out = [];
    const threshold = settings().importanceThreshold || 2;
    const ops = Array.isArray(result.operations) ? result.operations : [];
    for (const op of ops) {
        if (!op || typeof op !== 'object') continue;
        const kind = String(op.op || op.type || '').toLowerCase();
        const sources = clampSources(op.sources ?? [], from, to);
        if (kind === 'create' || kind === 'add') {
            const category = normalizeCategory(op.category);
            if (!category || !String(op.content || '').trim()) continue;
            if ((Number(op.importance) || 3) < threshold) continue;
            const inRange = sources.some(n => n >= from && n <= to);
            const data = { ...op, category, sources: inRange ? sources : [...sources, to] };
            const dup = findDuplicate(state, data);
            if (dup) {
                out.push({ kind: 'update', id: dup.id, before: dup, data: { ...data, category: dup.category }, reason: op.reason || t('reason.duplicateMerged'), blocked: dup.locked });
            } else {
                out.push({ kind: 'create', data, reason: '' });
            }
        } else if (kind === 'update' || kind === 'edit') {
            const id = resolveId(op.id, aliases, state);
            const m = id && state.memories[id];
            if (!m) continue;
            const data = {};
            for (const k of ['title', 'content', 'keys', 'secondaryKeys', 'importance', 'certainty', 'state', 'knownBy', 'participants', 'scene', 'inGameDate']) {
                if (op[k] !== undefined && op[k] !== null) data[k] = op[k];
            }
            if (op.category) {
                const cat = normalizeCategory(op.category);
                if (cat) data.category = cat;
            }
            data.sources = sources.length ? sources : [to];
            if (m.status === 'archived') data.status = 'active';
            out.push({ kind: 'update', id, before: m, data, reason: op.reason || '', blocked: m.locked });
        } else if (kind === 'merge') {
            const ids = uniq((op.ids || []).map(r => resolveId(r, aliases, state)).filter(Boolean));
            if (ids.length < 2) continue;
            const blocked = ids.some(id => state.memories[id]?.locked);
            out.push({ kind: 'merge', ids, data: { title: op.title, content: op.content, keys: op.keys, sources }, reason: op.reason || '', blocked });
        } else if (kind === 'archive' || kind === 'delete') {
            const id = resolveId(op.id, aliases, state);
            const m = id && state.memories[id];
            if (!m || m.status === 'archived') continue;
            out.push({ kind: 'archive', id, before: m, data: {}, reason: op.reason || '', blocked: m.locked || m.pinned });
        }
    }
    // Mark updates that change nothing visible (e.g. a duplicate folded into an existing entry).
    for (const p of out) {
        if (p.kind !== 'update' || !p.before) continue;
        const keys = ['title', 'content', 'state', 'certainty', 'category', 'importance', 'status'];
        p.noop = keys.every(k => p.data[k] === undefined || String(p.data[k]) === String(p.before[k] ?? ''))
            && (p.data.knownBy === undefined || JSON.stringify(p.data.knownBy) === JSON.stringify(p.before.knownBy));
    }
    return out;
}

function applyProposals(state, proposals) {
    const summary = { created: [], updated: [], merged: [], archived: [], blocked: [] };
    for (const p of proposals) {
        if (p.blocked) { summary.blocked.push(p); continue; }
        if (p.kind === 'create') {
            summary.created.push(addMemory(p.data, state));
        } else if (p.kind === 'update') {
            const before = state.memories[p.id];
            const sig = x => x && JSON.stringify([x.title, x.content, x.state, x.certainty, x.category, x.status, x.knownBy]);
            const prev = sig(before);
            const m = updateMemory(p.id, p.data, { reason: p.reason, actor: 'reminara' }, state);
            if (m) {
                m.needsReview = false;
                if (sig(m) !== prev) summary.updated.push(m);
            }
        } else if (p.kind === 'merge') {
            const [target, ...rest] = p.ids;
            const t0 = state.memories[target];
            if (!t0) continue;
            const others = rest.map(id => state.memories[id]).filter(Boolean);
            const merged = updateMemory(target, {
                title: p.data.title || t0.title,
                content: p.data.content || [t0.content, ...others.map(o => o.content)].join(' '),
                keys: uniq([...(p.data.keys || []), ...t0.keys, ...others.flatMap(o => o.keys)]),
                knownBy: uniq([...t0.knownBy, ...others.flatMap(o => o.knownBy)]),
                sources: [...t0.sources, ...others.flatMap(o => o.sources), ...(p.data.sources || [])],
                importance: Math.max(t0.importance, ...others.map(o => o.importance)),
            }, { reason: p.reason || t('reason.merged'), actor: 'reminara' }, state);
            for (const o of others) {
                updateMemory(o.id, { status: 'archived' }, { reason: t('reason.mergedInto', { title: merged.title }), actor: 'reminara' }, state);
                state.memories[o.id].mergedInto = target;
            }
            summary.merged.push(merged);
        } else if (p.kind === 'archive') {
            const m = updateMemory(p.id, { status: 'archived' }, { reason: p.reason, actor: 'reminara' }, state);
            if (m) summary.archived.push(m);
        }
    }
    return summary;
}

function applySummary(state, result, to, mode) {
    if (mode === 'lorebook') return;
    const sum = state.summary;
    const scene = result.scene;
    if (scene && typeof scene === 'object' && scene.summary) {
        sum.scene = String(scene.summary).trim();
        sum.sceneMeta = { location: scene.location || '', time: scene.time || '', present: Array.isArray(scene.present) ? scene.present : [], ended: !!scene.ended };
    } else if (typeof scene === 'string' && scene.trim()) {
        sum.scene = scene.trim();
    }
    if (typeof result.story === 'string' && result.story.trim() && !sum.locked) {
        if (sum.story && sum.story !== result.story) {
            sum.history.unshift({ ts: Date.now(), story: sum.story, scene: sum.scene, message: sum.lastMessage, reason: 'auto' });
            sum.history.length = Math.min(sum.history.length, settings().keepSummaryHistory || 20);
        }
        sum.story = result.story.trim();
    }
    sum.lastMessage = to;
    sum.updatedAt = Date.now();
}

function applyContradictions(state, result, aliases) {
    for (const c of Array.isArray(result.contradictions) ? result.contradictions : []) {
        if (!c?.description) continue;
        const ids = (c.ids || []).map(r => resolveId(r, aliases, state)).filter(Boolean);
        state.conflicts.unshift({ id: uid('c'), ts: Date.now(), ids, description: String(c.description).slice(0, 400), resolved: false });
    }
    state.conflicts.length = Math.min(state.conflicts.length, 40);
}

function autoArchive(state, to) {
    const after = Number(settings().archiveAfterMessages) || 0;
    if (!after) return [];
    const archived = [];
    for (const m of listMemories(state, { includeArchived: false })) {
        if (m.pinned || m.locked || m.userCreated || m.state === 'open') continue;
        if ((m.importance || 3) > 2) continue;
        if ((m.lastMessage ?? to) < to - after) {
            updateMemory(m.id, { status: 'archived' }, { reason: t('reason.stale'), actor: 'reminara' }, state);
            archived.push(m);
        }
    }
    return archived;
}

// ───────────────────────────── Review (confirmation mode) ─────────────────────────────

function proposalTitle(p, state) {
    if (p.kind === 'merge') return p.ids.map(id => state.memories[id]?.title).filter(Boolean).join(' + ');
    return p.data.title || p.before?.title || '—';
}

async function reviewProposals(state, proposals, summaryPreview) {
    const c = ctx();
    const rows = proposals.map((p, i) => {
        const before = p.before?.content || '';
        const after = p.kind === 'archive' ? '' : (p.data.content || '');
        return `<label class="rm-review-row${p.blocked ? ' is-blocked' : ''}">
            <input type="checkbox" data-i="${i}" ${p.blocked ? 'disabled' : 'checked'}>
            <div class="rm-review-body">
                <div class="rm-review-head"><span class="rm-badge rm-badge--${p.kind}">${t(`op.${p.kind}`)}</span><b>${escapeHtml(proposalTitle(p, state))}</b>${p.blocked ? `<span class="rm-badge">${t('mem.locked')}</span>` : ''}</div>
                ${before && p.kind !== 'create' ? `<div class="rm-review-before">${escapeHtml(truncate(before, 300))}</div>` : ''}
                ${after ? `<div class="rm-review-after">${escapeHtml(truncate(after, 400))}</div>` : ''}
                ${p.reason ? `<div class="rm-review-reason">${escapeHtml(p.reason)}</div>` : ''}
            </div></label>`;
    }).join('');
    const $content = $(`<div class="rm-review">
        <h3>${t('review.title')}</h3>
        <p class="rm-muted">${t('review.hint')}</p>
        ${summaryPreview ? `<details class="rm-review-summary"><summary>${t('review.summary')}</summary><div>${escapeHtml(summaryPreview)}</div></details>` : ''}
        <div class="rm-review-list">${rows || `<p class="rm-muted">${t('review.none')}</p>`}</div>
    </div>`);
    const res = await c.callGenericPopup($content, c.POPUP_TYPE.CONFIRM, '', { okButton: t('review.apply'), cancelButton: t('review.reject'), wide: true, allowVerticalScrolling: true });
    if (!res) return null;
    const picked = new Set($content.find('input[type=checkbox]:checked').map((_, el) => Number(el.dataset.i)).get());
    return proposals.filter((_, i) => picked.has(i));
}

// ───────────────────────────── Notifications ─────────────────────────────

function notify(total) {
    const mode = settings().notifications;
    if (mode === 'off') return;
    const n = total.created.length + total.updated.length + total.merged.length + total.archived.length;
    if (!n && mode !== 'all') return;
    const important = [...total.created, ...total.updated].filter(m => (m.importance || 3) >= 4);
    if (mode === 'important' && !important.length && !total.contradictions) return;
    const parts = [];
    if (total.created.length) parts.push(t('notify.created', { n: total.created.length }));
    if (total.updated.length) parts.push(t('notify.updated', { n: total.updated.length }));
    if (total.merged.length) parts.push(t('notify.merged', { n: total.merged.length }));
    if (total.archived.length) parts.push(t('notify.archived', { n: total.archived.length }));
    if (total.contradictions) parts.push(t('notify.conflicts', { n: total.contradictions }));
    const titles = important.slice(0, 3).map(m => `• ${escapeHtml(m.title)}`).join('<br>');
    toastr.info(`${parts.join(', ') || t('notify.nothing')}${titles ? '<br>' + titles : ''}`, 'Reminara', { escapeHtml: false, timeOut: 5000 });
}

// ───────────────────────────── Public API ─────────────────────────────

let running = false;
export const isRunning = () => running;

/**
 * Processes unprocessed messages (or a given range) in chunks.
 * @param {{manual?: boolean, from?: number, to?: number, reason?: string, summaryOnly?: boolean}} opts
 */
export async function runAnalysis(opts = {}) {
    const state = getChatState(false);
    if (!state?.enabled) {
        if (opts.manual) toastr.warning(t('toast.enableFirst'), 'Reminara');
        return false;
    }
    if (running) {
        if (opts.manual) toastr.info(t('toast.busy'), 'Reminara');
        return false;
    }
    const integrity = checkIntegrity(state);
    if (!integrity.ok) {
        // Desync must be resolved first (handled by the desync handler); never double-process.
        if (opts.manual) toastr.warning(t('toast.desyncFirst'), 'Reminara');
        return false;
    }
    const last = opts.to ?? lastProcessableIndex();
    const from = opts.from ?? (state.lastProcessed + 1);
    if (last < from) {
        if (opts.manual) toastr.info(t('toast.upToDate'), 'Reminara');
        return false;
    }

    running = true;
    const controller = new AbortController();
    const chunks = chunkRange(from, last);
    setStatus({ busy: true, label: opts.reason || t('status.analyzing'), done: 0, total: chunks.length, controller });
    const mode = opts.summaryOnly ? 'summary' : cfg('mode');
    const total = { created: [], updated: [], merged: [], archived: [], blocked: [], contradictions: 0 };
    try {
        const lang = detectChatLanguage();
        if (lang.lang) state.language = lang.lang;
        if (mode !== 'summary') await ensureLorebook({ interactive: !!opts.manual });

        for (const [a, b] of chunks) {
            if (controller.signal.aborted) break;
            const s = getChatState();
            const { result, aliases } = await analyzeChunk(s, a, b, { mode, signal: controller.signal });
            let proposals = mode === 'summary' ? [] : buildProposals(s, result, aliases, a, b);

            const silent = proposals.filter(p => p.noop);
            const visible = proposals.filter(p => !p.noop);
            if (cfg('confirmChanges') && (visible.length || result.story)) {
                const picked = await reviewProposals(s, visible, typeof result.story === 'string' ? result.story : '');
                if (picked === null) {
                    toastr.info(t('toast.rejected'), 'Reminara');
                    // Still mark as processed so the same messages are not proposed again.
                    proposals = silent;
                    result.story = null;
                    result.scene = null;
                    result.contradictions = [];
                } else {
                    proposals = [...silent, ...picked];
                }
            }

            const batchId = uid('b');
            await saveSnapshot(`#${a}–#${b}`, 'auto', batchId, s);
            const applied = applyProposals(s, proposals);
            applySummary(s, result, b, mode);
            if (mode !== 'summary') applyContradictions(s, result, aliases);
            applied.archived.push(...autoArchive(s, b));

            if (!opts.summaryOnly) {
                s.batches.push({ id: batchId, from: a, to: b, hash: rangeHash(a, b), ts: Date.now(), ops: proposals.length });
                s.batches = s.batches.slice(-400);
                s.lastProcessed = b;
            }
            s.lastRun = Date.now();
            for (const k of ['created', 'updated', 'merged', 'archived', 'blocked']) total[k].push(...applied[k]);
            total.contradictions += Array.isArray(result.contradictions) ? result.contradictions.length : 0;

            await saveState(true);
            emitChange('analysis');
            setStatus({ done: status.done + 1 });
        }

        await compressLongEntries(controller.signal).catch(err => logError('compress', err));
        if (mode !== 'summary') await syncLorebook();
        notify(total);
        return true;
    } catch (err) {
        if (err?.name === 'AbortError') {
            toastr.info(t('toast.stopped'), 'Reminara');
        } else {
            logError('analysis', err);
            toastr.error(`${t('toast.failed')}: ${escapeHtml(err.message || err)}`, 'Reminara');
        }
        return false;
    } finally {
        running = false;
        setStatus({ busy: false, label: '', done: 0, total: 0, controller: null });
    }
}

/** Decides whether automatic analysis should run now. */
export function shouldAutoRun() {
    const state = getChatState(false);
    if (!state?.enabled || state.paused || !settings().enabledGlobally || running) return false;
    const chat = ctx().chat || [];
    const last = lastProcessableIndex();
    const pending = last - state.lastProcessed;
    if (pending <= 0) return false;
    const every = Number(cfg('autoEvery')) || 0;
    if (every > 0 && pending >= every) return true;
    const tokenLimit = Number(cfg('autoTokens')) || 0;
    if (tokenLimit > 0) {
        let tokens = 0;
        for (let i = state.lastProcessed + 1; i <= last; i++) tokens += roughTokens(chat[i]?.mes);
        if (tokens >= tokenLimit) return true;
    }
    if (pending >= 2) {
        const recent = chat.slice(Math.max(state.lastProcessed + 1, last - 1), last + 1).map(m => m?.mes || '').join('\n');
        if (cfg('detectSceneEnd') && looksLikeSceneBreak(recent)) return true;
        if (cfg('detectEvents') && looksSignificant(recent)) return true;
    }
    return false;
}

/** Wipes automatically created memory (keeps protected/user entries) and re-analyses the whole chat. */
export async function reanalyzeFromScratch() {
    const state = getChatState();
    await saveSnapshot(t('backup.beforeReanalyze'), 'manual', null, state);
    for (const m of listMemories(state)) {
        if (!m.locked && !m.userCreated) removeMemory(m.id, state);
    }
    state.summary.story = state.summary.locked ? state.summary.story : '';
    state.summary.scene = '';
    state.batches = [];
    state.lastProcessed = -1;
    state.conflicts = [];
    await saveState(true);
    emitChange('reset');
    await syncLorebook();
    return runAnalysis({ manual: true, reason: t('status.fromScratch') });
}

/** Regenerates the story summary from the whole chat without touching memory entries. */
export async function regenerateSummary() {
    const state = getChatState();
    if (running) return false;
    const chat = ctx().chat || [];
    const last = lastProcessableIndex();
    if (last < 0) return false;
    running = true;
    const controller = new AbortController();
    const chunks = chunkRange(0, last);
    setStatus({ busy: true, label: t('status.regenerating'), done: 0, total: chunks.length, controller });
    try {
        const old = { story: state.summary.story, scene: state.summary.scene };
        let story = '';
        let scene = null;
        for (const [a, b] of chunks) {
            const vars = {
                participants: participants().join(', '),
                messages: (story ? `[Summary of earlier messages]\n${story}\n\n[Next messages]\n` : '') + formatMessages(a, b),
                summaryLanguage: resolveLanguage(cfg('summaryLanguage'), state.language || detectChatLanguage().lang),
                detail: detailText(cfg('summaryDetail')),
                maxWords: cfg('summaryLength') || 350,
                protected: state.summary.protectedFacts.join('; ') || '—',
            };
            const res = await request([
                { role: 'system', content: getPrompt('system') },
                { role: 'user', content: fillPrompt(getPrompt('regenerate'), vars) },
            ], { json: true, validate: d => (typeof d?.story === 'string' ? null : 'missing "story"'), signal: controller.signal, task: 'regenerate' });
            story = res.story.trim();
            scene = res.scene;
            setStatus({ done: status.done + 1 });
        }
        state.summary.history.unshift({ ts: Date.now(), ...old, message: state.summary.lastMessage, reason: 'regenerate' });
        state.summary.story = story;
        if (scene?.summary) state.summary.scene = scene.summary;
        state.summary.lastMessage = last;
        state.summary.updatedAt = Date.now();
        await saveState(true);
        emitChange('summary');
        toastr.success(t('toast.summaryRegenerated'), 'Reminara');
        return true;
    } catch (err) {
        if (err?.name !== 'AbortError') {
            logError('regenerate', err);
            toastr.error(`${t('toast.failed')}: ${escapeHtml(err.message)}`, 'Reminara');
        }
        return false;
    } finally {
        running = false;
        setStatus({ busy: false, label: '', done: 0, total: 0, controller: null });
    }
}

/** Shortens entries that exceed the configured length. */
export async function compressLongEntries(signal, force = false) {
    const state = getChatState(false);
    if (!state) return 0;
    const limit = settings().maxEntryWords || 90;
    const long = listMemories(state, { includeArchived: false }).filter(m => !m.locked && wordCount(m.content) > limit * (force ? 1 : 1.5));
    if (!long.length) return 0;
    let count = 0;
    for (let i = 0; i < long.length; i += 15) {
        const part = long.slice(i, i + 15);
        const payload = JSON.stringify({ entries: part.map(m => ({ id: m.id, title: m.title, content: m.content })) });
        const res = await request([
            { role: 'system', content: getPrompt('system') },
            { role: 'user', content: fillPrompt(getPrompt('compress'), { maxWords: limit, payload }) },
        ], { json: true, validate: d => (Array.isArray(d?.entries) ? null : 'missing "entries"'), signal, task: 'compress' });
        for (const e of res.entries) {
            if (state.memories[e.id] && e.content && !state.memories[e.id].locked) {
                updateMemory(e.id, { content: e.content }, { reason: t('reason.compressed'), actor: 'reminara' }, state);
                count++;
            }
        }
    }
    await saveState(true);
    emitChange('compress');
    return count;
}

/** Finds and merges duplicates, reports contradictions across the whole memory. */
export async function consolidateMemory() {
    const state = getChatState();
    if (running) return false;
    running = true;
    setStatus({ busy: true, label: t('status.consolidating'), done: 0, total: 1, controller: null });
    try {
        await saveSnapshot(t('backup.beforeConsolidate'), 'auto', null, state);
        const active = listMemories(state, { includeArchived: false });
        const byCat = new Map();
        for (const m of active) {
            if (!byCat.has(m.category)) byCat.set(m.category, []);
            byCat.get(m.category).push(m);
        }
        const total = { created: [], updated: [], merged: [], archived: [], blocked: [], contradictions: 0 };
        for (const group of byCat.values()) {
            if (group.length < 2) continue;
            const aliases = new Map();
            const lines = group.map((m, i) => {
                aliases.set(`e${i + 1}`, m.id);
                return `[e${i + 1}]${m.locked ? ' [locked]' : ''} ${m.category} | ${m.title} | ${truncate(m.content, 400)}`;
            });
            const res = await request([
                { role: 'system', content: getPrompt('system') },
                { role: 'user', content: fillPrompt(getPrompt('consolidate'), { memories: lines.join('\n') }) },
            ], { json: true, validate: validateResult, task: 'consolidate' });
            const proposals = buildProposals(state, { operations: (res.operations || []).filter(o => o?.op === 'merge') }, aliases, 0, ctx().chat.length - 1);
            const applied = applyProposals(state, proposals);
            applyContradictions(state, res, aliases);
            total.merged.push(...applied.merged);
            total.contradictions += (res.contradictions || []).length;
        }
        await saveState(true);
        await syncLorebook();
        emitChange('consolidate');
        notify(total);
        return true;
    } catch (err) {
        logError('consolidate', err);
        toastr.error(`${t('toast.failed')}: ${escapeHtml(err.message)}`, 'Reminara');
        return false;
    } finally {
        running = false;
        setStatus({ busy: false, label: '', done: 0, total: 0, controller: null });
    }
}

/** Translates summary and entries into another language. */
export async function translateMemory(targetCode) {
    const state = getChatState();
    if (running) return false;
    running = true;
    const active = listMemories(state, { includeArchived: false }).filter(m => !m.locked);
    const parts = Math.max(1, Math.ceil(active.length / 20));
    setStatus({ busy: true, label: t('status.translating'), done: 0, total: parts, controller: null });
    try {
        await saveSnapshot(t('backup.beforeTranslate'), 'manual', null, state);
        const target = resolveLanguage(targetCode, state.language);
        for (let i = 0; i < parts; i++) {
            const part = active.slice(i * 20, i * 20 + 20);
            const payload = JSON.stringify({
                story: i === 0 ? state.summary.story : '',
                scene: i === 0 ? state.summary.scene : '',
                entries: part.map(m => ({ id: m.id, title: m.title, content: m.content, keys: m.keys })),
            });
            const res = await request([
                { role: 'system', content: getPrompt('system') },
                { role: 'user', content: fillPrompt(getPrompt('translate'), { targetLanguage: target, payload }) },
            ], { json: true, validate: d => (d && typeof d === 'object' ? null : 'expected object'), task: 'translate', maxTokens: Math.max(settings().maxTokens, 3000) });
            if (i === 0 && typeof res.story === 'string' && res.story.trim() && !state.summary.locked) state.summary.story = res.story.trim();
            if (i === 0 && typeof res.scene === 'string' && res.scene.trim()) state.summary.scene = res.scene.trim();
            for (const e of res.entries || []) {
                if (!state.memories[e.id]) continue;
                updateMemory(e.id, { title: e.title, content: e.content, keys: e.keys }, { reason: t('reason.translated'), actor: 'reminara' }, state);
            }
            setStatus({ done: i + 1 });
        }
        if (targetCode !== 'auto') state.language = targetCode;
        await saveState(true);
        await syncLorebook();
        emitChange('translate');
        toastr.success(t('toast.translated'), 'Reminara');
        return true;
    } catch (err) {
        logError('translate', err);
        toastr.error(`${t('toast.failed')}: ${escapeHtml(err.message)}`, 'Reminara');
        return false;
    } finally {
        running = false;
        setStatus({ busy: false, label: '', done: 0, total: 0, controller: null });
    }
}

/** Creates a memory manually (from the manager). */
export function createManualMemory(data) {
    const state = getChatState();
    const m = addMemory({ ...data, userCreated: true, locked: data.locked ?? true }, state);
    return m;
}

export { normalizeMemory, allCategories };
