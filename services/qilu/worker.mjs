// Keep the HTML and all game assets on the site's normal static asset path.
// Only the game API crosses the server boundary. Never proxy arbitrary paths,
// cookies, client-supplied forwarding headers, redirects or other credentials.
import {route,prefix,cookieName,sessionToken} from './routes.mjs';

function error(status,message) {
  return Response.json({error:message},{status,headers:{'Cache-Control':'no-store'}});
}
const unavailable=()=>error(503,'联机服务暂不可用，请稍后重试或先进行本机练习。');
export default {
  async fetch(req,env) {
    const url=new URL(req.url);
    if(!url.pathname.startsWith(prefix))return env.ASSETS.fetch(req);
    const key=route(url.pathname,req.method);
    if(!key)return error(404,'没有这个服务');
    const source=req.headers.get('Origin');
    const site=req.headers.get('Sec-Fetch-Site');
    if((site&&site!=='same-origin')||(source&&source!==url.origin)||
      (req.method==='POST'&&source!==url.origin))return error(403,'请从本站进入游戏');
    if(!env.QILU_ORIGIN||!env.QILU_PROXY_KEY||env.QILU_PROXY_KEY.length<32)return unavailable();
    try {
      const upstream=new URL(env.QILU_ORIGIN);
      const preview=url.protocol==='http:'&&url.hostname==='127.0.0.1'&&upstream.hostname==='127.0.0.1';
      if(upstream.origin!==env.QILU_ORIGIN||url.origin===upstream.origin||
         (!preview&&(url.protocol!=='https:'||upstream.protocol!=='https:')))return unavailable();
      if(+req.headers.get('Content-Length')>8192)return error(413,'请求内容过大');
      const headers=new Headers({
        'Authorization':'Bearer '+env.QILU_PROXY_KEY,
        'X-Qilu-Origin':url.origin,
        'X-Qilu-Address':req.headers.get('CF-Connecting-IP')||'local',
        'Accept-Encoding':'identity'
      });
      for(const name of ['Content-Type','X-Qilu-Session','X-Qilu-Client','X-Qilu-Stream']){
        const value=req.headers.get(name);
        if(value)headers.set(name,value);
      }
      const token=sessionToken(req.headers.get('Cookie'));
      if(token)headers.set('Cookie',cookieName+'='+token);
      const response=await fetch(upstream.origin+url.pathname+url.search,{
        method:req.method,body:req.body,headers,redirect:'manual',signal:req.signal
      });
      if(response.status>=300&&response.status<400)return unavailable();
      const out=new Headers({'Cache-Control':'private, no-store, no-transform',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
      const type=response.headers.get('Content-Type')||'';
      if(!/^(application\/json|text\/event-stream)\b/.test(type))return unavailable();
      out.set('Content-Type',type);
      const cookie=response.headers.get('Set-Cookie');
      if(cookie?.startsWith(cookieName+'=')&&['register','login','logout'].includes(key))out.set('Set-Cookie',cookie);
      return new Response(response.body,{status:response.status,headers:out});
    }catch{return unavailable();}
  }
};
