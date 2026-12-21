// Shared by the server, the hand selector and the tutorial. Cards from the
// two packs have distinct IDs even if both the rank and the suit are equal.
const suits = ['H', 'S', 'D', 'C'];
const names = {
  single: '单张', pair: '对子', triple: '三同张', fullHouse: '三带对',
  straight: '顺子', pairRun: '三连对', tripleRun: '钢板',
  bomb: '炸弹', straightFlush: '同花顺', jokerBomb: '四大天王'
};
const faces = ['J', 'Q', 'K', 'A', '小王', '大王'];

export function createDeck() {
  const deck = [];
  for (let pack = 0; pack < 2; pack++) {
    for (let rank = 2; rank <= 14; rank++) {
      for (const suit of suits) deck.push({id: deck.length, rank, suit});
    }
    for (const rank of [15, 16]) deck.push({id: deck.length, rank, suit: 'J'});
  }
  return deck;
}

export const rankText = rank => rank === 1 ? 'A' : faces[rank - 11] ?? String(rank);
export const isWild = (card, level) => card.rank === level && card.suit === 'H';
const strength = (rank, level) => rank === level ? 15 : rank > 14 ? rank + 1 : rank;
export const power = (card, level) => strength(card.rank, level);

export function sortHand(cards, level) {
  return [...cards].sort((a, b) => power(b, level) - power(a, level)
    || suits.indexOf(a.suit) - suits.indexOf(b.suit) || a.id - b.id);
}

// Reorder physical cards the player saw. Unseen draws keep their slots.
export function manualOrder(hand,ids) {
  if(!Array.isArray(ids)||!ids.length||ids.length>hand.length)return null;
  const byId=new Map(hand.map(c=>[c.id,c])),slots=new Set(ids);
  if(slots.size!==ids.length||ids.some(id=>!byId.has(id)))return null;
  let i=0;
  return hand.map(c=>slots.has(c.id)?byId.get(ids[i++]):c);
}

function tier(play) {
  if (play.type === 'jokerBomb') return 11;
  if (play.type === 'straightFlush') return 5.5;
  if (play.type === 'bomb') return play.cards.length;
  return 0;
}

export const isBomb = play => !!play && tier(play) > 0;
export function beats(play, prev) {
  if (!play) return false;
  if (!prev) return true;
  const diff = tier(play) - tier(prev);
  if (diff) return diff > 0;
  return play.type === prev.type && play.value > prev.value;
}

// Match rank patterns rather than trying subsets of a 27-card hand.
// With exact=true, a match must consume the entire submitted selection.
function generate(cards, level, prev, exact) {
  if (!cards?.length || (exact && cards.length > 10) || prev?.type === 'jokerBomb') return [];
  const groups = Array.from({length: 17}, () => []);
  const wild = [], result = [];
  for (const card of cards) {
    if (isWild(card, level)) wild.push(card);
    else groups[card.rank].push(card);
  }
  const needed = (type, n) => (exact ? cards.length === n : cards.length >= n)
    && (!prev || prev.type === type || type === 'straightFlush');
  function add(type, value, selected, text = '') {
    const play = {type, name: names[type], value, cards: selected};
    if (!beats(play, prev)) return;
    play.label = text ? play.name + ' · ' + text : play.name;
    result.push(play);
  }

  // Preserve a straight flush when equivalent suits are available. This
  // also keeps ordinary hints from pointlessly breaking a natural flush.
  if (needed('straightFlush', 5) && (!prev || tier(prev) <= 5.5)) {
    for (const suit of suits) runs('straightFlush', 5, 1, suit);
    if (!exact && result.length) {
      const protectedCards = new Set(result.flatMap(p => p.cards));
      for (const group of groups) {
        if (group.length > 1) group.sort((a, b) => protectedCards.has(a) - protectedCards.has(b));
      }
    }
  }

  // A lone wild or a pair of wilds is a natural level card/pair.
  for (let rank = 2; rank <= 16; rank++) {
    const natural = groups[rank];
    if (!natural.length && rank !== level) continue;
    const max = natural.length + (rank <= 14 ? wild.length : 0);
    const value = strength(rank, level);
    for (let n = exact ? cards.length : 1; n <= max; n++) {
      const type = n === 1 ? 'single' : n === 2 ? 'pair' : n === 3 ? 'triple' : 'bomb';
      if (n >= 4 || needed(type, n)) {
        const chosen = natural.length >= n ? natural.slice(0, n) : natural.concat(wild.slice(0, n - natural.length));
        add(type, value, chosen, n >= 4 ? n + ' 张 ' + rankText(rank) : rankText(rank));
      }
      if (exact) break;
    }
  }
  if ((!exact || cards.length === 4) && groups[15].length === 2 && groups[16].length === 2) {
    add('jokerBomb', 18, groups[16].concat(groups[15]));
  }

  // Only the triple determines the strength. A natural pair of like jokers
  // can accompany it, but a wild can never stand in for a joker.
  if (needed('fullHouse', 5)) {
    for (let rank = 2; rank <= 14; rank++) {
      const three = groups[rank];
      const spent = Math.max(0, 3 - three.length);
      if (spent > wild.length) continue;
      const main = three.slice(0, 3).concat(wild.slice(0, spent));
      const value = strength(rank, level);
      for (let side = 2; side <= 16; side++) {
        if (side === rank || !groups[side].length) continue;
        const two = groups[side].slice(0, 2);
        if (two.length === 1) {
          if (side > 14 || spent === wild.length) continue;
          two.push(wild[spent]);
        }
        add('fullHouse', value, main.concat(two), rankText(rank) + ' 带 ' + rankText(side));
      }
      if (wild.length - spent === 2) {
        add('fullHouse', value, main.concat(wild), rankText(rank) + ' 带双配');
      }
    }
  }

  // Use A as 1 or 14, never in the middle of a run. Insert hearts at
  // precisely the missing positions so the displayed hand is unambiguous.
  function runs(type, width, copies, suit) {
    for (let start = 1; start <= 15 - width; start++) {
      const high = start + width - 1;
      const selected = [];
      let spent = 0;
      for (let i = start; i <= high; i++) {
        const group = groups[i === 1 ? 14 : i];
        for (let n = 0; n < copies; n++) {
          const found = suit ? group.find(c => c.suit === suit) : group[n];
          if (found) selected.push(found);
          else if (spent < wild.length) selected.push(wild[spent++]);
          else break;
        }
        if (selected.length !== (i - start + 1) * copies) break;
      }
      if (selected.length !== width * copies) continue;
      if (type === 'straight' && !spent && selected.every(c => c.suit === selected[0].suit)) {
        // A natural flush has its own tier. For an ordinary straight choose
        // another suit from the hand if possible.
        let mixed = false;
        for (let i = 0; i < width; i++) {
          const other = groups[selected[i].rank].find(c => c.suit !== selected[0].suit);
          if (other) {
            selected[i] = other;
            mixed = true;
            break;
          }
        }
        if (!mixed) {
          if (!wild.length) continue;
          selected[width - 1] = wild[0];
        }
      }
      add(type, high, selected, rankText(start) + '–' + rankText(high));
    }
  }
  if (needed('straight', 5)) runs('straight', 5, 1);
  if (needed('pairRun', 6)) runs('pairRun', 3, 2);
  if (needed('tripleRun', 6)) runs('tripleRun', 2, 3);
  return result;
}

const compare = (a, b) => tier(a) - tier(b) || a.value - b.value || b.cards.length - a.cards.length;

export function analyze(cards, level = 2) {
  if (!Array.isArray(cards) || cards.length > 10 || !Number.isInteger(level) || level < 2 || level > 14) return [];
  const ids = new Set(), copies = new Map();
  for (const card of cards) {
    if (!card || !Number.isInteger(card.id) || ids.has(card.id)
      || !Number.isInteger(card.rank) || card.rank < 2 || card.rank > 16
      || (card.rank > 14 ? card.suit !== 'J' : !suits.includes(card.suit))) return [];
    ids.add(card.id);
    const key = card.rank + card.suit;
    const count = (copies.get(key) || 0) + 1;
    if (count > 2) return [];
    copies.set(key, count);
  }
  return generate(cards, level, null, true).sort((a, b) => compare(b, a));
}

// Hints use one representative per rank combination and prefer real cards
// over wilds. The player can still select any equivalent physical cards.
export function moves(hand, level = 2, prev = null) {
  return generate(hand, level, prev, false).sort(compare);
}

function bestOf(list, score) {
  let best = null, bestScore = Infinity;
  for (const play of list) {
    const value = score(play);
    if (value < bestScore) {
      best = play;
      bestScore = value;
    }
  }
  return best;
}

// Intermediate: shed long combinations, keep natural groups intact and
// save bombs for taking back the lead when either side is close to going out.
function intermediate(options, hand, level, prev, danger) {
  const counts = new Uint8Array(17);
  for (const c of hand) counts[c.rank]++;
  const score = play => {
    const used = new Uint8Array(17);
    let cost = 0;
    for (const c of play.cards) {
      used[c.rank]++;
      if (isWild(c, level)) cost += 2;
    }
    for (let rank = 2; rank <= 16; rank++) {
      if (used[rank] && used[rank] < counts[rank]) cost += counts[rank] >= 4 ? 12 : 2;
    }
    return cost + play.value * 0.32 - play.cards.length + tier(play) * 2;
  };
  const choice = bestOf(options, score);
  if (prev && hand.length > 6 && danger > 4 && (isBomb(choice) || score(choice) > 10)) return null;
  return choice;
}

// Estimate how many times an opponent could take the lead while shedding a
// group. High cards are cheaper to keep. Bombs can reclaim a lost lead.
function exposure(type, value, n) {
  if (type === 'jokerBomb') return -0.95;
  if (type === 'straightFlush') return -0.60;
  if (type === 'bomb') return -0.22 - 0.014 * value - 0.13 * (n - 4);
  if (type === 'single') return [0.97, 0.92, 0.86, 0.78, 0.55, 0.30, 0.06][value - 11] ?? 1;
  if (type === 'pair') return Math.max(0.05, 0.98 - Math.max(0, value - 9) * 0.112);
  if (type === 'triple' || type === 'fullHouse') return Math.max(0.10, 0.9 - Math.max(0, value - 8) * 0.105);
  return 0.89 - value * 0.045;
}

function groupCost(n, value) {
  if (n === 0) return 0;
  return exposure(n >= 4 ? 'bomb' : n === 3 ? 'triple' : n === 2 ? 'pair' : 'single', value, n);
}

// Cheap bound for large hands. A spare heart can turn a triple into a bomb.
function groupedCost(hand, level) {
  const counts = new Uint8Array(17);
  let wilds = 0, cost = 0;
  for (const card of hand) {
    if (isWild(card, level)) wilds++;
    else counts[card.rank]++;
  }
  while (wilds--) {
    let target = level, gain = 0;
    for (let r = 2; r <= 14; r++) {
      const n = counts[r], value = strength(r, level);
      const delta = groupCost(n, value) - groupCost(n + 1, value);
      if (n && delta > gain) {
        target = r;
        gain = delta;
      }
    }
    counts[target]++;
  }
  const pairs = [];
  let triples = 0;
  for (let r = 2; r <= 16; r++) {
    const n = counts[r], value = strength(r, level);
    cost += groupCost(n, value);
    if (n === 2) pairs.push(groupCost(n, value));
    if (n === 3) triples++;
  }
  pairs.sort((a, b) => b - a);
  for (let i = 0; i < Math.min(triples, pairs.length); i++) cost -= pairs[i];
  return cost;
}

// Advanced: search how the remaining cards can be split into tricks. The
// search is private to this decision. Bit i always refers to hand[i].
function planner(hand, level, options) {
  const bits = new Map(hand.map((c, i) => [c, 1 << i]));
  const mask = cards => cards.reduce((m, c) => m | bits.get(c), 0);
  const full = (1 << hand.length) - 1;
  const memo = new Map([[0, 0]]);
  const special = options.filter(p => p.type === 'jokerBomb' || p.type === 'straightFlush')
    .map(p => ({mask: mask(p.cards), price: exposure(p.type)}));
  function remaining(set) {
    if (memo.has(set)) return memo.get(set);
    const cards = hand.filter((c, i) => set & (1 << i));
    if (cards.length > 12 || memo.size > 1200) {
      // Rank counts alone miss the value of retaining a straight flush
      // or all four jokers. Try reserving each such combination first.
      let cost = groupedCost(cards, level);
      for (const combo of special) {
        if ((set & combo.mask) !== combo.mask) continue;
        const rest = cards.filter(c => !(combo.mask & bits.get(c)));
        cost = Math.min(cost, combo.price + groupedCost(rest, level));
      }
      memo.set(set, cost);
      return cost;
    }
    // Fix one card to avoid exploring permutations of the same partition.
    const anchor = cards.find(c => !isWild(c, level)) || cards[0];
    let cost = Infinity;
    for (const play of generate(cards, level, null, false)) {
      if (!play.cards.includes(anchor)) continue;
      const rest = set ^ mask(play.cards);
      const total = exposure(play.type, play.value, play.cards.length) + remaining(rest);
      if (total < cost) cost = total;
    }
    memo.set(set, cost);
    return cost;
  }
  return play => remaining(play ? full ^ mask(play.cards) : full);
}

function advanced(options, hand, level, prev, danger, partner, next) {
  const costAfter = planner(hand, level, options);
  const urgent = danger <= 2;
  const helping = partner > 0 && partner <= 2;
  let canExit = false;
  const score = play => {
    const n = play.cards.length;
    const rest = hand.length - n;
    const exposed = exposure(play.type, play.value, n);
    const bomb = isBomb(play);
    let cost = costAfter(play) + rest * 0.16;
    if (rest <= 10 && analyze(hand.filter(c => !play.cards.includes(c)), level).length) {
      // Use a strong move first if only one more trick is needed.
      cost = -3 + exposed + rest * 0.03;
      canExit = true;
    }
    if (!prev) {
      if (next === n && next <= 3 && !bomb) cost += 1.8 * exposed;
      if (helping && partner === n && !bomb && next !== n) cost -= 3 * exposed;
    } else {
      if (urgent || (next <= 3 && n === next)) cost += 1.25 * exposed;
      if (bomb && !urgent) cost += 0.5;
      if (!urgent && !bomb) cost += play.value * 0.018;
    }
    return cost;
  };
  const choice = bestOf(options, score);
  if (prev && !urgent && !canExit && hand.length > 4) {
    const overhead = costAfter(choice) - costAfter(null);
    const tolerance = danger <= 5 || helping || hand.length <= 10 ? 0.9 : 0.22;
    if (overhead > tolerance) return null;
  }
  return choice;
}

/** Public information only. A null return means PASS. Seats proceed +1 mod 4. */
export function chooseMove({
  hand, level = 2, prev = null, seat = 0, leader = null,
  counts = [27, 27, 27, 27], difficulty = 2, rng = Math.random
}) {
  const options = moves(hand, level, prev);
  if (!options.length) return null;
  let out;
  for(let i=options.length-1;i>=0;i--)if(options[i].cards.length===hand.length){out=options[i];break;}
  if (out) return out;

  const partner = counts[(seat + 2) % 4];
  const after = counts[(seat + 1) % 4];
  const before = counts[(seat + 3) % 4];
  const danger = Math.min(after || 28, before || 28);
  if (prev && leader === (seat + 2) % 4) {
    // Do not steal a teammate's trick, except to block a likely finish.
    if (difficulty < 3 || after !== prev.cards.length || after > 2 || prev.value >= 14) return null;
  }
  if (difficulty === 1) {
    if (prev) {
      if (isBomb(options[0]) && hand.length > 6 && danger > 3 && rng() < 0.8) return null;
      return options[0];
    }
    const simple = options.filter(p => !isBomb(p) && p.cards.length <= 3);
    if (rng() < 0.75 && simple.length) return simple[0];
    return options[Math.floor(rng() * options.length)];
  }
  if (difficulty === 2) return intermediate(options, hand, level, prev, danger);
  return advanced(options, hand, level, prev, danger, partner, after);
}
