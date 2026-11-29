// Reminara — rollback & safety: message fingerprints, integrity checks, snapshots and backups (IndexedDB).

import { settings } from './settings.js';
import { getChatState, replaceState, saveState, emitChange, listMemories } from './state.js';
import { clone, ctx, hash, uid } from './utils.js';

const DB_NAME = 'reminara';
const STORE = 'snapshots';
let dbPromise = null;

function db() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const store = req.result.createObjectStore(STORE, { keyPath: 'key' });
            store.createIndex('memoryId', 'memoryId', { unique: false });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    return dbPromise;
}

async function tx(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const store = t.objectStore(STORE);
        let result;
        Promise.resolve(fn(store)).then(r => { result = r; });
        t.oncomplete = () => resolve(result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
    });
}

const reqP = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

// ───────────────────────────── Fingerprints ─────────────────────────────

export function messageText(m) {
    return `${m?.name ?? ''}\n${m?.mes ?? ''}`;
}

export function rangeHash(from, to) {
    const chat = ctx().chat || [];
    let acc = '';
    for (let i = from; i <= to; i++) {
        if (!chat[i]) return null;
        acc += hash(messageText(chat[i])) + '.';
    }
    return hash(acc);
}

/**
 * Verifies that processed batches still match the chat (detects deleted/edited/swiped messages).
 * @returns {{ok: boolean, index?: number, batch?: object, reason?: string}}
 */
export function checkIntegrity(state = getChatState(false)) {
    if (!state) return { ok: true };
    const chat = ctx().chat || [];
    for (let i = 0; i < state.batches.length; i++) {
        const b = state.batches[i];
        if (b.to >= chat.length) return { ok: false, index: i, batch: b, reason: 'deleted' };
        if (rangeHash(b.from, b.to) !== b.hash) return { ok: false, index: i, batch: b, reason: 'changed' };
    }
    if (state.lastProcessed >= chat.length) {
        return { ok: false, index: state.batches.length - 1, batch: state.batches.at(-1), reason: 'deleted' };
    }
    return { ok: true };
}

// ───────────────────────────── Snapshots ─────────────────────────────

const VOLATILE = ['enabled', 'paused', 'lorebook', 'ownerChatId', 'overrides', 'memoryId', 'pending', 'stats'];

/**
 * Stores a snapshot of the current state.
 * @param {'auto'|'manual'|'pre-restore'} type
 */
export async function saveSnapshot(label, type = 'auto', batchId = null, state = getChatState(false)) {
    if (!state) return null;
    const record = {
        key: `${state.memoryId}:${uid('s')}`,
        memoryId: state.memoryId,
        chatId: ctx().getCurrentChatId?.() || '',
        batchId,
        type,
        label,
        ts: Date.now(),
        count: listMemories(state).length,
        lastProcessed: state.lastProcessed,
        state: clone(state),
    };
    try {
        await tx('readwrite', store => store.put(record));
        await prune(state.memoryId);
    } catch (err) {
        console.warn('[Reminara] snapshot failed', err);
        return null;
    }
    return record.key;
}

async function prune(memoryId) {
    const all = await listSnapshots(memoryId);
    const keepAuto = Math.max(1, settings().snapshotsKept || 8);
    const auto = all.filter(s => s.type !== 'manual');
    const manual = all.filter(s => s.type === 'manual');
    const drop = [...auto.slice(keepAuto), ...manual.slice(30)];
    if (!drop.length) return;
    await tx('readwrite', store => { for (const s of drop) store.delete(s.key); });
}

/** Lists snapshots (newest first) without the heavy state payload. */
export async function listSnapshots(memoryId = getChatState(false)?.memoryId) {
    if (!memoryId) return [];
    try {
        const rows = await tx('readonly', store => reqP(store.index('memoryId').getAll(memoryId)));
        return (rows || []).sort((a, b) => b.ts - a.ts).map(({ state, ...rest }) => rest);
    } catch {
        return [];
    }
}

async function getSnapshot(key) {
    return tx('readonly', store => reqP(store.get(key)));
}

export async function deleteSnapshot(key) {
    await tx('readwrite', store => store.delete(key));
}

/** Restores a snapshot while keeping chat-bound fields (binding, toggles, overrides). */
export async function restoreSnapshot(key, { backupFirst = true } = {}) {
    const snap = await getSnapshot(key);
    if (!snap) throw new Error('Snapshot not found');
    const current = getChatState();
    if (backupFirst) await saveSnapshot('Before restore', 'pre-restore', null, current);
    const next = clone(snap.state);
    for (const k of VOLATILE) next[k] = clone(current[k]);
    replaceState(next);
    await saveState(true);
    emitChange('restore');
    return snap;
}

/** Undo: restores the newest snapshot that was taken before an automatic change. */
export async function undoLast() {
    const list = await listSnapshots();
    const target = list.find(s => s.type === 'auto');
    if (!target) return null;
    await restoreSnapshot(target.key, { backupFirst: true });
    return target;
}

/**
 * Rolls memory back to the state before batch `index` (used after desync).
 * Falls back to truncating the batch list and flagging affected memories for review.
 */
export async function rollbackToBatch(index) {
    const state = getChatState();
    const batch = state.batches[index];
    if (!batch) return false;
    const list = await listSnapshots(state.memoryId);
    const snap = list.find(s => s.batchId === batch.id);
    if (snap) {
        await restoreSnapshot(snap.key, { backupFirst: true });
        const s2 = getChatState();
        s2.batches = s2.batches.filter(b => b.from < batch.from);
        s2.lastProcessed = batch.from - 1;
    } else {
        await saveSnapshot('Before rollback', 'pre-restore', null, state);
        state.batches = state.batches.slice(0, index);
        state.lastProcessed = batch.from - 1;
        for (const m of listMemories(state)) {
            if ((m.lastMessage ?? -1) >= batch.from && !m.locked && !m.userCreated) m.needsReview = true;
        }
    }
    await saveState(true);
    emitChange('rollback');
    return true;
}

// ───────────────────────────── Export / import ─────────────────────────────

export function exportMemoryJson(state = getChatState(false)) {
    return JSON.stringify({
        format: 'reminara-memory',
        version: 1,
        exportedAt: new Date().toISOString(),
        chat: ctx().getCurrentChatId?.() || '',
        data: state,
    }, null, 2);
}

export function parseMemoryImport(text) {
    const obj = JSON.parse(text);
    const data = obj?.format === 'reminara-memory' ? obj.data : obj;
    if (!data || typeof data !== 'object' || typeof data.memories !== 'object') {
        throw new Error('Not a Reminara memory file');
    }
    return data;
}
