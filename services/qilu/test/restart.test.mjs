import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp,unlink,rmdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {gameServer} from '../server.mjs';
import {Store} from '../engine/server/store.mjs';
import {createGame} from '../game.mjs';

test('a cold start reserves dormant study seats without loading the deal',async t=>{
  const store=new Store(':memory:');
  t.after(()=>store.close());
  const host=await store.authenticate('register',{avatar:0,name:'玩家',password:randomBytes(12).toString('hex')});
  const {rooms}=createGame({store});
  rooms.command(host,{kind:'create',region:'qingdao',mode:'practice',quick:true,difficulty:1,study:true});
  rooms.tick(rooms.get(host.id).deadline);
  const saved=structuredClone(rooms.get(host.id));
  saved.updated=Date.now()-86400001;
  store.save(saved);
  const [stub]=store.rooms(true);
  assert.equal(stub.code,saved.code);
  assert.equal(stub.seats[0].uid,host.id);
  assert(!('game' in stub));
  const restored=createGame({store}).rooms;
  assert.equal(restored.byCode.size,0);
  assert(restored.parked.has(saved.code));
  assert.equal(restored.members.get(host.id),saved.code);
  assert.deepEqual(restored.get(host.id),saved);
  assert(!restored.parked.has(saved.code));
  assert.equal(restored.byCode.size,1);
});

// All network calls terminate on ephemeral loopback ports. Simulate the
// trusted Worker's HTTPS-origin header without needing a live domain.
test('registered players resume the same deal across a server restart',async t=>{
  const dir=await mkdtemp(fileURLToPath(new URL('./.restore-',import.meta.url)));
  const file=join(dir,'test.sqlite');
  const origin='https://game.invalid',proxyKey=randomBytes(32).toString('hex');
  let app,base;
  t.after(async()=>{
    await app?.close();
    for(const suffix of ['','-wal','-shm']){
      try{await unlink(file+suffix);}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    await rmdir(dir);
  });
  async function start(){
    app=gameServer({file,origin,proxyKey});
    app.server.listen(0,'127.0.0.1');
    await once(app.server,'listening');
    base='http://127.0.0.1:'+app.server.address().port+'/api/qilu/';
  }
  async function api(p,key,body,status=200,auth=proxyKey){
    const headers={Authorization:'Bearer '+auth,'X-Qilu-Origin':origin,'X-Qilu-Client':'web'};
    if(p.cookie)Object.assign(headers,{Cookie:p.cookie,'X-Qilu-Session':p.session});
    if(body)headers['Content-Type']='application/json';
    const r=await fetch(base+key,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body),signal:AbortSignal.timeout(8000)});
    assert.equal(r.status,status);
    const data=await r.json();
    if(key==='register'){
      const cookie=r.headers.get('set-cookie');
      assert.match(cookie,/; Secure/);
      Object.assign(p,{cookie:cookie.split(';')[0],session:data.session,id:data.user.id});
    }
    return data;
  }
  const action=(p,body,status)=>api(p,'action',{requestId:randomUUID(),viewer:p.id,...body},status);
  await start();
  const players=[{},{},{},{}],host=players[0];
  await api(host,'health',null,403,'missing');
  for(const [avatar,p] of players.entries()){
    await api(p,'register',{avatar,name:'访客'+avatar,password:randomBytes(12).toString('hex')});
  }
  const {room:{code}}=await action(host,{kind:'create',region:'jinan',mode:'online'});
  for(const p of players.slice(1))await action(p,{kind:'join',code});
  const room=(await api(host,'state')).room;
  await action(host,{kind:'start',revision:room.revision,code});
  const table=()=>Promise.all(players.map(p=>api(p,'state')));
  const initial=await table();
  const who=initial.findIndex(v=>v.room.game.turn===v.room.seat);
  const {game}=initial[who].room;
  const play={kind:'play',code,gameId:game.id,sequence:0,ids:[game.hand[0].id],requestId:randomUUID()};
  await action(players[who],play);
  const before=await table();
  await app.close();
  await start();
  const restored=await table();
  for(const [i,s] of restored.entries()){
    assert.notEqual(s.instance,before[i].instance);
    assert.equal(s.user.id,players[i].id);
    for(const key of ['code','seat','deadline','revision'])assert.equal(s.room[key],before[i].room[key]);
    assert.equal(s.room.game.id,game.id);
    assert.equal(s.room.game.sequence,1);
    assert.deepEqual(s.room.game.hand,before[i].room.game.hand);
    assert(!('hands' in s.room.game));
  }
  await action(players[who],play,409);
  const next=restored.findIndex(v=>v.room.seat===v.room.game.turn);
  const after=await action(players[next],{kind:'pass',code,gameId:game.id,sequence:1});
  assert.equal(after.room.game.sequence,2);
  await api(host,'logout',{});
  await app.close();
  await start();
  await api(host,'state',null,401);
  assert.equal((await api(players[1],'state')).room.game.sequence,2);
});
