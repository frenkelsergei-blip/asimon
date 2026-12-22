"use strict";

const clues = require("./who-cards");
const identities = Object.keys(clues);
const places = [3, 2, 1];
const turnMs = 60_000;

function deal(room, shuffle) {
  const previous = room.who;
  const deck = previous?.deck || shuffle(identities);
  const seats = room.players.map(({ id, name, face }) => ({ id, name, face }));
  const first = room.round % seats.length;
  const order = seats.slice(first).concat(seats.slice(0, first));
  room.who = { cards: {}, deck, usedHints: {}, order, index: 0, results: [], placements: [],
    places: Math.min(3, order.length - 1), attempt: 0, discarded: Object.values(previous?.cards || {}) };
  room.round++;
  prepareTurn(room, shuffle);
}

function chooser(room) {
  const { order, index } = room.who;
  const substitute = room.players.find(p => p.id === room.who.substitute);
  if (substitute) return substitute;
  return order.slice(index + 1).concat(order.slice(0, index))
    .find(seat => room.players.some(player => player.id === seat.id));
}

function prepareTurn(room, shuffle) {
  const play = room.who;
  if (play.deck.length < 10) {
    const excluded = new Set([...play.deck, ...Object.values(play.cards), ...(play.discarded || [])]);
    play.deck.push(...shuffle(identities.filter(identity => !excluded.has(identity))));
  }
  play.substitute = null;
  play.options = shuffle(play.deck).slice(0, 10);
  play.attempt = 0;
  room.phase = "who-choose";
  room.deadline = null;
}

function choose(room, identity, now) {
  const play = room.who;
  play.cards[current(room).id] = identity;
  play.deck.splice(play.deck.indexOf(identity), 1);
  play.options = play.options.filter(option => option !== identity);
  startTurn(room, now);
}

function canPass(room, now) {
  return room.phase === "who-active" && now < room.deadline &&
    now < room.deadline - turnMs + 5_000 && Boolean(room.who.options?.length);
}

function pass(room) {
  const play = room.who;
  play.discarded.push(play.cards[current(room).id]);
  delete play.cards[current(room).id];
  delete play.usedHints[current(room).id];
  play.attempt++;
  room.phase = "who-choose";
  room.deadline = null;
}

function useHint(room, player, shuffle) {
  const { cards, usedHints } = room.who;
  if (usedHints[player.id]) return;
  const identity = cards[player.id];
  room.whoHintOrder ||= {};
  const order = room.whoHintOrder[identity] ||= shuffle(clues[identity]);
  const hint = order.shift();
  order.push(hint);
  usedHints[player.id] = hint;
}

function current(room) {
  return room.who.order[room.who.index];
}

function startTurn(room, now) {
  room.deadline = now + turnMs;
  room.phase = "who-active";
}

function expireTurn(room) {
  room.deadline = null;
  room.phase = "who-verify";
}

function finishTurn(room, now, solved) {
  const seat = current(room);
  let elapsed = null;
  if (solved) {
    const remaining = Math.max(0, (room.deadline ?? now) - now);
    elapsed = Math.ceil(Math.max(0, turnMs - remaining) / 100) * 100;
  }
  room.who.results.push({ ...seat, elapsed, hinted: Boolean(room.who.usedHints[seat.id]) });
  room.deadline = null;
  room.phase = "who-turn-result";
}

function nextTurn(room, now, shuffle) {
  const { order, results } = room.who;
  const index = order.findIndex((seat, i) => i > room.who.index && room.players.some(player => player.id === seat.id));
  room.deadline = null;
  if (index !== -1) {
    room.who.index = index;
    prepareTurn(room, shuffle);
    return;
  }
  const ranked = results.filter(turn => turn.elapsed !== null)
    .sort((a, b) => a.elapsed - b.elapsed || Number(a.hinted) - Number(b.hinted));
  room.who.placements = ranked.map((turn, i) => {
    const place = i + 1;
    const base = place <= room.who.places ? places[place - 1] : 0;
    const points = Math.max(0, base - Number(turn.hinted));
    const player = room.players.find(candidate => candidate.id === turn.id);
    if (player) player.score += points;
    return { ...turn, place, points };
  });
  room.phase = "who-reveal";
  room.finishedAt = now;
}

function view(room, player, now) {
  if (!room.who) return {};
  const { cards, usedHints, order, index, results, placements, places } = room.who;
  if (room.phase === "who-reveal") {
    return { places, placements: placements.map(row => player ? { ...row, identity: cards[row.id] } : row),
      missed: results.filter(turn => turn.elapsed === null).map(row => player ? { ...row, identity: cards[row.id] } : row) };
  }
  const seat = current(room);
  const result = { turn: { ...seat, number: index + 1, total: order.length } };
  result.turn.attempt = room.who.attempt ?? 0;
  result.turn.chooser = chooser(room)?.id;
  if (room.phase === "who-choose") {
    if (player?.id === result.turn.chooser) result.options = room.who.options;
  }
  if (canPass(room, now) && player && player.id === result.turn.chooser) result.canPass = true;
  if (room.phase === "who-turn-result") {
    result.turn.elapsed = results.at(-1).elapsed;
    result.turn.hasNext = order.slice(index + 1).some(next => room.players.some(member => member.id === next.id));
    if (player) result.turn.identity = cards[seat.id];
  }
  if (player && ["who-active", "who-verify"].includes(room.phase)) {
    if (player.id !== seat.id) result.turn.identity = cards[seat.id];
    else if (room.phase === "who-active") result.hint = usedHints[seat.id] ?? null;
  }
  return result;
}

module.exports = { deal, current, chooser, choose, canPass, pass, startTurn, useHint, expireTurn, finishTurn, nextTurn, view };
