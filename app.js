/* Belote : interface + réseau. Le téléphone qui crée la partie fait autorité
   (il mélange, applique les règles et n'envoie à chacun que sa propre main). */
(function () {
'use strict';
const B = window.Belote;
const PREFIX = 'belote-fr-v1-';
const SYM = { S: '♠', H: '♥', D: '♦', C: '♣' };
const NAMEOF = { S: 'Pique', H: 'Cœur', D: 'Carreau', C: 'Trèfle' };
const FACE = { T: '10', J: 'V', Q: 'D', K: 'R', A: 'A' };
const AI_NAMES = ['', 'Léa (IA)', 'Marcel (IA)', 'Zoé (IA)'];
const AI_DELAY = 900, TRICK_DELAY = 1600, GONE_AFTER = 12000;

const $app = document.getElementById('app');
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('belote.' + k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('belote.' + k, JSON.stringify(v)); } catch (e) {} }
};
const myId = store.get('id') || Math.random().toString(36).slice(2, 12);
store.set('id', myId);

let mode = null;          // 'host' | 'guest'
let peer = null, code = null, seats = null, game = null, timer = null;
let conn = null, lastHeard = 0, view = null, lobby = null;
let showLast = false, wakeLock = null;
let paused = false, snap = null, notice = { n: 0, text: '' };
const clone = o => JSON.parse(JSON.stringify(o));

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('on');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2600);
}
async function keepAwake() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
}
const newPeer = id => new Peer(id, window.BELOTE_PEER_OPTIONS || {});
const myName = () => (store.get('name') || '').trim() || 'Joueur';

/* ---------------- Accueil ---------------- */
function home() {
  mode = null; view = null; lobby = null; paused = false; showLast = false;
  const saved = store.get('save'), last = store.get('join');
  $app.innerHTML = `<div class="screen">
    <h1>BELOTE</h1><div class="suits">♠ ♥ ♦ ♣</div>
    <div><label for="name">Ton prénom</label><input id="name" maxlength="12" value="${esc(store.get('name') || '')}"></div>
    <div><label for="target">Partie en</label><select id="target"><option value="501">501 points</option><option value="1000" selected>1000 points</option></select></div>
    <button id="solo">Jouer seul contre l'IA</button>
    <button id="create">Créer une partie à plusieurs</button>
    <div class="row"><input id="code" placeholder="Code" maxlength="5" autocapitalize="characters" autocomplete="off" value="${esc(last || '')}"><button id="join">Rejoindre</button></div>
    ${saved ? '<button class="alt" id="resume">Reprendre la partie enregistrée</button>' : ''}
    <p class="hint">Belote classique, sans annonces (hors belote-rebelote). Version 3</p>
  </div>`;
  const q = id => document.getElementById(id);
  const keep = () => store.set('name', q('name').value);
  q('solo').onclick = () => { keep(); startHost(+q('target').value, true); };
  q('create').onclick = () => { keep(); startHost(+q('target').value, false); };
  q('join').onclick = () => {
    keep();
    const c = q('code').value.trim().toUpperCase();
    if (c.length !== 5) return toast('Le code fait 5 caractères');
    startGuest(c);
  };
  if (saved) q('resume').onclick = resume;
}

function leave() {
  clearTimeout(timer);
  const p = peer; peer = null; conn = null; mode = null;
  if (p) p.destroy();
  if (wakeLock) wakeLock.release().catch(() => {});
  home();
}

/* ---------------- Hôte ---------------- */
function startHost(target, solo) {
  mode = 'host'; keepAwake();
  seats = [0, 1, 2, 3].map(i => i === 0 ? { kind: 'human', id: myId, name: myName() } : { kind: 'ai', name: AI_NAMES[i] });
  game = B.newGame({ target });
  code = null; snap = null; paused = false;
  if (solo) return begin();
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  code = Array.from({ length: 5 }, () => A[Math.floor(Math.random() * A.length)]).join('');
  openRoom();
  renderHostLobby();
}

function resume() {
  const s = store.get('save');
  if (!s) return home();
  mode = 'host'; keepAwake();
  ({ game, seats, code } = s); snap = s.snap || null; paused = false;
  seats.forEach((x, i) => { if (i && x.kind === 'human') { x.conn = null; x.seen = Date.now(); } });
  if (code) openRoom();
  push();
}

function openRoom() {
  peer = newPeer(PREFIX + code);
  peer.on('connection', c => {
    c.on('data', m => hostReceive(c, m));
    c.on('close', () => { const s = seats.find(x => x.conn === c); if (s) { s.conn = null; hostChanged(); } });
  });
  peer.on('disconnected', () => setTimeout(() => { if (peer && !peer.destroyed) peer.reconnect(); }, 1500));
  peer.on('error', e => {
    if (e.type === 'unavailable-id') toast('Salon encore occupé, réessaie dans quelques secondes');
    else if (e.type === 'network' || e.type === 'server-error') toast('Pas de liaison avec le serveur de salon');
  });
}

function hostReceive(c, m) {
  if (!m || mode !== 'host') return;
  let i = seats.findIndex(s => s.conn === c);
  if (m.type === 'hello') {
    const name = String(m.name || 'Joueur').slice(0, 12);
    i = seats.findIndex((s, k) => k && s.id === m.id);
    if (i < 0) {
      if (game.phase !== 'idle') return c.send({ type: 'refused', why: 'La partie a déjà commencé' });
      i = [2, 1, 3].find(k => seats[k].kind === 'ai');
      if (i === undefined || seats.filter(s => s.kind === 'human').length >= 3)
        return c.send({ type: 'refused', why: 'La partie est complète (3 joueurs maximum)' });
    }
    seats[i] = { kind: 'human', id: m.id, name, conn: c, seen: Date.now() };
    return hostChanged();
  }
  if (i < 0) return;
  seats[i].seen = Date.now();
  if (m.type === 'ping') return c.send({ type: 'pong' });
  if (m.type === 'action') act(i, m.action);
}

function hostChanged() {
  if (game.phase === 'idle') { renderHostLobby(); sendLobby(); }
  else push();
}
const lobbySeats = () => seats.map(s => ({ name: s.name, ai: s.kind === 'ai' }));
function sendLobby() {
  seats.forEach((s, i) => { if (s.conn && s.conn.open) s.conn.send({ type: 'lobby', seats: lobbySeats(), you: i }); });
}

function moveSeat(i) {
  // fait tourner un invité sur les places 1 à 3
  const j = i % 3 + 1;
  [seats[i], seats[j]] = [seats[j], seats[i]];
  seats.forEach((s, k) => { if (s.kind === 'ai') s.name = AI_NAMES[k]; });
  hostChanged();
}

const seatRole = (i, me) => ['Toi', 'Adversaire (gauche)', 'Partenaire', 'Adversaire (droite)'][(i - me + 4) % 4];
function lobbyHtml(list, me, canMove) {
  return [0, 1, 2, 3].map(k => (me + k) % 4).map(i => `<div class="seat-line"><span>${esc(list[i].name)}<small>${seatRole(i, me)}</small></span>
    ${canMove && i && !list[i].ai ? `<button data-move="${i}">Changer de place</button>` : ''}</div>`).join('');
}

function renderHostLobby() {
  const humans = seats.filter(s => s.kind === 'human').length;
  $app.innerHTML = `<div class="screen">
    <p class="hint">Code à donner aux autres joueurs</p><div class="code">${code}</div>
    ${lobbyHtml(lobbySeats(), 0, true)}
    <button id="go">${humans > 1 ? 'Commencer (' + humans + ' joueurs)' : 'Commencer'}</button>
    <button class="alt" id="quit">Annuler</button>
    <p class="hint">Garde l'écran allumé : ton téléphone fait tourner la partie. Les places vides sont tenues par l'IA.</p>
  </div>`;
  $app.querySelectorAll('[data-move]').forEach(b => b.onclick = () => moveSeat(+b.dataset.move));
  document.getElementById('go').onclick = begin;
  document.getElementById('quit').onclick = leave;
}

function begin() { B.deal(game); push(); }

const isAway = (s, i) => i > 0 && s.kind === 'human' && (!s.conn || Date.now() - s.seen > GONE_AFTER);

function announce(text) { notice = { n: notice.n + 1, text }; toast(text); }

function act(seat, a) {
  if (!a) return;
  if (a.type === 'pause') { paused = !!a.on; return push(); }
  if (paused && (a.type === 'pass' || a.type === 'take' || a.type === 'play' || a.type === 'next')) return;
  let ok = false;
  // rejouer / recommencer : réservé au créateur de la partie
  if (seat === 0 && a.type === 'replay' && snap) { game = clone(snap); paused = false; announce('La donne est rejouée'); return push(); }
  if (seat === 0 && a.type === 'restart') {
    game = B.newGame({ target: game.target, dealer: game.dealer }); snap = null; B.deal(game);
    paused = false; announce('Nouvelle partie'); return push();
  }
  if (a.type === 'pass' || a.type === 'take') ok = B.bid(game, seat, a);
  else if (a.type === 'play') ok = B.play(game, seat, a.card);
  else if (a.type === 'next') ok = B.nextDeal(game);
  else if (a.type === 'again' && game.phase === 'gameOver') {
    game = B.newGame({ target: game.target, dealer: game.dealer }); snap = null; B.deal(game); ok = true;
  }
  if (ok) { if (game.redealt) toast('Tout le monde a passé : nouvelle donne'); push(); }
}

function viewFor(i) {
  const g = game;
  return {
    you: i, phase: g.phase, turn: g.turn, dealer: g.dealer, taker: g.taker, trump: g.trump,
    bidRound: g.bidRound, turned: g.turned, hand: g.hands[i], counts: g.hands.map(h => h.length),
    trick: g.trick, lastTrick: g.lastTrick, scores: g.scores, target: g.target, said: g.said,
    result: g.result, redealt: !!g.redealt, paused, notice,
    cardPts: g.cardPts,
    beloteTeam: g.belote && g.belote.said ? g.belote.seat % 2 : null,
    legal: g.phase === 'play' && g.turn === i ? B.legalCards(g.hands[i], g.trick, g.trump, i) : [],
    players: seats.map((s, k) => ({ name: s.name, ai: s.kind === 'ai', away: isAway(s, k) }))
  };
}

function push() {
  if (!snap || snap.deals !== game.deals) snap = clone(game);
  store.set('save', { game, code, snap, seats: seats.map(s => ({ kind: s.kind, id: s.id, name: s.name })) });
  seats.forEach((s, i) => { if (i && s.conn && s.conn.open) s.conn.send({ type: 'view', view: viewFor(i) }); });
  view = viewFor(0);
  render();
  schedule();
}

function schedule() {
  clearTimeout(timer);
  const g = game;
  if (paused) return;
  if (g.phase === 'trickEnd') { timer = setTimeout(() => { B.endTrick(g); push(); }, TRICK_DELAY); return; }
  if (g.phase !== 'bid' && g.phase !== 'play') return;
  const s = seats[g.turn], away = isAway(s, g.turn);
  if (s.kind === 'ai' || away) {
    timer = setTimeout(() => {
      // un joueur absent est remplacé par l'IA jusqu'à son retour
      if (s.kind !== 'ai' && !isAway(s, g.turn)) return push();
      B.aiAct(g, g.turn);
      if (g.redealt) toast('Tout le monde a passé : nouvelle donne');
      push();
    }, away ? 5000 : AI_DELAY);
  }
}
// détecte un invité devenu muet pendant son tour
setInterval(() => {
  if (mode !== 'host' || paused || !game || (game.phase !== 'bid' && game.phase !== 'play')) return;
  const s = seats[game.turn];
  if (s.kind === 'human' && isAway(s, game.turn) && !view.players[game.turn].away) push();
}, 3000);

/* ---------------- Invité ---------------- */
function startGuest(c) {
  mode = 'guest'; code = c; keepAwake();
  $app.innerHTML = `<div class="screen"><p class="hint">Connexion au salon ${esc(c)}…</p><button class="alt" id="quit">Annuler</button></div>`;
  document.getElementById('quit').onclick = leave;
  connect();
}

function connect() {
  if (peer) peer.destroy();
  lastHeard = Date.now();
  const p = peer = newPeer(undefined);
  p.on('open', () => {
    if (p !== peer) return;
    const c = conn = p.connect(PREFIX + code, { reliable: true });
    c.on('open', () => { lastHeard = Date.now(); c.send({ type: 'hello', id: myId, name: myName() }); });
    c.on('data', guestReceive);
  });
  p.on('error', e => {
    if (p !== peer) return;
    if (e.type === 'peer-unavailable') toast('Salon introuvable. Vérifie le code.');
    else toast('Problème de connexion, nouvel essai…');
  });
}

function guestReceive(m) {
  if (mode !== 'guest' || !m) return;
  lastHeard = Date.now();
  if (m.type === 'refused') { toast(m.why); return leave(); }
  if (m.type === 'lobby') {
    store.set('join', code);
    $app.innerHTML = `<div class="screen"><p class="hint">Salon</p><div class="code">${esc(code)}</div>
      ${lobbyHtml(m.seats, m.you, false)}<p class="hint">En attente du lancement…</p><button class="alt" id="quit">Quitter</button></div>`;
    document.getElementById('quit').onclick = leave;
  }
  if (m.type === 'view') {
    store.set('join', code);
    if (m.view.redealt && view && view.phase === 'bid' && view.bidRound === 2 && m.view.bidRound === 1)
      toast('Tout le monde a passé : nouvelle donne');
    if (view && m.view.notice.n !== view.notice.n) toast(m.view.notice.text);
    view = m.view; render();
  }
}

setInterval(() => {
  if (mode !== 'guest' || document.hidden) return;
  if (Date.now() - lastHeard > GONE_AFTER) { toast('Reconnexion…'); connect(); }
  else if (conn && conn.open) conn.send({ type: 'ping' });
}, 3000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden || !mode) return;
  keepAwake();
  if (mode === 'guest' && (!conn || !conn.open)) connect();
  if (mode === 'host' && peer && peer.disconnected && !peer.destroyed) peer.reconnect();
});

/* ---------------- Table ---------------- */
function send(action) {
  if (mode === 'host') act(0, action);
  else if (conn && conn.open) conn.send({ type: 'action', action });
  else toast('Pas de connexion');
}

function cardHtml(c, cls, attr) {
  const r = c[0], s = c[1], tag = attr ? 'button' : 'div';
  const x = '789TJQKA'.indexOf(r) * 100 / 7, y = 'SHDC'.indexOf(s) * 100 / 3;
  return `<${tag} class="card ${cls || ''}" ${attr || ''} style="background-position:${x}% ${y}%" role="img" aria-label="${FACE[r] || r} de ${NAMEOF[s]}"></${tag}>`;
}

/* points de la donne en cours */
function dealBar(v, us) {
  if (!v.trump || v.phase === 'dealEnd' || v.phase === 'gameOver') return '';
  const bel = t => v.beloteTeam === t ? 20 : 0;
  const tk = v.taker % 2;
  const need = v.beloteTeam === null ? 82 : v.beloteTeam === tk ? 72 : 92;
  const side = (label, t) => `${label} <b>${v.cardPts[t] + bel(t)}</b>`;
  return `<div class="deal">Donne : ${side('Nous', us)} · ${side('Eux', 1 - us)}<small>${tk === us ? 'Il nous faut' : 'Il leur faut'} ${need} points pour réussir</small></div>`;
}

function render() {
  const v = view, me = v.you;
  const rel = s => (s - me + 4) % 4;
  const us = me % 2, pos = ['p-me', 'p-left', 'p-top', 'p-right'];
  const playing = v.phase === 'play' || v.phase === 'trickEnd';

  const players = [0, 1, 2, 3].map(s => {
    const p = v.players[s], tags = [];
    if (s === v.dealer) tags.push('donne');
    if (rel(s) && v.phase !== 'dealEnd') tags.push(v.counts[s] + ' cartes');
    if (p.away) tags.push('absent, IA');
    const turn = s === v.turn && (v.phase === 'bid' || v.phase === 'play');
    const took = s === v.taker && v.trump;
    return `<div class="player ${pos[rel(s)]} ${turn ? 'turn' : ''} ${took ? 'taker' : ''}">
      <span class="name">${took ? '★ ' : ''}${esc(rel(s) ? p.name : 'Toi')}</span>
      ${took ? `<div class="takerbadge">A PRIS <i class="${v.trump === 'H' || v.trump === 'D' ? 'red' : ''}">${SYM[v.trump]}</i></div>` : ''}
      <div class="info">${tags.join(' · ')}</div>
      ${v.said[s] ? `<span class="bubble">${v.said[s]}</span>` : ''}</div>`;
  }).join('');

  let center = '';
  if (v.phase === 'bid') center = cardHtml(v.turned);
  else center = v.trick.map(p => cardHtml(p.card, `t${rel(p.seat)} ${v.phase === 'trickEnd' && p.seat === v.turn ? 'win' : ''}`)).join('');

  let actions = '';
  const mine = v.turn === me;
  const who = esc(v.players[v.turn] ? v.players[v.turn].name : '');
  if (v.phase === 'bid') {
    if (!mine) actions = `<span>${who} réfléchit… (${v.bidRound === 1 ? '1er' : '2e'} tour)</span>`;
    else if (v.bidRound === 1) actions = `<div class="row"><button data-bid="take">Prendre à ${SYM[v.turned[1]]} ${NAMEOF[v.turned[1]]}</button><button class="alt" data-bid="pass">Passer</button></div>`;
    else actions = `<span>2e tour : choisis une autre couleur ou passe</span><div class="row">${B.SUITS.filter(s => s !== v.turned[1]).map(s =>
      `<button class="suitbtn ${s === 'H' || s === 'D' ? 'red' : ''}" data-bid="take" data-suit="${s}" aria-label="${NAMEOF[s]}">${SYM[s]}</button>`).join('')}<button class="alt" data-bid="pass">Passer</button></div>`;
  } else if (v.phase === 'play') actions = `<span>${mine ? '<b>À toi de jouer</b>' : 'Au tour de ' + who}</span>`;
  else if (v.phase === 'trickEnd') actions = `<span>Pli pour ${v.turn === me ? 'toi' : who}</span>`;

  const hand = v.hand.map(c => {
    const can = v.legal.includes(c);
    return cardHtml(c, can ? 'playable' : (v.phase === 'play' && mine ? 'off' : ''), `data-card="${c}"`);
  }).join('');

  let overlay = '';
  if (v.paused) {
    overlay = `<div class="overlay"><div class="panel"><b>Partie en pause</b>
      <span>Nous ${v.scores[us]} · Eux ${v.scores[1 - us]} sur ${v.target}</span>
      <button id="resumeGame">▶ Reprendre</button>
      ${mode === 'host' ? '<button id="replay">↻ Rejouer la donne</button><button id="restart">Recommencer la partie à zéro</button>' : ''}
      <button id="quitGame" class="danger">Quitter la table</button></div></div>`;
  } else if (showLast && v.lastTrick) {
    overlay = `<div class="overlay"><div class="panel"><b>Dernier pli — ${esc(v.players[v.lastTrick.winner].name)}</b>
      <div class="mini">${v.lastTrick.cards.map(p => cardHtml(p.card)).join('')}</div><button id="closeLast">Fermer</button></div></div>`;
  } else if (v.phase === 'dealEnd' || v.phase === 'gameOver') {
    const r = v.result, ours = r.takerTeam === us;
    const title = v.phase === 'gameOver' ? (v.scores[us] > v.scores[1 - us] ? 'Partie gagnée !' : 'Partie perdue')
      : r.capot !== null ? (r.capot === us ? 'Capot en votre faveur !' : 'Vous êtes capot')
      : r.outcome === 'litige' ? 'Litige'
      : r.outcome === 'made' ? (ours ? 'Contrat réussi' : 'Ils réussissent leur contrat')
      : (ours ? 'Vous êtes dedans' : 'Ils sont dedans');
    const line = (label, a) => `<tr><td style="text-align:left">${label}</td><td>${a[us]}</td><td>${a[1 - us]}</td></tr>`;
    overlay = `<div class="overlay"><div class="panel"><b>${title}</b><table>
      <tr><th></th><th>Nous</th><th>Eux</th></tr>
      ${line('Plis + der', r.cardPts)}${line('Belote', r.belote)}${line('Marqué', r.add)}${line('<b>Total</b>', v.scores)}</table>
      ${r.pending ? `<span>${r.pending} points en litige</span>` : ''}
      <button id="next">${v.phase === 'gameOver' ? 'Nouvelle partie' : 'Donne suivante'}</button></div></div>`;
  }

  $app.innerHTML = `<header>
      <span>Score <b>${v.scores[us]}</b> - <b>${v.scores[1 - us]}</b> / ${v.target}</span>
      <span>${v.trump ? '<b>' + SYM[v.trump] + ' ' + NAMEOF[v.trump] + '</b>' : ''}</span>
      <span><button class="alt" id="last" ${v.lastTrick && playing ? '' : 'disabled'}>Pli</button> <button class="alt" id="pause">⏸ Pause</button></span>
    </header>
    ${dealBar(v, us)}
    <div class="table">${v.trump ? `<div class="trumpmark ${v.trump === 'H' || v.trump === 'D' ? 'red' : ''}"><span>${SYM[v.trump]}</span><small>ATOUT</small></div>` : ''}${players}<div class="center">${center}</div>${overlay}</div>
    <div class="actions">${actions}${mode === 'host' && code ? `<span class="hint">Salon ${code}</span>` : ''}</div>
    <div class="hand">${hand}</div>`;

  $app.querySelectorAll('[data-card]').forEach(b => b.onclick = () => {
    if (view.legal.includes(b.dataset.card)) { view.legal = []; send({ type: 'play', card: b.dataset.card }); }
    else if (view.phase === 'play' && view.turn === view.you) toast('Carte non autorisée par les règles');
  });
  $app.querySelectorAll('[data-bid]').forEach(b => b.onclick = () =>
    send(b.dataset.bid === 'pass' ? { type: 'pass' } : { type: 'take', suit: b.dataset.suit || view.turned[1] }));
  const on = (id, fn) => { const e = document.getElementById(id); if (e) e.onclick = fn; };
  on('last', () => { showLast = true; render(); });
  on('closeLast', () => { showLast = false; render(); });
  on('next', () => send({ type: view.phase === 'gameOver' ? 'again' : 'next' }));
  on('pause', () => send({ type: 'pause', on: true }));
  on('resumeGame', () => send({ type: 'pause', on: false }));
  on('replay', () => { if (confirm('Rejouer cette donne depuis le début ?')) send({ type: 'replay' }); });
  on('restart', () => { if (confirm('Remettre les scores à zéro ?')) send({ type: 'restart' }); });
  on('quitGame', () => { if (confirm('Quitter la table ?')) leave(); });
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
home();
})();
