// Explicit opt-in only. Use a fresh isolated local preview on port 8798.
// node services/qilu/test/load.mjs --users 48 --out ../work/web/online/load-48.json
import {randomBytes,randomUUID} from 'node:crypto';
import {open,realpath} from 'node:fs/promises';
import {basename,dirname,join,relative,resolve,sep} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {chooseMove} from '../engine/shared/cards.mjs';

const origin='http://127.0.0.1:8798';
const prefix='/api/qilu/';
const gamePath='/play/qilu-guandan/';
const pages=['/','/posts/','/games/','/games/qilu-guandan/',gamePath];
const assets=['game.js','game.css','assets/hero.webp','assets/coast.webp','vendor/noto-sc.woff2'].map(p=>gamePath+p);
const paths=[...pages,...assets];
const now=()=>performance.now();
const round=n=>Math.round(n*100)/100;
class Failure extends Error {}
function expect(ok,issue){if(!ok)throw new Failure(issue);}
const reason=e=>e instanceof Failure?e.message:e.name==='TimeoutError'?'timeout':e.name==='AbortError'?'aborted':'unexpected_failure';
const add=(map,key)=>map[key]=(map[key]||0)+1;

function timing(times) {
  if(!times.length)return {count:0};
  const sorted=[...times].sort((a,b)=>a-b);
  const p=f=>round(sorted[Math.ceil(sorted.length*f)-1]);
  return {count:times.length,p50:p(.50),p95:p(.95),p99:p(.99),max:p(1)};
}

function options(){
  const {values}=parseArgs({options:{
    users:{type:'string'},readers:{type:'string',default:'8'},delay:{type:'string',default:'125'},out:{type:'string'}
  }});
  const users=Number(values.users),readers=Number(values.readers),delay=Number(values.delay);
  expect(Number.isInteger(users)&&users>=4&&users<=48&&users%4===0,'--users must be a multiple of 4 from 4 to 48');
  expect(Number.isInteger(readers)&&readers>=1&&readers<=24,'--readers must be 1 to 24');
  expect(Number.isInteger(delay)&&delay>=0&&delay<=1000,'--delay must be 0 to 1000 ms');
  return {users,readers,delay,out:values.out};
}

async function outputFile(path){
  if(!path)return;
  const repo=await realpath(fileURLToPath(new URL('../../../',import.meta.url)));
  const folder=await realpath(dirname(resolve(path)));
  const rel=relative(repo,folder);
  expect((rel==='..'||rel.startsWith('..'+sep))&&path.endsWith('.json'),'output must be a new .json file outside the site repository');
  return open(join(folder,basename(path)),'wx');
}

async function run({users,readers,delay}) {
  const started=now(),stop=new AbortController(),signal=stop.signal;
  const clients=[],streams=[],rooms=[],metrics={},phaseTimes={},push=[],fanout=[],counts={};
  const report={origin,node:process.version,startedAt:new Date().toISOString(),
    plan:{users,rooms:users/4,readers,turnDelayMs:delay,readerDelayMs:80,authConcurrency:4,
      batchSize:24,probeMs:5000,paths,redirects:false,cache:false,percentiles:'nearest-rank, successful requests only'},
    phaseTimesMs:phaseTimes,authPauseMs:0,peakStreams:0,peakRooms:0,completedDeals:0,
    receivedEvents:0,streamBytes:0,turnCounts:counts,errors:{}};
  let live=0,gameStart=0,firstFinish,gameEnd,inFlight=0,peakInFlight=0;
  const fail=error=>{
    if(!signal.aborted){report.failure=reason(error);stop.abort();}
  };
  const interrupt=()=>fail(new Failure('interrupted'));
  process.once('SIGINT',interrupt);
  process.once('SIGTERM',interrupt);
  const limit=setTimeout(()=>fail(new Failure('suite_timeout')),360000);
  async function phase(name,fn){
    const t=now();
    try{return await fn();}
    finally{phaseTimes[name]=round((phaseTimes[name]||0)+now()-t);}
  }
  async function parallel(tasks){
    try{return await Promise.all(tasks);}
    catch(error){
      fail(error);
      await Promise.allSettled(tasks);
      throw error;
    }
  }
  // Count status codes even if a later payload check or read fails. Keep
  // cancellations, HTTP errors and non-HTTP failures in separate buckets.
  async function request(name,path,player,body){
    const op=metrics[name]??={requests:0,status:{},errors:{},bytes:0,ms:[]};
    const event=name==='events',cleanup=name.startsWith('cleanup.');
    const headers={'Accept-Encoding':'identity'};
    if(path.startsWith(prefix)){
      headers['X-Qilu-Client']='web';
      if(player?.cookie){
        headers.Cookie=player.cookie;
        headers['X-Qilu-Session']=player.tag;
        if(event||path===prefix+'time')headers['X-Qilu-Stream']=player.connection;
      }
      if(body)Object.assign(headers,{'Content-Type':'application/json',Origin:origin});
    }
    const watch=event?setTimeout(()=>fail(new Failure('event_open_timeout')),15000):null;
    const timeout=AbortSignal.timeout(15000);
    const start=now();
    op.requests++;
    if(name.startsWith('mixed.'))peakInFlight=Math.max(peakInFlight,++inFlight);
    try{
      const response=await fetch(origin+path,{method:body?'POST':'GET',headers,body:body&&JSON.stringify(body),
        redirect:'manual',cache:'no-store',signal:event?signal:cleanup?timeout:AbortSignal.any([signal,timeout])});
      add(op.status,response.status);
      if(response.status!==200){
        await response.body?.cancel();
        throw new Failure('http_'+response.status);
      }
      if(event){
        expect(response.headers.get('content-type')?.startsWith('text/event-stream'),'expected_sse');
        const first=player.changed.promise;
        streams.push(receive(player,response).catch(fail));
        await first;
        expect(player.state&&!player.state.room,'invalid_stream_bootstrap');
      }else{
        const buffer=await response.arrayBuffer();
        op.bytes+=buffer.byteLength;
        expect(buffer.byteLength>0,'empty_response');
        const type=response.headers.get('content-type')||'';
        if(path.startsWith(prefix)){
          expect(type.startsWith('application/json'),'expected_json');
          const data=JSON.parse(Buffer.from(buffer).toString());
          if(name==='register'||name==='login'){
            const cookie=response.headers.get('set-cookie')?.split(';')[0];
            expect(cookie&&data.session&&data.user?.name===player.name&&!data.user.guest,'invalid_session');
            if(name==='login')expect(data.user.id===player.id&&player.tag!==data.session,'invalid_relogin');
            Object.assign(player,{cookie,id:data.user.id,tag:data.session,instance:data.instance});
          }else if(data.user)expect(data.user.id===player.id,'response_identity');
          op.ms.push(now()-start);
          return data;
        }
        if(pages.includes(path))expect(type.startsWith('text/html'),'expected_page');
        else expect(!type.startsWith('text/html')&&buffer.byteLength>100,'expected_asset');
      }
      op.ms.push(now()-start);
    }catch(error){
      add(op.errors,reason(error));
      throw error;
    }finally{
      if(name.startsWith('mixed.'))inFlight--;
      clearTimeout(watch);
    }
  }
  async function receive(p,response){
    let tail='';
    const decoder=new TextDecoder();
    try{
      for await(const chunk of response.body){
        report.streamBytes+=chunk.byteLength;
        tail+=decoder.decode(chunk,{stream:true});
        const lines=tail.split('\n');tail=lines.pop();
        for(const line of lines)if(line.startsWith('data:')){
          const state=JSON.parse(line.slice(5));
          expect(state.user?.id===p.id&&state.instance===p.instance,'stream_identity');
          expect(state.packet>(p.state?.packet??0),'stream_out_of_order');
          if(!p.state)report.peakStreams=Math.max(report.peakStreams,++live);
          p.state=state;p.at=now();report.receivedEvents++;
          p.changed.resolve();p.changed=Promise.withResolvers();
        }
      }
      if(!signal.aborted)throw new Failure('unexpected_stream_end');
    }finally{
      if(p.state)live--;
      p.changed.resolve();
    }
  }
  const api=(name,p,key,body)=>request(name,prefix+key,p,body);
  const action=(name,p,body)=>api(name,p,'action',{...body,viewer:p.id,requestId:randomUUID()});

  // Keep each authenticated stream live just as a foreground browser does.
  // Count probes separately from plays and static responses.
  function scheduleProbe(p,interval=5000){
    p.probeTimer=setTimeout(()=>{
      p.probe=api('time',p,'time').then(data=>{
        expect(data.instance===p.instance,'server_changed');
        scheduleProbe(p);
      }).catch(fail);
    },interval);
  }

  async function register(offset,n){
    const batch=Array.from({length:n},(_,i)=>({
      name:'q'+randomBytes(5).toString('hex'),password:randomBytes(20).toString('hex'),avatar:(offset+i)%6,
      changed:Promise.withResolvers(),connection:randomUUID()
    }));
    clients.push(...batch);
    for(let index=0;index<batch.length;index+=4){
      await parallel(batch.slice(index,index+4).map(p=>api('register',p,'register',{
        name:p.name,password:p.password,avatar:p.avatar
      })));
    }
    // Four returning users per cohort exercise credential verification and
    // session rotation. 24 registrations + 4 logins fit the server's IP cap.
    await parallel(batch.slice(0,4).map(async p=>{
      await api('logout',p,'logout',{});p.cookie=null;
      await api('login',p,'login',{name:p.name,password:p.password});
    }));
    await parallel(batch.map(async p=>{
      await api('events',p,'events');
      scheduleProbe(p,400);
    }));
    for(let i=0;i<n;i+=4)rooms.push(batch.slice(i,i+4));
  }

  // Store arrival time at SSE decode, before waiting for the HTTP response.
  // The final concurrent join may acknowledge before or after the other two.
  async function delivered(players,snapshot,actor,t0){
    const {code,revision,game}=snapshot.room;
    const timer=setTimeout(()=>fail(new Failure('missing_push')),10000);
    try{
      await Promise.all(players.map(async p=>{
        while(!signal.aborted&&(p.state.room?.revision??0)<revision)await p.changed.promise;
        signal.throwIfAborted();
        const r=p.state.room;
        expect(r?.code===code&&r.revision===revision&&r.game?.id===game?.id&&
          r.game?.sequence===game?.sequence&&r.game?.turn===game?.turn,'room_state_mismatch');
        expect(r.seats[r.seat]?.name===p.name,'seat_identity');
        expect(!r.game||(!r.game.hands&&!r.game.deck&&r.game.hand.length===r.game.counts[r.seat]),'hand_projection');
      }));
      if(actor){
        const peers=players.filter(p=>p!==actor).map(p=>p.at-t0);
        expect(peers.length===3&&peers.every(ms=>ms>=0),'invalid_push_time');
        push.push(...peers);
        fanout.push(Math.max(...peers));
      }
    }finally{clearTimeout(timer);}
  }
  async function setup(players){
    const [host,...others]=players;
    const created=await action('create',host,{kind:'create',mode:'online',region:'qingdao'});
    const code=created.room.code;
    expect(/^\d{6}$/.test(code),'invalid_room');
    const joins=await parallel(others.map(p=>action('join',p,{kind:'join',code})));
    const last=joins.sort((a,b)=>b.room.revision-a.room.revision)[0];
    await delivered(players,last);
    expect(new Set(players.map(p=>p.state.room.seat)).size===4,'duplicate_seat');
    // The three friends confirm the same region and seats concurrently.
    const change=async(p,body)=>{
      const command={...body,code,revision:p.state.room.revision};
      const reply=await action(body.kind,p,command);
      expect(reply.room.revision===command.revision+1,'lobby_revision');
      await delivered(players,reply);
    };
    await change(host,{kind:'region',region:'jinan'});
    const confirmations=await parallel(others.map(p=>action('ready',p,{kind:'ready',ready:true,
      code,revision:p.state.room.revision,region:p.state.room.region,seat:p.state.room.seat})));
    const ready=confirmations.sort((a,b)=>b.room.revision-a.room.revision)[0];
    await delivered(players,ready);
    expect(ready.room.seats.every(s=>s.ready),'not_ready');
    await change(host,{kind:'start'});
    const ids=players.flatMap(p=>p.state.room.game.hand.map(c=>c.id));
    expect(ids.length===108&&new Set(ids).size===108,'invalid_deal');
  }
  async function play(players){
    while(players[0].state.room.game.phase!=='result'){
      signal.throwIfAborted();
      const actor=players.find(p=>p.state.room.seat===p.state.room.game.turn);
      expect(actor,'turn_missing');
      const {game,seat,code,revision}=actor.state.room;
      expect(game.phase==='play'&&game.sequence<432,'turn_invalid');
      const move=chooseMove({...game,seat,difficulty:2});
      const body=move?{kind:'play',ids:move.cards.map(c=>c.id),as:{type:move.type,value:move.value}}:{kind:'pass'};
      const t0=now();
      const result=await action('mixed.'+body.kind,actor,{...body,code,gameId:game.id,sequence:game.sequence});
      expect(result.room.revision===revision+1&&result.room.game.id===game.id&&
        result.room.game.sequence===game.sequence+1,'action_ack_mismatch');
      await delivered(players,result,actor,t0);
      if(delay&&result.room.game.phase!=='result')await sleep(delay,undefined,{signal});
    }
    firstFinish??=now();
    add(counts,players[0].state.room.game.sequence);
    report.completedDeals++;
  }
  async function browse(index){
    while(!gameEnd&&!signal.aborted){
      const path=paths[index++%paths.length];
      await request(pages.includes(path)?'mixed.page':'mixed.asset',path);
      if(!gameEnd)await sleep(80,undefined,{signal});
    }
  }
  async function mixed(){
    expect(live===users,'missing_clients');
    report.peakRooms=rooms.length;
    gameStart=now();
    await parallel([
      parallel(rooms.map(play)).finally(()=>{gameEnd=now();}),
      ...Array.from({length:readers},(_,i)=>browse(i))
    ]);
    expect(live===users&&report.completedDeals===rooms.length,'incomplete_games');
    expect(fanout.length===metrics['mixed.play'].ms.length+(metrics['mixed.pass']?.ms.length||0),'missing_delivery');
  }
  async function verify(){
    await parallel(clients.map(async p=>{
      const profile=await api('profile',p,'profile');
      expect(profile.user.games===1&&profile.total===1&&profile.history[0].gameId===p.state.room.game.id,'profile_mismatch');
    }));
  }

  try{
    await phase('warmup',async()=>{
      const data=await api('warmup.health',null,'health');
      expect(data.online&&data.game==='qilu-guandan','unexpected_target');
      for(const path of paths)await request('warmup.static',path);
    });
    for(let offset=0;offset<users;offset+=24){
      if(offset){
        const t=now();
        await sleep(61000,undefined,{signal});
        report.authPauseMs+=round(now()-t);
      }
      await phase('accountAndSubscribe',()=>register(offset,Math.min(users-offset,24)));
    }
    expect(new Set(clients.map(p=>p.id)).size===users,'duplicate_account');
    await phase('roomSetup',()=>parallel(rooms.map(setup)));
    await phase('mixed',mixed);
    await phase('verify',verify);
  }catch(error){fail(error);}
  finally{
    for(const p of clients)clearTimeout(p.probeTimer);
    await Promise.allSettled(clients.map(p=>p.probe));
    for(const p of clients)clearTimeout(p.probeTimer);
    stop.abort();
    clearTimeout(limit);
    await Promise.allSettled(streams);
    await phase('cleanup',()=>Promise.allSettled(clients.filter(p=>p.cookie).map(async p=>{
      const r=p.state?.room;
      try{
        if(r&&(!r.game||r.game.phase==='result'))await action('cleanup.leave',p,{kind:'leave',code:r.code,gameId:r.game?.id});
      }finally{await api('cleanup.logout',p,'logout',{});}
    })));
    process.off('SIGINT',interrupt);process.off('SIGTERM',interrupt);
  }
  const totals={requests:0,successes:0,bytes:0,status:{},peakInFlight};
  report.operations={};
  for(const [name,{ms,...op}] of Object.entries(metrics)){
    report.operations[name]={...op,latencyMs:timing(ms)};
    for(const [label,n] of Object.entries(op.errors))report.errors[label]=(report.errors[label]||0)+n;
    if(!name.startsWith('mixed.'))continue;
    totals.requests+=op.requests;totals.bytes+=op.bytes;totals.successes+=ms.length;
    for(const [code,n] of Object.entries(op.status))totals.status[code]=(totals.status[code]||0)+n;
  }
  if(gameStart&&gameEnd){
    report.mixed={...totals,startedAt:new Date(performance.timeOrigin+gameStart).toISOString(),
      allRoomsActiveMs:firstFinish?round(firstFinish-gameStart):0,gameplayMs:round(gameEnd-gameStart),
      successfulHttpPerSecond:round(totals.successes*1000/phaseTimes.mixed),
      turnsPerSecond:round(fanout.length*1000/(gameEnd-gameStart)),
      toIndividualPeerMs:timing(push),toLastOfThreePeersMs:timing(fanout)};
  }
  report.durationMs=round(now()-started);
  report.ok=!report.failure&&!Object.keys(report.errors).length&&report.completedDeals===users/4;
  return report;
}

// Never create test accounts during normal "node --test" discovery.
if(import.meta.main&&!process.env.NODE_TEST_CONTEXT){
  let file;
  try{
    const args=options();
    file=await outputFile(args.out);
    const result=await run(args);
    const json=JSON.stringify(result,null,2)+'\n';
    if(file)await file.writeFile(json);
    console.log(file?JSON.stringify({ok:result.ok,failure:result.failure,mixed:result.mixed,errors:result.errors}):json);
    if(!result.ok)process.exitCode=1;
  }catch(error){
    console.error(reason(error));
    process.exitCode=1;
  }finally{await file?.close();}
}
