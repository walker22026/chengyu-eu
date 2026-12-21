import {handIds} from './round.mjs';

// One format for the desktop database and the device practice archive.
export function recording(room) {
  const g=room.game,x=g.exchange;
  const moves=room.frames??g.record??[];
  return {
    seats:room.seats.map(({name,avatar,bot})=>({name,avatar,bot})),
    region:room.region,number:g.match.number,level:g.level,order:g.order,double:g.result.double,
    resist:!!x?.resist,flipped:g.flipped?.id,
    transfers:x&&!x.resist?x.donors.map((from,i)=>({from,to:x.recipients[i],gift:x.gifts[i].id,back:x.returns[i].id})):[],
    frames:[...moves,{kind:'result',trick:g.trick,hands:handIds(g),ids:[]}]
  };
}

export function standings(data,results=[]) {
  return data.order.map((seat,i)=>{
    const r=results[seat];
    const place=data.double&&i>=2?0:i+1;
    return {...data.seats[seat],seat,place,left:r?.place===-1,win:r?.win??+(seat%2===data.order[0]%2)};
  });
}
