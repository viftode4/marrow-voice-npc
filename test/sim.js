import { captions } from '../captions.js';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createServer } from '../server.js';
import { buildSystem } from '../game.js';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'marrow-test-'));
  const server = createServer({ storePath: join(dir, 'store.json'), ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = `127.0.0.1:${server.address().port}`;
  const sockets = [];
  t.after(async () => {
    for (const ws of sockets) ws.terminate();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  async function connect(headers, from = '+31600000000') {
    const ws = new WebSocket(`ws://${host}/relay`, { headers });
    sockets.push(ws);
    await once(ws, 'open');
    const send = message => ws.send(JSON.stringify(message));
    const reply = async (voicePrompt) => {
      const response = once(ws, 'message');
      send({ type: 'prompt', voicePrompt, last: true });
      const [raw] = await response;
      const frame = JSON.parse(raw);
      assert.equal(frame.type, 'text');
      assert.equal(frame.last, true);
      assert.equal(frame.interruptible, true);
      return frame.token;
    };
    send({ type: 'setup', from });
    const keys = async digits => {
      const response = once(ws, 'message');
      for (const digit of digits) send({ type: 'dtmf', digit });
      return JSON.parse((await response)[0]).token;
    };
    return { send, reply, keys, hangUp: async () => {
      const closed = once(ws, 'close');
      ws.close();
      await closed;
    } };
  }
  return { connect, host };
}

test('two callers hear different outcomes depending on when they interrupt', { timeout: 5000 }, async t => {
  const { connect, host } = await fixture(t);
  const twiml = await (await fetch(`http://${host}/twiml`)).text();
  assert.match(twiml, /ttsProvider="Google" voice="en-GB-Neural2-B"/);
  assert.match(twiml, /dtmfDetection="true" reportInputDuringAgentSpeech="any"/);
  for (const beforeBell of [true, false]) {
    const { send, reply } = await connect();
    const warning = await reply("What's that bell for?");
    assert.match(warning, /boat/);
    if (beforeBell) {
      send({ type: 'interrupt', utteranceUntilInterrupt: warning.split(' There.')[0] });
    }
    const answer = await reply("Wait, don't ring it.");
    assert.match(answer, beforeBell ? /off the rope/ : /Too late/);
  }
});

test('ordinary replies to the greeting open the scene or stop the bell immediately', async t => {
  const { connect } = await fixture(t, { generate: async system =>
    system.includes('The light on the water stopped moving') ? 'It has stopped.' : 'I hear you.' });
  for (const prompt of ['What is that light?', 'Can I help?', 'What do you see?']) {
    const { reply } = await connect();
    assert.match(await reply(prompt), /boat/);
  }
  const { send, reply } = await connect();
  assert.match(await reply('What is that light?'), /boat/);
  send({ type: 'interrupt', utteranceUntilInterrupt: "There. I've rung" });
  assert.match(await reply("Wait, don't ring it."), /Too late/);
  const early = await connect();
  assert.match(await early.reply('Please do not ring the bell.'), /off the rope/);
  assert.equal(await early.reply('Where is it now?'), 'It has stopped.');
});

test('the model gets the heard fragment and sees no unearned door code', async t => {
  const seen = [];
  const { connect } = await fixture(t, { generate: async (system, history) => {
    seen.push({ system, history });
    return 'The rain has begun. The lantern can wait.';
  } });
  const { send, reply } = await connect();
  send({ type: 'prompt', voicePrompt: 'an unfinished thought', last: false });
  await reply('What did you hear?');
  send({ type: 'interrupt', utteranceUntilInterrupt: 'The rain has begun.' });
  await reply('The rain?');
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0].history.map(m => m.content), ['What did you hear?']);
  assert.deepEqual(seen[1].history.map(m => m.content), [
    'What did you hear?', 'The rain has begun.', 'The rain?',
  ]);
  assert.doesNotMatch(seen[1].system, /4-1-7-2|third stone|took the lens/);
  assert.doesNotMatch(buildSystem({ trust: 9, calls: 2 }, { notes: [] }, { bell: 'new' }), /4-1-7-2/);
  assert.match(buildSystem({ trust: 9, calls: 1 }, { notes: [] }), /4-1-7-2/);
});

test('a late model answer cannot speak over a new caller turn', async t => {
  let release, started;
  const firstStarted = new Promise(resolve => { started = resolve; });
  const { connect } = await fixture(t, { generate: async (_, history, { signal }) => {
    if (history.at(-1).content === 'First') {
      started(signal);
      return new Promise(resolve => { release = resolve; });
    }
    return 'Answer to the new turn.';
  } });
  const { send, reply } = await connect();
  send({ type: 'prompt', voicePrompt: 'First', last: true });
  const firstSignal = await firstStarted;
  assert.equal(await reply('Second'), 'Answer to the new turn.');
  assert.equal(firstSignal.aborted, true);
  release('Stale answer.');
  assert.equal(await reply('Third'), 'Answer to the new turn.');
});

test('public relay rejects unsigned handshakes and accepts a signed one', async t => {
  const publicHost = 'voice.example.com';
  const authToken = 'fixture-token';
  const { connect } = await fixture(t, { publicHost, authToken });
  await assert.rejects(() => connect(), /Unexpected server response: 401/);
  const signature = createHmac('sha1', authToken).update(`wss://${publicHost}/relay`).digest('base64');
  const { reply } = await connect({ 'X-Twilio-Signature': signature });
  assert.match(await reply('Tell me about the bell.'), /boat/);
});

test('the bell book survives a restart and distinguishes past from present', { timeout: 5000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'marrow-book-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const options = { storePath: join(dir, 'book.json'), generate: async system => {
    assert.match(system, /earlier call this caller stopped/);
    assert.match(system, /already rang the bell/);
    return 'Two nights, two choices.';
  }};
  const first = await fixture(t, options);
  const a = await first.connect();
  const warning = await a.reply('What is that light?');
  a.send({ type: 'interrupt', utteranceUntilInterrupt: warning.slice(0, 20) });
  await a.reply('Wait!');
  const second = await fixture(t, options);
  const b = await second.connect();
  assert.match(await b.reply('What happened last time with the bell?'), /You stopped me/);
  await b.reply('What is that light?');
  assert.match(await b.reply('Wait!'), /Too late/);
  assert.match(await b.reply('How is tonight different?'), /Two nights/);
  const c = await second.connect();
  assert.match(await c.reply('Remember me?'), /I rang it/);
  for (const id of ['+31600000001', 'anonymous']) {
    const stranger = await second.connect(undefined, id);
    assert.match(await stranger.reply('Remember the bell?'), /no entry/);
  }
});

test('a cut warning alone does not invent a decision', { timeout: 5000 }, async t => {
  const { connect } = await fixture(t);
  const a = await connect();
  await a.reply('What light?');
  a.send({ type: 'interrupt', utteranceUntilInterrupt: "There's a light" });
  await a.hangUp();
  const b = await connect();
  assert.match(await b.reply('Did I stop you?'), /no entry/);
});

test('capture follows the relay without printing caller content or assuming playback', { timeout: 5000 }, async t => {
  const events = [];
  const { connect, host } = await fixture(t, {
    trace: row => events.push(row), generate: async () => 'private answer',
  });
  assert.match(await (await fetch(`http://${host}/twiml`)).text(), /events="tokens-played"/);
  const a = await connect();
  await a.reply('What light?');
  a.send({ type: 'info', name: 'private name', value: { text: "I've rung it" } });
  a.send({ type: 'interrupt', utteranceUntilInterrupt: 'private fragment', durationUntilInterruptMs: 1320 });
  await a.reply('Wait!');
  await a.reply('private question');
  await a.hangUp();
  assert.deepEqual(events.map(e => e.event), [
    'setup', 'final_prompt', 'warning_sent', 'info', 'interrupt', 'final_prompt', 'held',
    'reply_sent', 'final_prompt', 'dialogue_ready', 'reply_sent', 'closed',
  ]);
  assert.equal(events[4].durationUntilInterruptMs, 1320);
  assert.equal(events.at(-1).bell, 'held');
  assert.equal(new Set(events.map(e => e.session)).size, 1);
  assert.ok(events.every((e, i) => !i || e.ms >= events[i-1].ms));
  const b = await connect();
  await b.reply('Remember me?');
  await b.reply('What light?');
  await b.reply('Wait!');
  await b.hangUp();
  assert.notEqual(events.at(-1).session, events[0].session);
  assert.equal(events.find(e => e.event === 'recall').outcome, 'held');
  assert.equal(events.at(-1).bell, 'rung');
  const early = captions(events, events[0].session, 2500);
  const late = captions(events, events.at(-1).session, 0);
  assert.match(early, /The caller cuts in.\nHe lets go/);
  assert.match(late, /The bell rings/);
  assert.doesNotMatch(early + late, /private|31600000000|session|Wait!/);
  assert.throws(() => captions(events.slice(0, -1), events.at(-1).session, 0));
  assert.doesNotMatch(JSON.stringify(events), /private|31600000000|I've rung|What light|Wait!/);
});

test('a disconnect while a warning is pending leaves the prior result intact', async t => {
  const { connect } = await fixture(t);
  const a = await connect();
  await a.reply("Don't ring the bell.");
  await a.hangUp();
  const b = await connect();
  await b.reply('What light?');
  await b.hangUp();
  const c = await connect();
  assert.match(await c.reply('What happened last time?'), /You stopped me/);
});

test('cue timing follows the chosen warning offset and rejects failed takes', () => {
  const rows = ['setup', 'warning_sent', 'interrupt', 'held', 'closed']
    .map((event, i) => ({ session: 'take', event, ms: i * 1500, bell: 'held' }));
  const vtt = captions(rows, 'take', 59000);
  assert.match(vtt, /00:00:59.000 --> 00:01:00.500/);
  assert.match(vtt, /00:01:00.500 --> 00:01:02.000/);
  assert.match(vtt, /00:01:02.000 --> 00:01:05.200/);
  assert.throws(() => captions(rows.filter(r => r.event !== 'held'), 'take', 0));
  rows[2].event = 'relay_error';
  assert.throws(() => captions(rows, 'take', 0));
});

for (const held of [true, false]) {
  test(`tower keypad closes the ${held ? 'held' : 'rung'} story only after trust`, { timeout: 5000 }, async t => {
    const trace = [];
    let lastSystem;
    const { connect } = await fixture(t, { trace: e => trace.push(e), generate: async system => {
      lastSystem = system;
      return { say: 'Keep talking.', tags: { kind: true, honest: true } };
    } });
    const { send, reply, keys } = await connect();
    await reply('What bell?');
    if (held) send({ type: 'interrupt', utteranceUntilInterrupt: 'A boat' });
    if (held) await reply('Wait!');
    for (const digit of '4172') send({ type: 'dtmf', digit });
    for (let i = 0; i < 4; i++) assert.equal(await reply('Take your time.'), 'Keep talking.');
    assert.doesNotMatch(lastSystem, /4-1-7-2/);
    assert.match(await reply('I am listening.'), /4, 1, 7, 2/);
    assert.match(await keys('4173'), /locked/);
    assert.match(await reply('Repeat the keys'), /4, 1, 7, 2/);
    assert.match(await keys('8*4172'), held ? /never needed/ : /yards from/);
    for (const digit of '4172') send({ type: 'dtmf', digit });
    assert.match(await reply('Is she safe?'), held ? /waving/ : /ringing back/);
    assert.equal(await reply('How do you feel?'), 'Keep talking.');
    assert.match(lastSystem, /relit the lamp/);
    assert.equal(trace.filter(e => e.event === 'lamp_lit').length, 1);
    assert.doesNotMatch(JSON.stringify(trace), /digit|4172/);
  });
}

test('after the bell, admitting uncertainty still reaches Marrow', async t => {
  const { connect } = await fixture(t, { generate: async () => 'Stay on the line.' });
  const { reply } = await connect();
  await reply('What bell?');
  assert.match(await reply("Don't ring it!"), /Too late/);
  assert.equal(await reply("I don't know how to help."), 'Stay on the line.');
});

test('Groq gets a transcript, retries one short throttle and respects cancellation', async t => {
  const { complete } = await import('../llm.js');
  const old = process.env;
  process.env = { ...old, ANTHROPIC_API_KEY: '', GROQ_API_KEY: 'test' };
  t.after(() => { process.env = old; });
  let calls = 0;
  let mode = 'recover';
  const history = [{ role: 'assistant', content: 'I heard' }, { role: 'user', content: 'Take your time' }];
  const controller = new AbortController();
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    calls++;
    const messages = JSON.parse(init.body).messages;
    assert.equal(messages.length, 2);
    assert.deepEqual(JSON.parse(messages[1].content), { transcript: [history[0]], caller: history[1].content });
    if (mode === 'cancel') queueMicrotask(() => controller.abort());
    if (calls !== 2) return new Response('', { status: 429, headers: { 'retry-after': mode === 'long' ? '30' : '0.01' } });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ say: 'Thank you.', kind: true }) } }] });
  });
  assert.equal((await complete('test', history)).tags.kind, true);
  assert.equal(calls, 2);
  mode = 'twice';
  await assert.rejects(complete('test', history), /429/);
  assert.equal(calls, 4);
  mode = 'long';
  await assert.rejects(complete('test', history), /429/);
  assert.equal(calls, 5);
  mode = 'cancel';
  await assert.rejects(complete('test', history, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(calls, 6);
});

test('the October confession is earned and distinguishes the theft from the storm', async t => {
  const { connect } = await fixture(t, { generate: async () => ({
    say: 'A dark night.', tags: { kind: true, honest: true },
  }) });
  const { reply } = await connect();
  await reply('What bell?');
  await reply('Wait!');
  assert.equal(await reply('What happened in October?'), 'A dark night.');
  assert.match(await reply('What happened in October?'), /somebody took the lens/);
});

test('a caller can find the choice by saying hello', async t => {
  const { connect } = await fixture(t);
  for (const prompt of ['Hello?', 'Who is this?', 'Hi there.', 'What’s going on?', 'Yes, I can hear you.']) {
    const { reply } = await connect();
    assert.match(await reply(prompt), /Marrow.*boat.*rung/i, prompt);
  }
});

test('an interrupted warning follows the sense of the instruction', async t => {
  const { connect } = await fixture(t);
  const cases = [
    ['No!', /off the rope/],
    ['Let go of the rope.', /off the rope/],
    ["Don't wait, ring it!", /I rang it/],
    ["Don't stop. Ring the bell.", /I rang it/],
    ['Hold off!', /off the rope/],
    ['Wait, don’t ring it!', /off the rope/],
    ['Go ahead.', /I rang it/],
    ['What was that?', /Should I ring/],
    ["I don't know.", /Should I ring/],
    ['Did you ring it?', /Should I ring/],
  ];
  const wrong = [];
  for (const [words, expected] of cases) {
    const { send, reply } = await connect();
    await reply('What bell?');
    send({ type: 'interrupt', utteranceUntilInterrupt: 'A boat' });
    if (!expected.test(await reply(words))) wrong.push(words);
  }
  assert.deepEqual(wrong, []);
});

test('a question mid-warning leaves the book untouched until the caller chooses', async t => {
  const { connect } = await fixture(t);
  const a = await connect();
  await a.reply('What bell?');
  a.send({ type: 'interrupt', utteranceUntilInterrupt: 'A boat' });
  assert.match(await a.reply('Sorry?'), /Should I ring/);
  await a.hangUp();
  const b = await connect();
  assert.match(await b.reply('Remember me?'), /no entry/);
  await b.reply('What bell?');
  b.send({ type: 'interrupt', utteranceUntilInterrupt: 'A boat' });
  assert.match(await b.reply('Sorry?'), /Should I ring/);
  assert.match(await b.reply('No.'), /off the rope/);
  await b.hangUp();
  assert.match(await (await connect()).reply('Remember me?'), /You stopped me/);
});

test('clarification is about ringing, even if the caller interrupts it', async t => {
  const { connect } = await fixture(t);
  const a = await connect();
  await a.reply('Hello?');
  a.send({ type: 'interrupt', utteranceUntilInterrupt: 'Marrow here.' });
  assert.match(await a.reply('I don’t know.'), /Should I ring/);
  a.send({ type: 'interrupt', utteranceUntilInterrupt: 'My hand' });
  assert.match(await a.reply('Yes please.'), /I rang it/);
  await a.hangUp();
  const b = await connect();
  await b.reply('What light?');
  b.send({ type: 'interrupt', utteranceUntilInterrupt: 'A boat.' });
  assert.match(await b.reply('What?'), /Should I ring/);
  await b.hangUp();
  assert.match(await (await connect()).reply('Remember me?'), /I rang it/);
});
