import {createHash} from 'node:crypto';
import {Buffer} from 'node:buffer';

// Temporary, signed maintenance for the pre-launch data set. The signing
// key and the fixed login list remain outside the repository.
export const endpoint='https://chengyu.eu/api/qilu/launch-cleanup';
const publicKey='MCowBQYDK2VwAyEAkhIzsnujF8iMzWakWOYk6ajC2pSHXXNcpBHGfQk3D9g=';
const manifest='68de6852be624b5ab205c97b8cb4aa4f320a6e7c860bf45ba851ac29d034ddee';
const expires=Date.parse('2026-12-21T14:00:00Z');
const cutoff=Date.parse('2026-12-21T12:50:28Z');
const begin=Date.parse('2026-12-21T12:28:30.153Z');
const end=Date.parse('2026-12-21T12:30:11.352Z');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const marks=a=>a.map(()=>'?').join(',');
const fail=reason=>{throw new Stop(reason);};
class Stop extends Error {}

async function authorize(request){
  try{
    const now=Date.now(),size=Number(request.headers.get('Content-Length'));
    if(now>=expires||request.url!==endpoint||request.method!=='POST'||
       request.headers.get('Origin')!=='https://chengyu.eu'||
       request.headers.get('Content-Type')!=='application/json'||!size||size>1536)return;
    const {message,signature}=await request.json();
    if(typeof message!=='string'||typeof signature!=='string')return;
    const key=await crypto.subtle.importKey('spki',Buffer.from(publicKey,'base64'),'Ed25519',false,['verify']);
    if(!await crypto.subtle.verify('Ed25519',key,Buffer.from(signature,'base64'),Buffer.from(message)))return;
    const input=JSON.parse(message);
    if(!Number.isSafeInteger(input.issued)||Math.abs(input.issued-now)>60000||
       hash([input.nonce,input.accounts])!==manifest||!['inspect','apply'].includes(input.op))return;
    return input;
  }catch{return;}
}

function inspect(sql,input){
  const all=(q,...args)=>sql.exec(q,...args).toArray();
  const named=input.accounts;
  const rows=all(`SELECT id,guest,name,login,avatar,created,games,wins,points FROM users
    WHERE login IN (?,?,?) OR (created BETWEEN ? AND ? AND name GLOB '联测*')
    ORDER BY created,id`,...named,begin,end);
  const qa=rows.filter(u=>/^联测[a-f0-9]{6}[1-4]$/.test(u.name)&&u.created>=begin&&u.created<=end);
  const accounts=named.map(login=>rows.find(u=>u.login===login));
  const eligible=u=>u&&u.guest===0&&u.name===u.login&&u.created<cutoff;
  const group=qa.length===4&&qa.every((u,i)=>eligible(u)&&u.name===qa[0].name.slice(0,-1)+(i+1)
    &&u.avatar===i&&u.games===1&&u.wins===0&&u.points===0);
  const summary={
    qa:qa.length,verifiedGroup:group,expected:named.map((_,i)=>!accounts[i]?'absent':eligible(accounts[i])?'matched':'mismatch'),
    accounts:sql.exec('SELECT count(*) AS n FROM users').one().n
  };
  const stop=reason=>({summary:{...summary,ready:false,reason}});
  if(!group||!accounts.every(eligible))return stop('identity');
  const users=[...qa,...accounts];
  const ids=users.map(u=>u.id);
  if(new Set(ids).size!==7)return stop('duplicate');
  const ix=marks(ids);
  const results=all(`SELECT * FROM results WHERE userId IN (${ix}) ORDER BY ended,userId`,...ids);
  const run=results.filter(r=>qa.some(u=>u.id===r.userId));
  const deal=run[0]?.gameId;
  const exclusive=run.length===4&&qa.every((u,i)=>{
    const r=run.find(row=>row.userId===u.id);
    return r&&r.gameId===deal&&r.mode==='online'&&r.place===-1&&r.win===0&&r.points===0&&r.ended>=begin&&r.ended<=end;
  })&&sql.exec('SELECT COUNT(*) AS n FROM results WHERE gameId=?',deal).one().n===4;
  summary.qaDeal=exclusive;
  if(!exclusive)return stop('deal');
  summary.roster=users.map(({id,created,games,wins,points})=>({id,created,games,wins,points}));
  if(users.some(u=>{
    const history=results.filter(row=>row.userId===u.id);
    return history.length!==u.games||history.reduce((n,r)=>n+r.points,0)!==u.points||
      history.reduce((n,r)=>n+r.win,0)!==u.wins;
  }))return stop('ledger');
  if(all(`SELECT 1 FROM savedGames WHERE source IN (${ix}) AND account NOT IN (${ix}) LIMIT 1`,...ids,...ids).length)
    return stop('outside import');
  // All seven identities were created today. No settled day can contain them.
  if(sql.exec('SELECT count(*) AS n FROM settlements').one().n)return stop('settled day');
  const codes=[],deals=new Set(results.map(r=>r.gameId)),mixed=new Set();
  for(const {code,seats,host,gameId} of all(`SELECT code,json_extract(data,'$.seats') AS seats,
      json_extract(data,'$.host') AS host,json_extract(data,'$.game.id') AS gameId FROM rooms`)){
    const people=JSON.parse(seats).filter(p=>p?.uid).map(p=>p.uid);
    if(!people.some(id=>ids.includes(id))&&!ids.includes(host))continue;
    if(people.some(id=>!ids.includes(id))||!ids.includes(host))return stop('shared live room');
    codes.push(code);
    if(gameId)deals.add(gameId);
  }
  if(deals.size>80||codes.length>7)return stop('unexpected volume');
  for(const gameId of deals){
    const members=sql.exec(`SELECT json_extract(data,'$.members') AS members FROM replays WHERE gameId=?`,gameId).next().value;
    if(members&&JSON.parse(members.members).some(id=>id!=null&&!ids.includes(id)))mixed.add(gameId);
    if(all(`SELECT 1 FROM results WHERE gameId=? AND userId NOT IN (${ix}) LIMIT 1`,gameId,...ids).length)mixed.add(gameId);
  }
  const privateDeals=[...deals].filter(id=>!mixed.has(id));
  const targets=[
    ['reviewState','userId',ids],['savedGames','account',ids],['sessions','userId',ids],
    ['results','userId',ids],['rooms','code',codes],['replays','gameId',privateDeals],
    ['dealInfo','gameId',privateDeals],['users','id',ids]
  ];
  Object.assign(summary,{sharedDeals:mixed.size,ready:true});
  return {summary,ids,codes,targets};
}


// Hash records inside the object. No verifier, session digest, move or
// private note leaves storage. The plan fingerprint binds the dry run to
// the precise rows. The second digest guards all other rows in the write.
function capture(sql,targets){
  const counts={},keep=createHash('sha256'),remove=createHash('sha256');
  for(const [table,key,values] of [...targets,['settlements'],['meta'],['sqlite_sequence']]){
    const match=values?.length?`${key} IN (${marks(values)})`:'0';
    const records=sql.exec(`SELECT rowid AS rowNumber,*,(${match}) AS matched FROM ${table} ORDER BY rowid`,...(values||[]));
    if(key)counts[table]=0;
    for(const row of records){
      if(row.matched)counts[table]++;
      (row.matched?remove:keep).update(JSON.stringify([table,row],
        (_,value)=>value instanceof ArrayBuffer?Buffer.from(value).toString('base64'):value));
    }
  }
  return {counts,keep:keep.digest('hex'),remove:remove.digest('hex')};
}

function run(sql,input){
  const {summary,targets,ids,codes}=inspect(sql,input);
  if(!summary.ready){
    if(input.op==='apply')fail('not ready');
    return {report:summary};
  }
  const before=capture(sql,targets);
  const digest=hash([input.nonce,ids,summary.sharedDeals,before.remove]);
  if(input.op==='inspect')return {report:{...summary,counts:before.counts,digest}};
  if(input.digest!==digest||Date.now()>=expires||Math.abs(input.issued-Date.now())>60000)fail('stale plan');
  if(before.counts.users!==7)fail('invalid count');
  for(const [table,key,values] of targets){
    if(!values.length)continue;
    sql.exec(`DELETE FROM ${table} WHERE ${key} IN (${marks(values)})`,...values);
    if(sql.exec('SELECT changes() AS n').one().n!==before.counts[table])fail('affected rows');
  }
  const after=capture(sql,targets);
  if(Object.values(after.counts).some(n=>n!==0)||before.keep!==after.keep)fail('verification');
  if(sql.exec('PRAGMA foreign_key_check').toArray().length)fail('foreign keys');
  const remaining=sql.exec('SELECT COUNT(*) AS n FROM users').one().n;
  if(remaining!==summary.accounts-7)fail('account delta');
  return {ids,codes,report:{deleted:before.counts,remaining,othersUnchanged:true,foreignKeysValid:true}};
}

export async function retire(request,storage,game){
  const input=await authorize(request);
  const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store'}});
  if(!input)return reply({error:'Not found'},404);
  let result,bookmark;
  try{
    bookmark=await storage.getCurrentBookmark();
    if(!bookmark)fail('missing recovery point');
    result=storage.transactionSync(()=>run(storage.sql,input));
  }catch(e){
    return reply({error:e instanceof Stop?e.message:'storage failure'},409);
  }
  if(result.ids)result.report.streamErrors=game.forgetRetired(result.ids,result.codes);
  return reply({...result.report,bookmark});
}
