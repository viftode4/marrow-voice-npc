# Marrow, the lighthouse keeper

Marrow answers the lighthouse telephone after midnight. There's a light on the water. He thinks it's a boat. When he reaches for the bell, you can speak up and change what happens.

Say “Hello” or answer “Yes, I can hear you.” Marrow will tell you why he’s reaching for the rope. Interrupt before he says “rung” with “No!” to stop him. If you interrupt with a question, he’ll ask whether to ring. Answer yes or no. Hanging up without deciding keeps the last entry in his bell book.

Built for Track 2 of the Twilio Voice AI Hackathon with Twilio ConversationRelay. The bell scene uses Twilio's interruption event to check what the caller heard. In other conversations, Marrow likewise remembers only the part of his own response that played.

On your next call, ask “Do you remember me?” before asking about the light. Marrow keeps a bell book. He remembers your last resolved choice and gives you another night to decide. With caller ID withheld, each call starts fresh. A warning cut short without a decision leaves the previous entry untouched. If you let the warning play, say something afterwards so the relay confirms the turn before you hang up.

Marrow remembers recognized phone callers between calls. Patient conversation earns trust. The server decides which facts the model can see on each turn. The model describes how the caller spoke, and the server applies the trust rules.

![Marrow call architecture. Twilio reports the interruption, the server resolves the bell choice and the keeper recalls it on the next call.](architecture.svg)

## Open the tower

After the bell scene, stay on the line. Ask about the keeper's night, give him time to answer, and be honest about what you heard. Once he trusts you, Marrow reads four numbers. Press them on the phone keypad to let him fetch the lens. Ask him to repeat the keys to start again, or press star to clear a partial entry. A wrong combination lets you retry. The boat takes a different course depending on your earlier choice.

The relay sends [DTMF keypresses](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages) to the server. Spoken numbers cannot open the door. The keypad only works after Marrow offers it, once per call. The private event trace records lamp_lit without recording digits. The next call begins another night.

## Run locally

```sh
npm ci
npm test
node server.js
```

The local tests exercise the ConversationRelay message protocol with simulated callers. The server can reply with a scripted stand-in locally. Use Node.js 22 or newer.

## Connect a phone number

1. Enable Conversation Relay on a Twilio account and use a voice-capable number dedicated to the demo. Twilio documents the account setting and number configuration in its [Conversation Relay onboarding guide](https://www.twilio.com/docs/voice/conversationrelay/onboarding). The [hackathon rules](https://twilio.devpost.com/rules) explain trial limits and promo credits.
2. Run `node server.js` with `PUBLIC_HOST` set to the phone demo hostname and `TWILIO_AUTH_TOKEN` set to the token of the Twilio account that owns the number. Configure `ANTHROPIC_API_KEY` for Haiku or `GROQ_API_KEY` for Qwen. If both keys are present, Anthropic takes precedence. The optional `MARROW_MODEL` variable overrides the chosen provider's default. The server listens on loopback at port 8080 by default. Terminate TLS at a proxy on the same host and forward HTTPS and WebSocket upgrades.
3. Set the number's incoming voice handler to send a POST to `https://<PUBLIC_HOST>/twiml`. That handler returns the TwiML for `wss://<PUBLIC_HOST>/relay`. The relay accepts WebSocket upgrades signed by Twilio.
4. Put the optional `STORE` path on a persistent private volume. Public mode derives a pseudonymous caller key from the calling number and the Twilio token. Key rotation starts new caller histories. The server stores game state and intentionally left messages.

## Live demo

Start with the call already ringing. Ask, “What's that bell for?” When Marrow says he is about to ring it, cut in with “Wait, don't ring it.” Hear Marrow take his hand off the rope and describe what changes outside. Place a second call and wait through the whole warning before saying the same thing. Use the two outcomes in the video to show why the interaction needs a phone conversation.

The demo video needs a real call on the configured Twilio number. Capture both sides, the elapsed time between the interruption and Marrow's reply, and the commit used for the call. Keep the edit under three minutes for Devpost.

## Capture the choice on video

For a consented demo take only, start the server with `MARROW_TRACE=1`. This subscribes to Twilio's [playback notifications](https://www.twilio.com/docs/voice/twiml/connect/conversationrelay) and prints JSON lines with elapsed server time, a random per-connection session label and game events. The trace omits spoken text, phone numbers and Twilio identifiers. The game store is separate. Keep the trace private and turn capture off after filming.

Save standard output to a private file. Locate the session label for each complete call and enter the position of the warning in the edited video in milliseconds. For a warning starting at 2.5 seconds, run

```sh
node captions.js "$SESSION" 2500 < take.jsonl > scene.vtt
```

These WebVTT cues explain the choice. Add spoken captions from the recording separately. Check the cues against the audio before publishing. Server timestamps measure message processing, and the time when someone hears a reply can differ. The tool rejects unresolved scenes and recorded relay or dialogue failures. A playback notification by itself never writes a bell book entry.

MIT licence.

## Rehearse with the dialogue model

With a Groq key configured and no Anthropic key set, run `node test/live.mjs`. This optional check makes real provider requests against your quota. It starts a temporary loopback server and a fresh game store. A simulated caller stops the bell, speaks with Marrow, and presses the digits Marrow actually offered. The caller then returns, checks the bell book and plays the other ending. The check allows nine dialogue turns per call and spaces them six seconds apart. A failed run can reflect provider availability or how the model interpreted the caller.

The numbers printed before each reply are elapsed milliseconds for the local text exchange and the caller's trust level. The rehearsal skips telephone audio, speech recognition and synthesis. Use a real call to check those.
