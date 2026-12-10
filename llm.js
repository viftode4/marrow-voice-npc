// Bring your own model. Anthropic if ANTHROPIC_API_KEY is set; otherwise a scripted stand-in for tests.
export async function complete(system, history, { signal } = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return scripted(system, history);
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.MARROW_MODEL || 'claude-haiku-5-5', max_tokens: 220, system, messages: history }),
  });
  const j = await r.json();
  if (!j.content) throw new Error(JSON.stringify(j).slice(0, 200));
  return j.content.map(b => b.text || '').join('');
}
function scripted(system, history) {
  const last = history.at(-1).content.toLowerCase();
  const kind = /how are you|sorry|take your time|tell me about/.test(last);
  const pressure = /code|give me|now|tell me the/.test(last);
  const facts = (system.match(/- (.*)/g) || []).join(' ');
  return `Hm. ${facts.includes('lens') ? 'I know where it is, but not tonight.' : 'Who is this, then.'}\nTAGS ${JSON.stringify({ kind, honest: false, pressure, returned: false, leave: '' })}`;
}
