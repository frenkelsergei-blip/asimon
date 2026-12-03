"use strict";

const { randomInt } = require("node:crypto");
const { categories, confidence } = require("./duel-questions");

const modes = ["grid", "confidence"];
const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const confidenceRounds = 7;
const gridTurnLimit = 18;
const matchIdleMs = 16_000;
const offlineMs = 45_000;
const botId = "bot";

function start(room, shuffle, now) {
  const names = Object.keys(categories);
  room.duel = {
    board: room.mode === "grid" ? shuffle(names).map(topic => ({
      topic, owner: null, deck: shuffle(categories[topic])
    })) : null,
    deck: room.mode === "confidence" ? shuffle(confidence).slice(0, confidenceRounds) : null,
    order: shuffle(room.players.map(player => player.id)),
    question: null, results: null, cell: null, line: null, winner: null, reason: null
  };
  if (room.format === "solo" && room.mode === "grid") room.duel.order.push(botId);
  room.round = 0;
  room.players.forEach(player => { player.score = 0; player.entry = null; });
  room.phase = "duel-countdown";
  room.deadline = now + 3_000;
  room.changedAt = now;
}

function finish(room, now, winner = null, reason = null) {
  room.duel.winner = winner;
  room.duel.reason = reason;
  room.phase = "duel-over";
  room.deadline = null;
  room.finishedAt = now;
}

function gridTurn(room, now) {
  const duel = room.duel;
  room.round++;
  duel.cell = null;
  duel.question = null;
  duel.results = null;
  const actor = duel.order[(room.round - 1) % duel.order.length];
  duel.actor = actor;
  room.phase = actor === botId ? "grid-bot" : "grid-pick";
  room.deadline = now + (actor === botId ? 1_400 : 15_000);
}

function gridQuestion(room, cell, shuffle, now) {
  const duel = room.duel;
  const square = duel.board[cell];
  if (!square.deck.length) square.deck = shuffle(categories[square.topic]);
  const [prompt, correct, ...incorrect] = square.deck.shift();
  const options = shuffle([correct, ...incorrect]);
  duel.cell = cell;
  duel.question = { prompt, options, answers: [options.indexOf(correct)] };
  room.phase = "grid-answer";
  room.deadline = now + 20_000;
}

function resolveGrid(room, pick, now) {
  const duel = room.duel;
  const correct = duel.question?.answers.includes(pick) ?? false;
  if (correct) {
    duel.board[duel.cell].owner = duel.actor;
    duel.line = lines.find(line => line.every(index => duel.board[index].owner === duel.actor)) || null;
  }
  duel.results = { pick, correct };
  room.phase = "grid-reveal";
  room.deadline = now + 3_500;
}

function playBot(room, shuffle, now) {
  const duel = room.duel;
  const empty = duel.board.flatMap((square, index) => square.owner ? [] : [index]);
  const completes = (index, owner) => lines.some(line => line.includes(index) &&
    line.every(i => i === index || duel.board[i].owner === owner));
  const cell = empty.find(index => completes(index, botId)) ??
    empty.find(index => completes(index, room.players[0].id)) ??
    (empty.includes(4) ? 4 : shuffle(empty)[0]);
  gridQuestion(room, cell, shuffle, now);
  const correct = duel.question.answers[0];
  resolveGrid(room, randomInt(5) < 4 ? correct : (correct + 1) % duel.question.options.length, now);
}

function confidenceRound(room, shuffle, now) {
  room.round++;
  room.players.forEach(player => { player.entry = null; });
  const [prompt, labels, correct] = room.duel.deck[room.round - 1];
  const options = shuffle(labels);
  room.duel.question = { prompt, options, answers: correct.map(i => options.indexOf(labels[i])) };
  room.duel.results = null;
  room.phase = "confidence-pick";
  room.deadline = now + 22_000;
}

function revealConfidence(room, now) {
  const answers = room.duel.question.answers;
  room.duel.results = room.players.map(player => {
    const picks = player.entry || [];
    const points = picks.reduce((score, index) => score + (answers.includes(index) ? 1 : -1), 0);
    player.score += points;
    return { id: player.id, picks, points };
  });
  room.phase = "confidence-reveal";
  room.deadline = now + 6_000;
}

function finishRevealed(room, now) {
  const duel = room.duel;
  if (room.phase === "grid-reveal") {
    if (duel.line) finish(room, now, duel.actor);
    else if (room.round >= gridTurnLimit || duel.board.every(square => square.owner)) finish(room, now);
    else return false;
  } else if (room.phase === "confidence-reveal" && room.round === confidenceRounds) {
    const [first, second] = room.players;
    const winner = !second || first.score === second.score ? null : first.score > second.score ? first.id : second.id;
    finish(room, now, winner);
  } else return false;
  return true;
}

function offline(room, player, now) {
  if (!player || !["quick", "invite"].includes(room.format) || ["lobby", "duel-over"].includes(room.phase)) return false;
  const rival = room.players.find(other => other !== player);
  if (!rival || now - rival.lastSeen <= offlineMs) return false;
  if (!finishRevealed(room, now)) finish(room, now, player.id, "offline");
  room.changedAt = now;
  return true;
}

function advance(room, shuffle, now) {
  if (room.deadline === null || now < room.deadline) return false;
  switch (room.phase) {
    case "duel-countdown":
      if (room.mode === "grid") gridTurn(room, now);
      else confidenceRound(room, shuffle, now);
      break;
    case "grid-pick":
    case "grid-answer":
      resolveGrid(room, null, now);
      break;
    case "grid-bot":
      playBot(room, shuffle, now);
      break;
    case "grid-reveal":
      if (!finishRevealed(room, now)) gridTurn(room, now);
      break;
    case "confidence-pick":
      revealConfidence(room, now);
      break;
    case "confidence-reveal":
      if (!finishRevealed(room, now)) confidenceRound(room, shuffle, now);
      break;
    default:
      return false;
  }
  room.changedAt = now;
  return true;
}

function action(room, player, body, shuffle, now) {
  const { type, round, cell, pick, picks } = body;
  const duel = room.duel;
  if (type === "leave") {
    const ended = room.phase === "duel-over" || (duel && finishRevealed(room, now));
    const winner = room.players.find(other => other !== player);
    room.players = room.players.filter(other => other !== player);
    if (room.host === player.id) room.host = winner?.id ?? null;
    if (duel && !ended && winner) finish(room, now, winner.id, "left");
  } else if (type === "start" && room.phase === "lobby" && room.format === "invite") {
    if (player.id !== room.host) return "host_only";
    if (room.players.length !== 2) return "need_2";
    start(room, shuffle, now);
  } else if (type === "again" && room.phase === "duel-over" && room.format === "solo") {
    start(room, shuffle, now);
  } else if (type === "duel-next" && room.format === "solo" && room.phase === "confidence-reveal" && round === room.round) {
    room.deadline = now;
    advance(room, shuffle, now);
  } else if (!duel || round !== room.round) {
    return "wrong_phase";
  } else if (type === "grid-cell" && room.phase === "grid-pick" && duel.actor === player.id) {
    if (!Number.isInteger(cell) || !duel.board[cell] || duel.board[cell].owner) return "duel_invalid";
    gridQuestion(room, cell, shuffle, now);
  } else if (type === "grid-answer" && room.phase === "grid-answer" && duel.actor === player.id) {
    if (!Number.isInteger(pick) || !duel.question.options[pick]) return "duel_invalid";
    resolveGrid(room, pick, now);
  } else if (type === "confidence-answer" && room.phase === "confidence-pick") {
    if (player.entry) return "locked";
    if (!Array.isArray(picks) || picks.length > duel.question.options.length || new Set(picks).size !== picks.length ||
      picks.some(index => !Number.isInteger(index) || !duel.question.options[index])) return "duel_invalid";
    player.entry = picks;
    if (room.players.every(other => other.entry)) revealConfidence(room, now);
  } else {
    return "wrong_phase";
  }
  room.changedAt = now;
}

function view(room, state, player) {
  const duel = room.duel;
  state.format = room.format;
  state.roundCount = room.mode === "confidence" ? confidenceRounds : null;
  if (!duel) return state;
  const revealed = ["grid-reveal", "confidence-reveal", "duel-over"].includes(room.phase);
  if (duel.order.includes(botId)) {
    state.players.push({ id: botId, name: "המחשב", face: "robot", score: 0, locked: false });
  }
  state.board = duel.board?.map(({ topic, owner }) => ({ topic, owner }));
  state.order = duel.order;
  state.actor = duel.actor;
  state.cell = duel.cell;
  state.line = duel.line;
  state.reason = duel.reason;
  state.winner = duel.winner;
  if (duel.question) {
    const { prompt, options, answers } = duel.question;
    state.question = { prompt, options, ...(revealed && duel.results ? { answers } : {}) };
  }
  if (revealed) state.results = duel.results;
  if (player?.entry) state.entry = player.entry;
  return state;
}

module.exports = { modes, matchIdleMs, start, offline, advance, action, view };
