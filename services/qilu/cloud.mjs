import {DurableObject} from 'cloudflare:workers';
import {durableStore} from './durable-store.mjs';
import {createGame} from './game.mjs';
import {endpoint,retire} from './retire.mjs';

const day=86400000;
const zone=8*3600000;

// All four seats and the account ledger share one serialized room authority.
// Inactive objects retain a durable wakeup without a continuous polling loop.
export class QiluGame extends DurableObject {
  constructor(ctx,env){
    super(ctx,env);
    this.nextAlarm=null;
    this.timer=null;
    this.nextBeat=0;
    this.game=createGame({
      store:durableStore(ctx.storage),
      authConcurrency:1,
      onPresenceChange:()=>this.updateTimer()
    });
    ctx.blockConcurrencyWhile(async()=>{
      this.nextAlarm=await ctx.storage.getAlarm();
    });
  }

  advance(){
    const now=Date.now();
    if(now>=this.nextBeat){
      this.nextBeat=now+4000;
      this.game.heartbeat(now);
    }
    this.game.rooms.tick(now);
  }

  updateTimer(){
    if(!this.game.connected){
      if(this.timer!==null)clearInterval(this.timer);
      this.timer=null;
      this.schedule();
    }else if(this.timer===null){
      this.timer=setInterval(()=>{
        try{this.advance();}
        catch(e){console.error('Room timer failed',e.name);}
      },100);
    }
  }

  schedule(){
    const now=Date.now();
    let next=(Math.floor((now+zone)/day)+1)*day-zone;
    for(const room of this.game.rooms.byCode.values()){
      if(this.game.connected){
        // A single alarm covers runtime eviction during active matches.
        next=Math.min(next,now+60000);
        break;
      }
      if(!room.game||room.game.phase==='result'){
        next=Math.min(next,room.updated+2*3600000+1);
      }else if(room.study){
        // No player is watching a manual draw. Preserve it until they return.
        next=Math.min(next,room.updated+day+1);
      }else if(room.deadline!=null){
        next=Math.min(next,room.deadline);
      }
    }
    next=Math.max(now+100,next);
    if(this.nextAlarm!=null&&this.nextAlarm>now&&this.nextAlarm<=next)return;
    this.nextAlarm=next;
    this.ctx.waitUntil(this.ctx.storage.setAlarm(next).catch(error=>{
      this.nextAlarm=null;
      console.error('Room alarm scheduling failed',error.name);
    }));
  }

  async alarm(){
    this.nextAlarm=null;
    this.advance();
    this.schedule();
  }

  async fetch(request){
    if(request.url===endpoint)return retire(request,this.ctx.storage,this.game);
    this.advance();
    try{
      return await this.game.handle(request,request.headers.get('X-Qilu-Address')||'unknown');
    }finally{
      this.schedule();
    }
  }
}
