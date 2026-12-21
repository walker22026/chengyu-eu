import { randomInt } from 'node:crypto';
import { deal, drawOne, arrange, act, computer, perspective, check } from './round.mjs';
import { isRegion, isLevel, bots, roundEnd, winPoints } from '../shared/rules.mjs';

const person=u=>({uid:u.id,name:u.name,avatar:u.avatar,bot:0,auto:false,ready:true});
const robot=level=>({uid:null,bot:level,auto:true,ready:true});
const extraNames=[['朵朵','大海'],['阿杰','小飒'],['梅姨','虎哥']];
function assignCharacters(r) {
  const used=new Set(r.seats.filter(active).map(p=>p.avatar));
  for (const p of r.seats) {
    if(!p?.bot)continue;
    const level=p.bot;
    const pool=[bots[level].avatar,level+5,level+8];
    const idx=pool.findIndex(avatar=>!used.has(avatar));
    p.avatar=pool[Math.max(0,idx)];
    p.name=idx>0?extraNames[level-1][idx-1]:bots[level].role;
    used.add(p.avatar);
  }
}
const live=r=>r.game && r.game.phase!=='result';
const active=p=>Boolean(p?.uid && !p.left);
const validSeat=n=>Number.isInteger(n)&&n>=0&&n<4;
const roomUsers=r=>r?.seats.filter(active).map(p=>p.uid)||[];

function score(room, seat, quit=false) {
  const {game:g,seats,mode}=room;
  const win=!quit && g.result.team===seat%2;
  const doubleDown=g.result?.double && g.result.team!==seat%2;
  const opponent=[seats[(seat+1)%4],seats[(seat+3)%4]].map(p=>p.bot?bots[p.bot].name:'真人').join(' / ');
  return {
    uid:seats[seat].uid,win,place:quit?-1:doubleDown?0:g.order.indexOf(seat)+1,
    points:win?winPoints(mode,seats,seat):0,bombs:g.bombs[seat],opponent
  };
}
export class Rooms {
  constructor(store,notify=()=>{},options={}) {
    this.store=store;
    this.notify=notify;
    this.byCode=new Map();
    this.members=new Map();
    this.parked=new Set();
    this.restoreStudy=options.restoreStudy;
    this.turnMs=options.turnMs??45000;
    this.botMs=options.botMs??1050;
    this.drawMs=options.drawMs??500;
    this.hasStream=options.isOnline??(()=>true);
    this.presence=new Map();
    this.grace=options.grace??60000;
    for (const r of store.rooms(!!this.restoreStudy)) {
      if (r.parked && this.restoreStudy) {
        this.parked.add(r.code);
        for (const id of roomUsers(r)) this.members.set(id,r.code);
        continue;
      }
      // Older conventional tables have no prefix of recorded moves.
      if (live(r) && !r.study) r.frames??=[];
      this.remember(r);
    }
  }
  // Browser disconnects are immediate. HTTP-only clients signal presence
  // when they issue a command, which also covers the initial SSE handshake.
  connected(uid,online,now=Date.now()) {
    if (!this.members.has(uid)) return;
    this.presence.set(uid,{online,at:now});
  }
  isOnline(uid,now=Date.now()) {
    if (this.hasStream(uid)) return true;
    const seen=this.presence.get(uid);
    return !!seen?.online && now-seen.at<this.grace;
  }
  absentSince(uid,now) {
    if (this.isOnline(uid,now)) return null;
    const seen=this.presence.get(uid);
    if (!seen || seen.online) this.connected(uid,false,now);
    return this.presence.get(uid).at;
  }
  coverAt(r,now) {
    if (!r.unlimited || !live(r) || r.game.phase==='draw')return null;
    const p=r.seats[r.game.turn];
    if(p.auto || !active(p))return null;
    const since=this.absentSince(p.uid,now);
    return since==null?null:since+this.grace;
  }
  remember(room) {
    this.byCode.set(room.code,room);
    for (const id of roomUsers(room)) this.members.set(id,room.code);
  }
  get(uid) {
    const code=this.members.get(uid);
    if(this.parked.has(code)){
      const room=this.restoreStudy(code);
      check(room,'暂时无法恢复练习桌，请稍后重试',503);
      this.remember(room);
      this.parked.delete(code);
    }
    return this.byCode.get(code);
  }
  view(uid) {
    const r=this.get(uid);
    if (!r) return null;
    const seat=r.seats.findIndex(p=>p?.uid===uid && !p.left);
    const seats=r.seats.map((p,i)=>p ? {
      name:p.name,avatar:p.avatar,bot:p.bot,auto:p.auto,ready:p.ready,
      online:!!p.bot || (!p.left && this.isOnline(p.uid)),left:!!p.left,host:r.host===p.uid,seat:i
    } : null);
    return {code:r.code,mode:r.mode,region:r.region,seats,seat,host:r.host===uid,revision:r.revision,
      study:!!r.study,unlimited:!!r.unlimited,drawPace:r.drawPace??2,paused:!!r.paused,drawLeft:!!r.seats[seat].drawLeft,
      coverAt:r.host===uid?this.coverAt(r,Date.now()):null,
      canReplay:r.game?.phase==='result' && !!(r.frames??r.game.record)?.length,
      speed:r.speed,deadline:r.deadline,game:r.game ? perspective(r.game,seat) : null};
  }
  publish(r,previous,rows=[],now=Date.now()) {
    const past=roomUsers(previous);
    if (!r.game || !previous) assignCharacters(r);
    r.revision++;
    r.updated=now;
    if (roomUsers(r).length) {
      this.store.save(r,rows,now);
      for (const id of past) this.members.delete(id);
      this.remember(r);
    } else {
      // If the last player leaves during a deal, save their loss before
      // closing. No bot-only table can award further points.
      if (rows.length) this.store.save(r,rows,now);
      this.store.removeRoom(r.code);
      this.byCode.delete(r.code);
      for (const id of past) this.members.delete(id);
    }
    for (const id of past) if (!this.members.has(id)) this.presence.delete(id);
    for (const id of new Set([...past,...roomUsers(r)])) this.notify(id);
  }
  schedule(r,now,first=false) {
    if (!live(r)) { r.deadline=null; return; }
    if (r.game.phase==='draw') {
      r.manualDeadline=null;
      r.deadline=r.paused ? null : now+Math.round(this.drawMs*[0,1.6,1,.6][r.drawPace]);
      return;
    }
    const p=r.seats[r.game.turn];
    const allAuto=r.seats.every(p=>p.auto);
    const delay=first?Math.min(1250,this.botMs):0;
    r.manualDeadline=r.unlimited?null:now+this.turnMs+delay;
    r.deadline=p.auto ? now+delay+Math.round(this.botMs*(allAuto ? .52 : 1)/r.speed) : r.manualDeadline;
  }
  create(u,b,now) {
    check(!this.get(u.id),'你已有房间，请先离开');
    check(isRegion(b.region) && ['online','practice'].includes(b.mode),'请选择赛区和玩法');
    check((b.study===undefined||typeof b.study==='boolean')&&(!b.study||b.mode==='practice'),'只有练习房可以自由练习');
    check(b.unlimited===undefined||typeof b.unlimited==='boolean'&&(!b.unlimited||b.study),'请检查出牌时限');
    check(this.byCode.size<500,'牌桌已满，请稍后再来',503);
    let code;
    do {code=String(randomInt(100000,1000000));} while (this.byCode.has(code)||this.parked.has(code));
    const r={code,mode:b.mode,region:b.region,host:u.id,seats:[person(u),null,null,null],
      study:!!b.study,unlimited:!!b.study&&b.unlimited!==false,drawPace:2,paused:false,
      speed:1,game:null,revision:0,updated:now,deadline:null};
    if (b.quick) check(b.mode==='practice'&&isLevel(b.difficulty),'请选择练习难度');
    this.presence.set(u.id,{online:true,at:now});
    if (b.quick) {
      for(let i=1;i<4;i++) r.seats[i]=robot(b.difficulty);
      this.start(r,false,now);
    }
    this.publish(r,null,[],now);
  }
  start(r,next,now) {
    check(r.seats.every(p=>p&&!p.left),'还需要补齐四个座位');
    check(roomUsers(r).every(uid=>this.isOnline(uid,now)),'有牌友尚未重连，请稍候或回房更换牌友');
    check(r.seats.every(p=>p.ready),'请等同桌牌友准备好');
    check(r.mode==='practice' || r.seats.every(active),'联机模式需要四位真人');
    if (next) {
      check(r.game?.phase==='result'&&!r.game.result.end && !roundEnd(r.region,r.game.match,now),'本轮已结束，请开始新一轮');
    }
    r.paused=false;
    r.game=deal(r.region,next?r.game:null,now,undefined,r.study);
    // Study games retain the original in-game recording and custom ordering.
    // Ordinary play records separately so the exchange still sorts by rank.
    if(!r.study)r.frames=[];
    for (const p of r.seats) p.auto=!!p.bot;
    this.schedule(r,now,true);
  }
  changed(r,now) {
    if (r.game.phase==='result') {
      const rows=[];
      r.game.result.awards=r.seats.map((p,i)=>{
        p.ready=!!p.bot || p.uid===r.host;
        p.auto=!!p.bot || !!p.left;
        if (!active(p)) return 0;
        const row=score(r,i);
        rows.push(row);
        return row.points;
      });
      r.deadline=null;
      return rows;
    }
    this.schedule(r,now);
    return [];
  }
  command(u,b,now=Date.now()) {
    const uid=u.id;
    this.connected(uid,true,now);
    if (b.kind==='create') return this.create(u,b,now);
    if (b.kind==='join') {
      check(!this.get(uid),'请先离开当前房间');
      check(typeof b.code==='string' && /^\d{6}$/.test(b.code),'请输入六位房间码');
      const old=this.byCode.get(b.code);
      check(old,'找不到这个房间，请核对房间码',404);
      check(!old.game,'这桌已经开局，等房主返回房间后再来吧');
      const room=structuredClone(old);
      // First friend sits opposite the host by default. A vacant seat can
      // always be chosen before play.
      const host=room.seats.findIndex(p=>p?.uid===room.host);
      const seat=[2,1,3].map(offset=>(host+offset)%4).find(s=>!room.seats[s]);
      check(seat!==undefined,'房间已满，请房主留出空位');
      room.seats[seat]=person(u);
      this.presence.set(uid,{online:true,at:now});
      return this.publish(room,old,[],now);
    }
    const old=this.get(uid);
    check(old && old.code===b.code,'房间状态已变，请刷新后再试',409);
    const r=structuredClone(old);
    const owner=r.host===uid;
    const seat=r.seats.findIndex(p=>p?.uid===uid && !p.left);
    const me=r.seats[seat];
    const g=r.game;
    let rows=[];
    if (['bot','fill','remove','seat','region','start'].includes(b.kind)) check(!g,'请在开始前设置房间');
    if (['bot','fill','remove','region','start','next','lobby','speed','drawPace','pauseDraw','cover'].includes(b.kind)) check(owner,'只有房主可以操作',403);
    if (['bot','fill','speed'].includes(b.kind)) check(r.mode==='practice','只有练习房可以操作');
    if (['bot','seat','remove'].includes(b.kind)) check(validSeat(b.seat),'无效座位');
    switch(b.kind) {
      case 'region':
        check(isRegion(b.region),'没有这个赛区');
        if (r.region!==b.region) {
          r.region=b.region;
          for (const p of r.seats) if (active(p)&&p!==me) p.ready=false;
        }
        break;
      case 'seat':
        check(!r.seats[b.seat],'请选择空位');
        r.seats[b.seat]=me;
        r.seats[seat]=null;
        break;
      case 'bot':
        check(!active(r.seats[b.seat])&&isLevel(b.difficulty),'请选择空位或机器人');
        r.seats[b.seat]=robot(b.difficulty);
        break;
      case 'fill':
        check(isLevel(b.difficulty),'请选择机器人难度');
        r.seats=r.seats.map(p=>p||robot(b.difficulty));
        break;
      case 'remove':
        check(b.revision===old.revision,'房间状态已更新，请重新选择要移除的牌友',409);
        check(b.seat!==seat && r.seats[b.seat],'无法移除这个座位');
        r.seats[b.seat]=null;
        break;
      case 'start':
        this.start(r,false,now);
        break;
      case 'ready':
        check(!owner&&!live(r),'现在不能切换准备状态');
        me.ready=!!b.ready;
        break;
      case 'next':
        check(g?.phase==='result'&&b.gameId===g.id,'这副牌尚未结束');
        check(!r.seats.some(p=>p.left),'有牌友已离开，请先返回房间');
        this.start(r,!!(!g.result.end && !roundEnd(r.region,g.match,now)),now);
        break;
      case 'lobby':
        check(g?.phase==='result'&&b.gameId===g.id,'请在本副结束后返回房间');
        r.game=null;
        delete r.frames;
        r.seats=r.seats.map(p=>p.left?null:p);
        for(const p of r.seats) if (p) p.ready=true;
        break;
      case 'speed':
        check([1,2,3].includes(b.speed),'速度设置无效');
        r.speed=b.speed;
        break;
      case 'drawPace':
      case 'pauseDraw':
        check(g?.phase==='draw' && g.id===b.gameId,'摸牌已结束');
        if (b.kind==='drawPace') {
          check([1,2,3].includes(b.pace),'摸牌间隔无效');
          r.drawPace=b.pace;
        } else {
          check(typeof b.paused==='boolean','暂停设置无效');
          r.paused=b.paused;
        }
        this.schedule(r,now);
        break;
      case 'drawSide':
        check(g?.phase==='draw' && g.id===b.gameId && typeof b.left==='boolean','请在摸牌时选择新牌位置');
        me.drawLeft=b.left;
        break;
      case 'arrange':
        check(r.study && live(r) && g.id===b.gameId && !me.auto,'当前无法插牌');
        arrange(g,seat,b.ids);
        break;
      case 'cover': {
        check(live(r)&&g.id===b.gameId&&g.sequence===b.sequence&&g.turn===b.seat,'回合已经变化',409);
        const at=this.coverAt(r,now);
        check(at!=null&&now>=at,'只能为持续离线满 60 秒的当前牌友开启托管',409);
        r.seats[g.turn].auto=true;
        this.schedule(r,now);
        break;
      }
      case 'auto':
        check(live(r) && g.phase!=='draw' && g.id===b.gameId,'当前无法托管');
        if (me.auto!==!!b.auto) {
          me.auto=!!b.auto;
          if (g.turn===seat) {
            const limit=r.unlimited?null:r.manualDeadline??r.deadline;
            r.deadline=me.auto ? Math.min(limit??Infinity,now+Math.round(this.botMs/r.speed)) : limit;
          }
        }
        break;
      case 'exchange':
      case 'play':
      case 'pass':
        check(live(r) && b.gameId===g.id && b.sequence===g.sequence,'回合已变化，请按最新牌面出牌',409);
        check(!me.auto,'请先取消托管');
        act(g,seat,b,now,false,r.frames);
        rows=this.changed(r,now);
        break;
      case 'leave':
        check((g?.id??null)===(b.gameId??null),'牌局已经变化，请重新确认',409);
        if (live(r)) {
          check(b.forfeit===true,'离开会记为本副弃局');
          rows=[score(r,seat,true)];
        }
        if (g) {
          me.auto=true; me.left=true; me.ready=false;
          if (live(r) && g.turn===seat) this.schedule(r,now);
        } else r.seats[seat]=null;
        if (owner) {
          const next=r.seats.find(active);
          r.host=next?.uid??null;
          if (next) next.ready=true;
          if (r.paused) {r.paused=false;this.schedule(r,now);}
        }
        break;
      default: check(false,'未知操作');
    }
    this.publish(r,old,rows,now);
  }
  tick(now=Date.now()) {
    for (const old of this.byCode.values()) {
      if (live(old)) {
        if(old.study) {
          const online=old.seats.find(p=>active(p)&&this.isOnline(p.uid,now));
          const hostAway=this.absentSince(old.host,now);
          if (!online) {
            // Preserve resumable games. Only retire abandoned tables whose
            // players are all guests with no surviving session.
            if (now-old.updated>86400000 && now>=(old.nextCheck??0)) {
              if(!roomUsers(old).some(id=>this.store.canReturn(id,now))) {
                this.publish({...old,seats:[null,null,null,null]},old,[],now);
              } else if(this.restoreStudy) {
                // The website keeps resumable studies in SQLite. Reserve
                // their room code and membership, not an active table slot.
                this.parked.add(old.code);
                this.byCode.delete(old.code);
              } else old.nextCheck=now+3600000;
            }
            continue;
          }
          if (hostAway!=null && now-hostAway>=this.grace) {
            const r=structuredClone(old);
            r.host=online.uid;
            this.publish(r,old,[],now);
            continue;
          }
        }
        if (old.deadline==null || old.deadline>now) continue;
        const r=structuredClone(old);
        const p=r.seats[r.game.turn];
        if (r.game.phase==='draw') {
          // Exactly one physical card per deadline. Never catch up in a
          // burst after a long pause, host sleep or service restart.
          drawOne(r.game,p.drawLeft);
          this.schedule(r,now,r.game.phase!=='draw');
          this.publish(r,old,[],now);
          continue;
        }
        p.auto=true;
        computer(r.game,p.bot||2,now,r.frames);
        this.publish(r,old,this.changed(r,now),now);
      } else if (old.game && !old.game.result.end && roundEnd(old.region,old.game.match,now)) {
        const r=structuredClone(old);
        r.game.result.end=roundEnd(r.region,r.game.match,now);
        this.publish(r,old,[],now);
      } else if (!this.isOnline(old.host,now)) {
        const since=this.presence.get(old.host);
        if (!since || since.online) this.connected(old.host,false,now);
        const online=old.seats.find(p=>active(p)&&this.isOnline(p.uid,now));
        if (online && since && !since.online && now-since.at>=this.grace) {
          const r=structuredClone(old);
          r.seats.find(p=>p?.uid===old.host).ready=false;
          r.host=online.uid;
          r.seats.find(p=>p?.uid===r.host).ready=true;
          this.publish(r,old,[],now);
        } else if (!online && now-old.updated>2*3600000) {
          this.publish({...old,seats:[null,null,null,null]},old,[],now);
        }
      }
    }
  }
}
