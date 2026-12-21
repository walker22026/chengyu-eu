import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { check } from './round.mjs';
import { History } from './history.mjs';

const derive = promisify(scrypt);
const dayMs=86400000;
export const chinaDay = time => new Date(time+8*3600000).toISOString().slice(0,10);
const tokenHash = token => createHash('sha256').update(token).digest('hex');
const sessionLifetime=30*dayMs;
const fields='id, name, avatar, guest, points, games, wins';
const kdf={N:65536,r:8,p:2,maxmem:128*1024*1024};

export class SqlStore {
  constructor(db, now=Date.now()) {
    this.db = db;
    this.cache = new Map();
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, login TEXT UNIQUE,
        salt TEXT, verifier BLOB, avatar INTEGER NOT NULL, guest INTEGER NOT NULL,
        created INTEGER NOT NULL, points INTEGER NOT NULL DEFAULT 0,
        games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS sessions (
        digest TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessionExpiry ON sessions(expires);
      CREATE TABLE IF NOT EXISTS rooms (
        code TEXT PRIMARY KEY, data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS results (
        gameId TEXT NOT NULL, userId INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        ended INTEGER NOT NULL, day TEXT NOT NULL, mode TEXT NOT NULL, region TEXT NOT NULL,
        win INTEGER NOT NULL, place INTEGER NOT NULL, points INTEGER NOT NULL, bombs INTEGER NOT NULL,
        opponent TEXT NOT NULL, PRIMARY KEY (gameId,userId)
      );
      CREATE INDEX IF NOT EXISTS history ON results(userId,ended DESC);
      CREATE INDEX IF NOT EXISTS resultDay ON results(day,userId);
      CREATE TABLE IF NOT EXISTS replays (gameId TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settlements (day TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);
    `);
    this.history=new History(this);
    this.stmt("INSERT OR IGNORE INTO meta VALUES('firstDay',?)").run(chinaDay(now));
    this.day=null;
    this.rollover(now);
  }
  stmt(query) {
    if (!this.cache.has(query)) this.cache.set(query,this.db.prepare(query));
    return this.cache.get(query);
  }
  close() { this.db.close(); }
  transaction(fn) {
    if(this.db.transactionSync)return this.db.transactionSync(fn);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value=fn();
      this.db.exec('COMMIT');
      return value;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  user(id) {
    return this.stmt('SELECT '+fields+' FROM users WHERE id=?').get(id);
  }
  canReturn(id,now) {
    return !!this.stmt(`SELECT 1 FROM users WHERE id=? AND
        (guest=0 OR EXISTS(SELECT 1 FROM sessions WHERE userId=users.id AND expires>?))`).get(id,now);
  }
  guest(now=Date.now()) {
    const name='游客'+randomInt(100000,1000000);
    const result=this.stmt('INSERT INTO users(name,avatar,guest,created) VALUES(?,?,1,?)')
      .run(name,randomInt(3),now);
    return this.user(result.lastInsertRowid);
  }
  async authenticate(action, input, now=Date.now()) {
    check(typeof input.name==='string' && typeof input.password==='string','请输入用户名和密码');
    const name=input.name.trim().normalize('NFKC');
    const login=name.toLowerCase();
    check(/^[\p{Script=Han}a-zA-Z0-9_]{2,12}$/u.test(name) && !/^游客/.test(name),
      '用户名限 2～12 位汉字、字母、数字或下划线，不能以“游客”开头');
    check(input.password.length>=6 && input.password.length<=80 && input.password.trim(),
      '密码需要 6～80 个字符，不能全为空格');
    if (action==='register') {
      check(Number.isInteger(input.avatar) && input.avatar>=0 && input.avatar<6,'请选择头像');
      const salt=randomBytes(16).toString('hex');
      const verifier=await derive(input.password,salt,32,kdf);
      const row=this.stmt('INSERT OR IGNORE INTO users(name,login,salt,verifier,avatar,guest,created) VALUES(?,?,?,?,?,0,?)')
        .run(name,login,salt,verifier,input.avatar,now);
      check(row.changes,'这个用户名已有人使用，请换一个',409);
      return this.user(row.lastInsertRowid);
    }
    const row=this.stmt('SELECT id,salt,verifier FROM users WHERE login=?').get(login);
    const attempt=await derive(input.password,row?.salt || 'unknown-account',32,kdf);
    check(row && timingSafeEqual(attempt,row.verifier),'用户名或密码不正确',401);
    return this.user(row.id);
  }
  issue(user,now=Date.now()) {
    const token=randomBytes(32).toString('base64url');
    const age=user.guest ? dayMs : sessionLifetime;
    this.stmt('INSERT INTO sessions VALUES(?,?,?)').run(tokenHash(token),user.id,now+age);
    return {token,age:age/1000};
  }
  session(token,now=Date.now()) {
    if (!token) return null;
    return this.stmt('SELECT '+fields+',expires FROM users JOIN sessions ON users.id=sessions.userId WHERE digest=? AND expires>?')
      .get(tokenHash(token),now);
  }
  revoke(token) {
    if (token) this.stmt('DELETE FROM sessions WHERE digest=?').run(tokenHash(token));
  }
  rooms(parkStudies=false) {
    // A website cold start needs the code and seat owners of a dormant
    // study. Load its hands and recording only when a player returns.
    const rows=parkStudies ? this.stmt(`SELECT CASE
      WHEN json_extract(data,'$.study')=1 AND json_extract(data,'$.game.phase')<>'result'
        AND json_extract(data,'$.updated')<?
      THEN json_object('parked',1,'code',code,'seats',json_extract(data,'$.seats'))
      ELSE data END AS data FROM rooms`).all(Date.now()-dayMs)
      : this.stmt('SELECT data FROM rooms').all();
    return rows.map(r=>JSON.parse(r.data));
  }
  removeRoom(code) { this.stmt('DELETE FROM rooms WHERE code=?').run(code); }
  save(room,rows=[],now=Date.now()) {
    const data=JSON.stringify(room);
    this.rollover(now);
    this.transaction(()=>{
      this.stmt('INSERT OR REPLACE INTO rooms VALUES(?,?)').run(room.code,data);
      const g=room.game;
      if (rows.length && g?.match) this.history.archive(room);
      for (const r of rows) {
        const row=this.stmt('INSERT OR IGNORE INTO results VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(room.game.id,r.uid,now,chinaDay(now),room.mode,room.region,+r.win,r.place,r.points,r.bombs,r.opponent);
        if (row.changes) this.stmt('UPDATE users SET points=points+?,games=games+1,wins=wins+? WHERE id=?')
          .run(r.points,+r.win,r.uid);
      }
    });
  }
  profile(id) {
    const user=this.user(id);
    const stats=this.stmt(`SELECT mode,COUNT(*) AS games,SUM(win) AS wins,SUM(place=1) AS tops,
        SUM(points) AS points,SUM(bombs) AS bombs FROM results WHERE userId=? GROUP BY mode`).all(id);
    const {rows:history,total}=this.history.page(id,{},20);
    return {user,stats,history,total};
  }
  replay(id,gameId) {
    return this.history.replay(id,gameId);
  }
  boardFor(day) {
    const end=Date.parse(day+'T00:00:00+08:00')+dayMs;
    const total=this.stmt('SELECT COUNT(*) AS n FROM users WHERE guest=0 AND created<?').get(end).n;
    const list=this.stmt(`SELECT u.id,u.name,u.avatar,COALESCE(SUM(r.points),0) AS points,
        COALESCE(SUM(r.win),0) AS wins,COUNT(r.gameId) AS games FROM users u
        LEFT JOIN results r ON r.userId=u.id AND r.day=?
        WHERE u.guest=0 AND u.created<? GROUP BY u.id
        ORDER BY points DESC,wins DESC,games ASC,u.id ASC LIMIT 100`).all(day,end);
    return {day,total,list};
  }
  // Daily snapshots are immutable. Recover missed midnights when the process
  // was offline. The current day is never precomputed or externally supplied.
  rollover(now=Date.now()) {
    const today=chinaDay(now);
    if (this.day===today) return;
    const latest=this.stmt('SELECT MAX(day) AS day FROM settlements').get().day;
    const first=latest || this.stmt("SELECT value FROM meta WHERE key='firstDay'").get().value;
    for(let d=Date.parse(first+'T00:00:00+08:00')+(latest?dayMs:0); chinaDay(d)<today; d+=dayMs) {
      const snap=this.boardFor(chinaDay(d));
      this.stmt('INSERT OR IGNORE INTO settlements VALUES(?,?)').run(snap.day,JSON.stringify(snap));
    }
    this.stmt('DELETE FROM sessions WHERE expires<=?').run(now);
    this.day=today;
  }
  leaderboard(which,now=Date.now()) {
    this.rollover(now);
    if (which==='yesterday') {
      const day=chinaDay(now-dayMs);
      const row=this.stmt('SELECT data FROM settlements WHERE day=?').get(day);
      return row ? JSON.parse(row.data) : {day,total:0,list:[],empty:true};
    }
    if (which==='all') {
      const list=this.stmt(`SELECT id,name,avatar,points,wins,games FROM users WHERE guest=0
        ORDER BY points DESC,wins DESC,games ASC,id ASC LIMIT 100`).all();
      const total=this.stmt('SELECT COUNT(*) AS n FROM users WHERE guest=0').get().n;
      return {day:null,total,list};
    }
    return this.boardFor(chinaDay(now));
  }
}
