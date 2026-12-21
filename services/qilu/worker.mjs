// Keep the HTML and all game assets on the site's normal static asset path.
// Only the game API crosses the server boundary. Never proxy arbitrary paths,
// cookies, client-supplied forwarding headers, redirects or other credentials.
import {route,prefix,cookieName,sessionToken} from './routes.mjs';
import {endpoint} from './retire.mjs';
export {QiluGame} from './cloud.mjs';

function error(status,message) {
  return Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
}
const unavailable=()=>error(503,'联机服务暂不可用，请稍后重试或先进行本机练习。');
export default {
  async fetch(req,env) {
    const url=new URL(req.url);
    if(req.url===endpoint&&req.method==='POST'&&req.headers.get('Origin')===url.origin){
      return env.QILU_GAME.getByName('chengyu.eu').fetch(req);
    }
    if(!url.pathname.startsWith(prefix))return env.ASSETS.fetch(req);
    const key=route(url.pathname,req.method);
    if(!key)return error(404,'没有这个服务');
    const source=req.headers.get('Origin');
    const site=req.headers.get('Sec-Fetch-Site');
    if((site&&site!=='same-origin')||(source&&source!==url.origin)||
      (req.method==='POST'&&source!==url.origin))return error(403,'请从本站进入游戏');
    const preview=url.protocol==='http:'&&url.hostname==='127.0.0.1';
    if(!preview&&url.origin!=='https://chengyu.eu')return error(403,'请从本站进入游戏');
    try {
      if(+req.headers.get('Content-Length')>8192)return error(413,'请求内容过大');
      const headers=new Headers({
        'X-Qilu-Address':req.headers.get('CF-Connecting-IP')||'local',
        'Accept-Encoding':'identity'
      });
      for(const name of ['Content-Type','X-Qilu-Session','X-Qilu-Client','X-Qilu-Stream']){
        const value=req.headers.get(name);
        if(value)headers.set(name,value);
      }
      const token=sessionToken(req.headers.get('Cookie'));
      if(token)headers.set('Cookie',cookieName+'='+token);
      const init={method:req.method,body:req.body,headers,redirect:'manual',signal:req.signal};
      let response;
      if(preview&&env.QILU_ORIGIN){
        // The desktop launcher can still open its earlier local practice DB.
        const upstream=new URL(env.QILU_ORIGIN);
        if(upstream.origin!==env.QILU_ORIGIN||url.origin===upstream.origin||
           upstream.hostname!=='127.0.0.1'||!env.QILU_PROXY_KEY||env.QILU_PROXY_KEY.length<32)return unavailable();
        headers.set('Authorization','Bearer '+env.QILU_PROXY_KEY);
        headers.set('X-Qilu-Origin',url.origin);
        response=await fetch(upstream.origin+url.pathname+url.search,init);
      }else{
        const instance=env.QILU_GAME.getByName(preview?'local-game':'chengyu.eu');
        response=await instance.fetch(req.url,init);
      }
      if(response.status>=300&&response.status<400)return unavailable();
      const out=new Headers({'Cache-Control':'private, no-store, no-transform',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
      const type=response.headers.get('Content-Type')||'';
      if(!/^(application\/json|text\/event-stream)\b/.test(type))return unavailable();
      out.set('Content-Type',type);
      const cookie=response.headers.get('Set-Cookie');
      if(cookie?.startsWith(cookieName+'=')&&['register','login','logout'].includes(key))out.set('Set-Cookie',cookie);
      return new Response(response.body,{status:response.status,headers:out});
    }catch(error){
      if(!req.signal.aborted)console.error('Game request failed',error.name);
      return unavailable();
    }
  }
};
