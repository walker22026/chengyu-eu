import { randomInt, randomUUID } from 'node:crypto';
import { createDeck, sortHand, manualOrder, analyze, beats, isWild, power, chooseMove, isBomb } from '../shared/cards.mjs';
import { regions, roundEnd } from '../shared/rules.mjs';

export class UserError extends Error {
  constructor(message, status=400) { super(message); this.status=status; }
}
export function check(ok, message, status) {
  if (!ok) throw new UserError(message, status);
}
export const partner = seat => (seat + 2) % 4;
export const seatAfter = seat => (seat + 1) % 4;
export function shuffledDeck() {
  const deck = createDeck();
  for (let i=deck.length-1; i>0; --i) {
    const j=randomInt(i+1);
    [deck[i],deck[j]]=[deck[j],deck[i]];
  }
  return deck;
}

// Seat order is south, east, north, west, viewed from the first player.
// A single face-up card (not a joker or heart 2) determines the first lead.
export function deal(region, previous=null, now=Date.now(), deck=shuffledDeck(), study=false) {
  const rule=regions[region];
  const number=previous ? previous.match.number+1 : 1;
  const levels=previous ? [...previous.match.levels] : [2,2];
  const team=previous ? previous.order[0]%2 : -1;
  const level=team===-1 ? 2 : levels[team];
  const match={number, levels, team, passed:false,
    until: previous ? previous.match.until : rule.minutes ? now+rule.minutes*60000 : 0};
  const hands=[[],[],[],[]];
  let first, flipped=null;
  if (previous) {
    first=previous.result.double ? seatAfter(previous.order[0]) : previous.order[3];
  } else {
    const canFlip=deck.filter(c=>c.rank<=14 && !isWild(c,level));
    flipped=canFlip[randomInt(canFlip.length)];
    first=(flipped.rank===14 ? 0 : flipped.rank-1)%4;
  }
  const game={id:randomUUID(),region,match,level,hands,
    phase:'draw', turn:first, flipped, leader:null, prev:null, last:[null,null,null,null],
    order:[], event:null, sequence:0, passCount:0, trick:1, result:null,
    bombs:[0,0,0,0], exchange:null};
  if (study) {
    // Do not retain the previous game or its recording in the next deal.
    game.draw={pile:deck,index:0,prior:previous ?
      {order:previous.order,result:{double:previous.result.double}} : null};
    game.record=[];
  } else {
    deck.forEach((card,i)=>hands[(i+first)%4].push(card));
    game.hands=hands.map(h=>sortHand(h,level));
    startPlay(game,previous);
  }
  return game;
}

export function drawOne(game,left=false) {
  const {draw,turn,hands}=game;
  const card=draw.pile[draw.index++];
  if (left) hands[turn].unshift(card);
  else hands[turn].push(card);
  if (draw.index===draw.pile.length) {
    delete game.draw;
    startPlay(game,draw.prior);
  } else game.turn=seatAfter(turn);
}

function startPlay(game,previous) {
  game.phase='play';
  // Compare by physical id, since a restored room has new object references.
  game.turn=previous ? previous.order[0] : game.hands.findIndex(hand=>hand.some(c=>c.id===game.flipped.id));
  if (previous && regions[game.region].tribute) beginExchange(game,previous);
}

// Only reorder the named physical cards. A draw in flight may already have
// inserted a new card at either edge. It stays in place and cannot be lost.
export function arrange(game,seat,ids) {
  const ordered=manualOrder(game.hands[seat],ids);
  check(ordered,'手牌有变化，请重新插牌');
  game.hands[seat]=ordered;
}

function beginExchange(game,previous) {
  const [top,second,,last]=previous.order;
  const donors=previous.result.double ? [seatAfter(top),(top+3)%4] : [last];
  const resist=donors.flatMap(s=>game.hands[s]).filter(c=>c.rank===16).length===2;
  game.exchange={top,second,donors,resist,gifts:[],returns:[],recipients:[]};
  if (!resist) {
    game.phase='tribute';
    game.turn=donors[0];
  }
}

export function exchangeOptions(hand,level,phase) {
  if (phase==='tribute') {
    const allowed=hand.filter(c=>!isWild(c,level));
    const max=Math.max(...allowed.map(c=>power(c,level)));
    return allowed.filter(c=>power(c,level)===max);
  }
  if (phase==='return') {
    const small=hand.filter(c=>power(c,level)<=10);
    if (small.length) return small;
    const min=Math.min(...hand.map(c=>power(c,level)));
    return hand.filter(c=>power(c,level)===min);
  }
  return [];
}

function exchange(game, ids) {
  const {hands,level,phase,turn,exchange:x}=game;
  const card=exchangeOptions(hands[turn],level,phase).find(c=>c.id===ids[0]);
  check(ids.length===1 && card,phase==='tribute'?'请选一张最大的非红心级牌':'请从标出的可还牌中选一张');
  // Choices are private until both donors (or recipients) have selected.
  if (phase==='tribute') {
    x.gifts.push(card);
    if (x.gifts.length<x.donors.length) {
      game.turn=x.donors[1];
      return;
    }
    // In a tie the donor immediately counterclockwise from top pays top.
    if (x.gifts.length===2 && power(x.gifts[0],level)<power(x.gifts[1],level)) {
      x.gifts.reverse();
      x.donors.reverse();
    }
    x.recipients=x.donors.length===2 ? [x.top,x.second] : [x.top];
    game.phase='return';
    game.turn=x.top;
    return;
  }
  x.returns.push(card);
  if (x.returns.length<x.recipients.length) {
    game.turn=x.recipients[1];
    return;
  }
  const replace=(seat,outgoing,incoming)=>{
    const updated=hands[seat].map(c=>c.id===outgoing.id?incoming:c);
    hands[seat]=game.record ? updated : sortHand(updated,level);
  };
  for (let i=0;i<x.donors.length;i++) {
    const from=x.donors[i],to=x.recipients[i];
    replace(from,x.gifts[i],x.returns[i]);
    replace(to,x.returns[i],x.gifts[i]);
  }
  game.phase='play';
  game.turn=x.donors[0];
}

export function finish(game,now) {
  const {order,match}=game;
  const team=order[0]%2;
  const double=order[1]%2===team;
  for (let s=0;s<4;s++) if (!order.includes(s)) order.push(s);
  const delta=4-order.indexOf(partner(order[0]));
  // Only the team actually playing its A can pass it. Reaching A from
  // K or overtaking the opponent while they play A never skips this test.
  match.passed=match.team===team && game.level===14 && delta>=2;
  const before=match.levels[team];
  match.levels[team]=Math.min(14,before+delta);
  match.team=team;
  game.phase='result';
  game.turn=null;
  game.result={team,double,delta,before,after:match.levels[team],
    end:roundEnd(game.region,match,now)};
}

function pass(game) {
  check(game.prev,'领出时不能过牌');
  const seat=game.turn;
  game.last[seat]={pass:true};
  game.event={seat,pass:true};
  game.passCount++;
  // A player who just emptied their hand cannot take the lead again.
  // Count every remaining opponent once, including the partner.
  const active=game.hands.filter(h=>h.length).length;
  if (game.passCount === active-(game.hands[game.leader].length ? 1 : 0)) {
    const next=game.hands[game.leader].length ? game.leader : partner(game.leader);
    game.event.next=next;
    game.event.wind=next!==game.leader;
    game.turn=next;
    game.last.fill(null);
    game.leader=game.prev=null;
    game.passCount=0;
    game.trick++;
    return;
  }
  advance(game);
}
function advance(game) {
  do { game.turn=seatAfter(game.turn); } while (!game.hands[game.turn].length);
}
function play(game,ids,as,now) {
  const seat=game.turn,hand=game.hands[seat];
  const cards=hand.filter(c=>ids.includes(c.id));
  check(ids.length && cards.length===ids.length,'请选择自己手里的牌，每张只能用一次');
  const types=analyze(cards,game.level);
  check(types.length,'这些牌组不成合法牌型');
  const valid=types.filter(t=>beats(t,game.prev));
  check(valid.length,'需要更大的同类牌或能压住的炸弹');
  const choice=as ? valid.find(t=>t.type===as.type && t.value===as.value) : valid[0];
  check(choice,'请选择可用的牌型');
  game.hands[seat]=hand.filter(c=>!ids.includes(c.id));
  if (isBomb(choice)) game.bombs[seat]++;
  game.passCount=0;
  game.prev=choice;
  game.leader=seat;
  game.last[seat]=choice;
  game.event={seat,play:choice};
  if (game.hands[seat].length===0) {
    game.order.push(seat);
    game.event.place=game.order.length;
    if (game.order.length===3 || (game.order.length===2 && game.order[0]%2===seat%2)) {
      finish(game,now);
      return;
    }
  }
  advance(game);
}

export const handIds=game=>game.hands.map(hand=>hand.map(c=>c.id));
export function act(game,seat,action,now=Date.now(),automatic=false,record=game.record) {
  check(game && game.phase!=='result','这副牌已经结束');
  check(game.phase!=='draw','请等四家摸完牌');
  check(seat===game.turn,'还没轮到你出牌');
  const ids=action.ids;
  if (action.kind!=='pass') check(Array.isArray(ids) && ids.length<=10 && ids.every(Number.isInteger),'请先选牌');
  // Keep the exact pre-action layout, including manual placements and the
  // outgoing trick number before a final pass advances to a new lead.
  const frame=record && {seat,automatic,hands:handIds(game),trick:game.phase==='play'?game.trick:0};
  if (game.phase==='play') {
    if (action.kind==='pass') pass(game);
    else {
      check(action.kind==='play','当前不能交换牌');
      play(game,ids,action.as,now);
    }
  } else {
    check(action.kind==='exchange','请先完成贡还');
    const phase=game.phase;
    exchange(game,ids);
    game.event={seat,exchange:phase};
  }
  if (frame) {
    const event=game.event;
    if (event.play) {
      const {label,type,value,cards}=event.play;
      Object.assign(frame,{kind:'play',label,type,value,ids:cards.map(c=>c.id)});
      if(event.place!=null)frame.place=event.place;
    } else if (event.pass) {
      Object.assign(frame,{kind:'pass',ids:[]});
      if(event.next!=null)Object.assign(frame,{next:event.next,wind:event.wind});
    } else Object.assign(frame,{kind:event.exchange,ids:[ids[0]]});
    record.push(frame);
  }
  game.sequence++;
}
export function computer(game,difficulty,now=Date.now(),record=game.record) {
  const {turn:seat,prev,level,leader,hands,phase}=game;
  const hand=hands[seat];
  if (phase!=='play') {
    const allowed=exchangeOptions(hand,level,phase);
    const choices=allowed.sort((a,b)=>preserve(a)-preserve(b) || power(a,level)-power(b,level));
    function preserve(c) {
      return hand.filter(k=>k.rank===c.rank).length+(isWild(c,level)?10:0);
    }
    act(game,seat,{kind:'exchange',ids:[choices[0].id]},now,true,record);
    return;
  }
  const move=chooseMove({hand,level,prev,seat,leader,counts:hands.map(h=>h.length),difficulty});
  act(game,seat,move ? {kind:'play',ids:move.cards.map(c=>c.id),as:move} : {kind:'pass'},now,true,record);
}

// Whitelist the wire format. Never send a shuffled deck, other hands or
// unresolved tribute choices, even to the host or a player who has gone out.
export function perspective(game,seat) {
  const {id,phase,match,turn,level,flipped,leader,prev,last,order,event,sequence,trick,result,bombs,exchange:x}=game;
  const hand=game.hands[seat];
  const exchange=x ? {
    resist:x.resist,donors:x.donors,recipients:x.recipients,
    gifts:phase==='tribute' ? [] : x.gifts,
    returns:phase==='return'||phase==='tribute'?[]:x.returns,
    allowed:turn===seat ? exchangeOptions(hand,level,phase).map(c=>c.id) : []
  } : null;
  return {id,phase,match,turn,level,flipped,leader,prev,last,order,event,sequence,trick,result,bombs,
    hand,counts:game.hands.map(h=>h.length),exchange};
}
