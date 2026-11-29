// Reminara — per-chat memory store kept in chat metadata (travels with the chat file and its branches).

import { DATA_VERSION, META_KEY, CERTAINTY, MEMORY_STATES } from './constants.js';
import { asArray, clamp, clone, ctx, debounce, uid, uniq } from './utils.js';

const listeners = new Set();

/** Subscribe to store changes. Returns an unsubscribe function. */
export function onStateChange(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
}

export function emitChange(reason = 'update') {
    for (const fn of listeners) {
        try { fn(reason); } catch (err) { console.error('[Reminara] listener failed', err); }
    }
}

function emptyState() {
    return {
        version: DATA_VERSION,
        memoryId: uid('rm'),
        ownerChatId: ctx().getCurrentChatId?.() || null,
        enabled: false,
        paused: false,
        createdAt: Date.now(),
        overrides: {},
        lorebook: { name: '', owned: false, approved: false },
        summary: { story: '', scene: '', sceneMeta: {}, protectedFacts: [], updatedAt: 0, lastMessage: -1, history: [], locked: false },
        memories: {},
        batches: [],
        lastProcessed: -1,
        lastRun: 0,
        stats: { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0 },
        conflicts: [],
        pending: null,
        language: '',
    };
}

/**
 * Returns the Reminara state of the current chat.
 * @param {boolean} create Create an empty (disabled) state if none exists.
 */
export function getChatState(create = true) {
    const c = ctx();
    if (!c.getCurrentChatId?.()) return null;
    const meta = c.chatMetadata;
    if (!meta) return null;
    if (!meta[META_KEY]) {
        if (!create) return null;
        meta[META_KEY] = emptyState();
    }
    return migrate(meta[META_KEY]);
}

function migrate(state) {
    const base = emptyState();
    for (const [k, v] of Object.entries(base)) {
        if (state[k] === undefined) state[k] = v;
    }
    for (const [k, v] of Object.entries(base.summary)) {
        if (state.summary[k] === undefined) state.summary[k] = v;
    }
    state.version = DATA_VERSION;
    return state;
}

export function hasChat() {
    return !!ctx().getCurrentChatId?.();
}

export function isChatEnabled() {
    const s = getChatState(false);
    return !!(s && s.enabled);
}

const debouncedSave = debounce(() => { ctx().saveMetadata?.().catch?.(() => { }); }, 800);

/** Persist chat metadata. `immediate` awaits the save. */
export async function saveState(immediate = false) {
    if (!hasChat()) return;
    if (immediate) {
        debouncedSave.cancel();
        try { await ctx().saveMetadata(); } catch (err) { console.error('[Reminara] save failed', err); }
    } else {
        debouncedSave();
    }
}

/** Replaces the whole chat state (used by rollback/import). */
export function replaceState(next) {
    const meta = ctx().chatMetadata;
    meta[META_KEY] = migrate(clone(next));
    return meta[META_KEY];
}

// ───────────────────────────── Memories ─────────────────────────────

/** Normalises arbitrary input into a valid memory object. */
export function normalizeMemory(input, existing = null) {
    const m = existing ? clone(existing) : {
        id: uid('m'),
        createdAt: Date.now(),
        history: [],
        status: 'active',
        pinned: false,
        locked: false,
        userCreated: false,
        entryUid: null,
        entryHash: '',
    };
    const src = input || {};
    if (src.title !== undefined) m.title = String(src.title || '').trim().slice(0, 140);
    if (src.category !== undefined) m.category = String(src.category || 'events').trim();
    if (src.content !== undefined) m.content = String(src.content || '').trim();
    if (src.keys !== undefined) m.keys = uniq(asArray(src.keys).map(String).map(s => s.trim()).filter(Boolean)).slice(0, 12);
    if (src.secondaryKeys !== undefined) m.secondaryKeys = uniq(asArray(src.secondaryKeys).map(String).map(s => s.trim()).filter(Boolean)).slice(0, 12);
    if (src.importance !== undefined) m.importance = clamp(Math.round(Number(src.importance) || 3), 1, 5);
    if (src.certainty !== undefined) m.certainty = CERTAINTY.includes(src.certainty) ? src.certainty : 'confirmed';
    if (src.state !== undefined) m.state = MEMORY_STATES.includes(src.state) ? src.state : null;
    if (src.knownBy !== undefined) m.knownBy = uniq(asArray(src.knownBy).map(String).map(s => s.trim()).filter(Boolean));
    if (src.participants !== undefined) m.participants = uniq(asArray(src.participants).map(String).map(s => s.trim()).filter(Boolean));
    if (src.scene !== undefined) m.scene = String(src.scene || '').trim().slice(0, 120);
    if (src.chapter !== undefined) m.chapter = String(src.chapter || '').trim().slice(0, 120);
    if (src.inGameDate !== undefined) m.inGameDate = String(src.inGameDate || '').trim().slice(0, 80);
    if (src.sources !== undefined) {
        const nums = asArray(src.sources).map(x => parseInt(String(x).replace(/[^\d]/g, ''), 10)).filter(Number.isInteger);
        m.sources = [...new Set([...(m.sources || []), ...nums])].sort((a, b) => a - b).slice(-30);
    }
    if (src.pinned !== undefined) m.pinned = !!src.pinned;
    if (src.locked !== undefined) m.locked = !!src.locked;
    if (src.userCreated !== undefined) m.userCreated = !!src.userCreated;
    if (src.status !== undefined) m.status = src.status === 'archived' ? 'archived' : 'active';

    m.title ||= (m.content || '').split(/[.!?\n]/)[0].slice(0, 60) || '—';
    m.category ||= 'events';
    m.content ||= '';
    m.keys ||= [];
    m.secondaryKeys ||= [];
    m.importance ||= 3;
    m.certainty ||= 'confirmed';
    m.state ??= null;
    m.knownBy ||= [];
    m.participants ||= [];
    m.sources ||= [];
    m.scene ||= '';
    m.chapter ||= '';
    m.inGameDate ||= '';
    m.history ||= [];
    m.firstMessage = m.sources.length ? m.sources[0] : (m.firstMessage ?? null);
    m.lastMessage = m.sources.length ? m.sources[m.sources.length - 1] : (m.lastMessage ?? null);
    m.updatedAt = Date.now();
    return m;
}

export function listMemories(state = getChatState(false), { includeArchived = true } = {}) {
    if (!state) return [];
    return Object.values(state.memories).filter(m => includeArchived || m.status !== 'archived');
}

export function getMemory(id, state = getChatState(false)) {
    return state?.memories?.[id] || null;
}

export function addMemory(data, state = getChatState()) {
    const m = normalizeMemory(data);
    state.memories[m.id] = m;
    return m;
}

const TRACKED = ['title', 'content', 'category', 'state', 'certainty', 'keys', 'knownBy', 'importance'];

/**
 * Updates a memory, pushing the previous version to its history (Living Memory).
 * @returns {object|null}
 */
export function updateMemory(id, patch, { reason = '', message = null, actor = 'user' } = {}, state = getChatState()) {
    const old = state.memories[id];
    if (!old) return null;
    const changed = TRACKED.some(k => patch[k] !== undefined && JSON.stringify(patch[k]) !== JSON.stringify(old[k]));
    const next = normalizeMemory(patch, old);
    if (changed) {
        next.history = [...(old.history || []), {
            ts: Date.now(),
            title: old.title,
            content: old.content,
            state: old.state,
            certainty: old.certainty,
            message: old.lastMessage,
            reason: reason || '',
            actor,
        }].slice(-25);
    }
    state.memories[id] = next;
    return next;
}

export function removeMemory(id, state = getChatState()) {
    delete state.memories[id];
}

export function memoryStats(state = getChatState(false)) {
    const all = listMemories(state);
    const active = all.filter(m => m.status !== 'archived');
    return {
        total: active.length,
        archived: all.length - active.length,
        locked: active.filter(m => m.locked).length,
        pinned: active.filter(m => m.pinned).length,
        openThreads: active.filter(m => m.state === 'open').length,
        categories: new Set(active.map(m => m.category)).size,
    };
}
