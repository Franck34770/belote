// Moteur de belote classique + IA (utilisé par le navigateur et les tests Node).
(function (root) {
'use strict';

const SUITS = ['S', 'H', 'D', 'C'];
const RANKS = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const PLAIN_PTS  = { '7': 0, '8': 0, '9': 0, 'J': 2, 'Q': 3, 'K': 4, 'T': 10, 'A': 11 };
const TRUMP_PTS  = { '7': 0, '8': 0, 'Q': 3, 'K': 4, 'T': 10, 'A': 11, '9': 14, 'J': 20 };
const PLAIN_ORD  = ['7', '8', '9', 'J', 'Q', 'K', 'T', 'A'];
const TRUMP_ORD  = ['7', '8', 'Q', 'K', 'T', 'A', '9', 'J'];

const rank = c => c[0];
const suit = c => c[1];
const team = s => s % 2;               // sièges 0 et 2 contre 1 et 3
const next = s => (s + 1) % 4;
const points = (c, t) => (suit(c) === t ? TRUMP_PTS : PLAIN_PTS)[rank(c)];
const strength = (c, t) => suit(c) === t ? 100 + TRUMP_ORD.indexOf(rank(c)) : PLAIN_ORD.indexOf(rank(c));

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sortHand(hand, t) {
  // couleurs alternées rouge / noir, atout à gauche
  let order = ['S', 'H', 'C', 'D'];
  if (t) order = order.slice(order.indexOf(t)).concat(order.slice(0, order.indexOf(t)));
  return hand.sort((a, b) =>
    order.indexOf(suit(a)) - order.indexOf(suit(b)) || strength(b, t) - strength(a, t));
}

function newGame(opts) {
  const o = opts || {};
  const g = {
    target: o.target || 1000,
    scores: [0, 0],
    pending: 0,          // points en litige
    dealer: o.dealer === undefined ? 3 : o.dealer,
    deals: 0,
    phase: 'idle'
  };
  return g;
}

function deal(g, rng) {
  rng = rng || Math.random;
  const deck = [];
  for (const s of SUITS) for (const r of RANKS) deck.push(r + s);
  shuffle(deck, rng);
  g.hands = [[], [], [], []];
  let s = next(g.dealer);
  for (const n of [3, 2]) {
    for (let i = 0; i < 4; i++) { g.hands[s].push(...deck.splice(0, n)); s = next(s); }
  }
  g.turned = deck.shift();
  g.stock = deck;
  g.hands.forEach(h => sortHand(h));
  g.phase = 'bid';
  g.bidRound = 1;
  g.passes = 0;
  g.turn = next(g.dealer);
  g.taker = null;
  g.trump = null;
  g.trick = [];
  g.lastTrick = null;
  g.played = [];
  g.voids = [{}, {}, {}, {}];
  g.cardPts = [0, 0];
  g.tricksWon = [0, 0];
  g.belote = null;       // { seat, said }
  g.result = null;
  g.said = [null, null, null, null];
  g.deals++;
  return g;
}

/** action : {type:'pass'} ou {type:'take', suit} */
function bid(g, seat, action, rng) {
  if (g.phase !== 'bid' || seat !== g.turn) return false;
  if (action.type === 'pass') {
    g.said[seat] = 'Passe';
    g.passes++;
    if (g.passes === 4) {
      if (g.bidRound === 1) {
        g.bidRound = 2; g.passes = 0; g.said = [null, null, null, null];
        g.turn = next(g.turn);
      } else {
        g.dealer = next(g.dealer);
        deal(g, rng);
        g.redealt = true;
      }
      return true;
    }
    g.turn = next(g.turn);
    return true;
  }
  if (action.type !== 'take') return false;
  const t = g.bidRound === 1 ? suit(g.turned) : action.suit;
  if (!SUITS.includes(t)) return false;
  if (g.bidRound === 2 && t === suit(g.turned)) return false;
  g.trump = t;
  g.taker = seat;
  g.hands[seat].push(g.turned, ...g.stock.splice(0, 2));
  let s = next(g.dealer);
  for (let i = 0; i < 4; i++) {
    if (s !== seat) g.hands[s].push(...g.stock.splice(0, 3));
    s = next(s);
  }
  g.hands.forEach(h => sortHand(h, t));
  const holder = g.hands.findIndex(h => h.includes('K' + t) && h.includes('Q' + t));
  g.belote = holder >= 0 ? { seat: holder, said: 0 } : null;
  g.phase = 'play';
  g.said = [null, null, null, null];
  g.said[seat] = 'Je prends';
  g.redealt = false;
  g.turn = next(g.dealer);
  return true;
}

function winnerOf(trick, t) {
  const led = suit(trick[0].card);
  let best = trick[0];
  for (const p of trick.slice(1)) {
    const s = suit(p.card);
    if (s !== led && s !== t) continue;
    if (suit(best.card) !== s) { if (s === t) best = p; }
    else if (strength(p.card, t) > strength(best.card, t)) best = p;
  }
  return best.seat;
}

function legalCards(hand, trick, t, seat) {
  if (!trick.length) return hand.slice();
  const led = suit(trick[0].card);
  const trumpsOnTable = trick.filter(p => suit(p.card) === t).map(p => strength(p.card, t));
  const high = trumpsOnTable.length ? Math.max(...trumpsOnTable) : -1;
  const myTrumps = hand.filter(c => suit(c) === t);
  const over = myTrumps.filter(c => strength(c, t) > high);
  const follow = hand.filter(c => suit(c) === led);
  if (follow.length) {
    if (led !== t) return follow;
    return over.length ? over : follow;          // monter à l'atout
  }
  if (team(winnerOf(trick, t)) === team(seat)) return hand.slice();  // partenaire maître
  if (!myTrumps.length) return hand.slice();
  return over.length ? over : myTrumps;          // couper, surcouper, sinon sous-couper
}

function play(g, seat, card) {
  if (g.phase !== 'play' || seat !== g.turn) return false;
  if (!legalCards(g.hands[seat], g.trick, g.trump, seat).includes(card)) return false;
  if (g.trick.length) {
    const led = suit(g.trick[0].card);
    if (suit(card) !== led) {
      g.voids[seat][led] = true;
      if (suit(card) !== g.trump && team(winnerOf(g.trick, g.trump)) !== team(seat)) g.voids[seat][g.trump] = true;
    }
  }
  g.said = [null, null, null, null];
  g.hands[seat].splice(g.hands[seat].indexOf(card), 1);
  g.trick.push({ seat, card });
  g.played.push(card);
  if (g.belote && g.belote.seat === seat && suit(card) === g.trump && (rank(card) === 'K' || rank(card) === 'Q')) {
    g.belote.said++;
    g.said[seat] = g.belote.said === 1 ? 'Belote !' : 'Rebelote !';
  }
  if (g.trick.length === 4) { g.phase = 'trickEnd'; g.turn = winnerOf(g.trick, g.trump); }
  else g.turn = next(g.turn);
  return true;
}

function endTrick(g) {
  if (g.phase !== 'trickEnd') return false;
  const w = g.turn, tm = team(w);
  g.cardPts[tm] += g.trick.reduce((n, p) => n + points(p.card, g.trump), 0);
  g.tricksWon[tm]++;
  g.lastTrick = { cards: g.trick, winner: w };
  g.trick = [];
  g.said = [null, null, null, null];
  if (g.hands[0].length) { g.phase = 'play'; return true; }
  g.cardPts[tm] += 10;   // dix de der
  scoreDeal(g);
  return true;
}

function scoreDeal(g) {
  const tk = team(g.taker), df = 1 - tk;
  const bel = [0, 0];
  if (g.belote) bel[team(g.belote.seat)] = 20;
  const pts = g.cardPts.slice();
  let capot = null;
  if (g.tricksWon[df] === 0) { capot = tk; pts[tk] = 252; }
  if (g.tricksWon[tk] === 0) { capot = df; pts[df] = 252; }
  const total = [pts[0] + bel[0], pts[1] + bel[1]];
  const add = [0, 0];
  let outcome;
  if (total[tk] > total[df]) {
    outcome = 'made';
    add[0] = total[0]; add[1] = total[1];
    add[tk] += g.pending; g.pending = 0;
  } else if (total[tk] < total[df]) {
    outcome = 'down';
    add[df] = (capot === df ? 252 : 162) + bel[df] + g.pending;
    add[tk] = bel[tk];
    g.pending = 0;
  } else {
    outcome = 'litige';
    add[df] = total[df];
    g.pending += total[tk];
  }
  g.scores[0] += add[0];
  g.scores[1] += add[1];
  g.result = { outcome, capot, cardPts: g.cardPts.slice(), belote: bel, add, pending: g.pending, takerTeam: tk };
  const over = (g.scores[0] >= g.target || g.scores[1] >= g.target) && g.scores[0] !== g.scores[1];
  g.phase = over ? 'gameOver' : 'dealEnd';
}

function nextDeal(g, rng) {
  if (g.phase !== 'dealEnd') return false;
  g.dealer = next(g.dealer);
  deal(g, rng);
  return true;
}

/* ---------- IA : n'utilise que sa main et les cartes déjà vues ---------- */

function handValue(cards, t) {
  let v = 0;
  const trumps = cards.filter(c => suit(c) === t);
  const tv = { J: 22, 9: 15, A: 9, T: 8, K: 5, Q: 4, 8: 3, 7: 3 };
  trumps.forEach(c => v += tv[rank(c)]);
  if (trumps.length >= 3) v += (trumps.length - 2) * 6;
  for (const s of SUITS) {
    if (s === t) continue;
    const cs = cards.filter(c => suit(c) === s).map(rank);
    if (cs.includes('A')) v += 9;
    if (cs.includes('T') && cs.includes('A')) v += 5;
    if (!cs.length) v += 3;
  }
  if (trumps.includes('K' + t) && trumps.includes('Q' + t)) v += 8;
  return v;
}

function aiBid(g, seat) {
  const hand = g.hands[seat];
  if (g.bidRound === 1) {
    const t = suit(g.turned);
    const mine = hand.concat(g.turned);
    const trumps = mine.filter(c => suit(c) === t);
    if (trumps.length >= 3 && handValue(mine, t) >= 41 && trumps.some(c => rank(c) === 'J' || rank(c) === '9'))
      return { type: 'take', suit: t };
    return { type: 'pass' };
  }
  let best = null, bv = 0;
  for (const t of SUITS) {
    if (t === suit(g.turned)) continue;
    const trumps = hand.filter(c => suit(c) === t);
    const v = handValue(hand.concat(g.turned), t);
    if (trumps.length >= 3 && trumps.some(c => rank(c) === 'J') && v > bv) { best = t; bv = v; }
  }
  return bv >= 39 ? { type: 'take', suit: best } : { type: 'pass' };
}

function aiPlay(g, seat) {
  const t = g.trump, hand = g.hands[seat];
  const legal = legalCards(hand, g.trick, t, seat);
  if (legal.length === 1) return legal[0];
  const seen = new Set(g.played.concat(hand));
  const isBoss = c => TRUMP_OR_PLAIN(c).slice(TRUMP_OR_PLAIN(c).indexOf(rank(c)) + 1)
    .every(r => seen.has(r + suit(c)));
  function TRUMP_OR_PLAIN(c) { return suit(c) === t ? TRUMP_ORD : PLAIN_ORD; }
  const low = cs => cs.slice().sort((a, b) =>
    points(a, t) - points(b, t) || (suit(a) === t) - (suit(b) === t) || strength(a, t) - strength(b, t))[0];
  const high = cs => cs.slice().sort((a, b) => points(b, t) - points(a, t) || strength(b, t) - strength(a, t))[0];

  if (!g.trick.length) {
    const myTrumps = legal.filter(c => suit(c) === t);
    const outTrumps = 8 - g.played.filter(c => suit(c) === t).length - hand.filter(c => suit(c) === t).length;
    const takerSide = team(seat) === team(g.taker);
    if (takerSide && outTrumps > 0 && myTrumps.length) {
      const boss = myTrumps.find(isBoss);
      if (boss) return boss;
      if (seat !== g.taker) return high(myTrumps);
    }
    const opp = [next(seat), (seat + 3) % 4];
    const masters = legal.filter(c => suit(c) !== t && isBoss(c) &&
      (outTrumps === 0 || !opp.some(o => g.voids[o][suit(c)] && !g.voids[o][t])));
    if (masters.length) return high(masters);
    const plain = legal.filter(c => suit(c) !== t);
    return low(plain.length ? plain : legal);
  }

  const w = winnerOf(g.trick, t);
  const beats = legal.filter(c => winnerOf(g.trick.concat({ seat, card: c }), t) === seat);
  if (team(w) === team(seat)) {
    const best = g.trick.find(p => p.seat === w).card;
    if (g.trick.length === 3 || isBoss(best)) {
      // charger le partenaire sans sacrifier un atout
      const give = legal.filter(c => suit(c) !== t && !(rank(c) === 'A' && g.trick.length < 3));
      if (give.length) return high(give);
    }
    return low(legal);
  }
  if (beats.length) {
    const value = g.trick.reduce((n, p) => n + points(p.card, t), 0);
    if (g.trick.length === 3) {
      const plain = beats.filter(c => suit(c) !== t);
      return plain.length ? high(plain) : low(beats);
    }
    const sure = beats.filter(isBoss);
    if (sure.length) return suit(sure[0]) === t ? low(sure) : high(sure);
    if (value >= 10 || beats.every(c => suit(c) === t)) return low(beats);
  }
  return low(legal);
}

function aiAct(g, seat, rng) {
  if (g.phase === 'bid') return bid(g, seat, aiBid(g, seat), rng);
  if (g.phase === 'play') return play(g, seat, aiPlay(g, seat));
  return false;
}

const api = { SUITS, RANKS, rank, suit, team, points, newGame, deal, bid, play, endTrick, nextDeal,
  legalCards, winnerOf, aiBid, aiPlay, aiAct, sortHand };
if (typeof module !== 'undefined') module.exports = api; else root.Belote = api;
})(this);
