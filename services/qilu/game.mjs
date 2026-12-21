import {createHash,randomUUID} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {Rooms} from './engine/server/rooms.mjs';
import {check,UserError} from './engine/server/round.mjs';
import {route,prefix,cookieName,sessionToken} from './routes.mjs';

const privacy={'Cache-Control':'private, no-store, no-transform','X-Content-Type-Options':'nosniff'};
const json=(data,status=200,headers=privacy)=>Response.json(data,{status,headers});
const encoder=new TextEncoder();
const tagFor=token=>createHash('sha256').update('site-context:'+token).digest('base64url').slice(0,22);

async function read(req){
  check(req.headers.get('content-type')?.split(';')[0]==='application/json','请使用 JSON 请求',415);
  check(req.body,'请求格式错误');
  let size=0;
  const chunks=[];
  for await(const chunk of req.body) {
    size+=chunk.byteLength;
    check(size<=8192,'请求内容过大',413);
    chunks.push(chunk);
  }
  let data;
  try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw new UserError('请求格式错误');}
  check(data&&typeof data==='object'&&!Array.isArray(data),'请求格式错误');
  return data;
}

// Bound the number of memory-intensive password checks per runtime.
function admissions(max){
  const waiting=[];
  let active=0;
  return async fn=>{
    if(active===max){
      check(waiting.length<24,'登录人数较多，请稍后重试',429);
      await new Promise(resolve=>waiting.push(resolve));
    }else active++;
    try{return await fn();}
    finally{
      const next=waiting.shift();
      if(next)next();else active--;
    }
  };
}

export function createGame({store,authConcurrency=4,timing={},onPresenceChange=()=>{}}){
  const instance=randomUUID(),streams=new Map(),limits=new Map(),receipts=new Map();
  const admit=admissions(authConcurrency);
  let serial=0,closing=false;
  const rooms=new Rooms(store,notify,{...timing,isOnline:uid=>streams.has(uid),
    restoreStudy(code){
      const row=store.stmt('SELECT data FROM rooms WHERE code=?').get(code);
      return row&&JSON.parse(row.data);
    }
  });
  function limit(key,n,period=60000) {
    const now=Date.now();
    let bucket=limits.get(key);
    if(!bucket||bucket.end<=now)limits.set(key,bucket={end:now+period,count:0});
    check(++bucket.count<=n,'操作较频繁，请稍后再试',429);
  }
  function state(uid){
    return {instance,packet:++serial,user:store.user(uid),room:rooms.view(uid),now:Date.now()};
  }
  function cookie(session,secure){
    return {...privacy,'Set-Cookie':cookieName+'='+(session?.token||'')+'; HttpOnly; SameSite=Strict; Path='+prefix+
      '; Max-Age='+(session?.age||0)+(secure?'; Secure':'')};
  }
  function disconnect(c,revoked=false){
    if(!c.detach())return;
    if(revoked)c.controller.enqueue(encoder.encode('data: {"signedOut":true}\n\n'));
    c.controller.close();
  }
  function notify(uid){
    const group=streams.get(uid);
    if(!group||closing)return;
    let packet;
    for(const c of group){
      if(c.until<=Date.now()){disconnect(c,true);continue;}
      if(c.controller.desiredSize<=0){disconnect(c);continue;}
      packet??=encoder.encode('data: '+JSON.stringify(state(uid))+'\n\n');
      c.controller.enqueue(packet);
    }
  }
  function presence(uid) {
    const room=rooms.get(uid);
    if(room)for(const p of room.seats)if(p?.uid&&!p.left)notify(p.uid);
  }
  // Late disconnects must only close their own connection, even when
  // multiple tabs or devices share one account.
  function events(u,tag,id) {
    const group=streams.get(u.id)??new Set();
    check(group.size<8,'同一账号打开的游戏页面过多，请先关闭其他页面',429);
    const c={tag,id,until:u.expires,lastSeen:Date.now()};
    c.detach=()=>{
      if(!group.delete(c))return false;
      if(!group.size){
        streams.delete(u.id);
        rooms.connected(u.id,false);
        presence(u.id);
      }
      onPresenceChange();
      return true;
    };
    const body=new ReadableStream({
      start(controller){
        c.controller=controller;
        controller.enqueue(encoder.encode(': connected\n\n'));
      },
      cancel(){c.detach();}
    },{highWaterMark:512*1024,size:chunk=>chunk.byteLength});
    group.add(c);
    streams.set(u.id,group);
    rooms.connected(u.id,true);
    if(rooms.get(u.id))presence(u.id);
    else notify(u.id);
    onPresenceChange();
    return new Response(body,{headers:{...privacy,'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'}});
  }
  const authForbidden='登录状态已变更，请重新进入游戏';
  async function handle(req,address){
    try{
      check(!closing,'服务正在重启',503);
      const url=new URL(req.url);
      const secure=url.protocol==='https:';
      const key=route(url.pathname,req.method);
      check(key,'没有这个服务',404);
      if(key==='health')return json({game:'qilu-guandan',online:true});
      check(req.headers.get('x-qilu-client')==='web','请在网页中打开游戏',403);
      // Read the body first. A sign-out on another device may interleave
      // while an HTTP upload is pending. Every mutation below is synchronous
      // after the last session check.
      const body=req.method==='POST'?await read(req):null;
      const token=sessionToken(req.headers.get('cookie'));
      const user=store.session(token);
      if(key==='session'){
        if(!user)return json({user:null,room:null,now:Date.now()});
        return json({...state(user.id),session:tagFor(token)});
      }
      if(key==='register'||key==='login'){
        check(!user,'此浏览器已有登录账号，请刷新页面或先退出账号',409);
        limit('auth:'+address,30);
        check(typeof body.name==='string'&&body.name.length<=48,'请输入有效的用户名');
        const login=body.name.trim().normalize('NFKC').toLowerCase();
        limit('name:'+login,12);
        const uid=await admit(async()=>{
          check(!req.signal.aborted&&!closing,'登录请求已取消',503);
          if(key==='register')check(!store.stmt('SELECT 1 FROM users WHERE login=?').get(login),'这个用户名已有人使用，请换一个',409);
          return (await store.authenticate(key,body)).id;
        });
        check(!req.signal.aborted&&!closing,'登录请求已取消',503);
        const session=store.issue({id:uid});
        return json({...state(uid),session:tagFor(session.token)},200,cookie(session,secure));
      }
      check(user&&!user.guest,authForbidden,401);
      const tag=tagFor(token);
      check(req.headers.get('x-qilu-session')===tag,authForbidden,401);
      const uid=user.id;
      limit('account:'+uid,900);
      if(key==='logout'){
        store.revoke(token);
        for(const c of streams.get(uid)??[])if(c.tag===tag)disconnect(c,true);
        return json({signedOut:true},200,cookie(null,secure));
      }
      if(key==='events'||key==='time'||key==='disconnect'){
        const id=req.headers.get('x-qilu-stream');
        check(typeof id==='string'&&/^[a-zA-Z0-9_-]{12,64}$/.test(id),'连接标识无效');
        const current=[...(streams.get(uid)??[])].find(c=>c.tag===tag&&c.id===id);
        if(key==='events'){
          limit('open:'+uid,48);
          check(!current,'该连接已经打开',409);
          return events(user,tag,id);
        }
        if(key==='disconnect'){
          if(current)disconnect(current);
          return json({disconnected:true});
        }
        check(current,'请重新连接牌桌',409);
        current.lastSeen=Date.now();
        return json({now:current.lastSeen,instance});
      }
      if(key==='state')return json(state(uid));
      if(key==='profile')return json(store.profile(uid));
      const query=url.searchParams;
      if(key==='leaderboard')return json(store.leaderboard(query.get('which')));
      if(key==='history')return json(query.has('id')?store.history.detail(uid,query.get('id')):
        store.history.page(uid,Object.fromEntries(query)));
      if(key==='replay')return json(store.replay(uid,query.get('id')));
      if(key==='review'){
        check(body.viewer===uid,authForbidden,409);
        limit('review:'+uid,240);
        return json(store.history.review(uid,body));
      }
      if(key==='action'){
        check(body.viewer===uid&&typeof body.requestId==='string'&&/^[a-zA-Z0-9_-]{12,64}$/.test(body.requestId),
          '操作身份已变更，请刷新牌桌',409);
        limit('action:'+uid,500);
        const now=Date.now(),receipt=tag+':'+body.requestId;
        const old=receipts.get(receipt);
        const fingerprint=createHash('sha256').update(JSON.stringify(body)).digest('base64url');
        if(old&&old.until>now){
          check(old.fingerprint===fingerprint,'重复操作不一致，请刷新牌桌',409);
          return json(state(uid));
        }
        if(body.kind==='create'||body.kind==='join'){
          limit('room:'+uid,36);limit('address:'+address,180);
        }
        if(body.kind==='ready'){
          // A peer confirming the same table must not invalidate our consent.
          // A change of seat, region, game or room still requires confirmation.
          const room=rooms.get(uid);
          check(room&&Number.isInteger(body.seat)&&typeof body.ready==='boolean'&&
            room.code===body.code&&room.region===body.region&&
            (room.game?.id??null)===(body.gameId??null)&&room.seats[body.seat]?.uid===uid,
            '牌桌已变化，请重新确认赛区和座位',409);
        }
        if(['region','seat','start','bot','fill','remove'].includes(body.kind)){
          check(rooms.get(uid)?.revision===body.revision,'房间有变化，请重新确认',409);
        }
        rooms.command(user,body,now);
        receipts.set(receipt,{fingerprint,until:now+120000});
        return json(state(uid));
      }
      throw new UserError('没有这个服务',404);
    }catch(error){
      if(!(error instanceof UserError)&&!req.signal.aborted)console.error('qilu request failed',error.code||error.name);
      const known=error instanceof UserError;
      return json({error:known?error.message:'服务器暂时无法处理，请稍后重试'},known?error.status:500);
    }
  }
  const ping=encoder.encode(': ping\n\n');
  function heartbeat(now=Date.now()){
    store.rollover(now);
    for(const group of streams.values())for(const c of group){
      if(c.until<=now)disconnect(c,true);
      else if(now-c.lastSeen>15000||c.controller.desiredSize<=0)disconnect(c);
      else c.controller.enqueue(ping);
    }
    for(const [k,v] of limits)if(v.end<=now)limits.delete(k);
    for(const [k,v] of receipts)if(v.until<=now)receipts.delete(k);
  }
  function close(){
    if(closing)return;
    closing=true;
    for(const group of streams.values())for(const c of group)disconnect(c);
  }
  function forgetRetired(ids,codes){
    for(const code of codes){
      rooms.byCode.delete(code);
      rooms.parked.delete(code);
    }
    for(const id of ids){
      rooms.members.delete(id);
      rooms.presence.delete(id);
    }
    let streamErrors=0;
    for(const id of ids)for(const c of streams.get(id)??[]){
      try{disconnect(c,true);}
      catch{streamErrors++;}
    }
    return streamErrors;
  }
  return {handle,rooms,heartbeat,close,forgetRetired,get connected(){return streams.size>0;}};
}
