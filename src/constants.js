// Reminara — shared constants and default settings.

export const MODULE = 'reminara';
export const VERSION = '0.5.0';
export const META_KEY = 'reminara';
export const PROMPT_KEY_SUMMARY = 'reminara_summary';
export const PROMPT_KEY_MEMORIES = 'reminara_memories';
export const DATA_VERSION = 1;

/** Built-in memory categories. `id` is stable, labels come from i18n (`cat.<id>`). */
export const BUILTIN_CATEGORIES = [
    { id: 'events', icon: 'fa-bolt' },
    { id: 'relationships', icon: 'fa-heart' },
    { id: 'characters', icon: 'fa-user' },
    { id: 'locations', icon: 'fa-location-dot' },
    { id: 'items', icon: 'fa-gem' },
    { id: 'promises', icon: 'fa-handshake' },
    { id: 'secrets', icon: 'fa-user-secret' },
    { id: 'preferences', icon: 'fa-mug-hot' },
    { id: 'plot_threads', icon: 'fa-route' },
    { id: 'quotes', icon: 'fa-quote-left' },
    { id: 'emotional', icon: 'fa-face-smile' },
    { id: 'character_state', icon: 'fa-heart-pulse' },
    { id: 'world_facts', icon: 'fa-earth-europe' },
    { id: 'goals', icon: 'fa-bullseye' },
];

/** Categories whose memories have an open/closed lifecycle. */
export const STATEFUL_CATEGORIES = ['promises', 'plot_threads', 'goals', 'secrets'];
export const MEMORY_STATES = ['open', 'resolved', 'fulfilled', 'broken', 'revealed'];
export const CERTAINTY = ['confirmed', 'assumption', 'rumor', 'lie'];

export const MODES = ['summary', 'lorebook', 'hybrid'];

export const THEMES = {
    native: { accents: ['#E18A24', '#7FB069', '#6FA8DC', '#C27BA0'], fonts: null },
    moonlit: {
        accents: ['#D8C08A', '#9FB2E8', '#E3A6B8', '#A9D3B6'],
        fonts: 'family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&family=Inter:wght@400;500;600',
    },
    herbarium: {
        accents: ['#3F6B4F', '#9A4A2A', '#3D5A80', '#6B4F7A'],
        fonts: 'family=Spectral:ital,wght@0,400;0,600;1,400&family=Manrope:wght@400;500;600;700',
    },
    synapse: {
        accents: ['#5CE1E6', '#A78BFA', '#7EE787', '#F2CC60'],
        fonts: 'family=IBM+Plex+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;700',
    },
};

/** Settings that can be overridden per chat (Memory → "this chat" scope). */
export const CHAT_OVERRIDABLE = [
    'mode', 'autoEvery', 'autoTokens', 'detectSceneEnd', 'detectEvents', 'confirmChanges',
    'summaryLanguage', 'lorebookLanguage', 'summaryLength', 'summaryDetail', 'shortTermBudget',
    'storyBudget', 'longTermBudget', 'injectionEngine',
];

export const DEFAULT_SETTINGS = Object.freeze({
    settingsVersion: 1,
    enabledGlobally: true,
    autoEnableNewChats: false,
    // UI
    uiLanguage: 'auto',
    theme: 'native',
    accent: '',
    showIndicator: true,
    notifications: 'important', // all | important | off
    // Memory
    mode: 'hybrid',
    shortTermBudget: 500,
    storyBudget: 1500,
    longTermBudget: 1500,
    totalBudget: 3500,
    summaryLength: 350, // words for story summary
    sceneLength: 120, // words for scene summary
    summaryDetail: 'normal', // brief | normal | detailed
    summaryPosition: 0, // extension_prompt_types.IN_PROMPT
    summaryDepth: 4,
    summaryRole: 0,
    summaryTemplate: '[Story so far]\n{{story}}\n\n[Current scene]\n{{scene}}',
    keepSummaryHistory: 20,
    importanceThreshold: 2, // memories below this are not created
    maxEntryWords: 90,
    // Lorebook
    injectionEngine: 'lorebook', // lorebook | smart
    lorebookPosition: 0, // world_info_position.before
    lorebookDepth: 4,
    lorebookNamePattern: 'Reminara · {{char}} · {{date}}',
    useRegexKeys: true,
    annotateAwareness: true,
    awarenessFilter: true,
    archiveAfterMessages: 0, // 0 = never auto-archive
    categories: Object.fromEntries(BUILTIN_CATEGORIES.map(c => [c.id, true])),
    customCategories: [], // [{id, label, description}]
    // Smart retrieval
    smartScanDepth: 6,
    smartSemantic: true,
    smartMaxEntries: 12,
    smartPosition: 1, // IN_CHAT
    smartDepth: 3,
    dedupeWithSummary: true,
    // Language
    summaryLanguage: 'auto',
    lorebookLanguage: 'auto',
    // Automation
    autoEvery: 12,
    autoTokens: 0,
    detectSceneEnd: true,
    detectEvents: true,
    confirmChanges: false,
    batchMessages: 30,
    batchTokens: 6000,
    retries: 2,
    onDesync: 'ask', // ask | auto | ignore
    snapshotsKept: 8,
    autoBackup: true,
    // Generation
    connection: 'current', // current | profile
    profileId: '',
    temperature: 0.4,
    maxTokens: 2000,
    memoryContextBudget: 2500, // tokens of existing memories sent to the analyzer
    prompts: {}, // custom prompt overrides: { analyze, story, scene, translate, compress, consolidate }
    // Logs and stats
    log: [],
    stats: { calls: 0, errors: 0, promptTokens: 0, completionTokens: 0, since: 0 },
});

/** Language catalogue used for selects and prompt instructions. */
export const LANGUAGES = {
    ru: 'Русский', en: 'English', uk: 'Українська', be: 'Беларуская', de: 'Deutsch', fr: 'Français',
    es: 'Español', it: 'Italiano', pt: 'Português', pl: 'Polski', cs: 'Čeština', tr: 'Türkçe',
    ja: '日本語', zh: '中文', ko: '한국어', ar: 'العربية', he: 'עברית', kk: 'Қазақша',
};
