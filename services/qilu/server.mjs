import http from 'node:http';
import {createHash,randomUUID,timingSafeEqual} from 'node:crypto';
import {Store} from './engine/server/store.mjs';
import {Rooms} from './engine/server/rooms.mjs';
import {check,UserError} from './engine/server/round.mjs';
import {route,prefix,cookieName,sessionToken} from './routes.mjs';

const json=(res,data,status=200)=>{
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
};
const tagFor=token=>createHash('sha256').update('site-context:'+token).digest('base64url').slice(0,22);
const sameKey=(actual,expected)=>actual?.length===expected.length&&
  Buffer.byteLength(actual)===expected.length&&timingSafeEqual(Buffer.from(actual),expected);
async function read(req){
  check(req.headers['content-type']?.split(';')[0]==='application/json','请使用 JSON 请求',415);
  let size=0;
  const chunks=[];
  for await(const chunk of req) {
    size+=chunk.length;
    check(size<=8192,'请求内容过大',413);
    chunks.push(chunk);
  }
  let data;
  try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw new UserError('请求格式错误');}
  check(data&&typeof data==='object'&&!Array.isArray(data),'请求格式错误');
  return data;
}

// Run a bounded number of the original scrypt password checks in parallel.
// Waiting here leaves the event loop free for live turns and heartbeats.
function admissions(){
  const waiting=[];
  let active=0;
  return async fn=>{
    if(active===4){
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

export function gameServer({file,origin,proxyKey,timing={}}){
  const site=new URL(origin);
  const secure=site.protocol==='https:';
  if(site.origin!==origin||(!secure&&site.hostname!=='127.0.0.1')||!file||!proxyKey||proxyKey.length<32)
    throw new Error('请配置网站来源、数据库位置和服务间凭据');
  const keyBytes=Buffer.from('Bearer '+proxyKey);
  const store=new Store(file);
  const instance=randomUUID(),streams=new Map(),limits=new Map(),receipts=new Map();
  const admit=admissions();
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
  function setCookie(res,session){
    res.setHeader('Set-Cookie',cookieName+'='+(session?.token||'')+'; HttpOnly; SameSite=Strict; Path='+prefix+
      '; Max-Age='+(session?.age||0)+(secure?'; Secure':''));
  }
  function disconnect(c,revoked=false){
    c.detach();
    if(c.res.writableEnded||c.res.destroyed)return;
    c.res.end(revoked?'data: {"signedOut":true}\n\n':'');
  }
  function notify(uid){
    const group=streams.get(uid);
    if(!group||closing)return;
    let packet;
    for(const c of group){
      if(c.res.writableEnded||c.res.destroyed)continue;
      if(c.until<=Date.now()){disconnect(c,true);continue;}
      if(c.res.writableLength>512*1024){disconnect(c);continue;}
      packet??='data: '+JSON.stringify(state(uid))+'\n\n';
      c.res.write(packet);
    }
  }
  function presence(uid) {
    const room=rooms.get(uid);
    if(room)for(const p of room.seats)if(p?.uid&&!p.left)notify(p.uid);
  }
  // A proxy can hold its upstream connection after the browser has closed.
  // Bind liveness to one connection, so a late close cannot remove another
  // tab, a second device, or a replacement connection after a reconnect.
  function events(res,u,tag,id) {
    const group=streams.get(u.id)??new Set();
    check(group.size<8,'同一账号打开的游戏页面过多，请先关闭其他页面',429);
    const c={res,tag,id,until:u.expires,lastSeen:Date.now()};
    res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'});
    res.write(': connected\n\n');
    group.add(c);
    streams.set(u.id,group);
    rooms.connected(u.id,true);
    c.detach=()=>{
      if(!group.delete(c))return;
      if(!group.size){
        streams.delete(u.id);
        rooms.connected(u.id,false);
        presence(u.id);
      }
    };
    res.once('close',c.detach);
    if(rooms.get(u.id))presence(u.id);
    else notify(u.id);
  }
  const authForbidden='登录状态已变更，请重新进入游戏';
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store, no-transform');
    res.setHeader('X-Content-Type-Options','nosniff');
    try{
      check(!closing,'服务正在重启',503);
      check(sameKey(req.headers.authorization,keyBytes)&&req.headers['x-qilu-origin']===origin,'来源不匹配',403);
      const url=new URL(req.url,origin);
      const key=route(url.pathname,req.method);
      check(key,'没有这个服务',404);
      if(key==='health')return json(res,{game:'qilu-guandan',online:true});
      check(req.headers['x-qilu-client']==='web','请在网页中打开游戏',403);
      // Read the body first. A sign-out on another device may interleave
      // while an HTTP upload is pending. Every mutation below is synchronous
      // after the last session check.
      const body=req.method==='POST'?await read(req):null;
      const token=sessionToken(req.headers.cookie);
      const user=store.session(token);
      const address=req.headers['x-qilu-address']||req.socket.remoteAddress;
      if(key==='session'){
        if(!user)return json(res,{user:null,room:null,now:Date.now()});
        return json(res,{...state(user.id),session:tagFor(token)});
      }
      if(key==='register'||key==='login'){
        check(!user,'此浏览器已有登录账号，请刷新页面或先退出账号',409);
        limit('auth:'+address,30);
        check(typeof body.name==='string'&&body.name.length<=48,'请输入有效的用户名');
        const login=body.name.trim().normalize('NFKC').toLowerCase();
        limit('name:'+login,12);
        const uid=await admit(async()=>{
          check(!res.destroyed&&!closing,'登录请求已取消',503);
          if(key==='register')check(!store.stmt('SELECT 1 FROM users WHERE login=?').get(login),'这个用户名已有人使用，请换一个',409);
          return (await store.authenticate(key,body)).id;
        });
        if(res.destroyed||closing)return;
        const session=store.issue({id:uid});
        setCookie(res,session);
        return json(res,{...state(uid),session:tagFor(session.token)});
      }
      check(user&&!user.guest,authForbidden,401);
      const tag=tagFor(token);
      check(req.headers['x-qilu-session']===tag,authForbidden,401);
      const uid=user.id;
      limit('account:'+uid,900);
      if(key==='logout'){
        store.revoke(token);
        setCookie(res,null);
        for(const c of streams.get(uid)??[])if(c.tag===tag)disconnect(c,true);
        return json(res,{signedOut:true});
      }
      if(key==='events'||key==='time'||key==='disconnect'){
        const id=req.headers['x-qilu-stream'];
        check(typeof id==='string'&&/^[a-zA-Z0-9_-]{12,64}$/.test(id),'连接标识无效');
        const current=[...(streams.get(uid)??[])].find(c=>c.tag===tag&&c.id===id);
        if(key==='events'){
          limit('open:'+uid,48);
          check(!current,'该连接已经打开',409);
          return events(res,user,tag,id);
        }
        if(key==='disconnect'){
          if(current)disconnect(current);
          return json(res,{disconnected:true});
        }
        check(current,'请重新连接牌桌',409);
        current.lastSeen=Date.now();
        return json(res,{now:current.lastSeen,instance});
      }
      if(key==='state')return json(res,state(uid));
      if(key==='profile')return json(res,store.profile(uid));
      const query=url.searchParams;
      if(key==='leaderboard')return json(res,store.leaderboard(query.get('which')));
      if(key==='history')return json(res,query.has('id')?store.history.detail(uid,query.get('id')):
        store.history.page(uid,Object.fromEntries(query)));
      if(key==='replay')return json(res,store.replay(uid,query.get('id')));
      if(key==='review'){
        check(body.viewer===uid,authForbidden,409);
        limit('review:'+uid,240);
        return json(res,store.history.review(uid,body));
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
          return json(res,state(uid));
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
        return json(res,state(uid));
      }
      throw new UserError('没有这个服务',404);
    }catch(error){
      if(!(error instanceof UserError)&&!res.destroyed)console.error('qilu request failed',error.code||error.name);
      if(!res.headersSent&&!res.destroyed)json(res,{error:error instanceof UserError?error.message:'服务器暂时无法处理，请稍后重试'},error.status||500);
      else if(!res.writableEnded)res.end();
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  const ticks=setInterval(()=>{
    try{rooms.tick();}catch(error){console.error('qilu tick failed',error.code||error.name);}
  },timing.tickMs??100);
  const heartbeat=setInterval(()=>{
    const now=Date.now();
    try{store.rollover(now);}catch(error){console.error('qilu daily settlement failed',error.code||error.name);}
    for(const group of streams.values())for(const c of group){
      if(c.res.writableEnded||c.res.destroyed)continue;
      if(c.until<=now)disconnect(c,true);
      else if(now-c.lastSeen>15000||c.res.writableLength>512*1024)disconnect(c);
      else c.res.write(': ping\n\n');
    }
    for(const [k,v] of limits)if(v.end<=now)limits.delete(k);
    for(const [k,v] of receipts)if(v.until<=now)receipts.delete(k);
  },4000);
  async function close(){
    if(closing)return;
    closing=true;clearInterval(ticks);clearInterval(heartbeat);
    for(const group of streams.values())for(const c of group)disconnect(c);
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    store.close();
  }
  return {server,rooms,store,close};
}
