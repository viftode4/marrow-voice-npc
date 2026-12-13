// Map one private trace to editorial cues without copying any free text.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

function clock(ms) {
  const part = (unit, modulus, width = 2) =>
    String(Math.floor(ms / unit) % modulus).padStart(width, '0');
  return part(3600000, 100) + ':' + part(60000, 60) + ':' + part(1000, 60) + '.' + part(1, 1000, 3);
}

export function captions(rows, session, anchor) {
  if (!session || !Number.isSafeInteger(anchor) || anchor < 0 || anchor >= 3600000)
    throw Error('Supply a session and the warning position in milliseconds.');
  const events = rows.filter(row => row?.session === session);
  if (events[0]?.event !== 'setup' || events.at(-1)?.event !== 'closed' ||
      events.some((e, i) => !Number.isSafeInteger(e.ms) || e.ms < 0 || e.ms > 3600000 ||
        (i && e.ms < events[i - 1].ms) || ['relay_error', 'dialogue_failed'].includes(e.event)))
    throw Error('Use a complete, ordered session without relay or dialogue errors.');
  const index = events.findIndex(e => e.event === 'warning_sent');
  const decisions = events.filter(e => ['held', 'rung'].includes(e.event));
  const decision = decisions[0];
  if (index < 0 || decisions.length !== 1 || events.indexOf(decision) <= index ||
      events.at(-1).bell !== decision.event)
    throw Error('Expected one resolved bell scene after the warning.');
  const interrupt = events.slice(index + 1, events.indexOf(decision)).find(e => e.event === 'interrupt');
  if (decision.event === 'held' && !interrupt) throw Error('Missing interruption.');
  const start = events[index].ms;
  const cues = [[anchor, 'Marrow reaches for the bell rope.']];
  const at = anchor + decision.ms - start;
  const label = decision.event === 'held' ? 'He lets go. The light stops.' : 'The bell rings. The light comes closer.';
  // Fold close events together so the interruption never flashes for a single frame.
  if (interrupt && decision.ms - interrupt.ms >= 1200)
    cues.push([anchor + interrupt.ms - start, 'The caller cuts in.']);
  cues.push([at, interrupt && decision.ms - interrupt.ms < 1200 ? 'The caller cuts in.\n' + label : label]);
  let result = 'WEBVTT\n\n';
  for (const [i, [time, line]] of cues.entries()) {
    const end = Math.min(time + 3200, cues[i + 1]?.[0] ?? Infinity);
    if (end - time >= 1000)
      result += clock(time) + ' --> ' + clock(end) + '\n' + line + '\n\n';
  }
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = readFileSync(0, 'utf8').split(/\r?\n/).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  process.stdout.write(captions(rows, process.argv[2], Number(process.argv[3])));
}
