# Marrow: a lighthouse keeper you phone at night

A voice NPC for the Twilio Voice AI Hackathon, Track 2. Built on Twilio ConversationRelay.

Marrow is the night warden of a lighthouse whose light went out in October. He knows where the lens is and what opens the bell tower. He will not tell a caller who rushes him.

## What is different
- **Secrets are not in the model's context until earned.** Trust is a number kept in code (`game.js`). The model only tags the caller's last sentence (kind, honest, pressure, returned); code applies the change and decides which facts go into the next prompt. A caller cannot talk the model into revealing what it was never given. `test/sim.js` checks this.
- **He remembers you.** Trust and call count are stored per caller number. Phone again and he knows.
- **Callers leave messages for each other.** What one caller asks him to pass on may be repeated, in his words, to the next.

## Run
```
npm i
ANTHROPIC_API_KEY=... PUBLIC_HOST=your.host node server.js
```
Point a Twilio number's voice webhook at `https://your.host/twiml`. Without a key a scripted stand-in answers, for tests only: `node test/sim.js`.

MIT licence.
