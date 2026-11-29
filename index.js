// Reminara — Intelligent Memory System for SillyTavern.
// Keep the moments that matter.

import { VERSION } from './src/constants.js';
import { settings, saveSettings, cfg, logError } from './src/settings.js';
import { getChatState, saveState, onStateChange, emitChange, hasChat, replaceState, listMemories } from './src/state.js';
import { initI18n, t } from './src/i18n.js';
import {
    runAnalysis, shouldAutoRun, stopAnalysis, onStatus, getStatus, setGenerationActive, isRunning,
    reanalyzeFromScratch, consolidateMemory, translateMemory, regenerateSummary,
} from './src/analyzer.js';
import { updateSummaryInjection, clearInjections, interceptor, onWorldInfoActivated, buildSummaryText } from './src/injector.js';
import { ensureLorebook, syncLorebook, forkLorebookForBranch, buildLorebookExport, worldNames } from './src/lorebook.js';
import {
    checkIntegrity, rollbackToBatch, saveSnapshot, undoLast, exportMemoryJson, parseMemoryImport, rangeHash,
} from './src/rollback.js';
import { mountPanel, renderPanel, renderTopOnly } from './src/ui/panel.js';
import { initManager, openManager, closeManager, isManagerOpen, refreshManagerTheme } from './src/ui/manager.js';
import { applyTheme } from './src/ui/theme.js';
import { ctx, debounce, download, escapeHtml, pickFile, sanitizeFilename } from './src/utils.js';

const LOG = '[Reminara]';

// Registered in manifest.json as "generate_interceptor".
globalThis.reminaraInterceptor = interceptor;

// ───────────────────────────── Chat activation ─────────────────────────────

async function enableChat() {
    const c = ctx();
    const state = getChatState();
    state.enabled = true;
    state.ownerChatId = c.getCurrentChatId();
    if (cfg('mode') !== 'summary') {
        const name = await ensureLorebook({ interactive: true });
        if (name && state.lorebook.owned && !c.chatMetadata.world_info) c.chatMetadata.world_info = name;
    }
    await saveState(true);
    updateSummaryInjection();
    emitChange('enabled');
    const pending = (c.chat || []).length - 1 - state.lastProcessed;
    if (pending > 1 && state.lastProcessed < 0) {
        const ok = await c.callGenericPopup(
            `<h3>Reminara</h3><p>${escapeHtml(t('confirm.analyzeExisting', { n: pending }))}</p>`,
            c.POPUP_TYPE.CONFIRM, '', { okButton: t('btn.analyzeNow'), cancelButton: t('btn.later') });
        if (ok) runAnalysis({ manual: true, reason: t('status.fromScratch') });
    } else {
        toastr.success(t('toast.enabled'), 'Reminara', { timeOut: 2000 });
    }
}

async function disableChat() {
    const c = ctx();
    const state = getChatState(false);
    if (!state) return;
    state.enabled = false;
    // Unbind our own lorebook so its entries stop activating while memory is off.
    if (state.lorebook.owned && c.chatMetadata.world_info === state.lorebook.name) {
        delete c.chatMetadata.world_info;
        $('.chat_lorebook_button').removeClass('world_set');
    }
    await saveState(true);
    clearInjections();
    emitChange('disabled');
}

async function rebindIfNeeded() {
    const c = ctx();
    const state = getChatState(false);
    if (!state?.enabled || !state.lorebook.name || cfg('mode') === 'summary') return;
    if (!c.chatMetadata.world_info && worldNames().includes(state.lorebook.name)) {
        c.chatMetadata.world_info = state.lorebook.name;
        $('.chat_lorebook_button').addClass('world_set');
        await saveState();
    }
}

// ───────────────────────────── Desync handling ─────────────────────────────

let desyncPrompting = false;

async function handleDesync({ force = false } = {}) {
    const state = getChatState(false);
    if (!state?.enabled || isRunning() || generating) return;
    const integrity = checkIntegrity(state);
    if (integrity.ok) return;
    const policy = force ? 'auto' : settings().onDesync;
    const c = ctx();
    if (policy === 'ignore') {
        acceptCurrentChat(state);
        await saveState();
        return;
    }
    if (policy === 'ask') {
        if (desyncPrompting) return;
        desyncPrompting = true;
        try {
            const ok = await c.callGenericPopup(
                `<h3>Reminara</h3><p>${escapeHtml(t('desync.body', { from: integrity.batch?.from ?? '?', to: integrity.batch?.to ?? '?' }))}</p>`,
                c.POPUP_TYPE.CONFIRM, '', { okButton: t('desync.recalculate'), cancelButton: t('desync.keep') });
            if (!ok) {
                acceptCurrentChat(getChatState());
                await saveState();
                renderTopOnly();
                return;
            }
        } finally {
            desyncPrompting = false;
        }
    }
    await rollbackToBatch(integrity.index);
    await syncLorebook();
    updateSummaryInjection();
    toastr.info(t('desync.rolledBack', { n: integrity.batch?.from ?? 0 }), 'Reminara');
    if (!getChatState().paused) runAnalysis({ reason: t('status.recalculating') });
}

/** Accepts the chat as it is now: re-fingerprints processed batches without recalculating memory. */
function acceptCurrentChat(state) {
    const len = (ctx().chat || []).length;
    state.batches = state.batches.filter(b => b.from < len).map(b => {
        const to = Math.min(b.to, len - 1);
        return { ...b, to, hash: rangeHash(b.from, to) };
    });
    state.lastProcessed = Math.min(state.lastProcessed, len - 1);
}

const checkDesyncSoon = debounce(() => handleDesync().catch(err => logError('desync', err)), 1500);

// ───────────────────────────── Automation ─────────────────────────────

let generating = false;

const maybeAutoRun = debounce(() => {
    if (generating) return;
    try {
        if (shouldAutoRun()) runAnalysis({ reason: t('status.auto') });
    } catch (err) {
        logError('auto', err);
    }
}, 1500);

// ───────────────────────────── Branches & renames ─────────────────────────────

let forkTimer = null;
const norm = id => String(id || '').replace(/\.jsonl$/i, '');

function scheduleForkCheck() {
    clearTimeout(forkTimer);
    const state = getChatState(false);
    const current = ctx().getCurrentChatId?.();
    if (!state?.enabled || !state.lorebook?.owned || !state.ownerChatId || norm(state.ownerChatId) === norm(current)) return;
    forkTimer = setTimeout(async () => {
        const s = getChatState(false);
        if (!s || norm(s.ownerChatId) === norm(ctx().getCurrentChatId())) return;
        try {
            const name = await forkLorebookForBranch();
            if (name) toastr.info(t('toast.branchFork', { name: escapeHtml(name) }), 'Reminara', { escapeHtml: false });
        } catch (err) {
            logError('branch fork', err);
        }
    }, 2500);
}

// ───────────────────────────── Floating indicator ─────────────────────────────

let $indicator = null;
let indicatorHide = null;

function renderIndicator(st) {
    if (!settings().showIndicator) { $indicator?.remove(); $indicator = null; return; }
    if (!$indicator) {
        $indicator = $(`<div class="rm-root rm-indicator" role="status" aria-live="polite"></div>`).appendTo('body');
        $indicator.on('click', '[data-ind="stop"]', e => { e.stopPropagation(); stopAnalysis(); });
        $indicator.on('click', () => openManager());
        applyTheme($indicator[0]);
    }
    clearTimeout(indicatorHide);
    if (st.busy) {
        $indicator.html(`<span class="rm-ind-spin"></span><span class="rm-ind-text">${escapeHtml(st.label || 'Reminara')}${st.total > 1 ? ` · ${st.done}/${st.total}` : ''}</span>${st.controller ? `<button class="rm-ind-stop" data-ind="stop" aria-label="${escapeHtml(t('btn.stop'))}"><i class="fa-solid fa-stop"></i></button>` : ''}`).addClass('is-visible is-busy');
    } else if ($indicator.hasClass('is-busy')) {
        $indicator.removeClass('is-busy').html(`<i class="fa-solid fa-check"></i><span class="rm-ind-text">${escapeHtml(t('status.updated'))}</span>`);
        indicatorHide = setTimeout(() => $indicator?.removeClass('is-visible'), 2500);
    }
}

// ───────────────────────────── Handlers shared by the UI ─────────────────────────────

const syncSoon = debounce(() => { syncLorebook(); }, 1200);

const handlers = {
    'toggle-chat': async () => {
        const state = getChatState(false);
        if (state?.enabled) await disableChat();
        else await enableChat();
        renderPanel();
    },
    analyze: () => runAnalysis({ manual: true }),
    stop: () => stopAnalysis(),
    manager: () => openManager(),
    pause: async () => {
        const state = getChatState();
        state.paused = !state.paused;
        await saveState();
        toastr.info(state.paused ? t('toast.paused') : t('toast.resumed'), 'Reminara', { timeOut: 2000 });
        renderPanel();
    },
    undo: async () => {
        const s = await undoLast();
        if (s) { await syncLorebook(); updateSummaryInjection(); }
        toastr[s ? 'success' : 'info'](s ? t('toast.undone', { label: escapeHtml(s.label) }) : t('toast.nothingToUndo'), 'Reminara');
    },
    'export-json': () => {
        const name = sanitizeFilename(`reminara-${ctx().getCurrentChatId() || 'chat'}`);
        download(`${name}.json`, exportMemoryJson());
    },
    'import-json': async () => {
        const text = await pickFile('.json');
        if (!text) return;
        const data = parseMemoryImport(text);
        const c = ctx();
        const ok = await c.callGenericPopup(escapeHtml(t('confirm.import', { n: Object.keys(data.memories).length })), c.POPUP_TYPE.CONFIRM);
        if (!ok) return;
        const current = getChatState();
        await saveSnapshot(t('backup.beforeImport'), 'manual', null, current);
        const next = { ...data, enabled: current.enabled, lorebook: current.lorebook, ownerChatId: current.ownerChatId, memoryId: current.memoryId, overrides: current.overrides };
        // Imported batches belong to another chat: keep memories but re-fingerprint against this chat.
        const imported = replaceState(next);
        for (const m of listMemories(imported)) { m.entryUid = null; m.entryHash = ''; }
        acceptCurrentChat(imported);
        await saveState(true);
        await syncLorebook();
        updateSummaryInjection();
        emitChange('import');
        toastr.success(t('toast.imported'), 'Reminara');
    },
    'export-lorebook': () => {
        const name = sanitizeFilename(getChatState(false)?.lorebook?.name || `Reminara ${ctx().getCurrentChatId() || ''}`);
        download(`${name}.json`, JSON.stringify(buildLorebookExport(), null, 2));
    },
    backup: async () => {
        await saveSnapshot(t('backup.manual'), 'manual');
        toastr.success(t('toast.backupSaved'), 'Reminara', { timeOut: 1500 });
    },
    integrity: async () => {
        const r = checkIntegrity();
        if (r.ok) toastr.success(t('integrity.ok'), 'Reminara');
        else {
            toastr.warning(t('integrity.broken', { from: r.batch?.from ?? '?', to: r.batch?.to ?? '?' }), 'Reminara');
            await handleDesync();
        }
    },
    'fix-desync': () => handleDesync({ force: true }),
    consolidate: () => consolidateMemory(),
    reanalyze: async () => {
        const c = ctx();
        const ok = await c.callGenericPopup(escapeHtml(t('confirm.reanalyze')), c.POPUP_TYPE.CONFIRM);
        if (ok) await reanalyzeFromScratch();
    },
    translate: async target => {
        const c = ctx();
        const ok = await c.callGenericPopup(escapeHtml(t('confirm.translate')), c.POPUP_TYPE.CONFIRM);
        if (ok) await translateMemory(target);
    },
    onThemeChange: () => {
        refreshManagerTheme();
        if ($indicator) applyTheme($indicator[0]);
    },
    onLanguageChange: async () => {
        await initI18n(settings().uiLanguage);
        renderPanel();
        if (isManagerOpen()) { closeManager(); openManager(); }
    },
    onInjectionChange: async () => {
        updateSummaryInjection();
        const state = getChatState(false);
        if (state?.enabled && cfg('mode') !== 'summary') {
            await ensureLorebook({ interactive: true });
            await rebindIfNeeded();
            syncSoon();
        }
    },
    onMemoryChanged: () => {
        updateSummaryInjection();
        syncSoon();
    },
};

// ───────────────────────────── Slash commands ─────────────────────────────

function registerSlashCommands() {
    const c = ctx();
    const { SlashCommandParser, SlashCommand } = c;
    if (!SlashCommandParser?.addCommandObject || !SlashCommand?.fromProps) return;
    const add = (name, helpString, callback) => SlashCommandParser.addCommandObject(SlashCommand.fromProps({ name, helpString, callback, returns: 'string' }));
    add('reminara', 'Open the Reminara Memory Manager.', () => { openManager(); return ''; });
    add('reminara-analyze', 'Run Reminara memory analysis on new messages.', async () => { await runAnalysis({ manual: true }); return ''; });
    add('reminara-toggle', 'Enable or disable Reminara for the current chat.', async () => { await handlers['toggle-chat'](); return String(!!getChatState(false)?.enabled); });
    add('reminara-pause', 'Pause or resume automatic memorisation for the current chat.', async () => { await handlers.pause(); return String(!!getChatState(false)?.paused); });
    add('reminara-backup', 'Create a Reminara memory backup.', async () => { await handlers.backup(); return ''; });
    add('reminara-undo', 'Undo the last automatic memory change.', async () => { await handlers.undo(); return ''; });
    add('reminara-summary', 'Return the current Reminara summary text.', () => buildSummaryText() || '');
    add('reminara-regenerate', 'Regenerate the Reminara story summary from the whole chat.', async () => { await regenerateSummary(); return ''; });
}

function addWandButton() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('reminara_wand')) return;
    const $btn = $(`<div id="reminara_wand" class="list-group-item flex-container flexGap5" title="Reminara">
        <div class="fa-solid fa-brain extensionsMenuExtensionButton"></div><span>${escapeHtml(t('wand.label'))}</span></div>`);
    $btn.on('click', () => openManager());
    $(menu).append($btn);
}

// ───────────────────────────── Events ─────────────────────────────

function onChatChanged() {
    closeManager();
    const state = getChatState(false);
    if (!state && hasChat() && settings().enabledGlobally && settings().autoEnableNewChats) {
        enableChat().catch(err => logError('auto-enable', err));
    }
    updateSummaryInjection();
    rebindIfNeeded().catch(() => { });
    scheduleForkCheck();
    renderPanel();
    checkDesyncSoon();
}

function bindEvents() {
    const { eventSource, eventTypes } = ctx();
    const E = eventTypes;
    eventSource.on(E.CHAT_CHANGED, onChatChanged);
    eventSource.on(E.GENERATION_STARTED, (type, _opts, dryRun) => { if (!dryRun && type !== 'quiet') { generating = true; setGenerationActive(true); } });
    const ended = () => { generating = false; setGenerationActive(false); maybeAutoRun(); checkDesyncSoon(); };
    eventSource.on(E.GENERATION_ENDED, ended);
    eventSource.on(E.GENERATION_STOPPED, ended);
    eventSource.on(E.MESSAGE_RECEIVED, () => { maybeAutoRun(); renderTopOnly(); });
    eventSource.on(E.MESSAGE_SENT, () => renderTopOnly());
    for (const ev of [E.MESSAGE_DELETED, E.MESSAGE_EDITED, E.MESSAGE_SWIPED, E.MESSAGE_SWIPE_DELETED, E.MESSAGE_UPDATED]) {
        if (ev) eventSource.on(ev, () => { checkDesyncSoon(); renderTopOnly(); });
    }
    if (E.WORLD_INFO_ACTIVATED) eventSource.on(E.WORLD_INFO_ACTIVATED, onWorldInfoActivated);
    if (E.WORLDINFO_UPDATED) {
        eventSource.on(E.WORLDINFO_UPDATED, name => {
            const state = getChatState(false);
            if (state?.enabled && name === state.lorebook?.name) syncSoon();
        });
    }
    if (E.CHAT_RENAMED) {
        eventSource.on(E.CHAT_RENAMED, data => {
            const state = getChatState(false);
            if (state && norm(state.ownerChatId) === norm(data?.oldFileName)) {
                clearTimeout(forkTimer);
                state.ownerChatId = norm(data.newFileName);
                saveState();
            }
        });
    }
    if (E.GROUP_UPDATED) eventSource.on(E.GROUP_UPDATED, () => renderTopOnly());
}

// ───────────────────────────── Init ─────────────────────────────

jQuery(async () => {
    try {
        settings();
        await initI18n(settings().uiLanguage);
        initManager(handlers);
        mountPanel(handlers);
        addWandButton();
        registerSlashCommands();
        bindEvents();
        onStatus(st => { renderTopOnly(); renderIndicator(st); });
        onStateChange(debounce(() => { updateSummaryInjection(); renderTopOnly(); }, 150));
        updateSummaryInjection();
        // Accessible from the browser console for debugging.
        globalThis.Reminara = { version: VERSION, openManager, runAnalysis, getChatState, syncLorebook, checkIntegrity, getStatus, settings };
        console.log(`${LOG} v${VERSION} loaded`);
    } catch (err) {
        console.error(`${LOG} failed to initialise`, err);
        toastr.error(`Reminara failed to load: ${escapeHtml(err.message)}`);
    }
});
