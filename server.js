import http from 'node:http';
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { loadStore, saveStore, caller, applyTags, buildSystem, splitReply, TOWER_CODE, TOWER_TRUST } from './game.js';
import { complete, usesGroq } from './llm.js';

const GREETING = "Lighthouse. There's a light out past the rocks. I'm reaching for the bell rope. Can you hear me?";
const BELL_REPLY = "There's a light out on the water. A boat, I think. If I ring the bell, it'll know where the rocks are. There. I've rung it.";
const BELL_HELD = "All right. My hand's off the rope. Listen. The light out there has stopped moving too.";
const RECALL = /\b(last time|last call|when i (?:last )?(?:called|phoned)|remember (?:me|the bell)|did i stop you)\b/i;
const BELL_RUNG = /\brung\b/i;
const ASK_WHAT_HAPPENED = /\b(bell|rocks|boat|out there|on the water|what (?:do you see|are you seeing|(?:can|should) i do)|(?:can|how can) i help)\b/i;
const ASK_ABOUT_LIGHT = /\b(that light|the light out|what light|what(?:'s| is) the light)\b/i;
const FIRST_CONTACT = /^(?:hello|hi|hey|yes|yeah|yep|i (?:can )?hear you|who(?:'s| is) (?:this|there)|who are you|what(?:'s| is) (?:going on|happening))(?: there| i (?:can )?hear you| marrow)?$/;
const CLARIFY = "My hand's still on the rope. Should I ring the bell? Say yes or no.";

// Only a cut warning asks for a decision. A greeting or a later conversation
// can contain "yes" or "no" without referring to the bell.
function bellIntent(words, choosing) {
  if (/^(?:please )?(?:don't|dont|do not) (?:wait|stop|hesitate|hold off)(?: (?:just )?ring (?:it|the bell))?$/.test(words)) return 'rung';
  if (/^(?:please )?(?:wait|stop|hold on|hold off|not yet|let go|let go of (?:it|the rope|the bell rope))(?: please)?$/.test(words) ||
      /\b(?:don'?t|do not|never) (?:you )?(?:dare )?(?:ring|pull|touch|sound)\b/.test(words) ||
      /\b(?:stop|hold off) (?:ringing|pulling)\b/.test(words)) return 'held';
  if (/^(?:please |just )?(?:go ahead|ring (?:it|the bell)|pull the rope|do it)(?: now| please)?$/.test(words)) return 'rung';
  if (choosing) {
    if (/^(?:no|nope|no please|no no|please don't|don't|do not|dont|wait a second)$/.test(words)) return 'held';
    if (/^(?:yes|yeah|yes please|yes ring it|yes ring the bell)$/.test(words)) return 'rung';
  }
}

function validUpgrade(signature, host, token) {
  if (typeof signature !== 'string') return false;
  const actual = Buffer.from(signature);
  return ['wss', 'https'].some(protocol => ['', '/'].some(suffix => {
    const expected = createHmac('sha1', token)
      .update(`${protocol}://${host}/relay${suffix}`)
      .digest('base64');
    return actual.length === expected.length && timingSafeEqual(actual, Buffer.from(expected));
  }));
}

export function createServer({
  storePath = process.env.STORE || fileURLToPath(new URL('./data/store.json', import.meta.url)),
  publicHost = process.env.PUBLIC_HOST,
  authToken = process.env.TWILIO_AUTH_TOKEN,
  generate = complete,
  trace = process.env.MARROW_TRACE === '1' ? event => console.log(JSON.stringify(event)) : null,
} = {}) {
  if (publicHost && (!/^[\w.-]+(?::\d+)?$/.test(publicHost) || !authToken)) {
    throw new Error('Public mode requires a valid PUBLIC_HOST and TWILIO_AUTH_TOKEN.');
  }
  const store = loadStore(storePath);
  const server = http.createServer((req, res) => {
    const route = req.url.split('?')[0];
    if (route === '/play') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(readFileSync(new URL('./play.html', import.meta.url)));
      return;
    }
    if (route !== '/twiml') {
      res.writeHead(404).end();
      return;
    }
    const host = publicHost || 'localhost';
    res.setHeader('content-type', 'text/xml');
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Response><Connect>
<ConversationRelay url="wss://${host}/relay" welcomeGreeting="${GREETING}" ttsProvider="Google" voice="en-GB-Neural2-B" language="en-GB" interruptible="speech" welcomeGreetingInterruptible="speech" dtmfDetection="true" reportInputDuringAgentSpeech="any" echoPromptFiltering="true"${trace ? ' events="tokens-played"' : ''}/>
</Connect></Response>`);
  });
  // /relay is Twilio's (signed). /web is the browser page at /play: same game, no phone, no stored identity.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16_384 });
  server.on('upgrade', (req, socket, head) => {
    const route = req.url.split('?')[0];
    const ok = route === '/web' || (route === '/relay' &&
      (!publicHost || validUpgrade(req.headers['x-twilio-signature'], publicHost, authToken)));
    if (!ok) { socket.write(route === '/relay' ? 'HTTP/1.1 401 Unauthorized\r\n\r\n' : 'HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  wss.on('connection', ws => {
    let c, previousBell, pending, speaking, bell = 'new';
    let keypad = null, restored = false;
    const history = [];
    const session = trace && randomUUID();
    const start = performance.now();
    function record(event, details = {}) {
      trace?.({ session, ms: Math.round(performance.now() - start), event, ...details });
    }
    function resolveBell(outcome) {
      bell = outcome;
      c.lastBell = outcome;
      record(outcome);
      try {
        saveStore(storePath, store);
      } catch {
        console.warn('Could not persist bell outcome.');
      }
    }

    function offerKeys() {
      keypad = '';
      send(`I'll trust you with this. On your phone, press ${TOWER_CODE.split('').join(', ')}. That opens the tower. I'll get the lens.`);
    }

    function send(text, isBell = false) {
      if (ws.readyState !== WebSocket.OPEN) return;
      speaking = { role: 'assistant', content: text };
      history.push(speaking);
      ws.send(JSON.stringify({ type: 'text', token: text, last: true, interruptible: true }));
      if (isBell) bell = 'speaking';
      record(isBell ? 'warning_sent' : 'reply_sent');
    }

    ws.on('error', () => pending?.abort());
    ws.on('close', () => {
      pending?.abort();
      if (c) record('closed', { bell });
    });
    ws.on('message', async raw => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (m.type === 'setup' && !c) {
        const number = typeof m.from === 'string' && /^\+\d+$/.test(m.from) ? m.from : undefined;
        const id = number && publicHost ? createHmac('sha256', authToken).update(number).digest('hex') : number;
        c = id ? caller(store, id) : { trust: 0, calls: 0 };
        previousBell = c.lastBell;
        c.calls++;
        record('setup');
        try {
          saveStore(storePath, store);
        } catch {
          send('The line is bad tonight. Try me again.');
          ws.close(1011);
        }
      } else if (m.type === 'dtmf' && keypad !== null && typeof m.digit === 'string') {
        if (m.digit === '*') keypad = '';
        if (!/^[0-9]$/.test(m.digit)) return;
        keypad += m.digit;
        if (keypad.length < TOWER_CODE.length) return;
        pending?.abort();
        if (keypad !== TOWER_CODE) {
          keypad = '';
          send("Still locked. Try those four keys again.");
          return;
        }
        keypad = null;
        restored = true;
        record('lamp_lit');
        send(bell === 'held'
          ? "That's the latch. Here goes the lens. Oh, look at her. She's turning away from the rocks. We never needed the bell."
          : "Door's open. I've got the lens in. There's the beam! She was yards from the rocks. She's turning now.");
      } else if (m.type === 'info' && c && trace) {
        // Diagnostic only. Do not equate an info frame with completed playback.
        record('info', { valueType: typeof m.value });
      } else if (m.type === 'error' && c) {
        record('relay_error');
      } else if (m.type === 'interrupt' && speaking) {
        const duration = m.durationUntilInterruptMs;
        record('interrupt', Number.isSafeInteger(duration) && duration >= 0
          ? { durationUntilInterruptMs: duration } : {});
        const heard = typeof m.utteranceUntilInterrupt === 'string' ? m.utteranceUntilInterrupt : '';
        if (bell === 'speaking') {
          if (BELL_RUNG.test(heard)) resolveBell('rung');
          else bell = 'cut';
        }
        // The relay reports what played. Keep only that fragment in the conversation.
        speaking.content = heard;
        if (!heard) history.pop();
        speaking = undefined;
      } else if (m.type === 'prompt' && c && m.last === true && typeof m.voicePrompt === 'string') {
        const prompt = m.voicePrompt.trim();
        if (!prompt) return;
        record('final_prompt');
        pending?.abort();
        speaking = undefined;
        history.push({ role: 'user', content: prompt });
        const words = prompt.toLowerCase().replaceAll('’', "'").replace(/[^a-z0-9']+/g, ' ').trim();
        const intent = bellIntent(words, bell === 'cut');
        if (bell === 'new') {
          if (intent === 'held') {
            resolveBell('held');
            send(BELL_HELD);
            return;
          }
          if (RECALL.test(prompt)) {
            record('recall', { outcome: previousBell || 'unknown' });
            if (previousBell === 'held') send("You stopped me. I let go of the rope, and that light stood still. Tonight it's moving again.");
            else if (previousBell === 'rung') send("I rang it. The light came straight at the tower. Now it's back out by the rocks.");
            else send("I've no entry for you in the bell book. What do you make of that light?");
            return;
          }
          if (FIRST_CONTACT.test(words)) {
            send("Marrow here. Cut in if you think I'm wrong. " + BELL_REPLY, true);
            return;
          }
          if (intent === 'rung' || !/\bcode\b/i.test(prompt) && (ASK_WHAT_HAPPENED.test(prompt) || ASK_ABOUT_LIGHT.test(prompt))) {
            send(BELL_REPLY, true);
            return;
          }
        }
        if (bell === 'cut') {
          if (!intent) {
            send(CLARIFY);
            return;
          }
          if (intent === 'held') {
            resolveBell('held');
            send(BELL_HELD);
          } else {
            resolveBell('rung');
            send("There. I rang it. The light's coming straight for us.");
          }
          return;
        }
        if (bell === 'speaking') resolveBell('rung');
        if (restored && /\b(?:what (?:do|can) you see|where (?:is|are) (?:she|they|the boat)|is (?:she|the boat) safe|are they safe)\b/i.test(prompt)) {
          send(bell === 'held'
            ? "Two little faces at the stern. They're waving. First time in weeks I've seen a face."
            : "She's clear of the rocks. There's a lad on deck pulling a rope. Hear that? He's ringing back.");
          return;
        }
        if (!restored && bell === 'rung' && intent === 'held') {
          send("Too late. I rang it. The light's coming straight for us.");
          return;
        }

        if (!restored && bell !== 'new' && c.trust >= TOWER_TRUST &&
            (keypad === null || /\b(?:code|keys|repeat|again)\b/i.test(prompt))) {
          offerKeys();
          return;
        }
        const turn = new AbortController();
        pending = turn;
        try {
          const system = buildSystem(c, store, { bell, previousBell, restored, json: generate === complete && usesGroq() });
          const reply = await generate(system, history.slice(), { signal: turn.signal });
          const { say, tags } = typeof reply === 'string' ? splitReply(reply) : reply;
          if (turn.signal.aborted) return;
          applyTags(c, tags);
          if (tags.leave) store.notes.push({ text: String(tags.leave).slice(0, 200) });
          saveStore(storePath, store);
          record('dialogue_ready');
          if (!restored && bell !== 'new' && keypad === null && c.trust >= TOWER_TRUST) offerKeys();
          else if (!restored && c.trust >= 3 && /\b(?:what happened in october|what happened to (?:the|your) (?:lamp|light)|did the storm)\b/i.test(prompt))
            send("I told the harbour it was the storm. Truth is, somebody took the lens. Left the brass screws in a neat little row.");
          else send(say || 'Hm.');
        } catch {
          if (!turn.signal.aborted) {
            record('dialogue_failed');
            send('The line is bad. Say that again.');
          }
        } finally {
          if (pending === turn) pending = undefined;
        }
      }
    });
  });
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  if (process.env.PUBLIC_HOST && !process.env.ANTHROPIC_API_KEY && !usesGroq()) {
    throw new Error('Public mode requires ANTHROPIC_API_KEY or GROQ_API_KEY.');
  }
  createServer().listen(port, '127.0.0.1', () => console.log('marrow on', port));
}
