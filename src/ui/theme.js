// Reminara — theming (ST Native, Moonlit Archive, Herbarium, Synapse) with accent colours.

import { THEMES } from '../constants.js';
import { settings } from '../settings.js';

const loadedFonts = new Set();

function loadFonts(theme) {
    const spec = THEMES[theme]?.fonts;
    if (!spec || loadedFonts.has(theme)) return;
    loadedFonts.add(theme);
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `https://fonts.googleapis.com/css2?${spec}&display=swap`;
    link.dataset.reminaraFont = theme;
    document.head.appendChild(link);
}

function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(hex || '').trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

/** Readable text colour on top of the accent. */
function contrastOn(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return '#111';
    const [r, g, b] = rgb.map(v => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    return lum > 0.35 ? '#111318' : '#FBFBF7';
}

export function currentTheme() {
    const s = settings();
    const id = THEMES[s.theme] ? s.theme : 'native';
    const accent = s.accent || THEMES[id].accents[0];
    return { id, accent };
}

/** Applies theme classes and CSS variables to an element (panel root, manager, indicator). */
export function applyTheme(el) {
    if (!el) return;
    const { id, accent } = currentTheme();
    for (const key of Object.keys(THEMES)) el.classList.remove(`rm-theme-${key}`);
    el.classList.add(`rm-theme-${id}`);
    const rgb = hexToRgb(accent) || [225, 138, 36];
    el.style.setProperty('--rm-accent', accent);
    el.style.setProperty('--rm-accent-rgb', rgb.join(', '));
    el.style.setProperty('--rm-on-accent', contrastOn(accent));
    loadFonts(id);
}
