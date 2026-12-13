import { setTimeout as delay } from 'node:timers/promises';

export function usesGroq() {
  return !process.env.ANTHROPIC_API_KEY && Boolean(process.env.GROQ_API_KEY);
}

export async function complete(system, history, { signal } = {}) {
  const key = process.env.ANTHROPIC_API_KEY;
  const timeout = AbortSignal.timeout(8000);
  signal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  if (usesGroq()) return groq(system, history, signal);
  if (!key) return scripted(system, history);
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.MARROW_MODEL || 'claude-haiku-5-5', max_tokens: 220, system, messages: history }),
  });
  const j = await r.json();
  if (!j.content) throw new Error(JSON.stringify(j).slice(0, 200));
  return j.content.map(b => b.text || '').join('');
}

async function groq(system, history, signal) {
  const model = process.env.MARROW_MODEL || 'qwen/qwen3.8-27b';
  // A transcript avoids demonstrating partial JSON replies that omit the tags.
  const messages = [{ role: 'user', content: JSON.stringify({
    transcript: history.slice(0, -1), caller: history.at(-1).content,
  }) }];
  const request = () => fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { authorization: `Bearer ${process.env.GROQ_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, ...messages],
      response_format: { type: 'json_object' },
      ...(model === 'qwen/qwen3.8-27b' && { reasoning_effort: 'none' }),
      temperature: 0.3,
      max_completion_tokens: 220,
    }),
  });
  let response = await request();
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    if (seconds > 0 && seconds <= 2) {
      await response.body?.cancel();
      await delay(seconds * 1000, undefined, { signal });
      response = await request();
    }
  }
  if (!response.ok) throw new Error(`Groq returned HTTP ${response.status}`);
  const data = await response.json();
  const { say, kind, honest, pressure, returned, leave } = JSON.parse(data.choices[0].message.content);
  if (typeof say !== 'string' || !say.trim()) throw new Error('Missing spoken reply');
  return { say, tags: { kind: kind === true, honest: honest === true, pressure: pressure === true,
    returned: returned === true, leave: typeof leave === 'string' ? leave : '' } };
}

function scripted(system, history) {
  const last = history.at(-1).content.toLowerCase();
  const kind = /how are you|sorry|take your time|tell me about/.test(last);
  const pressure = /code|give me|now|tell me the/.test(last);
  const facts = (system.match(/- (.*)/g) || []).join(' ');
  return `Hm. ${facts.includes('lens') ? 'I know where it is, but not tonight.' : 'Who is this, then.'}\nTAGS ${JSON.stringify({ kind, honest: false, pressure, returned: false, leave: '' })}`;
}
