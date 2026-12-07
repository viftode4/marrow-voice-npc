import http from 'node:http';
import { WebSocketServer } from 'ws';
import { loadStore, saveStore, caller, applyTags, buildSystem, splitReply, unlocked } from './game.js';
import { complete } from './llm.js';

const STORE = process.env.STORE || new URL('./data/store.json', import.meta.url).pathname;
const PORT = +(process.env.PORT || 8080);
const store = loadStore(STORE);

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/twiml')) {
    const host = process.env.PUBLIC_HOST || req.headers.host;
    res.setHeader('content-type', 'text/xml');
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Response><Connect>
<ConversationRelay url="wss://${host}/relay" welcomeGreeting="Lighthouse. ... Who's calling at this hour?" voice="en-GB-Neural2-B" interruptible="true" dtmfDetection="false"/>
</Connect></Response>`);
  } else { res.statusCode = 404; res.end(); }
});
const wss = new WebSocketServer({ server, path: '/relay' });

wss.on('connection', ws => {
  let c, id, history = [];
  const send = (text, last = true) => ws.send(JSON.stringify({ type: 'text', token: text, last }));
  ws.on('message', async raw => {
    const m = JSON.parse(raw);
    if (m.type === 'setup') { id = m.from || 'anon'; c = caller(store, id); c.calls++; saveStore(STORE, store); }
    else if (m.type === 'interrupt') { /* Twilio already stopped speech; keep what was spoken in history */ }
    else if (m.type === 'prompt' && c) {
      history.push({ role: 'user', content: m.voicePrompt });
      try {
        const { say, tags } = splitReply(await complete(buildSystem(c, store), history));
        history.push({ role: 'assistant', content: say });
        applyTags(c, tags);
        if (tags.leave) store.notes.push({ text: String(tags.leave).slice(0, 200), from: id.slice(-4) });
        saveStore(STORE, store);
        send(say || 'Hm.');
      } catch (e) { send('The line is bad. Say that again.'); }
    }
  });
});
if (process.argv[1] === new URL(import.meta.url).pathname) server.listen(PORT, () => console.log('marrow on', PORT));
export { server };
