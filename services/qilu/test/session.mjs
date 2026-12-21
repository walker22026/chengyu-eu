// Exercise the Worker with the local Durable Object or Node adapter. Loopback
// origin and database. Never use a real account or a published host.
import {randomUUID,randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {chooseMove} from '../engine/shared/cards.mjs';

const origin='http://127.0.0.1:8797';
const base=origin+'/api/qilu/';
const fresh=()=>({name:'牌'+randomBytes(4).toString('hex'),password:randomBytes(18).toString('base64url'),avatar:3});
let requests=0;
const success=[];
const pass=label=>{success.push(label);console.log('PASS',label);};
async function api(p,route,body,expect=200,extra={}){
  const headers={'X-Qilu-Client':'web'};
  if(p?.cookie){headers.Cookie=p.cookie;headers['X-Qilu-Session']=p.tag;}
  if(body)Object.assign(headers,{Origin:origin,'Content-Type':'application/json'});
  const r=await fetch(base+route,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
    headers:{...headers,...extra},signal:AbortSignal.timeout(10000),redirect:'error'});
  requests++;
  assert.match(r.headers.get('cache-control')||'',/no-store/);
  const data=await r.json();
  if(expect)assert.equal(r.status,expect,route+' got '+r.status+' '+(data.error||''));
  if(!r.ok){assert.deepEqual(Object.keys(data),['error']);return {status:r.status};}
  if(data.user){
    assert(!('verifier' in data.user||'login' in data.user||'salt' in data.user||'token' in data||'password' in data));
    if(p?.id)assert.equal(data.user.id,p.id);
  }
  if(['register','login'].includes(route)){
    const cookie=r.headers.get('Set-Cookie');
    assert(/HttpOnly/i.test(cookie)&&/SameSite=Strict/.test(cookie)&&/Path=\/api\/qilu\//.test(cookie));
    assert(!cookie.includes('Domain='));
    Object.assign(p,{cookie:cookie.split(';')[0],tag:data.session,id:data.user.id});
  }
  return {status:r.status,...data};
}
const state=p=>api(p,'state');
const act=(p,body,expect=200)=>api(p,'action',{viewer:p.id,requestId:randomUUID(),...body},expect);
const auth=(p,kind='register',expect=200)=>api(p,kind,{name:p.name,password:p.password,avatar:p.avatar},expect);
async function main(){
  const health=await api(null,'health');
  assert.equal(health.game,'qilu-guandan');assert.equal(health.online,true);
  assert.equal((await api(null,'session')).user,null);
  for(const key of ['profile','history','replay','events','state','leaderboard'])await api(null,key,null,401);
  for(const key of ['guest','lan','tap/login'])await api(null,key,{},404);
  await api(null,'action',{},401);await api(null,'register',{},403,{Origin:'https://untrusted.invalid'});
  await api(null,'register',{},403,{Origin:'null'});
  await api(null,'register',{},400);await api(null,'register',{...fresh(),password:'bad'},400);
  pass('anonymous routes, origins, body validation');
  const same=fresh();
  const twins=[{...same},{...same,name:same.name.toUpperCase()}];
  const registrations=await Promise.all(twins.map(p=>auth(p,'register',null)));
  assert.deepEqual(registrations.map(s=>s.status).sort(),[200,409]);
  const host=twins.find(t=>t.id),canon=host.name;
  const wide=canon.replace(/[a-zA-Z0-9]/g,c=>String.fromCharCode(c.charCodeAt(0)+65248));
  await auth({...same,name:wide},'register',409);
  await auth({...fresh(),name:canon},'login',401);
  const second={...same,name:wide};await auth(second,'login');
  assert.equal(second.id,host.id);assert.notEqual(second.tag,host.tag);
  const others=[fresh(),fresh(),fresh(),fresh()];
  await Promise.all(others.map(p=>auth(p)));
  const [friend,two,three,four]=others;
  const stale={...friend,tag:host.tag};
  for(const key of ['state','events','profile','history','replay'])await api(stale,key,null,401);
  await act(stale,{kind:'create',mode:'online',region:'jinan'},401);
  await act(friend,{kind:'create',mode:'online',region:'jinan',viewer:host.id},409);
  await api(stale,'logout',{},401);
  assert(!(await state(friend)).room);
  await api(friend,'login',same,409);
  pass('registration race, normalized names, invalid password, session binding');
  // Each tab owns one stream. A late "pagehide" from a previous stream or
  // another session must not close the new tab's connection.
  const open=async p=>{
    const headers={'X-Qilu-Client':'web',Cookie:p.cookie,'X-Qilu-Session':p.tag,'X-Qilu-Stream':randomUUID()};
    const ctl=new AbortController();
    const r=await fetch(base+'events',{headers,signal:AbortSignal.any([ctl.signal,AbortSignal.timeout(10000)])});
    requests++;
    assert.equal(r.status,200);
    assert((await r.body.getReader().read()).value.length);
    return {headers:{'X-Qilu-Stream':headers['X-Qilu-Stream']},close:()=>ctl.abort()};
  };
  const x=await open(host),y=await open(host);
  try{
    await api(host,'time',null,200,x.headers);
    await api(second,'disconnect',{},200,x.headers);
    await api(host,'time',null,200,x.headers);
    await api(host,'disconnect',{},200,x.headers);
    await api(host,'disconnect',{},200,x.headers);
    await api(host,'time',null,409,x.headers);
    await api(host,'time',null,200,y.headers);
    await api(host,'disconnect',{},200,y.headers);
    await api(host,'time',null,409,y.headers);
  }finally{x.close();y.close();}
  pass('same-session tabs and second device have independent connection lifetimes');
  const create={kind:'create',mode:'online',region:'qingdao',requestId:randomUUID()};
  const [one,again]=await Promise.all([act(host,create),act(host,create)]);
  const {code}=one.room;assert.match(code,/^\d{6}$/);assert.equal(again.room.code,code);
  assert.equal((await state(second)).room.seat,0);
  await act(second,{...create,requestId:randomUUID()},400);
  await act(host,{...create,region:'jinan'},409);
  await act(friend,{kind:'join',code:'010'},400);
  await act(friend,{kind:'join',code});await act(two,{kind:'join',code});
  const race=await Promise.all([three,four].map(p=>act(p,{kind:'join',code},null)));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,400]);
  const last=race[0].status===200?three:four;
  const observer=last===three?four:three;
  const players=[host,friend,two,last];
  assert.equal((await state(observer)).room,null);
  const full=(await state(host)).room;
  assert.equal(full.seats.filter(Boolean).length,4);assert.equal(full.revision,4);
  await act(friend,{kind:'start',code,revision:4},403);
  await act(host,{kind:'fill',difficulty:2,code,revision:4},400);
  await act(host,{kind:'remove',seat:2,code,revision:1},409);
  await act(host,{kind:'region',code,revision:4,region:'jinan'});
  await act(friend,{kind:'ready',code,seat:2,region:'qingdao',ready:true},409);
  await act(friend,{kind:'ready',code,seat:0,region:'jinan',ready:true},409);
  await act(friend,{kind:'ready',code,seat:[2],region:'jinan',ready:true},409);
  await act(friend,{kind:'ready',code,seat:2,region:'jinan',ready:'false'},409);
  const ready=await Promise.all(players.slice(1).map(async p=>{
    const r=(await state(p)).room;
    return act(p,{kind:'ready',code,revision:5,seat:r.seat,region:'jinan',ready:true});
  }));
  assert.deepEqual(ready.map(v=>v.room.revision).sort(),[6,7,8]);
  await act(host,{kind:'start',code,revision:8});
  const views=await Promise.all(players.map(state));
  const game=views[0].room.game;
  const cards=views.flatMap(r=>r.room.game.hand.map(c=>c.id));
  assert.equal(cards.length,108);assert.equal(new Set(cards).size,108);
  for(const v of views){
    assert.equal(v.room.game.id,game.id);
    assert.equal(v.room.game.hand.length,27);
    assert(!('hands' in v.room.game||'record' in v.room.game||'frames' in v.room||'deck' in v.room.game));
  }
  await act(observer,{kind:'join',code},400);
  await api(observer,'replay?id='+game.id,null,404);
  await api(host,'history?id='+game.id,null,404);
  pass('fourth seat race, single room, host-only controls, four private hands');
  const actor=players[views.findIndex(v=>v.room.seat===game.turn)];
  const away=players.find(p=>p!==actor);
  const first=(await state(actor)).room.game;
  const body={kind:'play',code,gameId:game.id,sequence:0,ids:[first.hand[0].id],requestId:randomUUID()};
  await act(away,body,400);
  const [a,b]=await Promise.all([act(actor,body),act(actor,body)]);
  assert.equal(a.room.game.sequence,1);assert.equal(b.room.game.sequence,1);
  await act(actor,{...body,requestId:randomUUID()},409);
  const seen=await state(second);
  assert.equal(seen.room.game.sequence,1);assert.equal(seen.room.game.id,game.id);
  await api(second,'logout',{});await api(second,'profile',null,401);
  assert.equal((await state(host)).room.code,code);
  pass('stale and duplicate actions, same-account second device and logout');
  const bySeat=[];
  for(const [index,p] of players.entries())bySeat[views[index].room.seat]=p;
  let pos=a.room.game;
  while(pos.phase!=='result'){
    assert(pos.sequence<460);const current=bySeat[pos.turn],packet=await state(current);
    const {game:g,seat}=packet.room;
    const m=chooseMove({...g,seat,difficulty:2});
    const input=m?{kind:'play',ids:m.cards.map(c=>c.id),as:{type:m.type,value:m.value}}:{kind:'pass'};
    pos=(await act(current,{...input,code,gameId:g.id,sequence:g.sequence})).room.game;
    assert.equal(pos.sequence,g.sequence+1);
  }
  for(const p of players){
    const info=await api(p,'profile');
    assert.equal(info.total,1);assert.equal(info.user.games,1);
    const replay=await api(p,'replay?id='+game.id);assert.equal(replay.frames.length,pos.sequence+1);
    assert.equal(replay.frames[0].hands.length,4);
    assert(!('members' in replay));
  }
  const note={viewer:host.id,id:game.id,note:'仅房主可见',position:3};
  await api(host,'review',note);await api(friend,'review',note,409);
  await api(observer,'review',{...note,viewer:observer.id},404);
  for(const key of ['history','replay'])await api(observer,key+'?id='+game.id,null,404);
  assert.equal((await api(friend,'history?id='+game.id)).note,'');
  assert.equal((await api(host,'history?id='+game.id)).note,note.note);
  assert.equal((await api(host,'replay?id='+game.id)).position,3);
  assert.equal((await api(observer,'history')).total,0);
  for(const p of players)await act(p,{kind:'leave',gameId:game.id,code});
  await api(host,'logout',{});await api(host,'replay?id='+game.id,null,401);
  const back={...same};await auth(back,'login');
  assert.equal(back.id,host.id);assert.notEqual(back.tag,host.tag);
  assert.equal((await api(back,'history?id='+game.id)).note,note.note);
  for(const p of [...others,back])await api(p,'logout',{});
  pass('full deal, authorized replay, private notes, relogin and revocation');
  console.log(JSON.stringify({ok:true,requests,groups:success.length,turns:pos.sequence}));
}
if(import.meta.main&&!process.env.NODE_TEST_CONTEXT)await main();
