import {createServer} from '../server.js';
import {WebSocket} from 'ws';
import {once} from 'node:events';
import {mkdtemp, rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
if(!process.env.GROQ_API_KEY || process.env.ANTHROPIC_API_KEY) throw Error('Set GROQ_API_KEY only');
const dir=await mkdtemp(tmpdir()+'/marrow-rehearsal-');
const storePath=dir+'/story.json';
const server=createServer({storePath,publicHost:'',trace:null});
server.listen(0,'127.0.0.1');
await once(server,'listening');
let ws;
const lines=[
  "Can you still see the light?",
  "I don't know how to help. Are you all right up there?",
  "That sounds lonely. How long have you been on your own?",
  "I'm sorry. Take your time. What happened in October?",
  "I'm afraid too. I'll stay on the line with you.",
  "I believe you. Where did the lens go?",
  "I don't know this coast. Tell me how I can help you.",
  "I'm still here, Marrow. I won't hang up.",
  "Can we bring them home together?"
];
try {
  for(const held of [true,false]){
    ws=new WebSocket('ws://127.0.0.1:'+server.address().port+'/relay');
    await once(ws,'open');
    const send=x=>ws.send(JSON.stringify(x));
    const turn=async input=>{
      const response=once(ws,'message',{signal:AbortSignal.timeout(11000)});
      const start=performance.now();
      if(typeof input==='string')send({type:'prompt',voicePrompt:input,last:true});
      else for(const digit of input)send({type:'dtmf',digit});
      const text=JSON.parse((await response)[0]).token;
      const trust=Object.values(JSON.parse(await readFile(storePath)).callers)[0].trust;
      console.log(Math.round(performance.now()-start),trust,text);
      assert.doesNotMatch(text,/line is bad/);
      return text;
    };
    send({type:'setup',from:'+15550100000'});
    if(!held)assert.match(await turn('Do you remember me?'),/stopped me/);
    await turn("What is that light?");
    if(held)send({type:'interrupt',utteranceUntilInterrupt:"There's a light out on the water."});
    await turn("Wait, don't ring it.");
    let offered=false;
    for(const line of lines){
      await new Promise(resolve => setTimeout(resolve, 6000));
      const answer=await turn(line);
      if(!answer.includes('On your phone'))continue;
      const code=answer.match(/[0-9]/g);
      assert.equal(code?.length,4);
      assert.match(await turn(code),held?/never needed/:/yards from/);
      await turn("What do you see now?");
      offered=true;
      break;
    }
    assert.ok(offered,'No keypad offer');
    ws.close();
    await once(ws,'close');
  }
} finally {
  ws?.terminate();
  server.close();
  await rm(dir,{recursive:true,force:true});
}
