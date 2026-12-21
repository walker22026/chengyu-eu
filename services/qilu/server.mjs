import http from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {Readable} from 'node:stream';
import {Store} from './engine/server/store.mjs';
import {createGame} from './game.mjs';

const sameKey=(actual,expected)=>actual?.length===expected.length&&
  Buffer.byteLength(actual)===expected.length&&timingSafeEqual(Buffer.from(actual),expected);

// The optional loopback Node preview and the deployed Durable Object use
// the same game dispatcher and per-viewer response format.
export function gameServer({file,origin,proxyKey,timing={}}){
  const site=new URL(origin);
  const secure=site.protocol==='https:';
  if(site.origin!==origin||(!secure&&site.hostname!=='127.0.0.1')||!file||!proxyKey||proxyKey.length<32)
    throw new Error('请配置网站来源、数据库位置和服务间凭据');
  const keyBytes=Buffer.from('Bearer '+proxyKey);
  const store=new Store(file);
  const game=createGame({store,timing});
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store, no-transform');
    res.setHeader('X-Content-Type-Options','nosniff');
    const fail=(status,message)=>{
      if(res.headersSent||res.destroyed)return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({error:message}));
    };
    if(!sameKey(req.headers.authorization,keyBytes)||req.headers['x-qilu-origin']!==origin)
      return fail(403,'来源不匹配');
    const ctl=new AbortController();
    res.once('close',()=>ctl.abort());
    try{
      const request=new Request(origin+req.url,{
        method:req.method,headers:req.headers,signal:ctl.signal,
        ...(req.method==='POST'?{body:Readable.toWeb(req),duplex:'half'}:{})
      });
      const response=await game.handle(request,req.headers['x-qilu-address']||req.socket.remoteAddress);
      if(res.destroyed){await response.body.cancel();return;}
      res.writeHead(response.status,Object.fromEntries(response.headers));
      const source=Readable.fromWeb(response.body);
      source.once('error',()=>res.destroy());
      res.once('close',()=>source.destroy());
      source.pipe(res);
    }catch(error){
      if(!res.destroyed)console.error('qilu local transport failed',error.code||error.name);
      fail(500,'服务器暂时无法处理，请稍后重试');
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  const ticks=setInterval(()=>{
    try{game.rooms.tick();}catch(error){console.error('qilu tick failed',error.code||error.name);}
  },timing.tickMs??100);
  const heartbeat=setInterval(()=>{
    try{game.heartbeat();}catch(error){console.error('qilu heartbeat failed',error.code||error.name);}
  },4000);
  let closing=false;
  async function close(){
    if(closing)return;
    closing=true;clearInterval(ticks);clearInterval(heartbeat);
    game.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    store.close();
  }
  return {server,rooms:game.rooms,store,close};
}
