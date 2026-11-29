// Reminara — language awareness: RP language detection and prompt instructions.

import { LANGUAGES } from './constants.js';
import { ctx } from './utils.js';

const SCRIPT_TESTS = [
    ['ja', /[぀-ヿ]/g],
    ['ko', /[가-힯]/g],
    ['zh', /[一-鿿]/g],
    ['ar', /[؀-ۿ]/g],
    ['he', /[֐-׿]/g],
    ['cyr', /[Ѐ-ӿ]/g],
    ['lat', /[A-Za-zÀ-ɏ]/g],
];

const CYR_HINTS = {
    uk: /[іїєґ]|\b(що|який|вона|він|це|але|дуже|тому)\b/gi,
    be: /[ўі]|\b(што|яна|ён|гэта|але)\b/gi,
    kk: /[әғқңөұүһі]/gi,
    ru: /[ыэъё]|\b(что|который|она|он|это|но|очень|потому)\b/gi,
};

const LAT_HINTS = {
    en: /\b(the|and|you|that|with|her|his|was|is)\b/gi,
    de: /\b(und|der|die|das|nicht|ich|sie|ist|mit)\b|[äöüß]/gi,
    fr: /\b(le|la|les|et|est|une|que|pas|vous|je)\b|[éèêàç]/gi,
    es: /\b(el|los|las|que|y|una|por|pero|está)\b|[ñ¿¡]/gi,
    it: /\b(il|che|non|una|sono|della|perché|gli)\b/gi,
    pt: /\b(não|uma|que|com|você|está|os|as)\b|[ãõ]/gi,
    pl: /\b(nie|się|jest|że|tak|jak|ale)\b|[ąęłńśźż]/gi,
    cs: /\b(není|jsem|jako|ale|tak|že)\b|[ěřůčš]/gi,
    tr: /\b(ve|bir|bu|için|değil|ama)\b|[ğışç]/gi,
};

function countMatches(text, re) {
    return (text.match(re) || []).length;
}

/**
 * Detects the dominant language of a text. Returns an ISO-ish code from LANGUAGES, or ''.
 * Also reports whether a secondary language has a notable share (mixed RP).
 */
export function detectLanguage(text) {
    const sample = String(text || '').slice(-20000);
    if (sample.trim().length < 20) return { lang: '', mixed: false, secondary: '' };
    const scores = {};
    for (const [name, re] of SCRIPT_TESTS) scores[name] = countMatches(sample, re);
    // Han characters also appear in Japanese.
    if (scores.ja > 0) scores.zh = Math.max(0, scores.zh - scores.ja * 2);
    const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
    const [top, topCount] = ranked[0];
    const [second, secondCount] = ranked[1];
    if (!topCount) return { lang: '', mixed: false, secondary: '' };

    const refine = script => {
        if (script === 'cyr') return bestHint(sample, CYR_HINTS, 'ru');
        if (script === 'lat') return bestHint(sample, LAT_HINTS, 'en');
        return script;
    };
    const lang = refine(top);
    const mixed = secondCount > topCount * 0.2;
    return { lang, mixed, secondary: mixed ? refine(second) : '' };
}

function bestHint(text, hints, fallback) {
    let best = fallback, bestScore = 0;
    for (const [lang, re] of Object.entries(hints)) {
        const score = countMatches(text, re);
        if (score > bestScore) { best = lang; bestScore = score; }
    }
    return best;
}

/** Detects the RP language from the latest chat messages. */
export function detectChatLanguage() {
    const chat = ctx().chat || [];
    // Recent messages matter most: a long greeting in another language should not decide the RP language.
    const recent = chat.filter(m => !m.is_system && m.mes).slice(-16);
    const text = recent.length > 3 ? recent.slice(1).map(m => m.mes).join('\n') : recent.map(m => m.mes).join('\n');
    return detectLanguage(text);
}

export function languageName(code) {
    return LANGUAGES[code] || code || 'English';
}

/**
 * Resolves a language setting ("auto" or a code) into a concrete language name for prompts.
 * @param {string} setting
 * @param {string} chatLang detected chat language
 */
export function resolveLanguage(setting, chatLang) {
    if (setting && setting !== 'auto') return languageName(setting);
    return chatLang ? languageName(chatLang) : 'the same language as the roleplay';
}

/** Languages with rich inflection where stem-regex keywords help activation. */
export const INFLECTED = new Set(['ru', 'uk', 'be', 'pl', 'cs', 'de', 'tr', 'kk']);

/** Heuristic scene-break detection in a single message. */
const SCENE_BREAK = [
    /^\s*(\*\s*){3,}\s*$/m, /^\s*-{3,}\s*$/m, /^\s*#{1,3}\s+\S/m, /^\s*~{3,}\s*$/m,
    /\b(later that|the next (morning|day|evening)|hours later|days later|meanwhile|time skip|some time later|chapter \d+)\b/i,
    /(позже|на следующ(ий|ее|ую) (день|утро|вечер)|спустя (несколько )?(час|дн|недел|месяц)|тем временем|прошло (несколько )?(час|дн|недел)|глава \d+)/i,
];

const SIGNIFICANT = [
    /\b(promise[sd]?|swear|vow|secret|confess(ed|ion)?|i love you|betray(ed|al)?|died|dead|kill(ed)?|married|pregnant|kiss(ed)?|revealed?|never tell)\b/i,
    /(обеща(ю|л|ла|ние)|клян(усь|ется)|секрет|тайн(а|у|ой)|призна(лся|лась|ние)|люблю тебя|предал(а)?|предательств|умер(ла)?|погиб|убил(а)?|поцелу|беремен|свадьб|никому не говори)/i,
];

export function looksLikeSceneBreak(text) {
    return SCENE_BREAK.some(re => re.test(String(text || '')));
}

export function looksSignificant(text) {
    return SIGNIFICANT.some(re => re.test(String(text || '')));
}
