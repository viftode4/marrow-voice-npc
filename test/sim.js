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
    return { send, reply, hangUp: async () => {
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
  assert.match(twiml, /reportInputDuringAgentSpeech="speech"/);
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
