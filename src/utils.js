// Reminara — small, dependency-free helpers.

export const ctx = () => SillyTavern.getContext();

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Fast 53-bit string hash (cyrb53), returned as base36. */
export function hash(str, seed = 0) {
    let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
        const ch = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function uid(prefix = 'm') {
    return prefix + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 7);
}

export function clone(value) {
    return value === undefined ? undefined : structuredClone(value);
}

export function clamp(n, min, max) {
    n = Number(n);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
}

export function debounce(fn, ms) {
    let t = null;
    const wrapped = (...args) => {
        clearTimeout(t);
        t = setTimeout(() => fn(...args), ms);
    };
    wrapped.cancel = () => clearTimeout(t);
    return wrapped;
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export function formatNumber(n) {
    return Number(n || 0).toLocaleString(undefined).replace(/,/g, ' ');
}

export function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v === undefined || v === null || v === '') return [];
    if (typeof v === 'string') return v.split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
    return [v];
}

export function uniq(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const key = String(item).toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            out.push(item);
        }
    }
    return out;
}

/** Splits text into lowercase word tokens (Unicode-aware). */
export function words(text) {
    return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
}

/** Crude multilingual stemmer: keeps the first 5 letters of long words. Good enough for overlap scoring. */
export function stem(word) {
    return word.length > 6 ? word.slice(0, Math.max(5, Math.ceil(word.length * 0.6))) : word;
}

const STOP = new Set(('и в во не что он на я с со как а то все она так его но да ты к у же вы за бы по только ее мне было вот от меня еще нет о из ему теперь когда даже ну вдруг ли если уже или ни быть был него до вас нибудь опять уж вам ведь там потом себя ничего ей может они тут где есть надо ней для мы тебя их чем была сам чтоб без будто чего раз тоже себе под будет ж тогда кто этот того потому этого какой совсем ним здесь этом один почти мой тем чтобы нее сейчас были куда зачем всех никогда можно при наконец два об другой хоть после над больше тот через эти нас про всего них какая много разве три эту моя впрочем хорошо свою этой перед иногда лучше чуть том нельзя такой им более всегда конечно всю между '
    + 'the a an and or but if then of to in on at by for with from as is are was were be been being it its this that these those he she they them his her their i you we me my your our not no do does did have has had will would can could should into out up down over so than too very just also there here what which who whom when where why how all any each few more most other some such only own same').split(' '));

/** Content tokens with stop-words removed and stemmed. */
export function terms(text) {
    return words(text).filter(w => w.length > 2 && !STOP.has(w)).map(stem);
}

export function jaccard(a, b) {
    const A = new Set(a), B = new Set(b);
    if (!A.size || !B.size) return 0;
    let inter = 0;
    for (const x of A) if (B.has(x)) inter++;
    return inter / (A.size + B.size - inter);
}

/** Share of `a`'s terms that also appear in `b`. */
export function containment(a, b) {
    const A = new Set(a), B = new Set(b);
    if (!A.size) return 0;
    let inter = 0;
    for (const x of A) if (B.has(x)) inter++;
    return inter / A.size;
}

/**
 * Parses a keyword written as `/pattern/flags` into a RegExp, or returns null.
 * @param {string} key
 */
export function parseRegexKey(key) {
    const m = /^\/(.+)\/([gimsuy]*)$/s.exec(String(key).trim());
    if (!m) return null;
    try {
        return new RegExp(m[1], m[2].includes('u') ? m[2] : m[2] + 'u');
    } catch {
        try { return new RegExp(m[1], m[2]); } catch { return null; }
    }
}

/** Returns the first matching key (plain or regex) in `text`, or null. */
export function findKeyMatch(keys, text) {
    const hay = String(text ?? '');
    const lower = hay.toLowerCase();
    for (const key of keys || []) {
        if (!key) continue;
        const re = parseRegexKey(key);
        if (re) {
            const m = re.exec(hay);
            if (m) return { key, match: m[0] };
            continue;
        }
        const k = String(key).toLowerCase().trim();
        if (!k) continue;
        // Whole-word-ish match for plain keys (Unicode letters as word chars).
        const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re2 = new RegExp(`(^|[^\\p{L}\\p{N}])${esc}`, 'u');
        if (re2.test(lower)) return { key, match: key };
    }
    return null;
}

/**
 * Tolerant JSON extraction from LLM output: strips reasoning/code fences, finds the outermost
 * object/array, repairs common mistakes (trailing commas, smart quotes, comments, unquoted keys).
 * @param {string} raw
 * @returns {any}
 */
export function parseJsonLoose(raw) {
    let text = String(raw ?? '').trim();
    text = text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
    const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(text);
    if (fence) text = fence[1].trim();

    try { return JSON.parse(text); } catch { /* continue */ }

    const start = text.search(/[{[]/);
    if (start === -1) throw new Error('No JSON found in model response');
    const open = text[start];
    const close = open === '{' ? '}' : ']';
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let i = start; i < text.length; i++) {
        const c = text[i];
        if (inStr) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') inStr = true;
        else if (c === '{' || c === '[') depth++;
        else if (c === '}' || c === ']') {
            depth--;
            if (depth === 0) { end = i; break; }
        }
    }
    let body = end === -1 ? text.slice(start) : text.slice(start, end + 1);

    const repair = s => s
        .replace(/[“”„«»]/g, '"')
        .replace(/[‘’]/g, '\'')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/,\s*([}\]])/g, '$1')
        .replace(/([{,]\s*)([A-Za-z_][\w]*)\s*:/g, '$1"$2":');

    try { return JSON.parse(body); } catch { /* continue */ }
    try { return JSON.parse(repair(body)); } catch { /* continue */ }

    if (end === -1) {
        // Truncated output: close open strings/brackets.
        let fixed = repair(body);
        const stack = [];
        let s = false, e = false;
        for (const c of fixed) {
            if (s) { if (e) e = false; else if (c === '\\') e = true; else if (c === '"') s = false; continue; }
            if (c === '"') s = true;
            else if (c === '{') stack.push('}');
            else if (c === '[') stack.push(']');
            else if (c === '}' || c === ']') stack.pop();
        }
        if (s) fixed += '"';
        fixed = fixed.replace(/,\s*$/, '');
        while (stack.length) fixed += stack.pop();
        fixed = fixed.replace(/,\s*([}\]])/g, '$1');
        try { return JSON.parse(fixed); } catch { /* fall through */ }
    }
    throw new Error(`Invalid JSON (${close === '}' ? 'object' : 'array'}) in model response`);
}

export function truncate(text, max) {
    const s = String(text ?? '');
    return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}

export function wordCount(text) {
    return words(text).length;
}

/** Rough token estimate when the tokenizer is unavailable. */
export function roughTokens(text) {
    const s = String(text ?? '');
    return Math.ceil(s.length / 3.5);
}

export async function countTokens(text) {
    try {
        const c = ctx();
        if (typeof c.getTokenCountAsync === 'function') return await c.getTokenCountAsync(String(text ?? ''));
    } catch { /* ignore */ }
    return roughTokens(text);
}

export function download(filename, content, type = 'application/json') {
    const blob = new Blob([content], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
    }, 1000);
}

export function pickFile(accept = '.json') {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept;
        input.addEventListener('change', async () => {
            const file = input.files?.[0];
            resolve(file ? await file.text() : null);
        });
        input.click();
    });
}

export function sanitizeFilename(name) {
    return String(name).replace(/[\\/:*?"<>|\u0000-\u001F]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Reminara';
}
