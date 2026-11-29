// Reminara — Memory Manager window: memories, timeline, summary, inspector, backups.

import { CERTAINTY, MEMORY_STATES, STATEFUL_CATEGORIES, LANGUAGES } from '../constants.js';
import { settings, allCategories, cfg } from '../settings.js';
import {
    getChatState, listMemories, getMemory, updateMemory, removeMemory, saveState, emitChange, onStateChange, memoryStats, normalizeMemory,
} from '../state.js';
import { t, translateDom, timeAgo } from '../i18n.js';
import { createManualMemory, regenerateSummary, getStatus, onStatus } from '../analyzer.js';
import { getInspection, onInspection, buildSummaryText } from '../injector.js';
import { listSnapshots, restoreSnapshot, deleteSnapshot, saveSnapshot, undoLast, checkIntegrity } from '../rollback.js';
import { escapeHtml, formatNumber, roughTokens, ctx, truncate, asArray, debounce } from '../utils.js';
import { applyTheme } from './theme.js';

const ui = {
    tab: 'memories',
    filter: 'all',
    sort: 'recent',
    query: '',
    selectedId: null,
    editing: null,
    bulk: false,
    picked: new Set(),
    detailOpen: false,
    timelineChar: '',
    timelineAll: false,
};

let $modal = null;
let handlers = {};
let unsubs = [];

const TIMELINE_CATS = ['events', 'plot_threads', 'promises', 'secrets', 'relationships', 'emotional', 'goals'];

const icon = (name, extra = '') => `<i class="fa-solid ${name}${extra ? ' ' + extra : ''}" aria-hidden="true"></i>`;
const catLabel = id => {
    const c = allCategories().find(x => x.id === id);
    if (!c) return id;
    return c.custom ? c.label : t(`cat.${id}`);
};
const catIcon = id => allCategories().find(x => x.id === id)?.icon || 'fa-tag';

export function initManager(h) {
    handlers = h;
}

export function isManagerOpen() {
    return !!$modal;
}

export function openManager(opts = {}) {
    if (!ctx().getCurrentChatId?.()) {
        toastr.info(t('panel.noChat'), 'Reminara');
        return;
    }
    if (opts.tab) ui.tab = opts.tab;
    if (opts.memoryId) { ui.selectedId = opts.memoryId; ui.tab = 'memories'; ui.detailOpen = true; }
    if ($modal) { render(); return; }
    $modal = $(`<div class="rm-overlay" role="presentation">
        <section class="rm-root rm-manager" role="dialog" aria-modal="true" aria-label="Memory Manager">
            <header class="rm-m-header">
                <svg class="rm-logo rm-logo--lg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7a5 5 0 1 0 5 5"/><circle cx="12" cy="12" r="1.5"/></svg>
                <div class="rm-m-titles"><b class="rm-m-title">Memory Manager</b><span class="rm-muted rm-small rm-m-sub"></span></div>
                <span class="rm-flex"></span>
                <label class="rm-search">${icon('fa-magnifying-glass')}<input type="search" data-rm-i18n-placeholder="mgr.search" data-rm-i18n-aria="mgr.search" value=""></label>
                <button class="rm-icon-btn rm-close" data-act="close" data-rm-i18n-aria="btn.close" data-rm-i18n-title="btn.close">${icon('fa-xmark')}</button>
            </header>
            <div class="rm-m-statsrow"></div>
            <nav class="rm-tabs" role="tablist"></nav>
            <div class="rm-m-body"></div>
        </section>
    </div>`).appendTo('body');
    translateDom($modal[0]);
    applyTheme($modal.find('.rm-manager')[0]);
    bind();
    unsubs = [
        onStateChange(reason => { if (reason !== 'settings-ui') render(); }),
        onInspection(() => { if (ui.tab === 'inspector') render(); }),
        onStatus(() => renderStats()),
    ];
    document.body.classList.add('rm-modal-open');
    render();
    setTimeout(() => $modal?.find('.rm-tab.is-active').trigger('focus'), 50);
}

export function closeManager() {
    if (!$modal) return;
    unsubs.forEach(fn => fn());
    unsubs = [];
    $modal.remove();
    $modal = null;
    ui.editing = null;
    ui.bulk = false;
    ui.picked.clear();
    document.body.classList.remove('rm-modal-open');
}

export function refreshManagerTheme() {
    if ($modal) applyTheme($modal.find('.rm-manager')[0]);
}

// ───────────────────────────── Render ─────────────────────────────

function render() {
    if (!$modal) return;
    const state = getChatState(false);
    if (!state) { closeManager(); return; }
    const c = ctx();
    const chatTitle = c.groupId ? (c.groups?.find(g => g.id == c.groupId)?.name || '') : (c.name2 || '');
    $modal.find('.rm-m-sub').text(`${chatTitle} · ${t('mgr.messages', { n: (c.chat || []).length })}${state.enabled ? '' : ' · ' + t('panel.disabled')}`);
    renderStats();
    const tabs = ['memories', 'timeline', 'summary', 'inspector', 'backups'];
    const conflicts = state.conflicts.filter(x => !x.resolved).length;
    $modal.find('.rm-tabs').html(tabs.map(id => `<button class="rm-tab${ui.tab === id ? ' is-active' : ''}" role="tab" aria-selected="${ui.tab === id}" data-tab="${id}">${escapeHtml(t(`tab.${id}`))}${id === 'memories' && conflicts ? `<span class="rm-count rm-count--warn">${conflicts}</span>` : ''}</button>`).join(''));
    const body = { memories: renderMemoriesTab, timeline: renderTimelineTab, summary: renderSummaryTab, inspector: renderInspectorTab, backups: renderBackupsTab }[ui.tab];
    const $body = $modal.find('.rm-m-body');
    const scroll = $body.find('.rm-scroll').map((_, el) => el.scrollTop).get();
    $body.html(body(state));
    $body.find('.rm-scroll').each((i, el) => { if (scroll[i]) el.scrollTop = scroll[i]; });
    if (ui.tab === 'backups') loadBackups();
    $modal.find('.rm-manager').toggleClass('is-detail-open', ui.detailOpen && ui.tab === 'memories');
}

function renderStats() {
    if (!$modal) return;
    const state = getChatState(false);
    const s = memoryStats(state);
    const inspection = getInspection();
    const inContext = inspection ? (inspection.summary?.tokens || 0) + (inspection.memories || []).reduce((a, m) => a + (m.tokens || 0), 0) + (inspection.lorebook || []).reduce((a, m) => a + (m.tokens || 0), 0) : roughTokens(buildSummaryText(state));
    const st = getStatus();
    $modal.find('.rm-m-statsrow').html(`
        <div class="rm-stat"><span>${escapeHtml(t('stat.memories'))}</span><b>${formatNumber(s.total)}</b></div>
        <div class="rm-stat"><span>${escapeHtml(t('stat.locked'))}</span><b>${formatNumber(s.locked)}</b></div>
        <div class="rm-stat"><span>${escapeHtml(t('stat.open'))}</span><b>${formatNumber(s.openThreads)}</b></div>
        <div class="rm-stat"><span>${escapeHtml(t('stat.context'))}</span><b>${formatNumber(inContext)} <small>/ ${formatNumber(settings().totalBudget)} ${escapeHtml(t('unit.tok'))}</small></b></div>
        ${st.busy ? `<div class="rm-stat rm-stat--busy"><span>${escapeHtml(st.label)}</span><b><i class="fa-solid fa-spinner fa-spin"></i> ${st.total ? `${st.done}/${st.total}` : ''}</b></div>` : ''}`);
}

// ── Memories tab ──

function filteredMemories(state) {
    const q = ui.query.trim().toLowerCase();
    let list = listMemories(state);
    const f = ui.filter;
    if (f === 'archived') list = list.filter(m => m.status === 'archived');
    else {
        list = list.filter(m => m.status !== 'archived');
        if (f === 'locked') list = list.filter(m => m.locked);
        else if (f === 'pinned') list = list.filter(m => m.pinned);
        else if (f === 'open') list = list.filter(m => m.state === 'open');
        else if (f === 'review') list = list.filter(m => m.needsReview);
        else if (f.startsWith('cat:')) list = list.filter(m => m.category === f.slice(4));
    }
    if (q) {
        list = list.filter(m => [m.title, m.content, m.keys.join(' '), m.knownBy.join(' '), m.scene, catLabel(m.category)].join(' ').toLowerCase().includes(q));
    }
    const sorters = {
        recent: (a, b) => (b.lastMessage ?? -1) - (a.lastMessage ?? -1) || b.updatedAt - a.updatedAt,
        oldest: (a, b) => (a.firstMessage ?? 1e9) - (b.firstMessage ?? 1e9),
        importance: (a, b) => b.importance - a.importance || (b.lastMessage ?? -1) - (a.lastMessage ?? -1),
        updated: (a, b) => b.updatedAt - a.updatedAt,
        title: (a, b) => a.title.localeCompare(b.title),
    };
    return list.sort((a, b) => (b.pinned - a.pinned) || sorters[ui.sort](a, b));
}

function chips(state) {
    const active = listMemories(state, { includeArchived: false });
    const usedCats = [...new Set(active.map(m => m.category))];
    const base = [
        ['all', t('filter.all')], ['locked', t('filter.locked')], ['pinned', t('filter.pinned')], ['open', t('filter.open')],
    ];
    if (active.some(m => m.needsReview)) base.push(['review', t('filter.review')]);
    base.push(...usedCats.map(c => [`cat:${c}`, catLabel(c)]));
    base.push(['archived', t('filter.archived')]);
    return base.map(([id, label]) => `<button class="rm-chip${ui.filter === id ? ' is-active' : ''}" data-filter="${escapeHtml(id)}">${escapeHtml(label)}</button>`).join('');
}

function memoryCard(m) {
    const badges = [];
    if (m.locked) badges.push(`<span class="rm-ico" title="${escapeHtml(t('mem.locked'))}">${icon('fa-lock')}</span>`);
    if (m.pinned) badges.push(`<span class="rm-ico" title="${escapeHtml(t('mem.pinned'))}">${icon('fa-thumbtack')}</span>`);
    if (m.history?.length) badges.push(`<span class="rm-tag rm-tag--accent">${escapeHtml(t('mem.versions', { n: m.history.length + 1 }))}</span>`);
    if (m.state) badges.push(`<span class="rm-tag rm-state-${m.state}">${escapeHtml(t(`state.${m.state}`))}</span>`);
    if (m.needsReview) badges.push(`<span class="rm-tag rm-tag--warn">${escapeHtml(t('mem.review'))}</span>`);
    const sel = ui.selectedId === m.id ? ' is-selected' : '';
    const picked = ui.picked.has(m.id);
    return `<div class="rm-mem${sel}${m.status === 'archived' ? ' is-archived' : ''}" data-id="${m.id}" tabindex="0" role="button">
        ${ui.bulk ? `<input type="checkbox" class="rm-pick" data-pick="${m.id}" ${picked ? 'checked' : ''} aria-label="${escapeHtml(m.title)}">` : ''}
        <div class="rm-mem-main">
            <div class="rm-mem-head"><b class="rm-mem-title">${escapeHtml(m.title)}</b>${badges.join('')}</div>
            <div class="rm-mem-meta">${icon(catIcon(m.category))} ${escapeHtml(catLabel(m.category))}${m.lastMessage !== null ? ` · #${m.lastMessage}` : ''}${m.importance >= 4 ? ` · ${'★'.repeat(m.importance - 3)}` : ''}</div>
            <div class="rm-mem-text">${escapeHtml(truncate(m.content, 160))}</div>
        </div>
    </div>`;
}

function renderConflicts(state) {
    const open = state.conflicts.filter(x => !x.resolved);
    if (!open.length) return '';
    return `<div class="rm-conflicts">
        <div class="rm-label">${icon('fa-triangle-exclamation')} ${escapeHtml(t('mgr.conflicts'))}</div>
        ${open.slice(0, 5).map(c => `<div class="rm-conflict"><div>${escapeHtml(c.description)}${c.ids.length ? ` <span class="rm-muted">— ${c.ids.map(id => escapeHtml(state.memories[id]?.title || '?')).join(', ')}</span>` : ''}</div>
            <div class="rm-row">${c.ids[0] ? `<button class="rm-link" data-open="${c.ids[0]}">${escapeHtml(t('btn.open'))}</button>` : ''}<button class="rm-link" data-resolve="${c.id}">${escapeHtml(t('btn.dismiss'))}</button></div></div>`).join('')}
    </div>`;
}

function renderMemoriesTab(state) {
    const list = filteredMemories(state);
    const selected = ui.editing === 'new' ? null : getMemory(ui.selectedId, state);
    const sortOpts = ['recent', 'oldest', 'importance', 'updated', 'title'];
    return `<div class="rm-split">
        <aside class="rm-list-pane">
            <div class="rm-chips">${chips(state)}</div>
            <div class="rm-row rm-list-tools">
                <select class="rm-select" data-sort aria-label="${escapeHtml(t('mgr.sort'))}">${sortOpts.map(s => `<option value="${s}" ${ui.sort === s ? 'selected' : ''}>${escapeHtml(t(`sort.${s}`))}</option>`).join('')}</select>
                <span class="rm-flex"></span>
                <button class="rm-btn-sm${ui.bulk ? ' is-active' : ''}" data-act="bulk-toggle" title="${escapeHtml(t('mgr.bulk'))}">${icon('fa-list-check')}<span class="rm-hide-xs"> ${escapeHtml(t('mgr.bulk'))}</span></button>
                <button class="rm-btn-sm rm-btn-sm--accent" data-act="new">${icon('fa-plus')}<span class="rm-hide-xs"> ${escapeHtml(t('btn.new'))}</span></button>
            </div>
            ${ui.bulk ? renderBulkBar(list) : ''}
            <div class="rm-scroll rm-mem-list">
                ${renderConflicts(state)}
                ${list.length ? list.map(memoryCard).join('') : `<div class="rm-empty">${icon('fa-feather')}<p>${escapeHtml(state.enabled ? t('mgr.empty') : t('mgr.emptyDisabled'))}</p></div>`}
            </div>
        </aside>
        <article class="rm-detail-pane rm-scroll">
            ${ui.editing ? renderEditor(ui.editing === 'new' ? null : getMemory(ui.editing, state)) : (selected ? renderDetail(selected, state) : `<div class="rm-empty">${icon('fa-hand-pointer')}<p>${escapeHtml(t('mgr.selectHint'))}</p></div>`)}
        </article>
    </div>`;
}

function renderBulkBar(list) {
    const n = ui.picked.size;
    return `<div class="rm-bulkbar">
        <label class="rm-row"><input type="checkbox" data-act-change="pick-all" ${n && n === list.length ? 'checked' : ''}> ${escapeHtml(t('mgr.selected', { n }))}</label>
        <span class="rm-flex"></span>
        <button class="rm-btn-sm" data-bulk="lock" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.lock'))}">${icon('fa-lock')}</button>
        <button class="rm-btn-sm" data-bulk="unlock" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.unlock'))}">${icon('fa-lock-open')}</button>
        <button class="rm-btn-sm" data-bulk="pin" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.pin'))}">${icon('fa-thumbtack')}</button>
        <button class="rm-btn-sm" data-bulk="archive" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.archive'))}">${icon('fa-box-archive')}</button>
        <button class="rm-btn-sm" data-bulk="restore" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.restore'))}">${icon('fa-box-open')}</button>
        <select class="rm-select rm-select--sm" data-bulk-cat ${n ? '' : 'disabled'} aria-label="${escapeHtml(t('mgr.moveTo'))}"><option value="">${escapeHtml(t('mgr.moveTo'))}</option>${allCategories().map(c => `<option value="${c.id}">${escapeHtml(catLabel(c.id))}</option>`).join('')}</select>
        <button class="rm-btn-sm rm-danger" data-bulk="delete" ${n ? '' : 'disabled'} title="${escapeHtml(t('btn.delete'))}">${icon('fa-trash')}</button>
    </div>`;
}

function certaintyTag(c) {
    const cls = { confirmed: 'ok', assumption: 'info', rumor: 'warn', lie: 'bad' }[c] || '';
    return `<span class="rm-tag rm-tag--${cls}">${escapeHtml(t(`cert.${c}`))}</span>`;
}

function renderDetail(m, state) {
    const importance = t(`imp.${m.importance}`);
    const history = [...(m.history || [])].map(h => `<div class="rm-hist-row is-past"><span class="rm-hist-msg">${h.message !== null && h.message !== undefined ? '#' + h.message : '—'}</span><span><i>${escapeHtml(truncate(h.content, 300))}</i>${h.reason ? ` <span class="rm-muted">· ${escapeHtml(h.reason)}</span>` : ''}${h.actor === 'user' ? ` <span class="rm-muted">· ${escapeHtml(t('mem.byUser'))}</span>` : ''}</span></div>`).join('');
    const sources = (m.sources || []).slice(-8).map(n => `<button class="rm-link" data-jump="${n}">#${n}</button>`).join(' ');
    const merged = m.mergedInto && state.memories[m.mergedInto] ? `<div class="rm-note">${icon('fa-code-merge')} ${escapeHtml(t('mem.mergedInto'))} <button class="rm-link" data-open="${m.mergedInto}">${escapeHtml(state.memories[m.mergedInto].title)}</button></div>` : '';
    return `<div class="rm-detail">
        <button class="rm-back rm-show-mobile" data-act="back">${icon('fa-arrow-left')} ${escapeHtml(t('btn.back'))}</button>
        <div class="rm-label">${icon(catIcon(m.category))} ${escapeHtml(catLabel(m.category))}${m.history?.length ? ' · Living Memory' : ''}${m.status === 'archived' ? ' · ' + escapeHtml(t('mem.archived')) : ''}</div>
        <h2 class="rm-detail-title">${escapeHtml(m.title)}</h2>
        <p class="rm-detail-text">${escapeHtml(m.content)}</p>
        <div class="rm-tags">
            ${certaintyTag(m.certainty)}
            <span class="rm-tag">${escapeHtml(t('mem.importance'))}: ${escapeHtml(importance)}</span>
            ${m.state ? `<span class="rm-tag rm-state-${m.state}">${escapeHtml(t(`state.${m.state}`))}</span>` : ''}
            ${m.lastMessage !== null ? `<span class="rm-tag">${escapeHtml(t('mem.source'))}: #${m.lastMessage}</span>` : ''}
            ${m.inGameDate ? `<span class="rm-tag">${icon('fa-calendar')} ${escapeHtml(m.inGameDate)}</span>` : ''}
            ${m.scene ? `<span class="rm-tag">${icon('fa-clapperboard')} ${escapeHtml(m.scene)}</span>` : ''}
            ${m.locked ? `<span class="rm-tag rm-tag--accent">${icon('fa-lock')} ${escapeHtml(t('mem.locked'))}</span>` : ''}
            ${m.userCreated ? `<span class="rm-tag">${icon('fa-user-pen')} ${escapeHtml(t('mem.userCreated'))}</span>` : ''}
        </div>
        ${merged}
        ${history ? `<div class="rm-block"><div class="rm-label">${escapeHtml(t('mem.history'))}</div>${history}<div class="rm-hist-row is-current"><span class="rm-hist-msg">${m.lastMessage !== null ? '#' + m.lastMessage : '—'}</span><span>${escapeHtml(truncate(m.content, 300))} <span class="rm-muted">· ${escapeHtml(t('mem.current'))}</span></span></div></div>` : ''}
        <div class="rm-detail-cols">
            <div class="rm-block"><div class="rm-label">${escapeHtml(t('mem.knownBy'))}</div><div class="rm-pills">${m.knownBy.length ? m.knownBy.map(n => `<span class="rm-pill">${escapeHtml(n)}</span>`).join('') : `<span class="rm-muted">${escapeHtml(t('mem.everyone'))}</span>`}</div></div>
            ${m.participants.length ? `<div class="rm-block"><div class="rm-label">${escapeHtml(t('mem.participants'))}</div><div class="rm-pills">${m.participants.map(n => `<span class="rm-pill">${escapeHtml(n)}</span>`).join('')}</div></div>` : ''}
            <div class="rm-block"><div class="rm-label">${escapeHtml(t('mem.keys'))}</div><div class="rm-pills">${m.keys.map(k => `<code class="rm-code">${escapeHtml(k)}</code>`).join('')}${m.secondaryKeys.map(k => `<code class="rm-code rm-code--dim">${escapeHtml(k)}</code>`).join('')}</div></div>
        </div>
        ${sources ? `<div class="rm-block"><div class="rm-label">${escapeHtml(t('mem.sources'))}</div><div class="rm-row rm-row--wrap">${sources}</div></div>` : ''}
        <div class="rm-detail-actions">
            <button class="rm-btn" data-mem-act="edit">${icon('fa-pen')} ${escapeHtml(t('btn.edit'))}</button>
            <button class="rm-btn${m.pinned ? ' is-active' : ''}" data-mem-act="pin">${icon('fa-thumbtack')} ${escapeHtml(m.pinned ? t('btn.unpin') : t('btn.pin'))}</button>
            <button class="rm-btn${m.locked ? ' is-active' : ''}" data-mem-act="lock">${icon(m.locked ? 'fa-lock-open' : 'fa-lock')} ${escapeHtml(m.locked ? t('btn.unlock') : t('btn.lock'))}</button>
            <button class="rm-btn" data-mem-act="archive">${icon(m.status === 'archived' ? 'fa-box-open' : 'fa-box-archive')} ${escapeHtml(m.status === 'archived' ? t('btn.restore') : t('btn.archive'))}</button>
            <button class="rm-btn rm-danger" data-mem-act="delete">${icon('fa-trash')} ${escapeHtml(t('btn.delete'))}</button>
            <span class="rm-flex"></span>
            ${m.lastMessage !== null ? `<button class="rm-btn" data-jump="${m.lastMessage}">${icon('fa-arrow-up-right-from-square')} ${escapeHtml(t('btn.toMessage', { n: m.lastMessage }))}</button>` : ''}
        </div>
    </div>`;
}

function renderEditor(m) {
    const v = m || { title: '', category: 'events', content: '', keys: [], secondaryKeys: [], importance: 3, certainty: 'confirmed', state: null, knownBy: [], participants: [], scene: '', inGameDate: '', pinned: false, locked: true };
    const opt = (list, cur, label) => list.map(x => `<option value="${escapeHtml(x)}" ${String(x) === String(cur) ? 'selected' : ''}>${escapeHtml(label(x))}</option>`).join('');
    return `<form class="rm-editor" data-editor="${m ? m.id : 'new'}">
        <button type="button" class="rm-back rm-show-mobile" data-act="cancel-edit">${icon('fa-arrow-left')} ${escapeHtml(t('btn.back'))}</button>
        <h2 class="rm-detail-title">${escapeHtml(m ? t('mgr.editTitle') : t('mgr.newTitle'))}</h2>
        <label class="rm-f"><span>${escapeHtml(t('mem.title'))}</span><input class="rm-input" name="title" value="${escapeHtml(v.title)}" required maxlength="140"></label>
        <div class="rm-f-row">
            <label class="rm-f"><span>${escapeHtml(t('mem.category'))}</span><select class="rm-input" name="category">${allCategories().map(c => `<option value="${c.id}" ${c.id === v.category ? 'selected' : ''}>${escapeHtml(catLabel(c.id))}</option>`).join('')}</select></label>
            <label class="rm-f"><span>${escapeHtml(t('mem.importance'))}</span><select class="rm-input" name="importance">${opt([1, 2, 3, 4, 5], v.importance, x => `${x} — ${t(`imp.${x}`)}`)}</select></label>
        </div>
        <label class="rm-f"><span>${escapeHtml(t('mem.content'))}</span><textarea class="rm-input" name="content" rows="5" required>${escapeHtml(v.content)}</textarea></label>
        <div class="rm-f-row">
            <label class="rm-f"><span>${escapeHtml(t('mem.certainty'))}</span><select class="rm-input" name="certainty">${opt(CERTAINTY, v.certainty, x => t(`cert.${x}`))}</select></label>
            <label class="rm-f"><span>${escapeHtml(t('mem.state'))}</span><select class="rm-input" name="state"><option value="">—</option>${opt(MEMORY_STATES, v.state, x => t(`state.${x}`))}</select></label>
        </div>
        <label class="rm-f"><span>${escapeHtml(t('mem.keys'))} <small class="rm-muted">${escapeHtml(t('mgr.keysHint'))}</small></span><input class="rm-input" name="keys" value="${escapeHtml(v.keys.join(', '))}"></label>
        <label class="rm-f"><span>${escapeHtml(t('mem.secondaryKeys'))}</span><input class="rm-input" name="secondaryKeys" value="${escapeHtml(v.secondaryKeys.join(', '))}"></label>
        <div class="rm-f-row">
            <label class="rm-f"><span>${escapeHtml(t('mem.knownBy'))}</span><input class="rm-input" name="knownBy" value="${escapeHtml(v.knownBy.join(', '))}"></label>
            <label class="rm-f"><span>${escapeHtml(t('mem.participants'))}</span><input class="rm-input" name="participants" value="${escapeHtml(v.participants.join(', '))}"></label>
        </div>
        <div class="rm-f-row">
            <label class="rm-f"><span>${escapeHtml(t('mem.scene'))}</span><input class="rm-input" name="scene" value="${escapeHtml(v.scene)}"></label>
            <label class="rm-f"><span>${escapeHtml(t('mem.inGameDate'))}</span><input class="rm-input" name="inGameDate" value="${escapeHtml(v.inGameDate)}"></label>
        </div>
        ${m ? '' : `<label class="rm-f"><span>${escapeHtml(t('mem.sourceMsg'))}</span><input class="rm-input" name="sources" inputmode="numeric" value="${Math.max(0, (ctx().chat || []).length - 1)}"></label>`}
        <div class="rm-row rm-row--wrap">
            <label class="rm-check"><input type="checkbox" name="pinned" ${v.pinned ? 'checked' : ''}> ${escapeHtml(t('mem.pinnedLong'))}</label>
            <label class="rm-check"><input type="checkbox" name="locked" ${v.locked ? 'checked' : ''}> ${escapeHtml(t('mem.lockedLong'))}</label>
        </div>
        <div class="rm-detail-actions">
            <button type="submit" class="rm-btn rm-btn--accent">${icon('fa-check')} ${escapeHtml(t('btn.save'))}</button>
            <button type="button" class="rm-btn" data-act="cancel-edit">${escapeHtml(t('btn.cancel'))}</button>
        </div>
    </form>`;
}

// ── Timeline tab ──

function renderTimelineTab(state) {
    let list = listMemories(state, { includeArchived: false }).filter(m => m.firstMessage !== null);
    if (!ui.timelineAll) list = list.filter(m => TIMELINE_CATS.includes(m.category) || STATEFUL_CATEGORIES.includes(m.category));
    const chars = [...new Set(listMemories(state).flatMap(m => [...m.participants, ...m.knownBy]))].sort();
    if (ui.timelineChar) list = list.filter(m => m.participants.includes(ui.timelineChar) || m.knownBy.includes(ui.timelineChar));
    if (ui.query) {
        const q = ui.query.toLowerCase();
        list = list.filter(m => `${m.title} ${m.content}`.toLowerCase().includes(q));
    }
    list.sort((a, b) => a.firstMessage - b.firstMessage);
    const groups = [];
    for (const m of list) {
        const key = m.chapter || m.scene || '';
        const last = groups[groups.length - 1];
        if (last && last.key === key) last.items.push(m);
        else groups.push({ key, items: [m] });
    }
    const threads = listMemories(state, { includeArchived: false }).filter(m => m.category === 'plot_threads' || m.category === 'promises');
    const open = threads.filter(m => m.state === 'open' || !m.state);
    const closed = threads.filter(m => m.state && m.state !== 'open');
    return `<div class="rm-timeline-wrap rm-scroll">
        <div class="rm-row rm-row--wrap rm-tl-tools">
            <select class="rm-select" data-tl-char aria-label="${escapeHtml(t('tl.character'))}"><option value="">${escapeHtml(t('tl.allCharacters'))}</option>${chars.map(n => `<option ${n === ui.timelineChar ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>
            <label class="rm-check"><input type="checkbox" data-tl-all ${ui.timelineAll ? 'checked' : ''}> ${escapeHtml(t('tl.allCategories'))}</label>
        </div>
        ${groups.length ? `<ol class="rm-timeline">${groups.map(g => `
            ${g.key ? `<li class="rm-tl-group">${icon('fa-clapperboard')} ${escapeHtml(g.key)}</li>` : ''}
            ${g.items.map(m => `<li class="rm-tl-item${m.state === 'open' ? ' is-open' : ''}">
                <button class="rm-tl-dot" data-jump="${m.firstMessage}" title="${escapeHtml(t('btn.toMessage', { n: m.firstMessage }))}"></button>
                <div class="rm-tl-body">
                    <div class="rm-tl-meta"><button class="rm-link" data-jump="${m.firstMessage}">#${m.firstMessage}</button>${m.inGameDate ? ` · ${icon('fa-calendar')} ${escapeHtml(m.inGameDate)}` : ''} · ${escapeHtml(catLabel(m.category))}${m.state === 'open' ? ` · <span class="rm-accent-text">${escapeHtml(t('tl.openThread'))}</span>` : ''}</div>
                    <b class="rm-tl-title" data-open="${m.id}" role="button" tabindex="0">${escapeHtml(m.title)}</b>
                    <div class="rm-muted">${escapeHtml(truncate(m.content, 180))}</div>
                </div></li>`).join('')}`).join('')}</ol>` : `<div class="rm-empty">${icon('fa-timeline')}<p>${escapeHtml(t('tl.empty'))}</p></div>`}
        <div class="rm-arcs">
            <div class="rm-block"><div class="rm-label">${icon('fa-route')} ${escapeHtml(t('tl.openArcs'))} (${open.length})</div>${open.map(m => `<div class="rm-arc" data-open="${m.id}" role="button" tabindex="0"><b>${escapeHtml(m.title)}</b><span class="rm-muted">${escapeHtml(truncate(m.content, 100))}</span></div>`).join('') || `<span class="rm-muted">—</span>`}</div>
            <div class="rm-block"><div class="rm-label">${icon('fa-flag-checkered')} ${escapeHtml(t('tl.closedArcs'))} (${closed.length})</div>${closed.map(m => `<div class="rm-arc is-closed" data-open="${m.id}" role="button" tabindex="0"><b>${escapeHtml(m.title)}</b><span class="rm-tag rm-state-${m.state}">${escapeHtml(t(`state.${m.state}`))}</span></div>`).join('') || `<span class="rm-muted">—</span>`}</div>
        </div>
    </div>`;
}

// ── Summary tab ──

function renderSummaryTab(state) {
    const sum = state.summary;
    const meta = sum.sceneMeta || {};
    const history = (sum.history || []).map((h, i) => `<details class="rm-version"><summary>${new Date(h.ts).toLocaleString()} · ${h.message >= 0 ? '#' + h.message : '—'} · ${escapeHtml(h.reason || '')}</summary><div class="rm-version-text">${escapeHtml(h.story || '')}</div><button class="rm-btn-sm" data-sum-restore="${i}">${icon('fa-clock-rotate-left')} ${escapeHtml(t('btn.restoreVersion'))}</button></details>`).join('');
    return `<div class="rm-summary rm-scroll">
        <div class="rm-sum-grid">
            <div class="rm-block">
                <div class="rm-row"><div class="rm-label rm-grow">${escapeHtml(t('sum.story'))} <span class="rm-muted">· ${formatNumber(roughTokens(sum.story))} / ${formatNumber(cfg('storyBudget'))} ${escapeHtml(t('unit.tok'))}</span></div>
                <label class="rm-check" title="${escapeHtml(t('sum.lockHint'))}"><input type="checkbox" data-sum-lock ${sum.locked ? 'checked' : ''}> ${icon('fa-lock')} ${escapeHtml(t('sum.lock'))}</label></div>
                <textarea class="rm-input rm-sum-text" data-sum="story" rows="10">${escapeHtml(sum.story)}</textarea>
            </div>
            <div class="rm-block">
                <div class="rm-label">${escapeHtml(t('sum.scene'))} <span class="rm-muted">· ${formatNumber(roughTokens(sum.scene))} / ${formatNumber(cfg('shortTermBudget'))} ${escapeHtml(t('unit.tok'))}</span></div>
                <textarea class="rm-input rm-sum-text" data-sum="scene" rows="5">${escapeHtml(sum.scene)}</textarea>
                <div class="rm-tags">${meta.location ? `<span class="rm-tag">${icon('fa-location-dot')} ${escapeHtml(meta.location)}</span>` : ''}${meta.time ? `<span class="rm-tag">${icon('fa-clock')} ${escapeHtml(meta.time)}</span>` : ''}${(meta.present || []).map(p => `<span class="rm-pill">${escapeHtml(p)}</span>`).join('')}${meta.ended ? `<span class="rm-tag rm-tag--accent">${escapeHtml(t('sum.sceneEnded'))}</span>` : ''}</div>
                <div class="rm-label rm-mt">${escapeHtml(t('sum.protected'))}</div>
                <div class="rm-muted rm-small">${escapeHtml(t('sum.protectedHint'))}</div>
                <ul class="rm-facts">${(sum.protectedFacts || []).map((f, i) => `<li><span>${escapeHtml(f)}</span><button class="rm-icon-btn" data-fact-del="${i}" aria-label="${escapeHtml(t('btn.delete'))}">${icon('fa-xmark')}</button></li>`).join('')}</ul>
                <div class="rm-row"><input class="rm-input" data-fact-new placeholder="${escapeHtml(t('sum.addFact'))}"><button class="rm-btn-sm" data-act="fact-add">${icon('fa-plus')}</button></div>
            </div>
        </div>
        <div class="rm-detail-actions">
            <button class="rm-btn rm-btn--accent" data-act="sum-save">${icon('fa-check')} ${escapeHtml(t('btn.save'))}</button>
            <button class="rm-btn" data-act="sum-regen">${icon('fa-wand-magic-sparkles')} ${escapeHtml(t('btn.regenerate'))}</button>
            <span class="rm-flex"></span>
            <span class="rm-muted rm-small">${escapeHtml(t('sum.updated'))}: ${sum.lastMessage >= 0 ? '#' + sum.lastMessage : '—'} · ${escapeHtml(timeAgo(sum.updatedAt))}</span>
        </div>
        <div class="rm-block"><div class="rm-label">${escapeHtml(t('sum.history'))} (${(sum.history || []).length})</div>${history || `<span class="rm-muted">—</span>`}</div>
    </div>`;
}

// ── Inspector tab ──

function renderInspectorTab(state) {
    const ins = getInspection();
    if (!ins) {
        return `<div class="rm-scroll rm-inspector"><div class="rm-empty">${icon('fa-magnifying-glass-chart')}<p>${escapeHtml(t('insp.empty'))}</p></div>
        <div class="rm-block"><div class="rm-label">${escapeHtml(t('insp.summaryPreview'))}</div><pre class="rm-pre">${escapeHtml(buildSummaryText(state) || '—')}</pre></div></div>`;
    }
    const rows = (list, withTokens = true) => list.map(r => `<div class="rm-insp-row"${r.id ? ` data-open="${r.id}" role="button" tabindex="0"` : ''}><b>${escapeHtml(r.title)}</b><span class="rm-muted">${escapeHtml(r.reason)}</span>${withTokens && r.tokens ? `<span class="rm-tag">${formatNumber(r.tokens)} ${escapeHtml(t('unit.tok'))}</span>` : ''}</div>`).join('');
    const memTokens = (ins.memories || []).reduce((a, m) => a + (m.tokens || 0), 0);
    const loreTokens = (ins.lorebook || []).reduce((a, m) => a + (m.tokens || 0), 0);
    const total = (ins.summary?.tokens || 0) + memTokens + loreTokens;
    const budget = settings().totalBudget || 3500;
    return `<div class="rm-scroll rm-inspector">
        <div class="rm-muted rm-small">${escapeHtml(t('insp.lastGen'))}: ${escapeHtml(timeAgo(ins.ts))} · ${escapeHtml(t('insp.engine'))}: ${escapeHtml(t(ins.engine === 'smart' ? 'opt.engineSmart' : 'opt.engineLorebook'))}</div>
        <div class="rm-level"><div class="rm-level-head"><span>${escapeHtml(t('insp.total'))}</span><span class="rm-muted">${formatNumber(total)} / ${formatNumber(budget)} ${escapeHtml(t('unit.tok'))}</span></div><div class="rm-bar"><i style="width:${Math.min(100, Math.round(total / budget * 100))}%"></i></div></div>
        <div class="rm-block"><div class="rm-label">${escapeHtml(t('insp.summary'))} · ${formatNumber(ins.summary?.tokens || 0)} ${escapeHtml(t('unit.tok'))}</div><pre class="rm-pre">${escapeHtml(ins.summary?.text || '—')}</pre></div>
        ${ins.engine === 'smart' ? `<div class="rm-block"><div class="rm-label">${escapeHtml(t('insp.injected'))} (${(ins.memories || []).length})</div>${rows(ins.memories || []) || `<span class="rm-muted">—</span>`}</div>
        <details class="rm-block"><summary class="rm-label">${escapeHtml(t('insp.skipped'))} (${(ins.skipped || []).length})</summary>${rows(ins.skipped || [], false)}</details>` : ''}
        <div class="rm-block"><div class="rm-label">${escapeHtml(t('insp.lorebook'))} (${(ins.lorebook || []).length})</div>${rows(ins.lorebook || []) || `<span class="rm-muted">${escapeHtml(t('insp.noLore'))}</span>`}</div>
    </div>`;
}

// ── Backups tab ──

function renderBackupsTab(state) {
    const integrity = checkIntegrity(state);
    const st = state.stats || {};
    return `<div class="rm-scroll rm-backups">
        <div class="rm-row rm-row--wrap">
            <button class="rm-btn rm-btn--accent" data-act="backup-now">${icon('fa-floppy-disk')} ${escapeHtml(t('btn.backupNow'))}</button>
            <button class="rm-btn" data-act="undo">${icon('fa-rotate-left')} ${escapeHtml(t('btn.undo'))}</button>
            <button class="rm-btn" data-act="export-json">${icon('fa-file-arrow-down')} ${escapeHtml(t('btn.exportJson'))}</button>
            <button class="rm-btn" data-act="import-json">${icon('fa-file-arrow-up')} ${escapeHtml(t('btn.importJson'))}</button>
            <button class="rm-btn" data-act="export-lorebook">${icon('fa-book')} ${escapeHtml(t('btn.exportLorebook'))}</button>
        </div>
        <div class="rm-note ${integrity.ok ? 'is-ok' : 'is-warn'}">${icon(integrity.ok ? 'fa-circle-check' : 'fa-triangle-exclamation')} ${escapeHtml(integrity.ok ? t('integrity.ok') : t('integrity.broken', { from: integrity.batch?.from ?? '?', to: integrity.batch?.to ?? '?' }))}
            ${integrity.ok ? '' : `<button class="rm-btn-sm" data-act="fix-desync">${escapeHtml(t('btn.recalculate'))}</button>`}</div>
        <div class="rm-stats-mini">
            <div><span>${escapeHtml(t('stats.chatCalls'))}</span><b>${formatNumber(st.calls)}</b></div>
            <div><span>${escapeHtml(t('stats.prompt'))}</span><b>${formatNumber(st.promptTokens)}</b></div>
            <div><span>${escapeHtml(t('stats.completion'))}</span><b>${formatNumber(st.completionTokens)}</b></div>
            <div><span>${escapeHtml(t('stats.batches'))}</span><b>${formatNumber(state.batches.length)}</b></div>
        </div>
        <div class="rm-label">${escapeHtml(t('backup.list'))}</div>
        <div class="rm-backup-list"><div class="rm-muted">${icon('fa-spinner', 'fa-spin')}</div></div>
    </div>`;
}

async function loadBackups() {
    const list = await listSnapshots();
    if (!$modal || ui.tab !== 'backups') return;
    const html = list.length ? list.map(s => `<div class="rm-backup">
        <div class="rm-grow"><b>${escapeHtml(s.label || '—')}</b><div class="rm-muted rm-small">${new Date(s.ts).toLocaleString()} · ${escapeHtml(t(`backup.type.${s.type}`))} · ${escapeHtml(t('panel.entries', { n: s.count }))}${s.lastProcessed >= 0 ? ` · #${s.lastProcessed}` : ''}</div></div>
        <button class="rm-btn-sm" data-snap-restore="${escapeHtml(s.key)}">${icon('fa-clock-rotate-left')} <span class="rm-hide-xs">${escapeHtml(t('btn.restore'))}</span></button>
        <button class="rm-btn-sm rm-danger" data-snap-del="${escapeHtml(s.key)}" aria-label="${escapeHtml(t('btn.delete'))}">${icon('fa-trash')}</button>
    </div>`).join('') : `<div class="rm-muted">${escapeHtml(t('backup.none'))}</div>`;
    $modal.find('.rm-backup-list').html(html);
}

// ───────────────────────────── Interaction ─────────────────────────────

function changed(reason = 'manager') {
    saveState();
    emitChange(reason);
    handlers.onMemoryChanged?.();
}

function parseForm(form) {
    const fd = new FormData(form);
    const get = k => String(fd.get(k) ?? '').trim();
    return {
        title: get('title'),
        category: get('category'),
        content: get('content'),
        importance: Number(get('importance')) || 3,
        certainty: get('certainty'),
        state: get('state') || null,
        keys: asArray(get('keys')),
        secondaryKeys: asArray(get('secondaryKeys')),
        knownBy: asArray(get('knownBy')),
        participants: asArray(get('participants')),
        scene: get('scene'),
        inGameDate: get('inGameDate'),
        pinned: fd.get('pinned') === 'on',
        locked: fd.get('locked') === 'on',
        ...(fd.has('sources') ? { sources: [get('sources')] } : {}),
    };
}

async function confirm(text) {
    const c = ctx();
    return !!(await c.callGenericPopup(escapeHtml(text), c.POPUP_TYPE.CONFIRM));
}

export async function jumpToMessage(id) {
    const n = Number(id);
    if (!Number.isInteger(n)) return;
    const mobile = window.matchMedia('(max-width: 768px)').matches;
    if (mobile) closeManager();
    const find = () => document.querySelector(`#chat .mes[mesid="${n}"]`);
    let el = find();
    if (!el) {
        try { await ctx().executeSlashCommandsWithOptions(`/chat-jump ${n}`, { showOutput: false }); } catch { /* ignore */ }
        el = find();
    }
    if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('rm-flash');
        setTimeout(() => el.classList.remove('rm-flash'), 2000);
    } else {
        toastr.info(t('toast.messageNotLoaded', { n }), 'Reminara');
    }
}

const searchDebounced = debounce(() => render(), 200);

function bind() {
    const $m = $modal;
    $m.on('click', e => { if (e.target === $m[0]) closeManager(); });
    $m.on('keydown', e => {
        if (e.key === 'Escape') {
            if ($('dialog[open]').length) return;
            e.stopPropagation();
            if (ui.editing) { ui.editing = null; render(); } else closeManager();
        }
    });
    $m.on('input', '.rm-search input', function () { ui.query = this.value; searchDebounced(); });
    $m.on('click', '[data-tab]', function () { ui.tab = this.dataset.tab; ui.editing = null; render(); });
    $m.on('click', '[data-filter]', function () { ui.filter = this.dataset.filter; render(); });
    $m.on('change', '[data-sort]', function () { ui.sort = this.value; render(); });
    $m.on('change', '[data-tl-char]', function () { ui.timelineChar = this.value; render(); });
    $m.on('change', '[data-tl-all]', function () { ui.timelineAll = this.checked; render(); });

    $m.on('click keydown', '.rm-mem', function (e) {
        if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
        if ($(e.target).is('.rm-pick')) return;
        if (ui.bulk) {
            const id = this.dataset.id;
            ui.picked.has(id) ? ui.picked.delete(id) : ui.picked.add(id);
            render();
            return;
        }
        ui.selectedId = this.dataset.id;
        ui.editing = null;
        ui.detailOpen = true;
        render();
    });
    $m.on('change', '.rm-pick', function () {
        const id = this.dataset.pick;
        this.checked ? ui.picked.add(id) : ui.picked.delete(id);
        render();
    });
    $m.on('change', '[data-act-change="pick-all"]', function () {
        const list = filteredMemories(getChatState());
        ui.picked = this.checked ? new Set(list.map(m => m.id)) : new Set();
        render();
    });
    $m.on('click keydown', '[data-open]', function (e) {
        if (e.type === 'keydown' && e.key !== 'Enter') return;
        ui.tab = 'memories';
        ui.selectedId = this.dataset.open;
        ui.filter = getMemory(this.dataset.open)?.status === 'archived' ? 'archived' : 'all';
        ui.detailOpen = true;
        ui.editing = null;
        render();
    });
    $m.on('click', '[data-jump]', function () { jumpToMessage(this.dataset.jump); });
    $m.on('click', '[data-resolve]', function () {
        const state = getChatState();
        const c = state.conflicts.find(x => x.id === this.dataset.resolve);
        if (c) c.resolved = true;
        changed('conflict');
    });

    $m.on('click', '[data-mem-act]', async function () {
        const state = getChatState();
        const m = getMemory(ui.selectedId, state);
        if (!m) return;
        const act = this.dataset.memAct;
        if (act === 'edit') { ui.editing = m.id; render(); return; }
        if (act === 'pin') updateMemory(m.id, { pinned: !m.pinned }, {}, state);
        if (act === 'lock') updateMemory(m.id, { locked: !m.locked }, {}, state);
        if (act === 'archive') updateMemory(m.id, { status: m.status === 'archived' ? 'active' : 'archived' }, { reason: t('reason.manual'), actor: 'user' }, state);
        if (act === 'delete') {
            if (!(await confirm(t('confirm.deleteMemory', { title: m.title })))) return;
            removeMemory(m.id, state);
            ui.selectedId = null;
            ui.detailOpen = false;
        }
        changed();
    });

    $m.on('click', '[data-bulk]', async function () {
        const state = getChatState();
        const ids = [...ui.picked].filter(id => state.memories[id]);
        const act = this.dataset.bulk;
        if (!ids.length) return;
        if (act === 'delete' && !(await confirm(t('confirm.deleteMany', { n: ids.length })))) return;
        for (const id of ids) {
            if (act === 'delete') removeMemory(id, state);
            else if (act === 'lock') updateMemory(id, { locked: true }, {}, state);
            else if (act === 'unlock') updateMemory(id, { locked: false }, {}, state);
            else if (act === 'pin') updateMemory(id, { pinned: true }, {}, state);
            else if (act === 'archive') updateMemory(id, { status: 'archived' }, { reason: t('reason.manual'), actor: 'user' }, state);
            else if (act === 'restore') updateMemory(id, { status: 'active' }, {}, state);
        }
        ui.picked.clear();
        changed('bulk');
    });
    $m.on('change', '[data-bulk-cat]', function () {
        if (!this.value) return;
        const state = getChatState();
        for (const id of ui.picked) if (state.memories[id]) updateMemory(id, { category: this.value }, { reason: t('reason.manual'), actor: 'user' }, state);
        ui.picked.clear();
        changed('bulk');
    });

    $m.on('submit', '.rm-editor', function (e) {
        e.preventDefault();
        const data = parseForm(this);
        if (!data.title || !data.content) return;
        const state = getChatState();
        const id = this.dataset.editor;
        if (id === 'new') {
            const m = createManualMemory(data);
            ui.selectedId = m.id;
        } else {
            updateMemory(id, data, { reason: t('reason.manual'), actor: 'user' }, state);
            ui.selectedId = id;
        }
        ui.editing = null;
        ui.detailOpen = true;
        changed('edit');
        toastr.success(t('toast.saved'), 'Reminara', { timeOut: 1500 });
    });

    // Summary tab
    $m.on('change', '[data-sum-lock]', function () {
        getChatState().summary.locked = this.checked;
        changed('summary');
    });
    $m.on('click', '[data-fact-del]', function () {
        getChatState().summary.protectedFacts.splice(Number(this.dataset.factDel), 1);
        changed('summary');
    });
    $m.on('keydown', '[data-fact-new]', function (e) { if (e.key === 'Enter') { e.preventDefault(); actionsMap['fact-add'](); } });
    $m.on('click', '[data-sum-restore]', async function () {
        const state = getChatState();
        const h = state.summary.history[Number(this.dataset.sumRestore)];
        if (!h || !(await confirm(t('confirm.restoreSummary')))) return;
        state.summary.history.unshift({ ts: Date.now(), story: state.summary.story, scene: state.summary.scene, message: state.summary.lastMessage, reason: 'before restore' });
        state.summary.story = h.story || '';
        if (h.scene) state.summary.scene = h.scene;
        changed('summary');
    });

    // Backups tab
    $m.on('click', '[data-snap-restore]', async function () {
        if (!(await confirm(t('confirm.restoreBackup')))) return;
        await restoreSnapshot(this.dataset.snapRestore);
        handlers.onMemoryChanged?.();
        toastr.success(t('toast.restored'), 'Reminara');
    });
    $m.on('click', '[data-snap-del]', async function () {
        await deleteSnapshot(this.dataset.snapDel);
        loadBackups();
    });

    $m.on('click', '[data-act]', async function (e) {
        const act = this.dataset.act;
        const fn = actionsMap[act] || handlers[act];
        if (!fn) return;
        e.preventDefault();
        try { await fn(this); } catch (err) { toastr.error(escapeHtml(err.message || err), 'Reminara'); }
    });
}

const actionsMap = {
    close: () => closeManager(),
    back: () => { ui.detailOpen = false; render(); },
    new: () => { ui.editing = 'new'; ui.detailOpen = true; render(); },
    'cancel-edit': () => { ui.editing = null; if (!ui.selectedId) ui.detailOpen = false; render(); },
    'bulk-toggle': () => { ui.bulk = !ui.bulk; ui.picked.clear(); render(); },
    'fact-add': () => {
        const input = $modal.find('[data-fact-new]');
        const v = String(input.val() || '').trim();
        if (!v) return;
        getChatState().summary.protectedFacts.push(v);
        changed('summary');
    },
    'sum-save': () => {
        const state = getChatState();
        const story = String($modal.find('[data-sum="story"]').val() ?? '');
        const scene = String($modal.find('[data-sum="scene"]').val() ?? '');
        if (story !== state.summary.story) {
            state.summary.history.unshift({ ts: Date.now(), story: state.summary.story, scene: state.summary.scene, message: state.summary.lastMessage, reason: 'manual edit' });
            state.summary.history.length = Math.min(state.summary.history.length, settings().keepSummaryHistory || 20);
        }
        state.summary.story = story;
        state.summary.scene = scene;
        state.summary.updatedAt = Date.now();
        changed('summary');
        toastr.success(t('toast.saved'), 'Reminara', { timeOut: 1500 });
    },
    'sum-regen': async () => {
        if (!(await confirm(t('confirm.regenerate')))) return;
        await regenerateSummary();
        handlers.onMemoryChanged?.();
    },
    'backup-now': async () => {
        await saveSnapshot(t('backup.manual'), 'manual');
        loadBackups();
        toastr.success(t('toast.backupSaved'), 'Reminara', { timeOut: 1500 });
    },
    undo: async () => {
        const s = await undoLast();
        handlers.onMemoryChanged?.();
        toastr[s ? 'success' : 'info'](s ? t('toast.undone', { label: s.label }) : t('toast.nothingToUndo'), 'Reminara');
    },
};

export { normalizeMemory, LANGUAGES };
