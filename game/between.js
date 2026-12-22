"use strict";

const { randomUUID, randomBytes, randomInt } = require("node:crypto");
const { topics } = require("./between-questions");
const who = require("./who");
const duel = require("./duel");
const auction = require("./auction");

const faces = ["fox", "astro", "grandpa", "grandma", "boy", "girl", "hippy", "beard", "curly", "beanie", "robot", "cat", "owl", "frog", "panda"];
const nicknames = ["שועל", "ינשוף", "ניצוץ", "כוכב", "צפרדע", "אסטרו", "גל", "ברק", "פנדה", "שביט"];
const points = [3, 2, 1];
const roundCount = 10;
const idleMs = 90 * 60 * 1000;
const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const modes = ["between", "who", ...duel.modes, "auction"];

class GameError extends Error {
  constructor(code, status = 409) {
    super(code);
    this.status = status;
  }
}

function nickname(value) {
  return typeof value === "string"
    ? Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().replace(/\s+/g, " ")).slice(0, 18).join("")
    : "";
}

function makeCode() {
  return Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

function shuffle(list) {
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    const other = randomInt(i + 1);
    [result[i], result[other]] = [result[other], result[i]];
  }
  return result;
}

function makeRoom(code, now, mode = "between", format = "invite") {
  return {
    code, mode, format, forfeit: null, finalWinners: null, gameId: randomUUID(), changedAt: now, phase: "lobby", host: null,
    players: [], order: [], chooser: null, round: 0, used: [], history: [],
    choices: [], question: null, deadline: null, finishedAt: null, finalized: false, matchEntries: null
  };
}

function resetLobby(room, now) {
  const { code, mode, format, players, host } = room;
  Object.assign(room, makeRoom(code, now, mode, format), { players, host, who: null });
  for (const player of players) { player.entry = null; player.score = 0; }
}

function addPlayer(room, form, profile, now) {
  if (room.phase !== "lobby") throw new GameError("already_started");
  if (room.players.length >= (room.format === "invite" && room.mode !== "grid" ? 8 : 2)) throw new GameError(room.mode === "grid" ? "grid_full" : "room_full");
  if (profile && room.players.some(player => player.user === profile.id)) throw new GameError("already_joined");
  const nameTaken = name => room.players.some(player => player.name.toLowerCase() === name.toLowerCase());
  let name = profile?.name || nickname(form.name);
  if (name && nameTaken(name)) {
    if (!profile && room.format !== "quick") throw new GameError("name_taken");
    const base = Array.from(name).slice(0, 16).join("");
    let suffix = 2;
    while (nameTaken(`${base} ${suffix}`)) suffix++;
    name = `${base} ${suffix}`;
  }
  if (!name) name = shuffle(nicknames).find(guest => !nameTaken(guest));
  const free = faces.filter(face => !room.players.some(player => player.face === face));
  const requested = profile?.face || form.face;
  const player = {
    id: randomBytes(7).toString("hex"), token: randomBytes(24).toString("base64url"),
    name, face: free.includes(requested) ? requested : free[randomInt(free.length)],
    user: profile ? profile.id : null, score: 0, lastSeen: now, entry: null
  };
  room.players.push(player);
  room.changedAt = now;
  if (!room.host) room.host = player.id;
  return { code: room.code, token: player.token };
}

function sessionPlayer(room, token) {
  return typeof token === "string" && token ? room.players.find(player => player.token === token) : undefined;
}

function refreshPlayer(room, player, now) {
  let dirty = false;
  if (now - player.lastSeen >= 6_000) {
    player.lastSeen = now;
    room.changedAt = now;
    dirty = true;
  }
  const host = room.players.find(candidate => candidate.id === room.host);
  if (host && now - host.lastSeen > 24_000 && host !== player) {
    room.host = player.id;
    dirty = true;
  }
  // Keep the new judge until the next turn, even when the old phone reconnects.
  const spoken = room.mode === "who" && room.who && room.phase !== "who-reveal";
  const bidding = room.mode === "auction" && ["auction-ready", "auction-speaking", "auction-judge"].includes(room.phase);
  if (spoken || bidding) {
    const judge = spoken ? who.chooser(room)?.id : auction.referee(room);
    const excluded = spoken ? [who.current(room).id] : [room.auction.speaker, room.auction.challenger];
    if (room.players.some(p => p.id === judge && now - p.lastSeen > 24_000)) {
      const backup = room.players.find(p => !excluded.includes(p.id) && now - p.lastSeen <= 24_000);
      if (backup) {
        const play = spoken ? room.who : room.auction;
        play.substitute = backup.id;
        dirty = true;
      }
    }
  }
  return dirty;
}

function offer(room, bank, now) {
  room.round++;
  room.chooser = room.order.shift();
  room.order.push(room.chooser);
  const categories = Object.keys(topics).filter(topic => bank.some(q => q.topic === topic && !room.used.includes(q.id)));
  const varied = categories.filter(topic => topic !== room.question?.topic);
  room.choices = shuffle(varied.length >= 3 ? varied : categories).slice(0, 3);
  if (room.round === 8 && room.format !== "solo") room.choices[2] = "room";
  room.question = null;
  room.results = null;
  room.players.forEach(player => { player.entry = null; });
  room.phase = "topic";
  room.deadline = now + 16_000;
}

function pickQuestion(room, topic, bank, now) {
  if (topic === "room") {
    const answer = room.history.slice(0, 5).reduce((total, row) => total + row.points, 0);
    room.question = {
      id: "room-total", topic, prompt: "כמה נקודות צבר כל החדר יחד בחמש השאלות הראשונות?",
      answer, unit: "נקודות", widths: [2, 5, 12], note: "זה הסכום של ניקוד כל השחקנים בחמש השאלות הראשונות.", hint: ""
    };
  } else {
    const unused = bank.filter(q => q.topic === topic && !room.used.includes(q.id));
    const hinted = room.round === 5 ? unused.filter(q => q.hint) : [];
    const candidates = hinted.length ? hinted : unused;
    room.question = candidates[randomInt(candidates.length)];
  }
  room.used.push(room.question.id);
  room.phase = "guess";
  room.deadline = now + 35_000;
}

function bounds(number, width) {
  return [Math.max(0, number - width), number + width];
}

function reveal(room, now) {
  const { widths, answer } = room.question;
  room.results = room.players.map(player => {
    const entry = player.entry;
    const range = entry ? bounds(entry.number, widths[entry.tier]) : null;
    const hit = range && answer >= range[0] && answer <= range[1];
    return { id: player.id, number: entry?.number ?? null, range, tier: entry?.tier ?? null, points: hit ? points[entry.tier] : 0,
      exactBonus: entry?.number === answer ? 1 : 0, bonus: 0 };
  });
  const top = Math.max(0, ...room.results.map(row => row.points + row.exactBonus));
  const chooser = room.results.find(row => row.id === room.chooser);
  if (room.format !== "solo" && top && chooser && chooser.points + chooser.exactBonus === top) chooser.bonus = 1;
  for (const row of room.results) {
    row.total = row.points + row.exactBonus + row.bonus;
    room.players.find(player => player.id === row.id).score += row.total;
  }
  room.history.push({ points: room.results.reduce((total, row) => total + row.total, 0) });
  room.phase = "reveal";
  room.deadline = now + 24_000;
}

function finishGuess(room, now) {
  if (room.round === 5 && room.question.hint && room.players.some(player => player.entry?.tier > 0)) {
    room.phase = "tighten";
    room.deadline = now + 10_000;
  } else {
    reveal(room, now);
  }
}

function nextRound(room, bank, now) {
  if (room.round < roundCount && room.players.length) {
    offer(room, bank, now);
  } else {
    room.phase = "over";
    room.deadline = null;
    room.finishedAt = now;
  }
}

function startOpenPlay(room, now) {
  if (duel.usesRoom(room)) duel.start(room, shuffle, now);
  else {
    room.order = shuffle(room.players.map(player => player.id));
    room.phase = "between-start";
    room.deadline = now + 3_000;
    room.changedAt = now;
  }
}

function offline(room, player, now) {
  if (duel.usesRoom(room)) return duel.offline(room, player, now);
  if (room.format !== "quick" || ["lobby", "over"].includes(room.phase) || !duel.absentOpponent(room, player, now)) return false;
  finishAgainstRival(room, player, "offline", now);
  return true;
}

function finishAgainstRival(room, player, reason, now) {
  room.phase = "over";
  room.deadline = null;
  room.finishedAt = now;
  room.changedAt = now;
  if (room.round !== roundCount || !room.results) {
    room.forfeit = { winner: player.id, reason };
  }
}

function advance(room, bank, now) {
  if (room.mode === "auction") return auction.advance(room, now);
  if (duel.usesRoom(room)) return duel.advance(room, shuffle, now);
  if (!room.deadline || now < room.deadline) return false;
  if (room.phase === "between-start") offer(room, bank, now);
  else if (room.phase === "topic") pickQuestion(room, room.choices[0], bank, now);
  else if (room.phase === "guess") finishGuess(room, now);
  else if (room.phase === "tighten") reveal(room, now);
  else if (room.phase === "reveal") nextRound(room, bank, now);
  else if (room.phase === "who-active") who.expireTurn(room);
  room.changedAt = now;
  return true;
}

function winners(room) {
  if (room.forfeit) return [room.forfeit.winner];
  if (room.finalWinners) return room.finalWinners;
  const high = Math.max(0, ...room.players.map(player => player.score));
  const leaders = high ? room.players.filter(player => player.score === high).map(player => player.id) : [];
  return room.format === "quick" && leaders.length > 1 ? [] : leaders;
}

function action(room, player, body, bank, now) {
  if (room.mode === "auction" || duel.usesRoom(room)) {
    const game = room.mode === "auction" ? auction : duel;
    const error = game.action(room, player, body, shuffle, now);
    if (error) throw new GameError(error, error === "host_only" ? 403 : error === "duel_invalid" ? 400 : 409);
    return;
  }
  const host = room.host === player.id;
  if (["start", "again", "mode", "who-next", "who-lobby"].includes(body.type) && !host) {
    throw new GameError("host_only", 403);
  }
  if (body.type === "leave") {
    const rival = room.players.find(other => other !== player);
    if (room.format === "quick" && rival && !["lobby", "over"].includes(room.phase)) {
      const finalRoundRevealed = room.phase === "reveal" && room.round === roundCount;
      if (finalRoundRevealed) room.finalWinners = winners(room);
      finishAgainstRival(room, rival, "left", now);
    }
    room.players = room.players.filter(candidate => candidate !== player);
    room.order = room.order.filter(id => id !== player.id);
    if (host) room.host = room.players[0]?.id ?? null;
    if (room.phase === "topic" && room.chooser === player.id && room.players.length) {
      room.chooser = room.order.shift();
      room.order.push(room.chooser);
    }
    if (room.phase === "guess" && room.players.length && room.players.every(candidate => candidate.entry)) finishGuess(room, now);
    if (room.phase === "tighten" && room.players.length && room.players.every(candidate => !candidate.entry || candidate.entry.tier === 0 || candidate.entry.adjusted)) reveal(room, now);
    if (room.mode === "who" && room.phase !== "lobby") {
      if (room.players.length < 2) resetLobby(room, now);
      else if (["who-choose", "who-ready", "who-active", "who-verify"].includes(room.phase) && who.current(room).id === player.id) who.nextTurn(room, now, shuffle);
    }
  } else if (body.type === "mode" && room.phase === "lobby") {
    if (!["between", "who"].includes(body.mode)) throw new GameError("mode_invalid", 400);
    room.mode = body.mode;
  } else if (body.type === "start" && room.phase === "lobby") {
    if (room.players.length < 2) throw new GameError("need_2");
    if (room.mode === "who") {
      who.deal(room, shuffle);
    } else {
      room.order = shuffle(room.players.map(candidate => candidate.id));
      offer(room, bank, now);
    }
  } else if (["who-choose", "who-pass", "who-start", "who-solved", "who-missed", "who-hint", "who-continue"].includes(body.type)) {
    if (room.mode !== "who" || !room.who || body.round !== room.round || body.turn !== room.who.index + 1 || (body.attempt ?? 0) !== (room.who.attempt ?? 0)) {
      throw new GameError("wrong_phase");
    }
    const guessing = who.current(room).id === player.id;
    const judging = who.chooser(room)?.id === player.id;
    if (body.type === "who-choose" && room.phase === "who-choose" && judging &&
        room.who.options.includes(body.identity)) who.choose(room, body.identity, now);
    else if (body.type === "who-pass" && judging && who.canPass(room, now)) who.pass(room);
    else if (body.type === "who-start" && room.phase === "who-ready" && guessing) who.startTurn(room, now);
    else if (body.type === "who-solved" && judging && ["who-active", "who-verify"].includes(room.phase)) who.finishTurn(room, now, true);
    else if (body.type === "who-missed" && judging && room.phase === "who-verify") who.finishTurn(room, now, false);
    else if (body.type === "who-hint" && room.phase === "who-active" && guessing && now < room.deadline) who.useHint(room, player, shuffle);
    else if (body.type === "who-continue" && judging && room.phase === "who-turn-result") who.nextTurn(room, now, shuffle);
    else throw new GameError("wrong_phase");
  } else if (body.type === "who-next" && room.phase === "who-reveal" && body.round === room.round) {
    room.gameId = randomUUID();
    room.finishedAt = null;
    room.finalized = false;
    room.matchEntries = null;
    who.deal(room, shuffle);
  } else if (body.type === "who-lobby" && room.phase === "who-reveal" && body.round === room.round) {
    resetLobby(room, now);
  } else if (body.type === "topic" && room.phase === "topic") {
    if (room.chooser !== player.id) throw new GameError("chooser_only", 403);
    if (!room.choices.includes(body.topic)) throw new GameError("topic_invalid", 400);
    pickQuestion(room, body.topic, bank, now);
  } else if (body.type === "guess" && room.phase === "guess") {
    if (player.entry) throw new GameError("locked");
    if (!Number.isSafeInteger(body.number) || body.number < 0 || body.number > 1_000_000_000 || ![0, 1, 2].includes(body.tier)) {
      throw new GameError("guess_invalid", 400);
    }
    player.entry = { number: body.number, tier: body.tier };
    if (room.players.every(candidate => candidate.entry)) finishGuess(room, now);
  } else if (body.type === "tighten" && room.phase === "tighten") {
    if (!player.entry || player.entry.tier === 0 || player.entry.adjusted) throw new GameError("locked");
    if (body.shrink === true) player.entry.tier--;
    player.entry.adjusted = true;
    if (room.players.every(candidate => !candidate.entry || candidate.entry.tier === 0 || candidate.entry.adjusted)) reveal(room, now);
  } else if (body.type === "next" && room.phase === "reveal" && host) {
    nextRound(room, bank, now);
  } else if (body.type === "again" && room.phase === "over" && room.format !== "quick") {
    resetLobby(room, now);
    if (room.format === "solo") startOpenPlay(room, now);
  } else {
    throw new GameError("wrong_phase");
  }
  room.changedAt = now;
}

function view(room, player, now) {
  const showResults = room.phase === "reveal" || room.phase === "over" && Boolean(room.results);
  const state = {
    code: room.code, mode: room.mode, format: room.format, phase: room.phase, round: room.round,
    roundCount: room.mode === "who" ? null : roundCount, now, deadline: room.deadline,
    host: room.host, chooser: room.chooser, me: player?.id ?? null,
    players: room.players.map(candidate => ({
      id: candidate.id, name: candidate.name, face: candidate.face, score: candidate.score, locked: !!candidate.entry
    }))
  };
  if (room.mode === "auction") return auction.view(room, state, player);
  if (duel.usesRoom(room)) return duel.view(room, state, player, now);
  if (room.mode === "who") return { ...state, ...who.view(room, player, now) };
  if (room.phase === "topic") state.choices = room.choices.map(key => ({ key, name: topics[key] || "החדר שלנו" }));
  if (room.question) {
    const { prompt, unit, widths, topic, answer, note, hint } = room.question;
    state.question = { prompt, unit, widths, topic: topics[topic] || "החדר שלנו" };
    if (room.phase === "tighten") state.hint = hint;
    if (showResults) {
      state.answer = answer;
      state.note = note;
      state.results = room.results;
      const present = room.results.filter(row => room.players.some(player => player.id === row.id));
      const highest = Math.max(0, ...present.map(row => row.total));
      state.roundWinners = highest ? present.filter(row => row.total === highest).map(row => row.id) : [];
    }
  }
  if (player?.entry) state.entry = player.entry;
  if (room.phase === "over") {
    state.winners = winners(room);
    state.reason = room.forfeit?.reason ?? null;
  }
  return state;
}

module.exports = {
  GameError, faces, modes, idleMs, nickname, makeCode, makeRoom, addPlayer, sessionPlayer, shuffle,
  refreshPlayer, startOpenPlay, offline, advance, action, view, winners, bounds, roundCount
};
