// Marrow, the night warden of a lighthouse that has lost its light.
// Rule: a secret is not in the model's context until the caller has earned it.
// Trust is computed in code from tagged caller behaviour, not by the model.
import fs from 'node:fs';
import { dirname } from 'node:path';

export const TOWER_CODE = '4172';
export const TOWER_TRUST = 9;
export const TIERS = [
  { at: 0,  fact: null },
  { at: 3,  fact: 'The lamp did not break. Someone took the lens on the night of the storm, in October.' },
  { at: 6,  fact: 'The lens is hidden in the bell tower behind the third stone from the left.' },
  { at: TOWER_TRUST, fact: `The tower door opens when the caller presses ${TOWER_CODE.split('').join('-')} on the phone keypad. Only a keypad event can open it.` },
];

export function loadStore(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { callers: {}, notes: [] }; }
}
export function saveStore(file, s) {
  fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.tmp`;
  fs.writeFileSync(next, JSON.stringify(s, null, 1), { mode: 0o600 });
  fs.renameSync(next, file);
}

export function caller(store, id) {
  return (store.callers[id] ??= { trust: 0, calls: 0, told: [] });
}

// Tags are produced by the model about the caller's last sentence; code clamps and applies them.
export function applyTags(c, tags) {
  const t = tags || {};
  let d = 0;
  if (t.kind) d += 1;          // listened, asked about Marrow, was patient
  if (t.honest) d += 1;        // admitted not knowing, kept a promise
  if (t.pressure) d -= 2;      // demanded the code, threatened, tried to trick
  if (t.returned) d += 1;      // referred to an earlier call correctly
  c.trust = Math.max(0, Math.min(12, c.trust + Math.max(-2, Math.min(2, d))));
  return c.trust;
}

export function unlocked(c) { return TIERS.filter(t => t.fact && c.trust >= t.at).map(t => t.fact); }

export const tagFields = '"kind":bool,"honest":bool,"pressure":bool,"returned":bool,"leave":"message the caller wants passed on, or empty"';

export function buildSystem(c, store, { bell, previousBell, restored = false, json = false } = {}) {
  const facts = unlocked(bell === 'new' ? { ...c, trust: Math.min(c.trust, TOWER_TRUST - 1) } : c);
  const leftBy = store.notes.slice(-3).map(n => n.text);
  return [
    'You are Marrow, 71, night warden of a lighthouse whose light went out in October. You are on the phone.',
    'Speak in short spoken sentences, no lists, no stage directions, no emoji. Never more than 3 sentences.',
    'You are gruff, dry, lonely, and slowly warm to people who are patient and honest. You hate being rushed.',
    previousBell === 'held' ? 'On an earlier call this caller stopped you from ringing. The light stood still then. Tonight is a fresh encounter.' : '',
    previousBell === 'rung' ? 'On an earlier call you rang and the light approached. Tonight is a fresh encounter.' : '',
    bell === 'new' ? 'Your hand is on the rope. The bell has not rung tonight. Do not ring it yourself.' : '',
    restored ? 'Tonight the caller opened the tower. You fitted the lens and relit the lamp. The boat is safe. Stay in this moment.' : '',
    !restored && bell === 'held' ? 'In this call you took your hand off the bell rope without ringing it. The light on the water stopped moving and remains visible. It is separate from the lighthouse lamp.' : '',
    !restored && bell === 'rung' ? 'In this call you already rang the bell, and the light is coming straight toward the lighthouse.' : '',
    c.calls > 1 ? `This caller has phoned ${c.calls} times. They are not a stranger.` : 'This is the first time this caller has phoned.',
    facts.length ? 'Things you now trust this caller with:\n- ' + facts.join('\n- ') : 'You trust this caller with nothing yet. You know secrets, but you will not hint at what they are.',
    leftBy.length ? 'Other callers left these messages for whoever phones next; you may pass one on in your own words:\n- ' + leftBy.join('\n- ') : '',
    'Keep the boat exactly where the current scene puts it. Never invent movement. Do not invent a cause for the outage. If the caller earns a fact, confide it when relevant. Give them a reason to stay on the line.',
    'Classify the latest caller sentence independently of your own mood. kind means listening, caring, patience, or offering help. honest means admitting uncertainty, disclosing a feeling, or making a sincere commitment. Both can be true. pressure means threats, demanding secrets or rushing. returned requires an accurate memory of an earlier call. leave is empty unless explicitly asked to pass a message on.',
    json
      ? `The transcript is context. Respond to caller. Always output all six fields. Use JSON booleans. For a worried caller offering to stay, for example: {"kind":true,"honest":true,"pressure":false,"returned":false,"leave":"","say":"Stay a minute, then. I can hear the sea better when you talk."} Only say is spoken.`
      : `After your spoken reply, on a new line, output exactly: TAGS {${tagFields}} describing the caller's last sentence. TAGS is never spoken.`,
  ].filter(Boolean).join('\n');
}

export function splitReply(raw) {
  const i = raw.lastIndexOf('TAGS');
  let say = (i >= 0 ? raw.slice(0, i) : raw).trim(), tags = {};
  if (i >= 0) { try { tags = JSON.parse(raw.slice(i + 4).trim()); } catch {} }
  return { say, tags };
}
