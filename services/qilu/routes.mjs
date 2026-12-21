export const prefix='/api/qilu/';
export const cookieName='qilu_site';
const reads=new Set(['health','session','state','time','events','profile','history','replay','leaderboard']);
const writes=new Set(['login','register','logout','disconnect','action','review']);
export function route(path,method) {
  if(!path.startsWith(prefix))return null;
  const key=path.slice(prefix.length);
  return (method==='GET'&&reads.has(key)||method==='POST'&&writes.has(key))?key:null;
}
export const sessionToken=cookie=>cookie?.match(/(?:^|;\s*)qilu_site=([A-Za-z\d_-]{43})(?:;|$)/)?.[1];
