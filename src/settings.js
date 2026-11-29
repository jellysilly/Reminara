// Reminara — global settings (extension_settings.reminara) with per-chat overrides.

import { CHAT_OVERRIDABLE, DEFAULT_SETTINGS, MODULE, BUILTIN_CATEGORIES } from './constants.js';
import { clone, ctx } from './utils.js';
import { getChatState } from './state.js';

export function settings() {
    const store = ctx().extensionSettings;
    if (!store[MODULE] || typeof store[MODULE] !== 'object') {
        store[MODULE] = clone(DEFAULT_SETTINGS);
    }
    const s = store[MODULE];
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
        if (s[key] === undefined) s[key] = clone(value);
    }
    for (const c of BUILTIN_CATEGORIES) {
        if (s.categories[c.id] === undefined) s.categories[c.id] = true;
    }
    if (!s.stats.since) s.stats.since = Date.now();
    return s;
}

export function saveSettings() {
    ctx().saveSettingsDebounced();
}

/** Effective value: chat override (if any) → global setting. */
export function cfg(key) {
    const s = settings();
    if (CHAT_OVERRIDABLE.includes(key)) {
        const state = getChatState(false);
        const o = state?.overrides;
        if (o && o[key] !== undefined && o[key] !== null && o[key] !== '') return o[key];
    }
    return s[key];
}

export function setGlobal(key, value) {
    settings()[key] = value;
    saveSettings();
}

export function resetSettings() {
    const store = ctx().extensionSettings;
    const keep = { log: store[MODULE]?.log || [], stats: store[MODULE]?.stats };
    store[MODULE] = { ...clone(DEFAULT_SETTINGS), ...keep };
    saveSettings();
}

export function enabledCategories() {
    const s = settings();
    const list = BUILTIN_CATEGORIES.filter(c => s.categories[c.id] !== false).map(c => ({ ...c, custom: false }));
    for (const c of s.customCategories || []) {
        if (c && c.id && c.enabled !== false) list.push({ id: c.id, icon: 'fa-tag', label: c.label, description: c.description, custom: true });
    }
    return list;
}

export function allCategories() {
    const s = settings();
    return [
        ...BUILTIN_CATEGORIES.map(c => ({ ...c, custom: false })),
        ...(s.customCategories || []).map(c => ({ id: c.id, icon: 'fa-tag', label: c.label, description: c.description, custom: true })),
    ];
}

export function logError(scope, error) {
    const s = settings();
    const message = error?.message || String(error);
    s.log.unshift({ ts: Date.now(), scope, message: message.slice(0, 500) });
    s.log.length = Math.min(s.log.length, 60);
    s.stats.errors = (s.stats.errors || 0) + 1;
    saveSettings();
    console.error(`[Reminara] ${scope}:`, error);
}
