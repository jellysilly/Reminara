// Reminara — LLM access: current ST connection or a Connection Manager profile; retries, JSON, stats.

import { settings, saveSettings, logError } from './settings.js';
import { getChatState } from './state.js';
import { countTokens, ctx, parseJsonLoose, sleep } from './utils.js';

/** Lists Connection Manager profiles usable for memory processing. */
export function listProfiles() {
    try {
        const c = ctx();
        if (c.extensionSettings?.disabledExtensions?.includes('connection-manager')) return [];
        const profiles = c.extensionSettings?.connectionManager?.profiles || [];
        return profiles.map(p => ({ id: p.id, name: p.name, api: p.api, model: p.model }));
    } catch {
        return [];
    }
}

export function describeConnection() {
    const s = settings();
    if (s.connection === 'profile' && s.profileId) {
        const p = listProfiles().find(x => x.id === s.profileId);
        if (p) return `${p.name}${p.model ? ' · ' + p.model : ''}`;
    }
    const c = ctx();
    let model = '';
    try {
        model = c.mainApi === 'openai' ? c.getChatCompletionModel?.() : (c.onlineStatus || '');
    } catch { /* ignore */ }
    return `ST · ${c.mainApi || 'api'}${model && model !== 'no_connection' ? ' · ' + model : ''}`;
}

async function rawRequest(messages, { maxTokens, temperature, signal }) {
    const s = settings();
    const c = ctx();
    if (s.connection === 'profile' && s.profileId) {
        const svc = c.ConnectionManagerRequestService;
        if (!svc) throw new Error('Connection Manager is not available in this SillyTavern version');
        const override = {};
        if (Number.isFinite(Number(temperature))) override.temperature = Number(temperature);
        const result = await svc.sendRequest(s.profileId, messages, maxTokens, {
            stream: false,
            signal,
            extractData: true,
            includePreset: true,
            includeInstruct: true,
        }, override);
        const text = typeof result === 'string' ? result : (result?.content ?? '');
        return String(text);
    }
    if (typeof c.generateRaw !== 'function') throw new Error('generateRaw is not available');
    const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
    const rest = messages.filter(m => m.role !== 'system');
    const prompt = rest.length === 1 ? rest[0].content : rest;
    return String(await c.generateRaw({
        prompt,
        systemPrompt: system,
        responseLength: maxTokens,
        trimNames: false,
    }) ?? '');
}

function bumpStats(promptTokens, completionTokens, error = false) {
    const s = settings();
    s.stats.calls = (s.stats.calls || 0) + 1;
    s.stats.promptTokens = (s.stats.promptTokens || 0) + promptTokens;
    s.stats.completionTokens = (s.stats.completionTokens || 0) + completionTokens;
    saveSettings();
    const state = getChatState(false);
    if (state) {
        state.stats.calls += 1;
        state.stats.promptTokens += promptTokens;
        state.stats.completionTokens += completionTokens;
        if (error) state.stats.errors += 1;
    }
}

let queue = Promise.resolve();

/**
 * Sends a request. Requests are serialised to avoid conflicting concurrent memory calls.
 * @param {{role:string, content:string}[]} messages
 * @param {{json?: boolean, validate?: (v:any)=>string|null, maxTokens?: number, temperature?: number, retries?: number, signal?: AbortSignal, task?: string}} opts
 */
export function request(messages, opts = {}) {
    const run = () => doRequest(messages, opts);
    const p = queue.then(run, run);
    queue = p.catch(() => { });
    return p;
}

async function doRequest(messages, opts) {
    const s = settings();
    const retries = opts.retries ?? s.retries ?? 2;
    const maxTokens = opts.maxTokens ?? s.maxTokens;
    const temperature = opts.temperature ?? s.temperature;
    const promptTokens = await countTokens(messages.map(m => m.content).join('\n'));
    let lastError = null;
    let attemptMessages = messages;

    for (let attempt = 0; attempt <= retries; attempt++) {
        if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        let text = '';
        try {
            text = await rawRequest(attemptMessages, { maxTokens, temperature, signal: opts.signal });
            const completionTokens = await countTokens(text);
            if (!text.trim()) throw new Error('Empty response from model');
            if (!opts.json) {
                bumpStats(promptTokens, completionTokens);
                return text.replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();
            }
            const data = parseJsonLoose(text);
            const problem = opts.validate ? opts.validate(data) : null;
            if (problem) throw new Error(`Invalid structure: ${problem}`);
            bumpStats(promptTokens, completionTokens);
            return data;
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            lastError = err;
            bumpStats(promptTokens, 0, true);
            logError(`${opts.task || 'request'} (attempt ${attempt + 1})`, err);
            if (opts.json && text) {
                // Ask the model to repair its own output on the next attempt.
                attemptMessages = [...messages,
                    { role: 'assistant', content: text.slice(0, 6000) },
                    { role: 'user', content: `Your previous reply was not valid for the required format (${err.message}). Reply again with ONLY the corrected JSON object, no commentary.` }];
            }
            if (attempt < retries) await sleep(1200 * (attempt + 1));
        }
    }
    throw lastError || new Error('Request failed');
}
