"use strict";

const { auction, drawTopics } = require("./party-content");
const roundCount = 8;
const limits = { "כוכבי לכת במערכת השמש": 8, "מדינות שזכו במונדיאל הגברים": 8, "עמדות במגרש כדורסל": 5 };
const themes = Object.fromEntries(Object.entries(auction).map(([topic, prompts]) => [topic,
  prompts.map(prompt => ({ topic, prompt, limit: limits[prompt] ?? 12 }))]));

function nextRound(room, now) {
  const auction = room.auction;
  if (room.round >= roundCount || room.players.length < 2) {
    const high = Math.max(0, ...room.players.map(player => player.score));
    auction.winners = high ? room.players.filter(player => player.score === high).map(player => player.id) : [];
    room.phase = "auction-over";
    room.deadline = null;
    return;
  }
  const start = auction.order.findIndex(id => id === auction.opener);
  const order = auction.order.slice(start + 1).concat(auction.order.slice(0, start + 1));
  auction.opener = order.find(id => room.players.some(player => player.id === id));
  room.round++;
  Object.assign(auction, { actor: auction.opener, bid: null, speaker: null, challenger: null, automatic: false, substitute: null, result: null });
  room.phase = "auction-bidding";
  room.deadline = now + 18_000;
}

function start(room, shuffle, now) {
  room.round = 0;
  room.players.forEach(player => { player.score = 0; });
  room.auctionTopics ||= [];
  room.auctionCards ||= {};
  const topics = drawTopics(room.auctionTopics, Object.keys(themes), roundCount, shuffle);
  const cards = topics.map(topic => {
    if (!room.auctionCards[topic]?.length) room.auctionCards[topic] = shuffle(themes[topic]);
    return room.auctionCards[topic].shift();
  });
  room.auction = { order: shuffle(room.players.map(player => player.id)), themes: cards, opener: null };
  nextRound(room, now);
}

function challenge(room, playerId, now) {
  Object.assign(room.auction, { speaker: room.auction.bid.player, challenger: playerId });
  room.phase = "auction-ready";
  room.deadline = now + 20_000;
}

function judge(room, success) {
  const { speaker, challenger } = room.auction;
  const winner = room.players.find(player => player.id === (success ? speaker : challenger));
  if (winner) winner.score++;
  room.auction.result = { success, judgedBy: room.players.find(p => p.id === referee(room))?.name, winner: winner?.id ?? null };
  room.phase = "auction-result";
  room.deadline = null;
}

function skip(room) {
  room.auction.result = { success: null, winner: null };
  room.phase = "auction-result";
  room.deadline = null;
}

function advance(room, now) {
  if (room.deadline === null || now < room.deadline) return false;
  if (room.phase === "auction-bidding") {
    if (room.auction.bid) {
      room.auction.automatic = true;
      challenge(room, room.auction.actor, now);
    } else skip(room);
  } else if (room.phase === "auction-ready") {
    room.phase = "auction-speaking";
    room.deadline = now + 20_000;
  } else if (room.phase === "auction-speaking") {
    room.phase = "auction-judge";
    room.deadline = null;
  } else return false;
  room.changedAt = now;
  return true;
}

function referee(room) {
  const { speaker, challenger } = room.auction;
  if (!speaker) return null;
  const substitute = room.players.find(p => p.id === room.auction.substitute);
  if (substitute) return substitute.id;
  return room.players.find(p => p.id !== speaker && p.id !== challenger)?.id ?? challenger;
}

function canJudge(room, player) {
  return room.phase === "auction-judge" && player?.id === referee(room);
}

function action(room, player, body, shuffle, now) {
  const { type, round, amount } = body;
  const play = room.auction;
  const hosting = room.host === player.id;
  if (type === "leave") {
    room.players = room.players.filter(other => other !== player);
    if (hosting) room.host = room.players[0]?.id ?? null;
    if (play && room.phase !== "auction-over") {
      if (room.players.length < 2) {
        room.round = roundCount;
        nextRound(room, now);
      } else if ([play.actor, play.bid?.player, play.challenger].includes(player.id) &&
        !["auction-result", "auction-over"].includes(room.phase)) skip(room);
    }
  } else if ((type === "start" && room.phase === "lobby") || (type === "again" && room.phase === "auction-over")) {
    if (!hosting) return "host_only";
    if (room.players.length < 2) return "need_2";
    start(room, shuffle, now);
  } else if (!play || room.round !== round) {
    return "wrong_phase";
  } else if (type === "auction-bid" && room.phase === "auction-bidding" && play.actor === player.id) {
    const minimum = play.bid ? play.bid.amount + 1 : 2;
    if (!Number.isInteger(amount) || amount < minimum || amount > play.themes[room.round - 1].limit) return "duel_invalid";
    play.bid = { player: player.id, amount };
    const i = play.order.indexOf(player.id);
    const rotated = play.order.slice(i + 1).concat(play.order.slice(0, i));
    play.actor = rotated.find(id => room.players.some(other => other.id === id));
    room.deadline = now + 12_000;
  } else if (type === "auction-challenge" && room.phase === "auction-bidding" && play.actor === player.id && play.bid) {
    challenge(room, player.id, now);
  } else if (type === "auction-skip" && canSkipStalled(room, player, now)) {
    skip(room);
  } else if (type === "auction-skip" && room.phase === "auction-bidding" && hosting && !play.bid) {
    skip(room);
  } else if (type === "auction-speak" && room.phase === "auction-ready" && play.speaker === player.id) {
    room.phase = "auction-speaking";
    room.deadline = now + 20_000;
  } else if (type === "auction-finished" && room.phase === "auction-speaking" && play.speaker === player.id) {
    room.phase = "auction-judge";
    room.deadline = null;
  } else if (type === "auction-judge" && room.phase === "auction-judge" && canJudge(room, player)) {
    if (typeof body.success !== "boolean") return "duel_invalid";
    judge(room, body.success);
  } else if (type === "auction-next" && room.phase === "auction-result" && hosting) {
    nextRound(room, now);
  } else return "wrong_phase";
  room.changedAt = now;
}

function canSkipStalled(room, player, now) {
  return room.phase === "auction-judge" && player?.id === room.host &&
    room.players.some(p => p.id === referee(room) && now - p.lastSeen > 24_000);
}

function view(room, state, player) {
  const auction = room.auction;
  if (!auction) return state;
  const { actor, bid, speaker, challenger, result, winners } = auction;
  return { ...state, roundCount, actor, bid, speaker, challenger, result, winners, canJudge: canJudge(room, player),
    canSkipStalled: canSkipStalled(room, player, state.now), automatic: auction.automatic, referee: referee(room), theme: auction.themes[room.round - 1] };
}

module.exports = { action, advance, view, referee };
