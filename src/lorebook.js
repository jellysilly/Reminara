// Reminara — automatic lorebook: creation, chat binding, two-way-safe sync, export.

import { cfg, settings, logError, allCategories } from './settings.js';
import { getChatState, listMemories, saveState, updateMemory, emitChange } from './state.js';
import { ctx, hash, sanitizeFilename } from './utils.js';
import { t } from './i18n.js';

const CHAT_LORE_KEY = 'world_info';
const MARK = 'reminaraId';

export function worldNames() {
    try { return ctx().getWorldInfoNames?.() || []; } catch { return []; }
}

export function chatDisplayName() {
    const c = ctx();
    let who = c.name2 || '';
    if (c.groupId) who = c.groups?.find(g => g.id == c.groupId)?.name || who;
    const chat = String(c.getCurrentChatId?.() || '').replace(/\s*-\s*\d{4}-\d{1,2}-\d{1,2}.*$/, '').trim();
    return { who, chat: chat || who };
}

function makeName() {
    const { who, chat } = chatDisplayName();
    const pattern = settings().lorebookNamePattern || 'Reminara · {{char}} · {{date}}';
    const stamp = new Date().toISOString().slice(0, 10);
    let name = sanitizeFilename(pattern.replace('{{chat}}', chat).replace('{{char}}', who).replace('{{date}}', stamp));
    const names = worldNames();
    let i = 2;
    const base = name;
    while (names.includes(name)) name = `${base} (${i++})`;
    return name;
}

function markChatLoreButton(on) {
    try { $('.chat_lorebook_button').toggleClass('world_set', !!on); } catch { /* ignore */ }
}

async function createBook(name) {
    const c = ctx();
    await c.saveWorldInfo(name, { entries: {} }, true);
    await c.updateWorldInfoList?.();
    return name;
}

/**
 * Ensures this chat has a Reminara lorebook bound to it.
 * If the chat already has a bound lorebook, asks the user whether Reminara may use it.
 * @returns {Promise<string|null>} lorebook name
 */
export async function ensureLorebook({ interactive = true } = {}) {
    const c = ctx();
    const state = getChatState();
    const names = worldNames();
    const bound = c.chatMetadata?.[CHAT_LORE_KEY];

    if (state.lorebook.name && names.includes(state.lorebook.name)) {
        if (bound !== state.lorebook.name && !bound) {
            c.chatMetadata[CHAT_LORE_KEY] = state.lorebook.name;
            markChatLoreButton(true);
            await saveState(true);
        }
        return state.lorebook.name;
    }

    if (bound && names.includes(bound) && bound !== state.lorebook.name) {
        let choice = 'existing';
        if (interactive) {
            const html = `<div class="rm-popup-text"><h3>${t('lore.existingTitle')}</h3><p>${t('lore.existingBody', { name: `<b>${$('<span>').text(bound).html()}</b>` })}</p></div>`;
            const res = await c.callGenericPopup(html, c.POPUP_TYPE.CONFIRM, '', {
                okButton: t('lore.useExisting'),
                cancelButton: t('lore.createNew'),
            });
            choice = res ? 'existing' : 'new';
        }
        if (choice === 'existing') {
            state.lorebook = { name: bound, owned: false, approved: true };
            await saveState(true);
            return bound;
        }
    }

    const name = await createBook(makeName());
    c.chatMetadata[CHAT_LORE_KEY] = name;
    state.lorebook = { name, owned: true, approved: true };
    state.ownerChatId = c.getCurrentChatId();
    markChatLoreButton(true);
    await saveState(true);
    return name;
}

/** Creates a separate lorebook for a branched/duplicated chat so branches never overwrite each other. */
export async function forkLorebookForBranch() {
    const c = ctx();
    const state = getChatState(false);
    if (!state?.lorebook?.name || !state.lorebook.owned) return null;
    const name = await createBook(makeName());
    for (const m of listMemories(state)) {
        m.entryUid = null;
        m.entryHash = '';
    }
    state.lorebook = { name, owned: true, approved: true };
    state.ownerChatId = c.getCurrentChatId();
    c.chatMetadata[CHAT_LORE_KEY] = name;
    markChatLoreButton(true);
    await saveState(true);
    await syncLorebook();
    return name;
}

const LABELS = {
    ru: { known: 'Знают', only: 'Известно только', rumor: 'Слух', lie: 'Ложь', assumption: 'Предположение', status: 'Статус', open: 'открыто', resolved: 'завершено', fulfilled: 'выполнено', broken: 'нарушено', revealed: 'раскрыто', date: 'Когда' },
    en: { known: 'Known to', only: 'Known only to', rumor: 'Rumor', lie: 'Lie', assumption: 'Assumption', status: 'Status', open: 'open', resolved: 'resolved', fulfilled: 'fulfilled', broken: 'broken', revealed: 'revealed', date: 'When' },
};

function labelsFor() {
    const state = getChatState(false);
    const lang = cfg('lorebookLanguage');
    const code = lang && lang !== 'auto' ? lang : (state?.language || 'en');
    return LABELS[code] || LABELS.en;
}

/** Builds the text placed into the lorebook entry / prompt for a memory. */
export function renderMemoryContent(m, { annotate = settings().annotateAwareness } = {}) {
    const L = labelsFor();
    const notes = [];
    if (m.certainty && m.certainty !== 'confirmed' && L[m.certainty]) notes.push(L[m.certainty]);
    if (m.state && L[m.state]) notes.push(`${L.status}: ${L[m.state]}`);
    if (m.inGameDate) notes.push(`${L.date}: ${m.inGameDate}`);
    if (annotate && m.knownBy?.length) notes.push(`${L.known}: ${m.knownBy.join(', ')}`);
    const head = m.title ? `${m.title}: ` : '';
    return `${head}${m.content}${notes.length ? ` (${notes.join('; ')})` : ''}`;
}

function stripAnnotations(text, title) {
    let s = String(text || '');
    if (title && s.startsWith(`${title}: `)) s = s.slice(title.length + 2);
    return s.replace(/\s*\([^()]*\)\s*$/, '').trim();
}

function groupMembers() {
    const c = ctx();
    if (!c.groupId) return [];
    const group = c.groups?.find(g => g.id == c.groupId);
    return (group?.members || []).map(avatar => {
        const ch = c.characters.find(x => x.avatar === avatar);
        return ch ? { name: ch.name, key: avatar.replace(/\.[^/.]+$/, '') } : null;
    }).filter(Boolean);
}

/** Character filter for awareness in group chats (prevents metagaming). */
function characterFilterFor(m) {
    if (!settings().awarenessFilter || !m.knownBy?.length) return null;
    const members = groupMembers();
    if (members.length < 2) return null;
    const knows = name => m.knownBy.some(k => {
        const a = k.toLowerCase(), b = name.toLowerCase();
        return a === b || b.startsWith(a + ' ') || a.startsWith(b + ' ');
    });
    const knowing = members.filter(x => knows(x.name));
    if (knowing.length === members.length) return null;
    if (!knowing.length) return { isExclude: true, names: members.map(x => x.key), tags: [] };
    return { isExclude: false, names: knowing.map(x => x.key), tags: [] };
}

function entryFingerprint(entry) {
    return hash(`${entry.content}\u0001${(entry.key || []).join('|')}\u0001${entry.disable ? 1 : 0}`);
}

function nextUid(data) {
    const used = Object.keys(data.entries).map(Number).filter(Number.isInteger);
    return used.length ? Math.max(...used) + 1 : 0;
}

function categoryLabel(id) {
    const c = allCategories().find(x => x.id === id);
    return c?.custom ? c.label : t(`cat.${id}`);
}

function desiredEntry(m, existing) {
    const smart = cfg('injectionEngine') === 'smart';
    const base = existing ? { ...existing } : {
        uid: null, key: [], keysecondary: [], comment: '', content: '', constant: false, vectorized: false,
        selective: true, selectiveLogic: 0, addMemo: true, order: 100, position: 0, disable: false,
        ignoreBudget: false, excludeRecursion: false, preventRecursion: true, matchPersonaDescription: false,
        matchCharacterDescription: false, matchCharacterPersonality: false, matchCharacterDepthPrompt: false,
        matchScenario: false, matchCreatorNotes: false, delayUntilRecursion: 0, probability: 100,
        useProbability: true, depth: 4, outletName: '', group: '', groupOverride: false, groupWeight: 100,
        scanDepth: null, caseSensitive: null, matchWholeWords: null, useGroupScoring: null, automationId: '',
        role: 0, sticky: null, cooldown: null, delay: null, triggers: [],
    };
    base.key = [...m.keys];
    base.keysecondary = [...(m.secondaryKeys || [])];
    base.selective = true;
    base.comment = `${m.title} · ${categoryLabel(m.category)}`;
    base.content = renderMemoryContent(m);
    base.constant = !!m.pinned;
    base.order = 100 + (m.importance || 3) * 10 + (m.pinned ? 50 : 0);
    base.position = Number(settings().lorebookPosition) || 0;
    base.depth = Number(settings().lorebookDepth) || 4;
    base.disable = smart;
    base[MARK] = m.id;
    const filter = characterFilterFor(m);
    if (filter) base.characterFilter = filter;
    else delete base.characterFilter;
    return base;
}

let syncing = false;

/**
 * Mirrors memories into the bound lorebook. Entries edited by the user in the World Info editor
 * are imported back and the memory becomes protected; entries Reminara did not create are never touched.
 */
export async function syncLorebook() {
    const state = getChatState(false);
    if (!state?.enabled || cfg('mode') === 'summary') return false;
    if (syncing) return false;
    syncing = true;
    try {
        const name = await ensureLorebook({ interactive: false });
        if (!name) return false;
        const c = ctx();
        const data = await c.loadWorldInfo(name);
        if (!data || typeof data.entries !== 'object') throw new Error(`Lorebook "${name}" could not be loaded`);
        const byMark = new Map();
        for (const e of Object.values(data.entries)) if (e?.[MARK]) byMark.set(e[MARK], e);

        let changed = false;
        for (const m of listMemories(state)) {
            let entry = (m.entryUid !== null && data.entries[m.entryUid]?.[MARK] === m.id) ? data.entries[m.entryUid] : byMark.get(m.id);

            // Detect manual edits made in the World Info editor.
            if (entry && m.entryHash && entryFingerprint(entry) !== m.entryHash) {
                const content = stripAnnotations(entry.content, m.title);
                if (content && content !== m.content || JSON.stringify(entry.key) !== JSON.stringify(m.keys)) {
                    updateMemory(m.id, { content, keys: entry.key, locked: true }, { reason: t('reason.editedInLorebook'), actor: 'user' }, state);
                }
            } else if (!entry && m.entryHash && m.status !== 'archived') {
                // User deleted the entry in the WI editor → respect it by archiving the memory.
                updateMemory(m.id, { status: 'archived' }, { reason: t('reason.deletedInLorebook'), actor: 'user' }, state);
            }

            const mem = state.memories[m.id];
            if (mem.status === 'archived') {
                if (entry) { delete data.entries[entry.uid]; changed = true; }
                mem.entryUid = null;
                mem.entryHash = '';
                continue;
            }
            const uidValue = entry ? entry.uid : nextUid(data);
            const next = desiredEntry(mem, entry);
            next.uid = uidValue;
            const fp = entryFingerprint(next);
            if (!entry || JSON.stringify(entry) !== JSON.stringify(next)) {
                data.entries[uidValue] = next;
                changed = true;
            }
            mem.entryUid = uidValue;
            mem.entryHash = fp;
        }
        // Remove orphaned Reminara entries (memory deleted in the manager).
        for (const e of Object.values(data.entries)) {
            if (e?.[MARK] && !state.memories[e[MARK]]) { delete data.entries[e.uid]; changed = true; }
        }
        if (changed) {
            await c.saveWorldInfo(name, data, true);
            try { c.reloadWorldInfoEditor?.(name); } catch { /* editor not open */ }
        }
        await saveState();
        emitChange('lorebook');
        return true;
    } catch (err) {
        logError('lorebook sync', err);
        return false;
    } finally {
        syncing = false;
    }
}

/** Reads the bound lorebook and returns entries that Reminara does not own (user entries). */
export async function readUserEntries() {
    const state = getChatState(false);
    const name = state?.lorebook?.name;
    if (!name || !worldNames().includes(name)) return [];
    const data = await ctx().loadWorldInfo(name);
    return Object.values(data?.entries || {}).filter(e => e && !e[MARK]);
}

/** Exports memories as a standalone SillyTavern World Info JSON. */
export function buildLorebookExport(state = getChatState(false)) {
    const entries = {};
    let i = 0;
    for (const m of listMemories(state, { includeArchived: false })) {
        const e = desiredEntry(m, null);
        e.uid = i;
        e.disable = false;
        delete e[MARK];
        entries[i++] = e;
    }
    return { entries };
}
