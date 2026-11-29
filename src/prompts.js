// Reminara — default prompts. Every prompt can be overridden in settings (prompts.<id>).
// Placeholders are written as {{name}} and filled by fillPrompt().

import { settings } from './settings.js';

export const PROMPT_IDS = ['system', 'analyze', 'regenerate', 'translate', 'compress', 'consolidate'];

export const DEFAULT_PROMPTS = {
    system: `You are Reminara, a meticulous memory keeper for a long-running roleplay.
You read roleplay messages and maintain the story's memory: a running summary and a set of structured memory entries (a lorebook).
Strict rules:
- Record ONLY what actually happened or was said in the provided messages. Never invent facts, names, motives or outcomes.
- Separate past from present: when something changes, update the existing memory and describe the evolution instead of creating a duplicate.
- Distinguish confirmed facts from assumptions, rumors and lies. Spoken words are not the same as inner thoughts; a lie told by a character is recorded as a lie.
- Track who witnessed or knows each fact. Characters who were absent do not know what happened.
- Prefer meaningful, story-relevant details over trivia. Skip repetitive or ephemeral details.
- Always answer with a single valid JSON object and nothing else.`,

    analyze: `## Roleplay
Participants: {{participants}}
User's character: {{user}}

## Current memory
### Story summary (long-range plot)
{{story}}

### Current scene (short-term)
{{scene}}

### Existing memory entries
Each line: [id] category | title | state | known by | content
{{memories}}

## New messages to process ({{range}})
{{messages}}

## Task
Update the memory using ONLY the new messages above.
{{tasks}}

Available categories (use the id):
{{categories}}

Rules for entries:
- "create" only for genuinely new, significant information with importance >= {{minImportance}} (1 = trivial, 5 = critical to the story).
- If an existing entry covers the subject, use "update" with the full new content. Describe how things changed (e.g. "Was distrustful; after the trials they grew close; now in love").
- Never touch entries marked [locked]. Do not recreate them either.
- "merge" duplicates or near-duplicates into one entry; "archive" entries that became irrelevant or obsolete.
- Content: {{maxWords}} words max, third person, self-contained, no speculation beyond what is stated.
- keys: 2-6 primary activation keywords in {{lorebookLanguage}} as they appear in the roleplay (names, nicknames, alternative spellings, places, objects). {{regexHint}}
- secondaryKeys: optional extra context words.
- knownBy: names of characters who know this fact (witnesses, those told). participants: who took part.
- certainty: "confirmed" | "assumption" | "rumor" | "lie".
- state (promises, plot threads, goals, secrets only): "open" | "resolved" | "fulfilled" | "broken" | "revealed".
- sources: message numbers (#) that support the entry. Every create/update MUST cite at least one message from the new messages.
- scene: short name of the scene or chapter where it happened. inGameDate: in-world date/time if explicitly known, else "".
- Write titles, content and keywords in {{lorebookLanguage}}.

## Output JSON format
{
  "scene": { "summary": "…", "location": "…", "time": "…", "present": ["…"], "ended": false },
  "story": "…",
  "operations": [
    { "op": "create", "category": "events", "title": "…", "content": "…", "keys": ["…"], "secondaryKeys": [], "importance": 3, "certainty": "confirmed", "state": null, "knownBy": ["…"], "participants": ["…"], "sources": [12], "scene": "…", "inGameDate": "" },
    { "op": "update", "id": "m…", "content": "…", "title": "…", "state": "fulfilled", "knownBy": ["…"], "sources": [15], "reason": "what changed" },
    { "op": "merge", "ids": ["m…", "m…"], "title": "…", "content": "…", "keys": ["…"], "reason": "…" },
    { "op": "archive", "id": "m…", "reason": "…" }
  ],
  "contradictions": [ { "ids": ["m…"], "description": "what conflicts with what" } ],
  "significant": false
}
Omit keys that do not apply to the requested tasks. Use an empty array when there is nothing to change.`,

    regenerate: `## Roleplay
Participants: {{participants}}

## Messages
{{messages}}

## Task
Write a fresh story summary of everything above in {{summaryLanguage}}.
Keep causes and consequences, key decisions, relationship development, promises and unresolved threads.
Detail level: {{detail}}. Length: up to {{maxWords}} words.
Facts that must be preserved verbatim: {{protected}}
Reply with JSON: { "story": "…", "scene": { "summary": "…", "location": "…", "time": "…", "present": [] } }`,

    translate: `Translate the following roleplay memory data into {{targetLanguage}}.
Keep names consistent, adapt keywords to how they would appear in a {{targetLanguage}} roleplay (include inflection-friendly variants), keep ids unchanged.
Input JSON:
{{payload}}
Reply with JSON of the same shape: { "story": "…", "scene": "…", "entries": [ { "id": "…", "title": "…", "content": "…", "keys": ["…"] } ] }`,

    compress: `Shorten each memory entry to at most {{maxWords}} words without losing names, causes, consequences or the current state. Do not add anything.
Input JSON:
{{payload}}
Reply with JSON: { "entries": [ { "id": "…", "content": "…" } ] }`,

    consolidate: `Below are memory entries of a roleplay. Find entries that duplicate or heavily overlap each other, and entries that contradict each other.
Merge duplicates (keeping every unique detail and the most recent state). Report contradictions. Never merge entries marked [locked].
Entries:
{{memories}}
Reply with JSON: { "operations": [ { "op": "merge", "ids": ["…"], "title": "…", "content": "…", "keys": ["…"], "reason": "…" } ], "contradictions": [ { "ids": ["…"], "description": "…" } ] }`,
};

export function getPrompt(id) {
    const custom = settings().prompts?.[id];
    return (typeof custom === 'string' && custom.trim()) ? custom : DEFAULT_PROMPTS[id];
}

export function fillPrompt(template, vars) {
    return String(template).replace(/\{\{(\w+)\}\}/g, (m, key) => (key in vars ? String(vars[key] ?? '') : m));
}
