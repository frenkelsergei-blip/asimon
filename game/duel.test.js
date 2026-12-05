"use strict";

const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { createApi, memoryRooms } = require("./between-api");
const { categories, confidence } = require("./duel-questions");

function validateQuestionBanks() {
  const prompts = new Set();
  function checkRow(prompt, options) {
    assert.ok(prompt.trim(), "question has a prompt");
    assert.ok(!prompts.has(prompt), `duplicate prompt: ${prompt}`);
    prompts.add(prompt);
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
  assert.ok(confidence.length >= 84, "enough questions for twelve distinct seven-question sets");
  for (const [prompt, options, correct] of confidence) {
    checkRow(prompt, options);
    assert.ok(correct.length >= 2 && correct.length < options.length, prompt);
    assert.equal(new Set(correct).size, correct.length, prompt);
    assert.ok(correct.every(index => Number.isInteger(index) && index >= 0 && index < options.length), prompt);
  }
}

async function main() {
  validateQuestionBanks();
  let now = Date.now();
  const originalNow = Date.now;
  Date.now = () => now;

  const store = {
    bank: () => assert.fail("Duel rooms should use their own bank"),
    game: () => assert.fail("Duel scores should not enter the Between leaderboard")
  };
  const api = createApi({}, store, memoryRooms(store, () => true, 100));
  async function request(path, { body, seat, status = 200 } = {}) {
    const response = await api(new Request("http://localhost/api/between" + path, {
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
      headers: seat ? { authorization: "Bearer " + seat.token } : {}
    }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }

  const create = (mode, format, options = {}) => request("/create", {
    body: { mode, format, requestId: randomBytes(16).toString("hex"), ...options }
  });
  const view = seat => request("/rooms/" + seat.code, { seat });
  const act = (seat, body, status) => request("/rooms/" + seat.code + "/action", { seat, body, status });
  const correct = question => {
    const board = Object.values(categories).flat().find(row => row[0] === question.prompt);
    if (board) return [question.options.indexOf(board[1])];
    const [, options, answers] = confidence.find(row => row[0] === question.prompt);
    return answers.map(i => question.options.indexOf(options[i]));
  };
  const advance = (state, seat) => {
    now = Math.max(now, state.deadline);
    return view(seat);
  };

  try {
    const requestId = randomBytes(16).toString("hex");
    const waitingGrid = await create("grid", "quick", { requestId, name: "דנה" });
    assert.deepEqual(await create("grid", "quick", { requestId }), waitingGrid, "create retry preserves the seat");
    assert.equal((await view(waitingGrid)).phase, "lobby");
    const waitingConfidence = await create("confidence", "quick");
    assert.notEqual(waitingGrid.code, waitingConfidence.code);
    assert.equal((await view(waitingConfidence)).phase, "lobby");
    await request("/join", { body: { code: waitingGrid.code }, status: 404 });
    await request("/rooms/" + waitingGrid.code, { status: 404 });

    const [joinedGrid, nextGrid] = await Promise.all([
      create("grid", "quick", { name: "דנה" }), create("grid", "quick")
    ]);
    assert.equal(joinedGrid.code, waitingGrid.code);
    assert.notEqual(nextGrid.code, joinedGrid.code, "one search is paired exactly once");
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

    // The old confidence search timed out during the grid game.
    await request("/rooms/" + waitingConfidence.code, { seat: waitingConfidence, status: 404 });
    const firstConfidence = await create("confidence", "quick");
    const secondConfidence = await create("confidence", "quick");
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

    const invite = await create("confidence", "invite");
    await act(invite, { type: "start" }, 409);
    const friend = await request("/join", { body: { code: invite.code } });
    await request("/join", { body: { code: invite.code }, status: 409 });
    await act(friend, { type: "start" }, 403);
    const started = await act(invite, { type: "start" });
    assert.equal(started.phase, "duel-countdown");
    await act(friend, { type: "leave" });
    state = await view(invite);
    assert.equal(state.winner, state.me);
    assert.equal(state.reason, "left");

    const aged = await create("grid", "quick");
    const rival = await create("grid", "quick");
    assert.equal(aged.code, rival.code);
    now += 46_000;
    state = await view(aged);
    assert.equal(state.reason, "offline");
    assert.equal(state.winner, state.me);

    const solo = await create("confidence", "solo");
    state = await advance(await view(solo), solo);
    for (let round = 1; round <= 7; round++) {
      const reveal = await act(solo, { type: "confidence-answer", round, picks: correct(state.question) });
      assert.equal(reveal.phase, "confidence-reveal");
      state = await act(solo, { type: "duel-next", round });
    }
    assert.equal(state.phase, "duel-over");
    assert.equal(state.players.length, 1);
    assert.ok(state.players[0].score >= 14);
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

    console.log("Trivia duels: isolated matchmaking, room re-entry, two full duels, privacy, scoring, timeouts and solo play passed.");
  } finally {
    Date.now = originalNow;
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
