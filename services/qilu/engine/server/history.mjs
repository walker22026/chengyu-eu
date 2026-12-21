import { check } from './round.mjs';
import { recording,standings as tableStandings } from './archive.mjs';

// Keep large hand snapshots out of the paginated queries. Guest imports
// point to existing results. They never add rows to the scoring ledger.
const mine=`WITH mine AS (
  SELECT rowid AS stamp,*,0 AS imported FROM results WHERE userId=$user
  UNION ALL
  SELECT r.rowid,r.*,1 FROM savedGames k
    JOIN results r ON r.gameId=k.gameId AND r.userId=k.source
    WHERE k.account=$user AND NOT EXISTS
      (SELECT 1 FROM results own WHERE own.gameId=k.gameId AND own.userId=$user)
), entries AS (
  SELECT r.*,coalesce(d.variant,r.mode) AS variant,d.number AS deal,
    CASE WHEN r.place>=0 THEN coalesce(d.steps,0) ELSE 0 END AS steps,
    CASE WHEN r.place>=0 THEN coalesce(d.missing,0) ELSE 0 END AS missing,
    coalesce(v.position,0) AS position,coalesce(v.note,'') AS note,v.updated AS reviewed
  FROM mine r LEFT JOIN dealInfo d ON d.gameId=r.gameId
  LEFT JOIN reviewState v ON v.gameId=r.gameId AND v.userId=r.userId
) `;
const visible=`gameId,ended,mode,region,win,place,points,bombs,opponent,variant,deal,steps,missing,
  position,reviewed,imported,(note<>'') AS hasNote,CASE WHEN steps>0 THEN gameId END AS replay`;
const unavailable='未找到可查看的复盘';

export class History {
  constructor(store) {
    this.store=store;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS dealInfo (
        gameId TEXT PRIMARY KEY, variant TEXT NOT NULL, number INTEGER NOT NULL,
        steps INTEGER NOT NULL, missing INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS savedGames (
        account INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        gameId TEXT NOT NULL, source INTEGER NOT NULL,
        PRIMARY KEY(account,gameId), UNIQUE(gameId,source),
        FOREIGN KEY(gameId,source) REFERENCES results(gameId,userId) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS reviewState (
        userId INTEGER NOT NULL, gameId TEXT NOT NULL, position INTEGER NOT NULL DEFAULT 0,
        note TEXT NOT NULL DEFAULT '', updated INTEGER NOT NULL,
        PRIMARY KEY(userId,gameId),
        FOREIGN KEY(gameId,userId) REFERENCES results(gameId,userId) ON DELETE CASCADE
      );
    `);
    // New cloud databases never contained the legacy desktop replay format.
    if(store.db.legacyArchives===false)return;
    store.transaction(()=>{
      // Before all-mode recording, only free practice wrote a replay.
      store.db.exec(`INSERT INTO dealInfo
        SELECT gameId,'study',json_extract(data,'$.number'),json_array_length(data,'$.frames')-1,0
        FROM replays x WHERE NOT EXISTS (SELECT 1 FROM dealInfo d WHERE d.gameId=x.gameId)`);
      // An older settled room may still have the actual final order and
      // cards even though its moves were never recorded.
      const old=store.stmt(`SELECT data FROM rooms WHERE json_extract(data,'$.game.phase')='result'
        AND EXISTS (SELECT 1 FROM results WHERE gameId=json_extract(rooms.data,'$.game.id'))
        AND NOT EXISTS (SELECT 1 FROM replays WHERE gameId=json_extract(rooms.data,'$.game.id'))`).all();
      for(const row of old)this.archive(JSON.parse(row.data));
    });
  }
  archive(room) {
    const g=room.game,done=g.phase==='result';
    const moves=done?(room.frames??g.record??[]):[];
    this.store.stmt(`INSERT INTO dealInfo VALUES(?,?,?,?,?)
      ON CONFLICT(gameId) DO UPDATE SET steps=excluded.steps,missing=excluded.missing
      WHERE dealInfo.steps=0`).run(g.id,room.study?'study':room.mode,g.match.number,
        moves.length,done?Math.max(0,g.sequence-moves.length):0);
    if(!done)return;
    const review={members:room.seats.map(p=>p.uid),...recording(room)};
    this.store.stmt('INSERT OR IGNORE INTO replays VALUES(?,?)').run(g.id,JSON.stringify(review));
  }
  keepGuest(account,source) {
    check(this.store.user(source)?.guest && this.store.user(account)?.guest===0,'无法保存这份游客记录');
    this.store.stmt(`INSERT OR IGNORE INTO savedGames(account,gameId,source)
      SELECT ?,gameId,userId FROM results WHERE userId=?`).run(account,source);
  }
  page(user,{page=1,variant='all',outcome='all',through}={},size=8) {
    check(Number.isSafeInteger(+page) && +page>0 && +page<=1e9,'页码不正确');
    check(['all','online','practice','study'].includes(variant),'请选择对局类型');
    check(['all','win','loss','forfeit','replay','note'].includes(outcome),'请选择对局结果');
    // Hold the upper boundary across pages, even on tied timestamps.
    if(through===undefined)through=this.store.stmt(mine+'SELECT coalesce(max(stamp),0) AS n FROM mine').get({user}).n;
    check(Number.isSafeInteger(+through) && +through>=0,'请刷新对局记录');
    const args={user,through:+through,variant,outcome};
    const where=` FROM entries WHERE stamp<=$through AND ($variant='all' OR variant=$variant)
      AND ($outcome='all' OR ($outcome='win' AND win=1) OR ($outcome='loss' AND win=0)
        OR ($outcome='forfeit' AND place=-1) OR ($outcome='replay' AND steps>0)
        OR ($outcome='note' AND note<>''))`;
    const total=this.store.stmt(mine+'SELECT count(*) AS n'+where).get(args).n;
    const pages=Math.max(1,Math.ceil(total/size));
    page=Math.min(+page,pages);
    const rows=this.store.stmt(mine+'SELECT '+visible+where+
      ' ORDER BY ended DESC, stamp DESC LIMIT $size OFFSET $offset').all({...args,size,offset:(page-1)*size});
    return {rows,total,page,pages,variant,outcome,through:+through};
  }
  entry(user,id) {
    check(typeof id==='string' && id.length>0 && id.length<=100,unavailable,404);
    const row=this.store.stmt(mine+'SELECT '+visible+',userId,note FROM entries WHERE gameId=$id').get({user,id});
    check(row,unavailable,404);
    return row;
  }
  recording(userId,gameId) {
    const row=this.store.stmt('SELECT data FROM replays WHERE gameId=?').get(gameId);
    if(!row)return null;
    const {members,...data}=JSON.parse(row.data);
    const seat=members.indexOf(userId);
    check(seat>=0,unavailable,404);
    return {members,seat,data};
  }
  detail(user,id) {
    const {userId,...row}=this.entry(user,id);
    const saved=this.recording(userId,id);
    if(!saved){
      // A settled pre-recording table still has a row per human. We do
      // not know their seats or the order of any missing computer players.
      const people=this.store.stmt(`SELECT u.name,u.avatar,r.win,r.place,(r.userId=?) AS mine,
          (r.place=-1) AS left FROM results r JOIN users u ON u.id=r.userId
          WHERE r.gameId=? ORDER BY CASE r.place WHEN 0 THEN 5 WHEN -1 THEN 6 ELSE r.place END`)
        .all(userId,id);
      return {...row,legacy:true,standings:people.some(p=>p.place>=0)?people:[]};
    }
    const {members,seat,data}=saved;
    const results=this.store.stmt('SELECT userId,place,win FROM results WHERE gameId=?').all(id);
    const standings=tableStandings(data,members.map(uid=>results.find(result=>result.userId===uid)));
    // A forfeited seat can see standings after settlement, never private cards.
    const hands=row.place>=0?data.frames.at(-1).hands:undefined;
    return {...row,standings,seat,level:data.level,hands};
  }
  replay(user,id) {
    const row=this.entry(user,id);
    check(row.replay,unavailable,404);
    const saved=this.recording(row.userId,id);
    check(saved,unavailable,404);
    const {seat,data}=saved;
    if(row.position)data.position=row.position;
    if(row.missing)data.missing=row.missing;
    return {...data,seat};
  }
  review(user,{id,position,note}) {
    const row=this.entry(user,id);
    check(row.replay,unavailable,404);
    check(position!==undefined || note!==undefined,'请提供进度或复盘笔记');
    if(position!==undefined)check(Number.isInteger(position) && position>=0 && position<=row.steps,'回放进度不正确');
    if(note!==undefined)check(typeof note==='string' && note.length<=500,'复盘笔记最多 500 个字符');
    // Merge the two independent fields so seeking on a second device never
    // replaces a note saved from the first device.
    const updated=Date.now();
    this.store.stmt(`INSERT INTO reviewState VALUES(?,?,?,?,?)
      ON CONFLICT(userId,gameId) DO UPDATE SET
      position=excluded.position,note=excluded.note,updated=excluded.updated`)
      .run(row.userId,id,position??row.position,note?.trim()??row.note,updated);
    return {updated};
  }
}
