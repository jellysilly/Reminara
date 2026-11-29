// Reminara — settings drawer inside SillyTavern's Extensions panel.

import { CHAT_OVERRIDABLE, LANGUAGES, MODES, THEMES, VERSION, BUILTIN_CATEGORIES, DEFAULT_SETTINGS } from '../constants.js';
import { settings, saveSettings, cfg, resetSettings, allCategories } from '../settings.js';
import { getChatState, saveState, memoryStats, emitChange, hasChat } from '../state.js';
import { t, UI_LANGUAGES, translateDom, timeAgo } from '../i18n.js';
import { listProfiles, describeConnection } from '../llm.js';
import { DEFAULT_PROMPTS, PROMPT_IDS } from '../prompts.js';
import { getStatus } from '../analyzer.js';
import { buildSummaryText } from '../injector.js';
import { escapeHtml, formatNumber, roughTokens, download, pickFile, ctx, uid } from '../utils.js';
import { applyTheme, currentTheme } from './theme.js';

let $root = null;
let scope = 'global';
let actions = {};

const langOptions = () => [['auto', t('lang.auto')], ...Object.entries(LANGUAGES)];

/** Declarative description of all settings fields, grouped by collapsible section. */
function sections() {
    const posOpts = [[0, t('pos.inPrompt')], [1, t('pos.inChat')], [2, t('pos.beforePrompt')]];
    const roleOpts = [[0, 'System'], [1, 'User'], [2, 'Assistant']];
    return [
        {
            id: 'automation', icon: 'fa-wand-magic-sparkles', fields: [
                { key: 'autoEvery', type: 'number', min: 0, max: 500, suffix: t('unit.msgs') },
                { key: 'autoTokens', type: 'number', min: 0, max: 100000, step: 100, suffix: t('unit.tokens') },
                { key: 'detectSceneEnd', type: 'checkbox' },
                { key: 'detectEvents', type: 'checkbox' },
                { key: 'confirmChanges', type: 'checkbox' },
                { key: 'batchMessages', type: 'number', min: 2, max: 200 },
                { key: 'batchTokens', type: 'number', min: 1000, max: 64000, step: 500 },
                { key: 'onDesync', type: 'select', options: [['ask', t('opt.ask')], ['auto', t('opt.autoRollback')], ['ignore', t('opt.ignore')]] },
                { key: 'autoEnableNewChats', type: 'checkbox' },
            ],
        },
        {
            id: 'memory', icon: 'fa-layer-group', fields: [
                { key: 'summaryLength', type: 'number', min: 50, max: 3000, step: 25, suffix: t('unit.words') },
                { key: 'sceneLength', type: 'number', min: 30, max: 1000, step: 10, suffix: t('unit.words') },
                { key: 'summaryDetail', type: 'select', options: [['brief', t('opt.brief')], ['normal', t('opt.normal')], ['detailed', t('opt.detailed')]] },
                { key: 'shortTermBudget', type: 'number', min: 50, max: 8000, step: 50, suffix: t('unit.tokens') },
                { key: 'storyBudget', type: 'number', min: 100, max: 16000, step: 50, suffix: t('unit.tokens') },
                { key: 'longTermBudget', type: 'number', min: 100, max: 16000, step: 50, suffix: t('unit.tokens') },
                { key: 'totalBudget', type: 'number', min: 200, max: 32000, step: 100, suffix: t('unit.tokens') },
                { key: 'summaryPosition', type: 'select', options: posOpts },
                { key: 'summaryDepth', type: 'number', min: 0, max: 100 },
                { key: 'summaryRole', type: 'select', options: roleOpts },
                { key: 'summaryTemplate', type: 'textarea', rows: 3 },
                { key: 'importanceThreshold', type: 'select', options: [[1, '1'], [2, '2'], [3, '3'], [4, '4']] },
                { key: 'maxEntryWords', type: 'number', min: 20, max: 400, step: 10, suffix: t('unit.words') },
                { key: 'keepSummaryHistory', type: 'number', min: 1, max: 100 },
            ],
        },
        {
            id: 'lorebook', icon: 'fa-book-atlas', fields: [
                { key: 'injectionEngine', type: 'select', options: [['lorebook', t('opt.engineLorebook')], ['smart', t('opt.engineSmart')]] },
                { key: 'lorebookPosition', type: 'select', options: [[0, t('wi.before')], [1, t('wi.after')], [2, t('wi.anTop')], [3, t('wi.anBottom')], [4, t('wi.atDepth')]] },
                { key: 'lorebookDepth', type: 'number', min: 0, max: 100 },
                { key: 'lorebookNamePattern', type: 'text' },
                { key: 'useRegexKeys', type: 'checkbox' },
                { key: 'annotateAwareness', type: 'checkbox' },
                { key: 'awarenessFilter', type: 'checkbox' },
                { key: 'archiveAfterMessages', type: 'number', min: 0, max: 5000, step: 10, suffix: t('unit.msgs') },
                { key: 'smartScanDepth', type: 'number', min: 1, max: 50 },
                { key: 'smartSemantic', type: 'checkbox' },
                { key: 'smartMaxEntries', type: 'number', min: 1, max: 100 },
                { key: 'smartPosition', type: 'select', options: posOpts },
                { key: 'smartDepth', type: 'number', min: 0, max: 100 },
                { key: 'dedupeWithSummary', type: 'checkbox' },
            ],
        },
        { id: 'categories', icon: 'fa-tags', custom: renderCategories },
        {
            id: 'language', icon: 'fa-language', fields: [
                { key: 'uiLanguage', type: 'select', options: [['auto', t('lang.auto')], ...Object.entries(UI_LANGUAGES)], reload: true },
                { key: 'summaryLanguage', type: 'select', options: langOptions() },
                { key: 'lorebookLanguage', type: 'select', options: langOptions() },
            ], custom: renderLanguageExtras,
        },
        {
            id: 'generation', icon: 'fa-plug', fields: [
                { key: 'connection', type: 'select', options: [['current', t('opt.currentApi')], ['profile', t('opt.profile')]] },
                { key: 'profileId', type: 'select', options: () => [['', '—'], ...listProfiles().map(p => [p.id, `${p.name}${p.model ? ' · ' + p.model : ''}`])] },
                { key: 'temperature', type: 'number', min: 0, max: 2, step: 0.05 },
                { key: 'maxTokens', type: 'number', min: 200, max: 32000, step: 100 },
                { key: 'retries', type: 'number', min: 0, max: 5 },
                { key: 'memoryContextBudget', type: 'number', min: 300, max: 32000, step: 100, suffix: t('unit.tokens') },
            ], custom: renderPrompts,
        },
        {
            id: 'interface', icon: 'fa-palette', fields: [
                { key: 'theme', type: 'select', options: Object.keys(THEMES).map(k => [k, t(`theme.${k}`)]) },
                { key: 'showIndicator', type: 'checkbox' },
                { key: 'notifications', type: 'select', options: [['all', t('opt.notifyAll')], ['important', t('opt.notifyImportant')], ['off', t('opt.notifyOff')]] },
                { key: 'snapshotsKept', type: 'number', min: 1, max: 50 },
                { key: 'enabledGlobally', type: 'checkbox' },
            ], custom: renderAccent,
        },
        { id: 'data', icon: 'fa-shield-halved', custom: renderData },
    ];
}

// ───────────────────────────── Field rendering ─────────────────────────────

function valueFor(key) {
    if (scope === 'chat' && CHAT_OVERRIDABLE.includes(key)) {
        const o = getChatState(false)?.overrides || {};
        return o[key] ?? settings()[key];
    }
    return settings()[key];
}

function isOverridden(key) {
    const o = getChatState(false)?.overrides || {};
    return CHAT_OVERRIDABLE.includes(key) && o[key] !== undefined && o[key] !== null && o[key] !== '';
}

function renderField(f) {
    const id = `rm-f-${f.key}`;
    const v = valueFor(f.key);
    const hint = t(`hint.${f.key}`);
    const hasHint = hint !== `hint.${f.key}`;
    // The "?" is a real button outside the <label>: tapping it must show the hint, not toggle the setting.
    const hintBtn = hasHint ? `<button type="button" class="rm-hint" data-hint="${f.key}" aria-expanded="false" aria-controls="rm-h-${f.key}" title="${escapeHtml(hint)}" aria-label="${escapeHtml(t('panel.showHint'))}"><i class="fa-solid fa-circle-question"></i></button>` : '';
    const hintText = hasHint ? `<div class="rm-hint-text" id="rm-h-${f.key}" hidden>${escapeHtml(hint)}</div>` : '';
    const chatOnly = scope === 'chat' && !CHAT_OVERRIDABLE.includes(f.key);
    const dis = chatOnly ? 'disabled' : '';
    const ov = scope === 'chat' && isOverridden(f.key) ? '<span class="rm-dot" title="' + escapeHtml(t('panel.overridden')) + '"></span>' : '';
    const labelText = `<span class="rm-field-label">${escapeHtml(t(`set.${f.key}`))}${ov}</span>`;
    if (f.type === 'checkbox') {
        return `<div class="rm-field rm-field--check"><label class="checkbox_label" for="${id}"><input id="${id}" type="checkbox" data-key="${f.key}" ${v ? 'checked' : ''} ${dis}>${labelText}</label>${hintBtn}</div>${hintText}`;
    }
    let control;
    if (f.type === 'select') {
        const opts = typeof f.options === 'function' ? f.options() : f.options;
        control = `<select id="${id}" class="text_pole" data-key="${f.key}" ${dis}>${opts.map(([val, text]) => `<option value="${escapeHtml(val)}" ${String(val) === String(v) ? 'selected' : ''}>${escapeHtml(text)}</option>`).join('')}</select>`;
    } else if (f.type === 'textarea') {
        control = `<textarea id="${id}" class="text_pole" rows="${f.rows || 3}" data-key="${f.key}" ${dis}>${escapeHtml(v ?? '')}</textarea>`;
    } else {
        const attrs = f.type === 'number' ? `inputmode="decimal" min="${f.min ?? ''}" max="${f.max ?? ''}" step="${f.step ?? 1}"` : '';
        control = `<input id="${id}" class="text_pole" type="${f.type === 'number' ? 'number' : 'text'}" ${attrs} data-key="${f.key}" value="${escapeHtml(v ?? '')}" ${dis}>`;
    }
    const wide = f.type === 'textarea' || f.type === 'text' ? ' rm-field--wide' : '';
    return `<div class="rm-field${wide}"><div class="rm-field-head"><label for="${id}">${labelText}</label>${hintBtn}</div><div class="rm-control">${control}${f.suffix ? `<span class="rm-suffix">${escapeHtml(f.suffix)}</span>` : ''}</div></div>${hintText}`;
}

function renderSection(sec) {
    const fields = (sec.fields || []).map(renderField).join('');
    const extra = sec.custom ? sec.custom() : '';
    return `<details class="rm-section" data-section="${sec.id}">
        <summary><i class="fa-solid ${sec.icon}"></i><span>${escapeHtml(t(`sec.${sec.id}`))}</span><i class="fa-solid fa-chevron-down rm-chevron"></i></summary>
        <div class="rm-section-body">${fields ? `<div class="rm-fields">${fields}</div>` : ''}${extra}</div>
    </details>`;
}

function renderCategories() {
    const s = settings();
    const builtins = BUILTIN_CATEGORIES.map(c => `<label class="rm-chip-check checkbox_label" title="${escapeHtml(t(`catdesc.${c.id}`))}"><input type="checkbox" data-cat="${c.id}" ${s.categories[c.id] !== false ? 'checked' : ''}><i class="fa-solid ${c.icon}"></i>${escapeHtml(t(`cat.${c.id}`))}</label>`).join('');
    const custom = (s.customCategories || []).map(c => `<div class="rm-custom-cat" data-id="${escapeHtml(c.id)}">
        <label class="checkbox_label"><input type="checkbox" data-custom-cat="${escapeHtml(c.id)}" ${c.enabled !== false ? 'checked' : ''}><i class="fa-solid fa-tag"></i><b>${escapeHtml(c.label)}</b></label>
        <span class="rm-muted">${escapeHtml(c.description || '')}</span>
        <button class="menu_button rm-icon-btn" data-act="cat-remove" data-id="${escapeHtml(c.id)}" title="${escapeHtml(t('btn.delete'))}"><i class="fa-solid fa-trash"></i></button></div>`).join('');
    return `<div class="rm-chip-grid">${builtins}</div>
        <div class="rm-subhead">${escapeHtml(t('cat.custom'))}</div>
        <div class="rm-custom-list">${custom || `<div class="rm-muted">${escapeHtml(t('cat.noCustom'))}</div>`}</div>
        <div class="rm-row rm-row--wrap">
            <input class="text_pole" id="rm-newcat-label" placeholder="${escapeHtml(t('cat.newLabel'))}">
            <input class="text_pole" id="rm-newcat-desc" placeholder="${escapeHtml(t('cat.newDesc'))}">
            <button class="menu_button" data-act="cat-add"><i class="fa-solid fa-plus"></i> ${escapeHtml(t('btn.add'))}</button>
        </div>`;
}

function renderLanguageExtras() {
    const state = getChatState(false);
    const detected = state?.language ? (LANGUAGES[state.language] || state.language) : t('lang.notDetected');
    return `<div class="rm-row rm-row--wrap rm-mt">
        <span class="rm-muted">${escapeHtml(t('lang.detected'))}: <b>${escapeHtml(detected)}</b></span>
        <span class="rm-flex"></span>
        <select class="text_pole rm-auto" id="rm-translate-target">${Object.entries(LANGUAGES).map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`).join('')}</select>
        <button class="menu_button" data-act="translate"><i class="fa-solid fa-language"></i> ${escapeHtml(t('btn.translate'))}</button>
    </div>`;
}

function renderPrompts() {
    const custom = settings().prompts || {};
    return `<div class="rm-subhead">${escapeHtml(t('prompts.title'))}</div>
        <div class="rm-row rm-row--wrap">
            <select class="text_pole rm-auto" id="rm-prompt-id">${PROMPT_IDS.map(id => `<option value="${id}">${escapeHtml(t(`prompt.${id}`))}${custom[id] ? ' •' : ''}</option>`).join('')}</select>
            <span class="rm-flex"></span>
            <button class="menu_button" data-act="prompt-reset"><i class="fa-solid fa-rotate-left"></i> ${escapeHtml(t('btn.resetPrompt'))}</button>
        </div>
        <textarea class="text_pole rm-prompt-text" id="rm-prompt-text" rows="8" spellcheck="false"></textarea>
        <div class="rm-muted rm-small">${escapeHtml(t('prompts.hint'))}</div>
        <div class="rm-row rm-row--wrap rm-mt">
            <button class="menu_button" data-act="preset-export"><i class="fa-solid fa-file-export"></i> ${escapeHtml(t('btn.exportPreset'))}</button>
            <button class="menu_button" data-act="preset-import"><i class="fa-solid fa-file-import"></i> ${escapeHtml(t('btn.importPreset'))}</button>
        </div>`;
}

function renderAccent() {
    const s = settings();
    const theme = THEMES[s.theme] || THEMES.native;
    const current = s.accent || theme.accents[0];
    return `<div class="rm-subhead">${escapeHtml(t('set.accent'))}</div>
        <div class="rm-swatches" role="radiogroup" aria-label="${escapeHtml(t('set.accent'))}">
        ${theme.accents.map(a => `<button class="rm-swatch${a.toLowerCase() === current.toLowerCase() ? ' is-active' : ''}" role="radio" aria-checked="${a.toLowerCase() === current.toLowerCase()}" data-accent="${a}" style="--sw:${a}" title="${a}"></button>`).join('')}
        <label class="rm-swatch rm-swatch--custom" title="${escapeHtml(t('set.customAccent'))}"><input type="color" id="rm-accent-custom" value="${escapeHtml(current)}"><i class="fa-solid fa-eye-dropper"></i></label>
        </div>`;
}

function renderData() {
    const s = settings();
    const st = s.stats || {};
    const log = (s.log || []).slice(0, 8).map(e => `<li><span class="rm-muted">${new Date(e.ts).toLocaleString()}</span> <b>${escapeHtml(e.scope)}</b>: ${escapeHtml(e.message)}</li>`).join('');
    return `<div class="rm-btn-grid">
            <button class="menu_button" data-act="export-json"><i class="fa-solid fa-file-arrow-down"></i> ${escapeHtml(t('btn.exportJson'))}</button>
            <button class="menu_button" data-act="import-json"><i class="fa-solid fa-file-arrow-up"></i> ${escapeHtml(t('btn.importJson'))}</button>
            <button class="menu_button" data-act="export-lorebook"><i class="fa-solid fa-book"></i> ${escapeHtml(t('btn.exportLorebook'))}</button>
            <button class="menu_button" data-act="backup"><i class="fa-solid fa-floppy-disk"></i> ${escapeHtml(t('btn.backupNow'))}</button>
            <button class="menu_button" data-act="integrity"><i class="fa-solid fa-stethoscope"></i> ${escapeHtml(t('btn.integrity'))}</button>
            <button class="menu_button" data-act="consolidate"><i class="fa-solid fa-object-group"></i> ${escapeHtml(t('btn.consolidate'))}</button>
            <button class="menu_button" data-act="reanalyze"><i class="fa-solid fa-arrows-rotate"></i> ${escapeHtml(t('btn.reanalyze'))}</button>
            <button class="menu_button rm-danger" data-act="reset-settings"><i class="fa-solid fa-eraser"></i> ${escapeHtml(t('btn.resetSettings'))}</button>
        </div>
        <div class="rm-subhead">${escapeHtml(t('stats.title'))}</div>
        <div class="rm-stats-mini">
            <div><span>${escapeHtml(t('stats.calls'))}</span><b>${formatNumber(st.calls)}</b></div>
            <div><span>${escapeHtml(t('stats.prompt'))}</span><b>${formatNumber(st.promptTokens)}</b></div>
            <div><span>${escapeHtml(t('stats.completion'))}</span><b>${formatNumber(st.completionTokens)}</b></div>
            <div><span>${escapeHtml(t('stats.errors'))}</span><b>${formatNumber(st.errors)}</b></div>
        </div>
        <details class="rm-log"><summary>${escapeHtml(t('stats.log'))} (${(s.log || []).length})</summary><ul>${log || `<li class="rm-muted">${escapeHtml(t('stats.noErrors'))}</li>`}</ul>
        ${(s.log || []).length ? `<button class="menu_button" data-act="clear-log">${escapeHtml(t('btn.clearLog'))}</button>` : ''}</details>`;
}

// ───────────────────────────── Top (status) area ─────────────────────────────

function renderTop() {
    const state = getChatState(false);
    const chatOpen = hasChat();
    const enabled = !!state?.enabled;
    const mode = cfg('mode');
    const stats = memoryStats(state);
    const st = getStatus();
    const sceneTokens = roughTokens(state?.summary?.scene || '');
    const storyTokens = roughTokens(state?.summary?.story || '');
    const shortB = cfg('shortTermBudget'), storyB = cfg('storyBudget');
    const pct = (a, b) => Math.min(100, Math.round((a / Math.max(1, b)) * 100));
    const c = ctx();
    const chatTitle = c.groupId ? (c.groups?.find(g => g.id == c.groupId)?.name || '') : (c.name2 || '');
    const lastMsg = state?.lastProcessed ?? -1;
    const total = (c.chat || []).length;

    const dotClass = st.busy ? 'is-busy' : (!enabled ? 'is-off' : (state?.paused ? 'is-paused' : 'is-on'));
    return `
    <div class="rm-card rm-chat-card">
        <div class="rm-grow">
            <div class="rm-strong">${escapeHtml(t('panel.chatMemory'))}</div>
            <div class="rm-muted rm-small">${chatOpen ? escapeHtml(chatTitle || t('panel.chat')) + ` · ${formatNumber(total)} ${escapeHtml(t('unit.msgsShort'))}` : escapeHtml(t('panel.noChat'))}</div>
        </div>
        <button class="rm-switch" role="switch" aria-checked="${enabled}" data-act="toggle-chat" ${chatOpen ? '' : 'disabled'} aria-label="${escapeHtml(t('panel.chatMemory'))}"><span></span></button>
    </div>
    <div class="rm-block">
        <div class="rm-label">${escapeHtml(t('panel.mode'))}</div>
        <div class="rm-seg" role="group">${MODES.map(m => `<button class="rm-seg-btn${m === mode ? ' is-active' : ''}" aria-pressed="${m === mode}" data-mode="${m}"><b>${escapeHtml(t(`mode.${m}`))}</b><span>${escapeHtml(t(`mode.${m}.sub`))}</span></button>`).join('')}</div>
    </div>
    <div class="rm-card rm-levels">
        <div class="rm-label">${escapeHtml(t('panel.levels'))}</div>
        <div class="rm-level"><div class="rm-level-head"><span><b class="rm-numeral">I</b>${escapeHtml(t('level.short'))}</span><span class="rm-muted">${formatNumber(sceneTokens)} / ${formatNumber(shortB)} ${escapeHtml(t('unit.tok'))}</span></div><div class="rm-bar"><i style="width:${pct(sceneTokens, shortB)}%"></i></div></div>
        <div class="rm-level"><div class="rm-level-head"><span><b class="rm-numeral">II</b>${escapeHtml(t('level.story'))}</span><span class="rm-muted">${formatNumber(storyTokens)} / ${formatNumber(storyB)} ${escapeHtml(t('unit.tok'))}</span></div><div class="rm-bar"><i style="width:${pct(storyTokens, storyB)}%"></i></div></div>
        <div class="rm-level"><div class="rm-level-head"><span><b class="rm-numeral">III</b>${escapeHtml(t('level.long'))}</span><span class="rm-muted">${escapeHtml(t('panel.entries', { n: stats.total }))}</span></div><div class="rm-bar rm-bar--alt"><i style="width:${Math.min(100, stats.total * 2)}%"></i></div></div>
    </div>
    <div class="rm-status-lines rm-small">
        <div><span class="rm-muted">${escapeHtml(t('panel.lorebook'))}:</span> <span>${escapeHtml(state?.lorebook?.name || '—')}</span></div>
        <div class="rm-row"><span class="rm-status-dot ${dotClass}"></span><span class="rm-muted">${st.busy
        ? escapeHtml(`${st.label} ${st.total ? `${st.done}/${st.total}` : ''}`)
        : (enabled ? escapeHtml(lastMsg >= 0 ? t('panel.updatedAt', { n: lastMsg, ago: timeAgo(state.lastRun) }) : t('panel.notYet')) + (state.paused ? ' · ' + escapeHtml(t('panel.paused')) : '') : escapeHtml(t('panel.disabled')))}</span></div>
        <div><span class="rm-muted">${escapeHtml(t('panel.model'))}:</span> <span>${escapeHtml(describeConnection())}</span></div>
        ${enabled && lastMsg < total - 1 ? `<div class="rm-muted">${escapeHtml(t('panel.pending', { n: total - 1 - lastMsg }))}</div>` : ''}
    </div>
    <div class="rm-actions">
        ${st.busy
        ? `<button class="menu_button rm-btn" data-act="stop"><i class="fa-solid fa-stop"></i> ${escapeHtml(t('btn.stop'))}</button>`
        : `<button class="menu_button rm-btn" data-act="analyze" ${enabled ? '' : 'disabled'}><i class="fa-solid fa-rotate"></i> ${escapeHtml(t('btn.analyze'))}</button>`}
        <button class="menu_button rm-btn rm-btn--accent" data-act="manager" ${chatOpen ? '' : 'disabled'}><i class="fa-solid fa-brain"></i> ${escapeHtml(t('btn.manager'))}</button>
    </div>
    <div class="rm-actions rm-actions--secondary">
        <button class="menu_button rm-btn" data-act="pause" ${enabled ? '' : 'disabled'}><i class="fa-solid ${state?.paused ? 'fa-play' : 'fa-pause'}"></i> ${escapeHtml(state?.paused ? t('btn.resume') : t('btn.pause'))}</button>
        <button class="menu_button rm-btn" data-act="undo" ${enabled ? '' : 'disabled'}><i class="fa-solid fa-rotate-left"></i> ${escapeHtml(t('btn.undo'))}</button>
    </div>`;
}

// ───────────────────────────── Mount & bind ─────────────────────────────

function html() {
    const chatOpen = hasChat();
    return `
    <div class="inline-drawer rm-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b class="rm-drawer-title"><svg class="rm-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.5"/></svg>Reminara <span class="rm-version">v${VERSION}</span><span class="rm-status-dot rm-header-dot"></span></b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
            <div class="rm-root rm-panel">
                <div class="rm-tagline">${escapeHtml(t('tagline'))}</div>
                <div class="rm-top"></div>
                <div class="rm-scope">
                    <span class="rm-label">${escapeHtml(t('panel.settingsScope'))}</span>
                    <div class="rm-seg rm-seg--small" role="group">
                        <button class="rm-seg-btn${scope === 'global' ? ' is-active' : ''}" data-scope="global">${escapeHtml(t('scope.global'))}</button>
                        <button class="rm-seg-btn${scope === 'chat' ? ' is-active' : ''}" data-scope="chat" ${chatOpen ? '' : 'disabled'}>${escapeHtml(t('scope.chat'))}</button>
                    </div>
                    ${scope === 'chat' ? `<button class="menu_button rm-icon-btn" data-act="clear-overrides" title="${escapeHtml(t('panel.clearOverrides'))}"><i class="fa-solid fa-broom"></i></button>` : ''}
                </div>
                <div class="rm-sections">${sections().map(renderSection).join('')}</div>
            </div>
        </div>
    </div>`;
}

export function mountPanel(handlers) {
    actions = handlers;
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    $root = $('<div id="reminara_settings" class="reminara-settings"></div>').appendTo(host);
    renderPanel();
    bind();
}

const openSections = new Set();

export function renderPanel() {
    if (!$root) return;
    const wasOpen = $root.find('.inline-drawer-content').is(':visible');
    $root.find('details.rm-section[open]').each((_, el) => openSections.add(el.dataset.section));
    $root.find('details.rm-section:not([open])').each((_, el) => openSections.delete(el.dataset.section));
    $root.html(html());
    if (wasOpen) {
        $root.find('.inline-drawer-content').show();
        $root.find('.inline-drawer-icon').removeClass('down fa-circle-chevron-down').addClass('up fa-circle-chevron-up');
    }
    for (const id of openSections) $root.find(`details.rm-section[data-section="${id}"]`).attr('open', '');
    renderTopOnly();
    applyTheme($root.find('.rm-root')[0]);
    const { accent } = currentTheme();
    $root[0].style.setProperty('--rm-accent', accent);
    loadPromptEditor();
    translateDom($root[0]);
}

export function renderTopOnly() {
    if (!$root) return;
    $root.find('.rm-top').html(renderTop());
    const st = getStatus();
    const state = getChatState(false);
    $root.find('.rm-header-dot').attr('class', `rm-status-dot rm-header-dot ${st.busy ? 'is-busy' : (state?.enabled ? (state.paused ? 'is-paused' : 'is-on') : 'is-off')}`);
}

function loadPromptEditor() {
    const id = $root.find('#rm-prompt-id').val();
    if (!id) return;
    const custom = settings().prompts?.[id];
    $root.find('#rm-prompt-text').val(custom || DEFAULT_PROMPTS[id]);
}

function coerce(el) {
    const key = el.dataset.key;
    if (el.type === 'checkbox') return el.checked;
    const def = DEFAULT_SETTINGS[key];
    if (typeof def === 'number') {
        const n = Number(el.value);
        return Number.isFinite(n) ? n : def;
    }
    return el.value;
}

function writeSetting(key, value) {
    if (scope === 'chat' && CHAT_OVERRIDABLE.includes(key)) {
        const state = getChatState();
        state.overrides[key] = value;
        saveState();
    } else {
        settings()[key] = value;
        saveSettings();
    }
    emitChange('settings');
}

function bind() {
    $root.on('change', '[data-key]', function () {
        const key = this.dataset.key;
        writeSetting(key, coerce(this));
        if (key === 'theme') {
            settings().accent = '';
            saveSettings();
            renderPanel();
            actions.onThemeChange?.();
        } else if (key === 'uiLanguage') {
            actions.onLanguageChange?.();
        } else if (['mode', 'injectionEngine', 'lorebookPosition', 'lorebookDepth', 'awarenessFilter', 'annotateAwareness'].includes(key)) {
            actions.onInjectionChange?.(key);
            renderTopOnly();
        } else {
            renderTopOnly();
        }
    });

    $root.on('click', '.rm-hint', function (e) {
        e.preventDefault();
        e.stopPropagation();
        const box = $root.find(`#rm-h-${this.dataset.hint}`);
        const open = box.prop('hidden');
        box.prop('hidden', !open);
        this.setAttribute('aria-expanded', String(open));
        this.classList.toggle('is-open', open);
    });

    $root.on('click', '[data-mode]', function () {
        writeSetting('mode', this.dataset.mode);
        actions.onInjectionChange?.('mode');
        renderPanel();
    });

    $root.on('click', '[data-scope]', function () {
        scope = this.dataset.scope;
        renderPanel();
    });

    $root.on('change', '[data-cat]', function () {
        settings().categories[this.dataset.cat] = this.checked;
        saveSettings();
    });
    $root.on('change', '[data-custom-cat]', function () {
        const c = settings().customCategories.find(x => x.id === this.dataset.customCat);
        if (c) { c.enabled = this.checked; saveSettings(); }
    });

    $root.on('change', '#rm-prompt-id', loadPromptEditor);
    $root.on('change', '#rm-prompt-text', function () {
        const id = $root.find('#rm-prompt-id').val();
        const value = String(this.value || '');
        settings().prompts ||= {};
        if (!value.trim() || value === DEFAULT_PROMPTS[id]) delete settings().prompts[id];
        else settings().prompts[id] = value;
        saveSettings();
    });

    $root.on('click', '[data-accent]', function () {
        settings().accent = this.dataset.accent;
        saveSettings();
        renderPanel();
        actions.onThemeChange?.();
    });
    $root.on('change', '#rm-accent-custom', function () {
        settings().accent = this.value;
        saveSettings();
        renderPanel();
        actions.onThemeChange?.();
    });

    $root.on('click', '[data-act]', async function (e) {
        e.preventDefault();
        const act = this.dataset.act;
        const handler = localActions[act] || actions[act];
        if (!handler) return;
        try {
            await handler.call(this, this);
        } catch (err) {
            console.error('[Reminara]', err);
            toastr.error(escapeHtml(err.message || err), 'Reminara');
        }
        if (!['stop'].includes(act)) renderTopOnly();
    });
}

const localActions = {
    'cat-add': () => {
        const label = String($root.find('#rm-newcat-label').val() || '').trim();
        const description = String($root.find('#rm-newcat-desc').val() || '').trim();
        if (!label) return;
        const id = `custom_${label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 24)}_${uid('').slice(-3)}`;
        settings().customCategories.push({ id, label, description, enabled: true });
        saveSettings();
        renderPanel();
    },
    'cat-remove': el => {
        settings().customCategories = settings().customCategories.filter(c => c.id !== el.dataset.id);
        saveSettings();
        renderPanel();
    },
    'prompt-reset': () => {
        const id = $root.find('#rm-prompt-id').val();
        delete settings().prompts[id];
        saveSettings();
        loadPromptEditor();
    },
    'preset-export': () => {
        const s = settings();
        const preset = { format: 'reminara-preset', version: 1, connection: s.connection, temperature: s.temperature, maxTokens: s.maxTokens, retries: s.retries, memoryContextBudget: s.memoryContextBudget, prompts: s.prompts };
        download('reminara-preset.json', JSON.stringify(preset, null, 2));
    },
    'preset-import': async () => {
        const text = await pickFile('.json');
        if (!text) return;
        const p = JSON.parse(text);
        if (p.format !== 'reminara-preset') throw new Error(t('toast.badPreset'));
        const s = settings();
        for (const k of ['connection', 'temperature', 'maxTokens', 'retries', 'memoryContextBudget']) if (p[k] !== undefined) s[k] = p[k];
        if (p.prompts && typeof p.prompts === 'object') s.prompts = { ...p.prompts };
        saveSettings();
        renderPanel();
        toastr.success(t('toast.presetImported'), 'Reminara');
    },
    'clear-log': () => {
        settings().log = [];
        saveSettings();
        renderPanel();
    },
    'clear-overrides': () => {
        const state = getChatState(false);
        if (state) { state.overrides = {}; saveState(); }
        renderPanel();
        actions.onInjectionChange?.('mode');
    },
    'reset-settings': async () => {
        const c = ctx();
        const ok = await c.callGenericPopup(t('confirm.resetSettings'), c.POPUP_TYPE.CONFIRM);
        if (!ok) return;
        resetSettings();
        renderPanel();
        actions.onThemeChange?.();
        toastr.success(t('toast.settingsReset'), 'Reminara');
    },
    translate: async () => {
        const target = $root.find('#rm-translate-target').val();
        await actions.translate?.(target);
    },
};

export function summaryPreview() {
    return buildSummaryText();
}

export { allCategories };
