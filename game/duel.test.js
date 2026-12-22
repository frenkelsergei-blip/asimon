"use strict";

const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApi, memoryRooms } = require("./between-api");
const { fileStore } = require("./between-store");
const { categories, confidence } = require("./duel-questions");
const { questions } = require("./between-questions");
const identities = require("./who-cards");
const party = require("./party-content");

function validateQuestionBanks() {
  const prompts = new Set();
  function checkRow(prompt, options, key = prompt) {
    assert.ok(prompt.trim(), "question has a prompt");
    assert.ok(!prompts.has(key), `duplicate prompt: ${prompt}`);
    prompts.add(key);
    assert.ok(options.every(option => option.trim()), prompt);
    assert.equal(new Set(options).size, options.length, prompt);
  }

  assert.equal(Object.keys(categories).length, 9);
  for (const rows of Object.values(categories)) {
    assert.ok(rows.length >= 18, "enough fresh questions for a full game in one square");
    for (const [prompt, ...options] of rows) {
      assert.equal(options.length, 4, prompt);
      checkRow(prompt, options);
    }
  }
  assert.ok(Object.values(categories).flat().length >= 900);
  assert.ok(new Set(confidence.map(row => row[0])).size >= 120);
  assert.ok(confidence.length >= 1000);
  for (const [prompt, options, correct] of confidence) {
    checkRow(prompt, options, JSON.stringify([prompt, [...options].sort()]));
    assert.ok(correct.length >= 2 && correct.length < options.length, prompt);
    assert.equal(new Set(correct).size, correct.length, prompt);
    assert.ok(correct.every(index => Number.isInteger(index) && index >= 0 && index < options.length), prompt);
  }
}

async function main() {
  validateQuestionBanks();
  let now = Date.parse("2026-11-14T20:00:00Z");
  const originalNow = Date.now;
  Date.now = () => now;

  let bankLoads = 0;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asimon-duels-"));
  const store = fileStore(path.join(tmp, "progress.json"));
  store.bank = () => { bankLoads++; return questions; };
  const secret = "test-only-key-at-least-thirty-two-characters";
  const api = createApi({
    GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", SESSION_SECRET: secret
  }, store, memoryRooms(store, () => true, 100));
  function cookie(user) {
    const payload = Buffer.from(JSON.stringify({ user, exp: now + 60_000 })).toString("base64url");
    const signature = createHmac("sha256", secret).update(payload).digest("base64url");
    return `asimon_between=${payload}.${signature}`;
  }
  async function request(path, { body, seat, user, status = 200 } = {}) {
    const response = await api(new Request("http://localhost/api/between" + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: {
        ...(seat ? { authorization: "Bearer " + seat.token } : {}),
        ...(user ? { cookie: cookie(user) } : {})
      }
    }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const create = (mode, format, options = {}, user) => request("/create", {
    body: { mode, format, requestId: randomBytes(16).toString("hex"), ...options }, user
  });
  const view = seat => request("/rooms/" + seat.code, { seat });
  const act = (seat, body, status) => request("/rooms/" + seat.code + "/action", { seat, body, status });
  const correct = question => {
    const board = Object.values(categories).flat().find(row => row[0] === question.prompt);
    if (board) return [question.options.indexOf(board[1])];
    const [, options, answers] = confidence.find(([prompt, options]) => prompt === question.prompt &&
      options.length === question.options.length && options.every(option => question.options.includes(option)));
    return answers.map(i => question.options.indexOf(options[i]));
  };
  const advance = (state, seat) => {
    now = Math.max(now, state.deadline);
    return view(seat);
  };

  try {
    await store.saveProfile({ id: "1", name: "דנה", face: "cat" });
    await store.saveProfile({ id: "2", name: "רות", face: "owl" });
    const requestId = randomBytes(16).toString("hex");
    const waitingGrid = await create("grid", "quick", { requestId, name: "כינוי זמני" }, "1");
    assert.deepEqual(await create("grid", "quick", { requestId }, "1"), waitingGrid, "create retry preserves the seat");
    assert.equal((await view(waitingGrid)).phase, "lobby");
    const waitingConfidence = await create("confidence", "quick");
    assert.notEqual(waitingGrid.code, waitingConfidence.code);
    assert.equal((await view(waitingConfidence)).phase, "lobby");
    await request("/join", { body: { code: waitingGrid.code }, status: 404 });
    await request("/rooms/" + waitingGrid.code, { status: 404 });

    const arrivals = await Promise.all([
      create("grid", "quick", {}, "2"), create("grid", "quick", {}, "2")
    ]);
    const joinedGrid = arrivals.find(seat => seat.code === waitingGrid.code);
    const nextGrid = arrivals.find(seat => seat.code !== waitingGrid.code);
    assert.ok(joinedGrid && nextGrid, "one search is paired exactly once");
    assert.equal((await view(joinedGrid)).phase, "duel-countdown");
    assert.equal((await view(nextGrid)).phase, "lobby");
    await act(nextGrid, { type: "leave" });
    await request("/rooms/" + nextGrid.code, { seat: nextGrid, status: 404 });

    let state = await advance(await view(waitingGrid), waitingGrid);
    const first = state.actor === state.me ? waitingGrid : joinedGrid;
    const second = first === waitingGrid ? joinedGrid : waitingGrid;
    const moves = [[first, 0], [second, 3], [first, 1], [second, 4], [first, 2]];
    for (const [seat, cell] of moves) {
      await act(seat === first ? second : first, { type: "grid-cell", cell, round: state.round }, 409);
      const ask = await act(seat, { type: "grid-cell", cell, round: state.round });
      assert.equal(ask.question.answers, undefined);
      assert.equal((await view(seat === first ? second : first)).question.answers, undefined);
      await act(seat, { type: "grid-answer", pick: -1, round: state.round }, 400);
      const [pick] = correct(ask.question);
      const reveal = await act(seat, { type: "grid-answer", pick, round: state.round });
      assert.equal(reveal.board[cell].owner, reveal.me);
      assert.deepEqual(reveal.question.answers, [pick]);
      state = await advance(reveal, seat);
    }
    assert.equal(state.phase, "duel-over");
    assert.equal(state.winner, (await view(first)).me);
    assert.deepEqual(state.line, [0, 1, 2]);
    assert.deepEqual((await view(first)).reward, { xp: 60 });
    assert.deepEqual((await view(second)).reward, { xp: 20 });
    assert.deepEqual((await request("/profile", { user: "1" })).stats.byGame.grid, {
      played: 1, wins: Number(first === waitingGrid)
    });

    // The old confidence search timed out during the grid game.
    await request("/rooms/" + waitingConfidence.code, { seat: waitingConfidence, status: 404 });
    const firstConfidence = await create("confidence", "quick", {}, "1");
    const secondConfidence = await create("confidence", "quick", {}, "2");
    assert.equal(secondConfidence.code, firstConfidence.code);
    state = await advance(await view(firstConfidence), firstConfidence);
    let total = 0;
    const seen = new Set();
    for (let round = 1; round <= 7; round++) {
      assert.equal(state.phase, "confidence-pick");
      assert.equal(state.round, round);
      assert.equal(seen.has(state.question.prompt), false);
      seen.add(state.question.prompt);
      const answers = correct(state.question);
      const wrong = state.question.options.findIndex((option, i) => !answers.includes(i));
      const picks = [...answers, wrong];
      await act(firstConfidence, { type: "confidence-answer", round, picks: [wrong, wrong] }, 400);
      const locked = await act(firstConfidence, { type: "confidence-answer", round, picks });
      assert.deepEqual(locked.entry, picks);
      const rivalView = await view(secondConfidence);
      assert.equal(rivalView.entry, undefined);
      assert.equal(rivalView.results, undefined);
      assert.equal(rivalView.question.answers, undefined);
      assert.equal(rivalView.players.find(player => player.id === locked.me).locked, true);
      await act(firstConfidence, { type: "confidence-answer", round, picks: [] }, 409);
      const reveal = await act(secondConfidence, { type: "confidence-answer", round, picks: [wrong] });
      total += answers.length - 1;
      assert.equal(reveal.players.find(player => player.id === locked.me).score, total);
      assert.equal(reveal.players.find(player => player.id === reveal.me).score, -round);
      assert.deepEqual(reveal.results.find(row => row.id === locked.me).picks, picks);
      if (round < 7) state = await advance(reveal, firstConfidence);
      else {
        await act(firstConfidence, { type: "leave" });
        state = await view(secondConfidence);
      }
    }
    assert.equal(state.phase, "duel-over");
    assert.notEqual(state.winner, state.me, "leaving after the last answer preserves the winner");
    assert.ok(state.winner);
    assert.equal(state.reason, null);
    assert.deepEqual(state.reward, { xp: 20 });
    assert.deepEqual((await request("/leaders?mode=confidence")).leaders, [
      { name: "דנה", face: "cat", played: 1, wins: 1 }
    ], "the departing winner's completed game is saved");

    const invite = await create("confidence", "invite", {}, "1");
    await act(invite, { type: "start" }, 409);
    const friend = await request("/join", { body: { code: invite.code } });
    await act(friend, { type: "start" }, 403);
    const started = await act(invite, { type: "start" });
    assert.equal(started.phase, "duel-countdown");
    await act(friend, { type: "leave" });
    state = await view(invite);
    assert.equal(state.winner, state.me);
    assert.equal(state.reason, "left");
    assert.equal(state.reward, undefined);

    const aged = await create("grid", "quick");
    const rival = await create("grid", "quick");
    assert.equal(aged.code, rival.code);
    now += 46_000;
    state = await view(aged);
    assert.equal(state.reason, "offline");
    assert.equal(state.winner, state.me);

    const solo = await create("confidence", "solo", {}, "1");
    state = await advance(await view(solo), solo);
    for (let round = 1; round <= 7; round++) {
      const reveal = await act(solo, { type: "confidence-answer", round, picks: correct(state.question) });
      assert.equal(reveal.phase, "confidence-reveal");
      state = await act(solo, { type: "duel-next", round });
    }
    assert.equal(state.phase, "duel-over");
    assert.equal(state.players.length, 1);
    assert.ok(state.players[0].score >= 14);
    assert.equal(state.reward, undefined);
    assert.equal((await act(solo, { type: "again" })).phase, "duel-countdown");

    const botGame = await create("grid", "solo");
    state = await advance(await view(botGame), botGame);
    assert.equal(state.players.length, 2);
    assert.equal(state.actor, state.me);
    state = await advance(state, botGame);
    assert.equal(state.phase, "grid-reveal");
    assert.equal(state.results.pick, null);
    state = await advance(state, botGame);
    assert.equal(state.actor, "bot");
    state = await advance(state, botGame);
    assert.equal(state.phase, "grid-reveal");
    assert.notEqual(state.results.pick, null);

    const group = await create("confidence", "invite");
    const groupSeats = [group];
    for (let i = 1; i < 8; i++) groupSeats.push(await request("/join", { body: { code: group.code } }));
    await request("/join", { body: { code: group.code }, status: 409 });
    state = await advance(await act(group, { type: "start" }), group);
    const groupAnswers = correct(state.question);
    for (const seat of groupSeats.slice(0, -1)) {
      const locked = await act(seat, { type: "confidence-answer", round: state.round, picks: groupAnswers });
      assert.equal(locked.phase, "confidence-pick");
      assert.equal(locked.question.answers, undefined);
    }
    const groupReveal = await act(groupSeats.at(-1), { type: "confidence-answer", round: state.round, picks: [] });
    assert.equal(groupReveal.phase, "confidence-reveal");
    assert.equal(groupReveal.results.length, 8);
    assert.equal(groupReveal.results.at(-1).timedOut, false, "an explicit skip is a submission");

    const teamHost = await create("grid", "invite");
    const teamGuest = await request("/join", { body: { code: teamHost.code } });
    await request("/join", { body: { code: teamHost.code }, status: 409 });
    state = await advance(await act(teamHost, { type: "start" }), teamHost);
    const players = new Map();
    for (const seat of [teamHost, teamGuest]) players.set((await view(seat)).me, seat);
    const turns = [];
    for (const cell of [0, 3, 1, 4, 2]) {
      const actorSeat = players.get(state.actor);
      turns.push(state.actor);
      const question = await act(actorSeat, { type: "grid-cell", round: state.round, cell });
      const reveal = await act(actorSeat, { type: "grid-answer", round: state.round, pick: correct(question.question)[0] });
      state = await advance(reveal, actorSeat);
    }
    assert.equal(new Set(turns.slice(0, 4)).size, 2);
    assert.deepEqual(state.winners, state.teams[0]);

    const whoSolo = await create("who", "solo");
    state = await advance(await view(whoSolo), whoSolo);
    for (let round = 1; round <= 5; round++) {
      assert.equal(state.question.clues.length, 1);
      const pick = state.question.options.findIndex(name => identities[name][0] === state.question.clues[0]);
      assert.ok(pick >= 0);
      const reveal = await act(whoSolo, { type: "confidence-answer", round, picks: [pick] });
      assert.equal(reveal.results[0].points, 3);
      state = await act(whoSolo, { type: "duel-next", round });
    }
    assert.equal(state.phase, "duel-over");
    assert.equal(state.players[0].score, 15);

    const whoA = await create("who", "quick");
    const whoB = await create("who", "quick");
    assert.equal(whoA.code, whoB.code);
    state = await advance(await view(whoA), whoA);
    now += 8_001;
    state = await view(whoA);
    assert.equal(state.question.clues.length, 2);
    assert.equal(state.question.points, 2);
    const pick = state.question.options.findIndex(name => identities[name][0] === state.question.clues[0]);
    const lockedWho = await act(whoA, { type: "confidence-answer", round: 1, picks: [pick] });
    assert.equal(lockedWho.results, undefined);
    assert.equal((await view(whoB)).question.answers, undefined);
    const revealWho = await act(whoB, { type: "confidence-answer", round: 1, picks: [] });
    assert.equal(revealWho.results.find(row => row.id === lockedWho.me).points, 2);

    const dates = new Map(Object.values(party.timeline).flat().map(([year, title]) => [title, year]));
    assert.ok(dates.size >= 470);
    for (const deck of Object.values(party.timeline)) {
      assert.ok(deck.length >= 8);
      assert.ok(deck.every(([year, title]) => Number.isInteger(year) && title.trim()));
      assert.ok(new Set(deck.map(([year]) => year)).size >= 16);
    }
    const themes = Object.values(party.auction).flat();
    assert.ok(themes.length >= 400);
    assert.equal(new Set(themes).size, themes.length);

    const historyHost = await create("timeline", "invite");
    const historySeats = [historyHost];
    for (let i = 0; i < 3; i++) historySeats.push(await request("/join", { body: { code: historyHost.code } }));
    state = await advance(await act(historyHost, { type: "start" }), historyHost);
    const events = state.question.events;
    assert.equal(state.roundCount, 5);
    assert.equal(events.length, 4);
    assert.ok(events.every(event => !Object.hasOwn(event, "year")));
    const ordered = [...events].sort((a, b) => dates.get(a.title) - dates.get(b.title)).map(event => event.index);
    const almost = [ordered[1], ordered[0], ordered[2], ordered[3]];
    await act(historyHost, { type: "confidence-answer", round: 1, picks: [0, 1] }, 400);
    await act(historyHost, { type: "confidence-answer", round: 1, picks: [0, 0, 1, 2] }, 400);
    await act(historyHost, { type: "confidence-answer", round: 1, picks: ordered });
    const rivalHistory = await view(historySeats[1]);
    assert.equal(rivalHistory.entry, undefined);
    assert.ok(rivalHistory.question.events.every(event => !Object.hasOwn(event, "year")));
    await act(historySeats[1], { type: "confidence-answer", round: 1, picks: almost });
    const beforeDeadline = await act(historySeats[2], { type: "confidence-answer", round: 1, picks: [...ordered].reverse() });
    assert.equal(beforeDeadline.phase, "confidence-pick");
    const timelineReveal = await advance(beforeDeadline, historyHost);
    assert.equal(timelineReveal.phase, "confidence-reveal");
    assert.deepEqual(timelineReveal.results.map(row => row.points), [6, 5, 0, 0]);
    assert.deepEqual(timelineReveal.results.map(row => row.timedOut), [false, false, false, true]);
    assert.ok(timelineReveal.question.events.every(event => dates.get(event.title) === event.year));
    assert.deepEqual(timelineReveal.roundWinners, [timelineReveal.me]);
    assert.equal(timelineReveal.deadline, null);
    assert.equal(timelineReveal.canContinue, true);
    now += 9_000;
    const stillRevealed = await view(historySeats[1]);
    assert.equal(stillRevealed.phase, "confidence-reveal");
    assert.equal(stillRevealed.canContinue, false);
    await act(historySeats[1], { type: "duel-next", round: 1 }, 403);

    const seenEvents = new Set(events.map(event => event.title));
    const seenTopics = new Set([timelineReveal.question.topic]);
    let revealed = timelineReveal;
    for (let round = 2; round <= 5; round++) {
      const playing = await act(historyHost, { type: "duel-next", round: round - 1 });
      assert.equal(playing.phase, "confidence-pick");
      assert.equal(playing.round, round);
      assert.equal(playing.entry, undefined);
      assert.equal(playing.results, undefined);
      assert.ok(!seenTopics.has(playing.question.topic));
      seenTopics.add(playing.question.topic);
      await act(historyHost, { type: "duel-next", round: round - 1 }, 409);
      for (const event of playing.question.events) {
        assert.equal(event.year, undefined);
        assert.ok(!seenEvents.has(event.title));
        seenEvents.add(event.title);
      }
      const right = [...playing.question.events].sort((a, b) => dates.get(a.title) - dates.get(b.title)).map(event => event.index);
      const winners = round === 2 ? [1] : round === 3 ? [0, 1] : [];
      for (const [index, seat] of historySeats.entries()) {
        revealed = await act(seat, { type: "confidence-answer", round, picks: winners.includes(index) ? right : [...right].reverse() });
      }
      assert.equal(revealed.phase, "confidence-reveal");
      assert.equal(new Set(revealed.question.events.map(event => event.year)).size, 4);
      assert.deepEqual(revealed.roundWinners, winners.map(index => revealed.players[index].id));
    }
    const timelineFinal = await act(historyHost, { type: "duel-next", round: 5 });
    assert.equal(timelineFinal.phase, "duel-over");
    assert.deepEqual(timelineFinal.players.map(player => player.score), [12, 17, 0, 0]);
    assert.deepEqual(timelineFinal.winners, [timelineFinal.players[1].id]);

    const soloTimeline = await create("timeline", "solo");
    state = await advance(await view(soloTimeline), soloTimeline);
    const soloReveal = await act(soloTimeline, { type: "confidence-answer", round: 1, picks: [3, 2, 1, 0] });
    assert.equal(soloReveal.canContinue, true);
    assert.equal((await act(soloTimeline, { type: "duel-next", round: 1 })).round, 2);

    const quickTimeline = await create("timeline", "quick");
    const secondTimeline = await create("timeline", "quick");
    state = await advance(await view(quickTimeline), quickTimeline);
    await act(quickTimeline, { type: "confidence-answer", round: 1, picks: [0, 1, 2, 3] });
    const quickReveal = await act(secondTimeline, { type: "confidence-answer", round: 1, picks: [0, 1, 2, 3] });
    assert.equal(quickReveal.canContinue, true);
    assert.equal((await act(secondTimeline, { type: "duel-next", round: 1 })).round, 2);

    for (let match = 0; match < 2; match++) {
      state = await advance(await act(historyHost, { type: "again" }), historyHost);
      const rematchTopics = new Set();
      for (let round = 1; round <= state.roundCount; round++) {
        assert.ok(!rematchTopics.has(state.question.topic));
        rematchTopics.add(state.question.topic);
        for (const event of state.question.events) {
          assert.ok(!seenEvents.has(event.title), "timeline reuses the remaining room deck");
          seenEvents.add(event.title);
        }
        const reveal = await advance(state, historyHost);
        assert.equal(new Set(reveal.question.events.map(event => event.year)).size, 4);
        state = await act(historyHost, { type: "duel-next", round });
      }
      assert.equal(state.phase, "duel-over");
    }
    assert.equal(seenEvents.size, 60);

    await request("/create", { body: { mode: "auction", format: "quick" }, status: 400 });
    const auctionHost = await create("auction", "invite");
    const auctionSeats = [auctionHost];
    for (let i = 0; i < 3; i++) auctionSeats.push(await request("/join", { body: { code: auctionHost.code } }));
    const auctionPlayers = new Map();
    for (const seat of auctionSeats) auctionPlayers.set((await view(seat)).me, seat);
    state = await act(auctionHost, { type: "start" });
    const opening = state.actor;
    const usedThemes = new Set();
    for (let round = 1; round <= 8; round++) {
      assert.equal(state.phase, "auction-bidding");
      assert.equal(state.round, round);
      usedThemes.add(state.theme.prompt);
      if (round === 2) assert.notEqual(state.actor, opening);
      const bidder = auctionPlayers.get(state.actor);
      const other = auctionSeats.find(seat => seat !== bidder);
      await act(other, { type: "auction-bid", amount: 3, round }, 409);
      await act(bidder, { type: "auction-bid", amount: 99, round }, 400);
      const bid = await act(bidder, { type: "auction-bid", amount: 3, round });
      const challenger = auctionPlayers.get(bid.actor);
      await act(bidder, { type: "auction-challenge", round }, 409);
      const ready = round % 2 ? await act(challenger, { type: "auction-challenge", round }) : await advance(bid, bidder);
      assert.equal(ready.phase, "auction-ready");
      assert.equal(ready.speaker, bid.me);
      const speaking = round === 2 ? await advance(ready, bidder) : await act(bidder, { type: "auction-speak", round });
      assert.equal(speaking.phase, "auction-speaking");
      assert.equal(speaking.deadline - now, 20_000);
      const judging = round % 2 ? await act(bidder, { type: "auction-finished", round }) : await advance(speaking, challenger);
      assert.equal(judging.phase, "auction-judge");
      await act(bidder, { type: "auction-judge", success: true, round }, 409);
      await act(challenger, { type: "auction-judge", success: false, round }, 409);
      const referee = auctionPlayers.get(judging.referee);
      assert.ok(referee && referee !== bidder && referee !== challenger);
      const judged = await act(referee, { type: "auction-judge", success: round % 2 === 1, round });
      assert.equal(judged.result.winner, round % 2 ? ready.speaker : ready.challenger);
      await act(challenger, { type: "auction-judge", success: true, round }, 409);
      state = await act(auctionPlayers.get(judged.host), { type: "auction-next", round });
    }
    assert.equal(usedThemes.size, 8);
    assert.equal(state.phase, "auction-over");
    assert.equal(state.players.reduce((total, player) => total + player.score, 0), 8);

    const hostAfterAuction = auctionPlayers.get(state.host);
    for (let match = 0; match < 2; match++) {
      state = await act(hostAfterAuction, { type: "again" });
      const topicSet = new Set();
      for (let round = 1; round <= 8; round++) {
        assert.ok(!usedThemes.has(state.theme.prompt), "auction reuses the remaining room deck");
        assert.ok(!topicSet.has(state.theme.topic));
        usedThemes.add(state.theme.prompt);
        topicSet.add(state.theme.topic);
        await act(hostAfterAuction, { type: "auction-skip", round });
        state = await act(hostAfterAuction, { type: "auction-next", round });
      }
    }
    assert.equal(usedThemes.size, 24);

    assert.equal(bankLoads, 0, "other games never read the numeric bank");
    const betweenSolo = await create("between", "solo");
    state = await advance(await view(betweenSolo), betweenSolo);
    assert.equal(state.phase, "topic");
    for (let round = 1; round <= 10; round++) {
      const question = await act(betweenSolo, { type: "topic", topic: state.choices[0].key });
      const row = questions.find(item => item.prompt === question.question.prompt);
      const reveal = await act(betweenSolo, { type: "guess", tier: 0, number: row.answer });
      assert.equal(reveal.results[0].total, 4);
      state = await act(betweenSolo, { type: "next" });
    }
    assert.equal(state.phase, "over");
    assert.equal(state.players[0].score, 40);
    assert.equal((await act(betweenSolo, { type: "again" })).phase, "between-start");

    const betweenA = await create("between", "quick");
    const betweenB = await create("between", "quick");
    assert.equal(betweenA.code, betweenB.code);
    await request("/join", { body: { code: betweenA.code }, status: 404 });
    state = await advance(await view(betweenA), betweenA);
    assert.equal(state.phase, "topic");
    await act(betweenB, { type: "leave" });
    state = await view(betweenA);
    assert.deepEqual(state.winners, [state.me]);
    assert.equal(state.reason, "left");

    const drawA = await create("between", "quick", {}, "1");
    const drawB = await create("between", "quick", {}, "2");
    const drawHostId = (await view(drawA)).me;
    state = await advance(await view(drawA), drawA);
    for (let round = 1; round <= 10; round++) {
      const chooser = state.chooser === drawHostId ? drawA : drawB;
      const question = await act(chooser, { type: "topic", topic: state.choices[0].key });
      const guess = { type: "guess", tier: 0, number: questions.find(item => item.prompt === question.question.prompt).answer };
      await act(drawA, guess);
      const reveal = await act(drawB, guess);
      assert.equal(reveal.phase, "reveal");
      state = await act(drawA, { type: "next" });
    }
    assert.equal(state.phase, "over");
    assert.deepEqual(state.winners, []);
    assert.deepEqual(state.reward, { xp: 20 });
    assert.deepEqual((await request("/leaders?mode=between")).leaders, []);

    const spoken = await create("who", "invite", {}, "1");
    const witness = await request("/join", { body: { code: spoken.code, name: "אורח" } });
    const hostId = (await view(spoken)).me;
    state = await act(spoken, { type: "start" });
    for (let round = 1; round <= 2; round++) {
      if (round === 2) state = await act(spoken, { type: "who-next", round: 1 });
      for (let turn = 1; turn <= 2; turn++) {
        const actor = state.turn.id === hostId ? spoken : witness;
        const judge = actor === spoken ? witness : spoken;
        const fields = { round, turn };
        await act(judge, { ...fields, type: "who-choose", identity: (await view(judge)).options[0] });
        now += actor === spoken ? 2_000 : 4_000;
        await act(judge, { ...fields, type: "who-solved" });
        state = await act(judge, { ...fields, type: "who-continue" });
      }
      assert.equal(state.phase, "who-reveal");
      assert.deepEqual((await view(spoken)).reward, { xp: 60 });
    }

    const { stats } = await request("/profile", { user: "1" });
    assert.equal(stats.played, 5, "repeated views, solo play and forfeits never inflate totals");
    assert.deepEqual(stats.byGame.between, { played: 1, wins: 0 });
    assert.deepEqual(stats.byGame.who, { played: 2, wins: 2 });
    assert.deepEqual(stats.recent.slice(0, 2).map(row => row.score), [3, 3], "spoken rounds record individual scores");
    assert.deepEqual(stats.challenges.map(({ progress }) => progress), [3, 1, 2]);
    assert.equal(stats.progression.xp, 5 * 20 + stats.wins * 40 + 30 + 40 + 60);
    assert.equal((await request("/leaders?mode=all&period=week")).leaders[0].wins, stats.wins);

    now = Date.parse("2026-11-14T22:30:00Z");
    assert.deepEqual((await request("/leaders?mode=all")).leaders, []);
    assert.deepEqual((await request("/leaders?mode=who&period=week")).leaders, []);
    const { stats: nextWeek } = await request("/profile", { user: "1" });
    assert.deepEqual(nextWeek.challenges.map(({ progress }) => progress), [0, 0, 0]);
    assert.deepEqual(nextWeek.progression, stats.progression, "earned XP survives a reset");

    console.log("Trivia: matchmaking, play modes, private answers, two-player rooms and online progression passed.");
  } finally {
    Date.now = originalNow;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
