"use strict";

const { randomInt } = require("node:crypto");
const { categories, confidence } = require("./duel-questions");
const identities = require("./who-cards");
const { timeline, drawTopics } = require("./party-content");

const modes = ["grid", "confidence", "timeline"];
const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const confidenceRounds = 7;
const timelineRounds = 5;
const whoRounds = 5;
const clueMs = 8_000;
const gridTurnLimit = 18;
const matchIdleMs = 16_000;
const offlineMs = 45_000;
const botId = "bot";
const confidenceByPrompt = new Map();
for (const row of confidence) {
  if (!confidenceByPrompt.has(row[0])) confidenceByPrompt.set(row[0], []);
  confidenceByPrompt.get(row[0]).push(row);
}
const confidenceGroups = [...confidenceByPrompt.values()];

function usesRoom(room) {
  return modes.includes(room.mode) || room.mode === "who" && room.format !== "invite";
}

function rounds(room) {
  if (room.mode === "timeline") return room.duel?.deck.length ?? timelineRounds;
  return room.mode === "who" ? whoRounds : confidenceRounds;
}

function whoDeck(shuffle) {
  const roster = Object.keys(identities);
  return shuffle(roster).slice(0, whoRounds).map(identity => {
    // The bank groups similar careers together. Nearby names give each clue plausible alternatives.
    const index = roster.indexOf(identity);
    const clues = identities[identity];
    const eligible = name => name !== identity && identities[name][0] !== clues[0];
    const nearby = roster.slice(Math.max(0, index - 6), index + 7).filter(eligible);
    const options = nearby.length >= 3 ? nearby : roster.filter(eligible);
    return ["מי אני לפי הרמזים?", [identity, ...shuffle(options).slice(0, 3)], [0], clues];
  });
}

function timelineDeck(room, shuffle) {
  room.timelineTopics ||= [];
  room.timelineEvents ||= {};
  const topics = drawTopics(room.timelineTopics, Object.keys(timeline), timelineRounds, shuffle);
  return topics.map(topic => {
    const deck = room.timelineEvents[topic] ||= shuffle(timeline[topic]);
    const events = [];
    const years = new Set();
    while (events.length < 4) {
      let index = deck.findIndex(([year]) => !years.has(year));
      if (index === -1) {
        const pending = new Set([...deck, ...events]);
        deck.push(...shuffle(timeline[topic].filter(event => !pending.has(event))));
        index = deck.findIndex(([year]) => !years.has(year));
      }
      const [event] = deck.splice(index, 1);
      events.push(event);
      years.add(event[0]);
    }
    if (events.every(([year], i) => i === 0 || year > events[i - 1][0])) events.push(events.shift());
    return { topic, events };
  });
}

function scoreOrder(picks, events) {
  let score = 0;
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      if (events[picks[i]][0] < events[picks[j]][0]) score++;
    }
  }
  return score;
}

function start(room, shuffle, now) {
  const names = Object.keys(categories);
  room.duel = {
    board: room.mode === "grid" ? shuffle(names).map(topic => ({
      topic, owner: null, deck: shuffle(categories[topic])
    })) : null,
    deck: room.mode === "who" ? whoDeck(shuffle)
      : room.mode === "timeline" ? timelineDeck(room, shuffle)
      : room.mode === "confidence" ? shuffle(confidenceGroups).slice(0, confidenceRounds).map(group => shuffle(group)[0]) : null,
    order: shuffle(room.players.map(player => player.id)),
    question: null, results: null, cell: null, line: null, winner: null, reason: null
  };
  if (room.mode === "grid") {
    if (room.format === "solo") room.duel.order.push(botId);
    room.duel.teams = [0, 1].map(side => room.duel.order.filter((_, index) => index % 2 === side));
  }
  room.round = 0;
  room.players.forEach(player => { player.score = 0; player.entry = null; });
  room.phase = "duel-countdown";
  room.deadline = now + 3_000;
  room.changedAt = now;
}

function finish(room, now, winners = [], reason = null) {
  room.duel.winners = winners;
  room.duel.winner = winners[0] ?? null;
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
  const side = (room.round - 1) % 2;
  const activeTeam = duel.teams[side].filter(id => id === botId || room.players.some(player => player.id === id));
  const actor = activeTeam[Math.floor((room.round - 1) / 2) % activeTeam.length];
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
    const actor = room.players.find(player => player.id === duel.actor);
    if (actor) actor.score++;
    const team = duel.teams.find(team => team.includes(duel.actor))[0];
    duel.board[duel.cell].owner = team;
    duel.line = lines.find(line => line.every(index => duel.board[index].owner === team)) || null;
  }
  duel.results = { pick, correct };
  room.phase = "grid-reveal";
  room.deadline = now + 8_000;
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
  room.players.forEach(player => { player.entry = null; player.cluePoints = 0; });
  const card = room.duel.deck[room.round - 1];
  if (room.mode === "timeline") room.duel.question = card;
  else {
    const [prompt, labels, correct, clues] = card;
    const options = shuffle(labels);
    room.duel.question = { prompt, options, clues, answers: correct.map(i => options.indexOf(labels[i])) };
  }
  room.duel.results = null;
  room.phase = "confidence-pick";
  room.deadline = now + (room.mode === "timeline" ? 35_000 : room.mode === "who" ? 3 * clueMs : 22_000);
}

function revealConfidence(room, now) {
  const { answers, events } = room.duel.question;
  room.duel.results = room.players.map(player => {
    const picks = player.entry || [];
    const points = events ? scoreOrder(picks, events) : room.mode === "who" ? player.cluePoints ?? 0
      : picks.reduce((score, index) => score + (answers.includes(index) ? 1 : -1), 0);
    player.score += points;
    const result = { id: player.id, picks, points, timedOut: player.entry == null };
    return events ? { ...result, name: player.name, face: player.face, total: player.score } : result;
  });
  room.phase = "confidence-reveal";
  room.deadline = events ? null : now + 12_000;
}

function roundWinners(results) {
  const best = Math.max(0, ...results.map(row => row.points));
  return best ? results.filter(row => row.points === best).map(row => row.id) : [];
}

function canContinueTimeline(room, player) {
  return Boolean(player && (room.format !== "invite" || room.host === player.id));
}

function finishRevealed(room, now) {
  const duel = room.duel;
  if (room.phase === "grid-reveal") {
    if (duel.line) finish(room, now, duel.teams.find(team => team.includes(duel.actor)));
    else if (room.round >= gridTurnLimit || duel.board.every(square => square.owner)) finish(room, now);
    else return false;
  } else if (room.phase === "confidence-reveal" && room.round === rounds(room)) {
    const top = Math.max(...room.players.map(player => player.score));
    const leaders = room.players.filter(player => player.score === top).map(player => player.id);
    finish(room, now, leaders.length === room.players.length ? [] : leaders);
  } else return false;
  return true;
}

function absentOpponent(room, player, now) {
  return player && room.players.some(other => other !== player && now - other.lastSeen > offlineMs);
}

function offline(room, player, now) {
  if (!player || !["quick", "invite"].includes(room.format) || ["lobby", "duel-over"].includes(room.phase)) return false;
  if (room.players.length !== 2 || room.duel.order.length !== 2 || !absentOpponent(room, player, now)) return false;
  if (!finishRevealed(room, now)) finish(room, now, [player.id], "offline");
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
      if (room.mode === "timeline") return false;
      if (!finishRevealed(room, now)) confidenceRound(room, shuffle, now);
      break;
    default:
      return false;
  }
  room.changedAt = now;
  return true;
}

function visibleClues(room, now) {
  return Math.max(1, Math.min(3, 4 - Math.ceil((room.deadline - now) / clueMs)));
}

function whoCluePoints(room, now) {
  return 4 - visibleClues(room, now);
}

function action(room, player, body, shuffle, now) {
  const { type, round, cell, pick, picks } = body;
  const duel = room.duel;
  if (type === "leave") {
    const ended = room.phase === "duel-over" || (duel && finishRevealed(room, now));
    room.players = room.players.filter(other => other !== player);
    if (room.host === player.id) room.host = room.players[0]?.id ?? null;
    if (duel && !ended && room.players.length) {
      const emptyTeam = duel.teams?.some(team => !room.players.some(other => team.includes(other.id)));
      if (room.players.length === 1 || emptyTeam) {
        finish(room, now, room.players.map(other => other.id), "left");
      } else if (room.mode === "grid" && duel.actor === player.id && ["grid-pick", "grid-answer"].includes(room.phase)) {
        resolveGrid(room, null, now);
      } else if (room.phase === "confidence-pick" && room.players.every(other => other.entry)) {
        revealConfidence(room, now);
      }
    }
  } else if (type === "start" && room.phase === "lobby" && room.format === "invite") {
    if (player.id !== room.host) return "host_only";
    if (room.players.length < 2) return "need_2";
    if (room.mode === "grid" && room.players.length !== 2) return "grid_full";
    start(room, shuffle, now);
  } else if (type === "again" && room.phase === "duel-over" &&
    (room.format === "solo" || room.format === "invite" && room.mode === "timeline")) {
    if (room.host !== player.id) return "host_only";
    if (room.format === "invite" && room.players.length < 2) return "need_2";
    start(room, shuffle, now);
  } else if (type === "duel-next" && room.phase === "confidence-reveal" && round === room.round) {
    if (room.mode === "timeline") {
      if (!canContinueTimeline(room, player)) return "host_only";
    } else if (room.format !== "solo") return "wrong_phase";
    if (!finishRevealed(room, now)) confidenceRound(room, shuffle, now);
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
    const size = duel.question.events?.length ?? duel.question.options.length;
    if (!Array.isArray(picks) || picks.length > (room.mode === "who" ? 1 : size) ||
      (room.mode === "timeline" && picks.length !== size) || new Set(picks).size !== picks.length ||
      picks.some(index => !Number.isInteger(index) || index < 0 || index >= size)) return "duel_invalid";
    player.entry = picks;
    if (room.mode === "who" && duel.question.answers.includes(picks[0])) player.cluePoints = whoCluePoints(room, now);
    if (room.players.every(other => other.entry)) revealConfidence(room, now);
  } else {
    return "wrong_phase";
  }
  room.changedAt = now;
}

function view(room, state, player, now) {
  const duel = room.duel;
  state.format = room.format;
  state.roundCount = room.mode === "grid" ? null : rounds(room);
  if (!duel) return state;
  const revealed = ["grid-reveal", "confidence-reveal", "duel-over"].includes(room.phase);
  if (duel.order.includes(botId)) {
    state.players.push({ id: botId, name: "המחשב", face: "robot", score: 0, locked: false });
  }
  state.board = duel.board?.map(({ topic, owner }) => ({ topic, owner }));
  state.order = duel.order;
  state.teams = duel.teams;
  state.actor = duel.actor;
  state.cell = duel.cell;
  state.line = duel.line;
  state.reason = duel.reason;
  state.winner = duel.winner;
  state.winners = duel.winners;
  if (duel.question?.events) {
    const { topic, events } = duel.question;
    if (room.phase === "confidence-reveal") {
      state.deadline = null;
      state.roundWinners = roundWinners(duel.results);
      state.canContinue = canContinueTimeline(room, player);
    }
    state.question = { topic, events: events.map(([year, title], index) =>
      ({ index, title, ...(revealed && duel.results ? { year } : {}) })) };
  } else if (duel.question) {
    const { prompt, options, answers, clues } = duel.question;
    state.question = { prompt, options, ...(revealed && duel.results ? { answers } : {}) };
    if (clues) {
      state.question.clues = revealed ? clues : clues.slice(0, visibleClues(room, now));
      if (!revealed) state.question.points = whoCluePoints(room, now);
    }
  }
  if (revealed) state.results = duel.results;
  if (player?.entry) state.entry = player.entry;
  return state;
}

module.exports = { modes, matchIdleMs, usesRoom, absentOpponent, start, offline, advance, action, view };
