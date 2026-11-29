// Reminara — interface localization. Strings live in /i18n/<lang>.json.

const BASE = new URL('../i18n/', import.meta.url);
export const UI_LANGUAGES = { en: 'English', ru: 'Русский' };

let strings = {};
let fallback = {};
let current = 'en';

async function loadJson(lang) {
    try {
        const res = await fetch(new URL(`${lang}.json`, BASE), { cache: 'no-cache' });
        if (!res.ok) return {};
        return await res.json();
    } catch (err) {
        console.warn('[Reminara] Failed to load locale', lang, err);
        return {};
    }
}

export function resolveUiLanguage(setting) {
    if (setting && setting !== 'auto' && UI_LANGUAGES[setting]) return setting;
    let locale = 'en';
    try {
        locale = SillyTavern.getContext().getCurrentLocale?.() || localStorage.getItem('language') || navigator.language || 'en';
    } catch { /* ignore */ }
    const short = String(locale).toLowerCase().split(/[-_]/)[0];
    return UI_LANGUAGES[short] ? short : 'en';
}

export async function initI18n(setting) {
    current = resolveUiLanguage(setting);
    fallback = await loadJson('en');
    strings = current === 'en' ? fallback : await loadJson(current);
}

export function uiLanguage() {
    return current;
}

/**
 * Translate a key. Supports {name} placeholders and simple plural forms written as
 * "one|few|many" with a {n} placeholder (Slavic rules for ru/uk, one|other otherwise).
 */
export function t(key, vars = {}) {
    let s = strings[key] ?? fallback[key] ?? key;
    if (s.includes('|') && 'n' in vars) {
        const forms = s.split('|');
        s = forms[pluralIndex(Number(vars.n), forms.length)] ?? forms[forms.length - 1];
    }
    return s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`));
}

function pluralIndex(n, count) {
    const abs = Math.abs(n);
    if (count === 3 && (current === 'ru' || current === 'uk')) {
        const m10 = abs % 10, m100 = abs % 100;
        if (m10 === 1 && m100 !== 11) return 0;
        if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return 1;
        return 2;
    }
    return abs === 1 ? 0 : count - 1;
}

/** Applies translations to [data-rm-i18n], [data-rm-i18n-title], [data-rm-i18n-placeholder] inside root. */
export function translateDom(root) {
    root.querySelectorAll('[data-rm-i18n]').forEach(el => { el.textContent = t(el.getAttribute('data-rm-i18n')); });
    root.querySelectorAll('[data-rm-i18n-title]').forEach(el => { el.setAttribute('title', t(el.getAttribute('data-rm-i18n-title'))); });
    root.querySelectorAll('[data-rm-i18n-placeholder]').forEach(el => { el.setAttribute('placeholder', t(el.getAttribute('data-rm-i18n-placeholder'))); });
    root.querySelectorAll('[data-rm-i18n-aria]').forEach(el => { el.setAttribute('aria-label', t(el.getAttribute('data-rm-i18n-aria'))); });
}

export function timeAgo(ts) {
    if (!ts) return t('time.never');
    const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (sec < 45) return t('time.justNow');
    const min = Math.round(sec / 60);
    if (min < 60) return t('time.minutes', { n: min });
    const h = Math.round(min / 60);
    if (h < 24) return t('time.hours', { n: h });
    return t('time.days', { n: Math.round(h / 24) });
}
