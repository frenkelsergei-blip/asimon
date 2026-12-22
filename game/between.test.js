"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createApi, memoryRooms } = require("./between-api");
const { fileStore, d1Store, startDay } = require("./between-store");
const { questions, topics } = require("./between-questions");
const engine = require("./between");
const whoGame = require("./who");
const whoCards = require("./who-cards");

function checkExpandedContent() {
  assert.ok(questions.length >= 500, "publishable numeric bank must contain at least 500 questions");
  assert.ok(Object.keys(whoCards).length >= 250, "Who Am I? needs a large, varied people deck");
  assert.equal(new Set(questions.map(question => question.id)).size, questions.length);
  const normalize = text => text.replace(/[\s׳״'’־?.,–]/g, "");
  assert.equal(new Set(questions.map(question => normalize(question.prompt))).size, questions.length,
    "the same question must not get dealt under different IDs");
  for (const topic of Object.keys(topics)) {
    assert.ok(questions.filter(question => question.topic === topic).length >= 30, `thin topic: ${topic}`);
  }
  for (const question of questions) {
    assert.ok(Object.hasOwn(topics, question.topic), question.id);
    assert.ok(Number.isSafeInteger(question.answer) && question.answer >= 0 && question.answer <= 1_000_000_000, question.id);
    assert.equal(question.widths.length, 3, question.id);
    question.widths.forEach((width, i) => {
      assert.ok(Number.isSafeInteger(width) && width >= 0, question.id);
      if (i) assert.ok(width > question.widths[i - 1], question.id);
    });
    assert.ok(question.prompt.trim() && question.unit.trim(), question.id);
    if (question.source) assert.equal(new URL(question.source).protocol, "https:");
  }

  // A source URL is editorial metadata, not a reason to keep dealing a tiny
  // sourced subset while hundreds of other questions never appear.
  const base = { topic: "sports", prompt: "בדיקת מאגר", answer: 18, unit: "גומות", widths: [2, 5, 12], hint: "רמז" };
  const bank = [{ ...base, id: "sourced", source: "https://example.org/" }, { ...base, id: "ordinary" }];
  const dealt = new Set();
  for (let i = 0; i < 128; i++) {
    const room = engine.makeRoom("BANK", 0);
    engine.addPlayer(room, { name: "מארח" }, null, 0);
    engine.addPlayer(room, { name: "אורח" }, null, 0);
    engine.action(room, room.players[0], { type: "start" }, bank, 0);
    engine.action(room, room.players.find(player => player.id === room.chooser), { type: "topic", topic: "sports" }, bank, 0);
    dealt.add(room.question.id);
  }
  assert.deepEqual([...dealt].sort(), ["ordinary", "sourced"]);
}

function compareGolfGuesses() {
  const bank = [questions.find(question => question.unit === "גומות")];
  for (const [secondTier, totals] of [[2, [1, 1, 0]], [1, [1, 2, 0]]]) {
    const room = engine.makeRoom("GOLF", 0);
    for (const name of ["ינשוף", "ניצוץ", "מארחת"]) engine.addPlayer(room, { name }, null, 0);
    const [first, second, chooser] = room.players;
    engine.action(room, first, { type: "start" }, bank, 0);
    room.chooser = chooser.id;
    engine.action(room, chooser, { type: "topic", topic: "sports" }, bank, 0);
    engine.action(room, first, { type: "guess", number: 12, tier: 2 }, bank, 0);
    engine.action(room, second, { type: "guess", number: 13, tier: secondTier }, bank, 0);
    assert.equal(engine.view(room, null, 0).results, undefined);
    engine.action(room, chooser, { type: "guess", number: 50, tier: 0 }, bank, 0);
    const reveal = engine.view(room, null, 0);
    assert.equal(reveal.answer, 18);
    assert.deepEqual(reveal.results.map(row => row.total), totals);
    assert.deepEqual(reveal.roundWinners, secondTier === 2 ? [first.id, second.id] : [second.id]);
  }
}

function checkJudgeHandoff() {
  for (const mode of ["who", "auction"]) {
    const room = engine.makeRoom("ROLE", 0, mode);
    for (const name of ["דנה", "גל", "בן", "יעל"]) engine.addPlayer(room, { name }, null, 0);
    const players = room.players;
    const act = (player, type, extra = {}, now = 0) =>
      engine.action(room, player, { type, round: 1, turn: 1, ...extra }, null, now);
    const find = id => players.find(p => p.id === id);
    act(players[0], "start");
    if (mode === "who") {
      const [actor, judge, backup] = players;
      engine.refreshPlayer(room, backup, 25_000);
      assert.equal(engine.view(room, actor, 25_000).turn.chooser, backup.id);
      assert.equal(engine.view(room, judge, 25_000).options, undefined);
      act(backup, "who-choose", { identity: engine.view(room, backup, 25_000).options[0] }, 25_000);
      engine.refreshPlayer(room, judge, 26_000);
      assert.throws(() => act(judge, "who-solved", {}, 26_000), /wrong_phase/);
      act(backup, "who-solved", {}, 26_000);
      assert.throws(() => act(actor, "who-continue", {}, 26_000), /wrong_phase/);
      act(backup, "who-continue", {}, 26_000);
    } else {
      const speaker = find(room.auction.actor);
      act(speaker, "auction-bid", { amount: 2 });
      const challenger = find(room.auction.actor);
      act(challenger, "auction-challenge");
      const judge = find(engine.view(room, speaker, 0).referee);
      const backup = players.find(p => ![speaker, challenger, judge].includes(p));
      engine.advance(room, null, 20_000);
      assert.equal(room.phase, "auction-speaking");
      engine.refreshPlayer(room, backup, 25_000);
      engine.advance(room, null, 40_000);
      assert.equal(engine.view(room, backup, 40_000).canJudge, true);
      assert.throws(() => act(judge, "auction-judge", { success: true }, 40_000), /wrong_phase/);
      act(backup, "auction-judge", { success: false }, 40_000);
      assert.equal(challenger.score, 1);
    }
  }
}

function checkWhoSmallRooms() {
  for (const count of [2, 3, 4]) {
    const room = engine.makeRoom("WHOO", 0, "who");
    for (let i = 0; i < count; i++) engine.addPlayer(room, { name: `שחקן ${i}` }, null, 0);
    const players = room.players;
    const host = players[0];
    engine.action(room, host, { type: "start" }, null, 0);
    for (let i = 0; i < count; i++) {
      const actor = players[i];
      const witness = players[(i + 1) % count];
      const body = { round: 1, turn: i + 1 };
      const now = i * 60_000;
      const act = (player, type, time = now) => engine.action(room, player, { type, ...body }, null, time);
      assert.equal(room.phase, "who-choose");
      assert.equal(room.deadline, null);
      const options = engine.view(room, witness, now).options;
      assert.equal(options.length, 10);
      assert.equal(engine.view(room, actor, now).options, undefined);
      assert.equal(engine.view(room, null, now).options, undefined);
      assert.throws(() => engine.action(room, actor, { type: "who-choose", ...body, identity: options[0] }, null, now), /wrong_phase/);
      engine.action(room, witness, { type: "who-choose", ...body, identity: options[0] }, null, now);
      assert.equal(room.phase, "who-active");
      assert.equal(engine.view(room, actor, now).turn.id, actor.id);
      assert.equal(room.deadline, now + 60_000);
      if (count > 2) {
        const observer = players[(i + 2) % count];
        assert.equal(engine.view(room, observer, now).canPass, undefined);
        assert.throws(() => act(observer, "who-pass"), /wrong_phase/);
        assert.throws(() => act(observer, "who-solved"), /wrong_phase/);
      }
      if (i === count - 1) act(actor, "who-hint");
      if (count === 4 && i === 0) {
        assert.equal(engine.advance(room, null, now + 59_999), false);
        assert.equal(engine.advance(room, null, now + 60_000), true);
        assert.equal(room.phase, "who-verify");
        assert.throws(() => act(witness, "who-continue", now + 60_000), /wrong_phase/);
        act(witness, "who-missed", now + 60_000);
        assert.equal(engine.view(room, actor, now + 60_000).turn.elapsed, null);
        assert.throws(() => act(witness, "who-solved", now + 60_000), /wrong_phase/);
        act(witness, "who-continue", now + 60_000);
      } else {
        const elapsed = 30_000 - i * 5000;
        act(witness, "who-solved", now + elapsed);
        assert.equal(engine.view(room, actor, now + elapsed).turn.elapsed, elapsed);
        act(witness, "who-continue", now + elapsed);
      }
    }
    assert.equal(room.phase, "who-reveal");
    assert.deepEqual(room.who.placements.map(player => player.id), players.slice(count === 4 ? 1 : 0).reverse().map(player => player.id));
    assert.deepEqual(players.map(player => player.score), [0, 1, 2, 2].slice(4 - count).map((score, i) => i === 0 ? 0 : score));
    const previous = Object.values(room.who.cards);
    engine.action(room, host, { type: "who-next", round: 1 }, null, count * 60_000);
    assert.equal(engine.view(room, host, 0).turn.id, players[1].id);
    assert.ok(Object.values(room.who.cards).every(card => !previous.includes(card)));
  }
}

function checkWhoLateConfirmation() {
  const room = engine.makeRoom("LATE", 0, "who");
  for (const name of ["מנחש", "שופטת"]) engine.addPlayer(room, { name }, null, 0);
  const [actor, witness] = room.players;
  const act = (player, type, now, turn = 1) => engine.action(room, player, { type, round: 1, turn }, null, now);
  act(actor, "start", 0);
  const options = engine.view(room, witness, 0).options;
  engine.action(room, witness, { type: "who-choose", round: 1, turn: 1, identity: options[0] }, null, 0);
  act(actor, "who-hint", 10_000);
  assert.throws(() => act(witness, "who-missed", 59_999), /wrong_phase/);
  assert.equal(engine.advance(room, null, 60_000), true);
  assert.equal(engine.advance(room, null, 61_000), false);
  assert.equal(engine.view(room, actor, 61_000).turn.identity, undefined);
  assert.equal(engine.view(room, null, 61_000).turn.identity, undefined);
  assert.equal(engine.view(room, witness, 61_000).turn.identity, room.who.cards[actor.id]);
  assert.throws(() => act(actor, "who-solved", 61_000), /wrong_phase/);
  assert.throws(() => act(actor, "who-missed", 61_000), /wrong_phase/);
  assert.throws(() => act(actor, "who-hint", 61_000), /wrong_phase/);
  act(witness, "who-solved", 61_000);
  assert.equal(engine.view(room, actor, 61_000).turn.elapsed, 60_000);
  assert.throws(() => act(witness, "who-missed", 61_000), /wrong_phase/);
  act(witness, "who-continue", 61_000);
  engine.action(room, actor, { type: "who-choose", round: 1, turn: 2, identity: engine.view(room, actor, 62_000).options[0] }, null, 62_000);
  assert.throws(() => act(actor, "who-missed", 62_000, 1), /wrong_phase/);
  engine.advance(room, null, 122_000);
  act(actor, "who-missed", 122_000, 2);
  act(actor, "who-continue", 122_000, 2);
  assert.deepEqual(room.who.placements.map(({ elapsed, points }) => ({ elapsed, points })), [{ elapsed: 60_000, points: 2 }]);
  assert.deepEqual(engine.view(room, actor, 122_000).missed.map(({ id }) => id), [witness.id]);
}

function checkWhoPass() {
  const room = engine.makeRoom("PASS", 0, "who");
  engine.addPlayer(room, { name: "א" }, null, 0);
  engine.addPlayer(room, { name: "ב" }, null, 0);
  const [actor, witness] = room.players;
  const action = (player, type, now, extra = {}) => engine.action(room, player, { type, round: 1, turn: 1, ...extra }, null, now);
  action(actor, "start", 0);
  const first = engine.view(room, witness, 0).options[0];
  action(witness, "who-choose", 1000, { identity: first });
  assert.equal(engine.view(room, actor, 1000).canPass, undefined);
  assert.equal(engine.view(room, witness, 5999).canPass, true);
  assert.throws(() => action(witness, "who-pass", 6000), /wrong_phase/);
  action(actor, "who-hint", 2000);
  action(witness, "who-pass", 3000);
  assert.equal(room.phase, "who-choose");
  assert.equal(room.who.results.length, 0);
  assert.equal(room.who.usedHints[actor.id], undefined);
  const options = engine.view(room, witness, 3000).options;
  assert.equal(options.length, 9);
  assert.ok(!options.includes(first));
  action(witness, "who-choose", 4000, { identity: options[0], attempt: 1 });
  assert.equal(room.deadline, 64000);
  assert.throws(() => action(witness, "who-solved", 4500), /wrong_phase/);
  action(witness, "who-solved", 5000, { attempt: 1 });
  assert.equal(room.who.results[0].elapsed, 1000);
}

function checkHintRotation() {
  assert.ok(Object.keys(whoCards).length >= 50);
  for (const hints of Object.values(whoCards)) assert.equal(new Set(hints).size, 3);
  const player = { id: "seat" };
  const room = { who: { cards: { seat: "אלברט איינשטיין" }, usedHints: {} } };
  const seen = new Set();
  for (let i = 0; i < 3; i++) {
    room.who.usedHints = {};
    whoGame.useHint(room, player, values => [...values]);
    seen.add(room.who.usedHints.seat);
  }
  assert.equal(seen.size, 3);
}

async function main() {
  checkExpandedContent();
  checkJudgeHandoff();
  compareGolfGuesses();
  checkWhoSmallRooms();
  checkWhoLateConfirmation();
  checkWhoPass();
  checkHintRotation();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "asimon-between-"));
  const realFetch = global.fetch;
  const url = "https://asimon.test/api/between";
  const filename = path.join(tmp, "stats.json");
  const store = fileStore(filename);
  const api = createApi({
    GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret",
    SESSION_SECRET: "test-only-key-at-least-thirty-two-characters", PUBLIC_ORIGIN: "https://asimon.test"
  }, store, memoryRooms(store, () => true, 15));
  let cookie;

  async function call(route, data, { seat, auth = false, status = 200, origin } = {}) {
    const response = await api(new Request(`${url}${route}`, {
      method: data === undefined ? "GET" : "POST", body: data === undefined ? undefined : JSON.stringify(data),
      headers: {
        ...(seat ? { authorization: `Bearer ${seat.token}` } : {}),
        ...(auth ? { cookie } : {}),
        ...(origin ? { origin } : {})
      }
    }));
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }

  try {
    const duo = await call("/create", { guest: true });
    const duoRoute = `/rooms/${duo.code}/action`;
    assert.equal((await call(duoRoute, { type: "start" }, { seat: duo, status: 409 })).error, "need_2");
    const second = await call("/join", { code: duo.code, guest: true });
    const duel = await call(duoRoute, { type: "start" }, { seat: duo });
    assert.equal(duel.phase, "topic");
    assert.equal(duel.players.length, 2);
    await call(duoRoute, { type: "leave" }, { seat: second });
    await call(duoRoute, { type: "leave" }, { seat: duo });

    const whoHost = await call("/create", { mode: "who", name: "מארח א" });
    const whoRoom = `/rooms/${whoHost.code}`;
    const whoAction = (seat, type, fields = {}, status = 200) =>
      call(`${whoRoom}/action`, { type, ...fields }, { seat, status });
    await whoAction(whoHost, "start", {}, 409);
    const whoSeats = [whoHost];
    for (let i = 1; i < 8; i++) {
      whoSeats.push(await call("/join", { code: whoHost.code, name: `אורח ${i}` }));
    }
    await whoAction(whoSeats[1], "mode", { mode: "between" }, 403);
    let whoState = await whoAction(whoHost, "start");
    assert.equal(whoState.mode, "who");
    const dealing = new Set();
    for (let i = 0; i < whoSeats.length; i++) {
      const actor = whoSeats[i];
      const witness = whoSeats[(i + 1) % whoSeats.length];
      const fields = { round: 1, turn: i + 1 };
      assert.equal(whoState.turn.identity, undefined);
      assert.equal(whoState.turn.number, i + 1);
      await whoAction(witness, "who-start", fields, 409);
      assert.equal(whoState.phase, "who-choose");
      const candidates = (await call(whoRoom, undefined, { seat: witness })).options;
      assert.equal(candidates.length, 10);
      assert.equal((await call(whoRoom, undefined, { seat: actor })).options, undefined);
      await whoAction(witness, "who-choose", { ...fields, identity: candidates[0] });
      const active = await call(whoRoom, undefined, { seat: actor });
      assert.equal(active.phase, "who-active");
      assert.equal(active.turn.id, active.me);
      assert.equal(active.turn.identity, undefined);
      assert.ok(active.deadline - active.now > 59_000 && active.deadline - active.now <= 60_000);
      if (i === 0) await whoAction(actor, "who-start", fields, 409);
      const seeCard = await call(whoRoom, undefined, { seat: witness });
      assert.equal(seeCard.phase, "who-active");
      assert.equal(seeCard.deadline, active.deadline);
      assert.ok(seeCard.turn.identity);
      assert.equal(seeCard.cards, undefined);
      dealing.add(seeCard.turn.identity);
      assert.equal((await call(whoRoom)).turn.identity, undefined);
      await whoAction(witness, "who-hint", fields, 409);
      await whoAction(actor, "who-solved", fields, 409);
      if (i === 0) {
        const hint = await whoAction(actor, "who-hint", fields);
        assert.ok(hint.hint);
        assert.equal((await whoAction(actor, "who-hint", fields)).hint, hint.hint);
        assert.equal((await call(whoRoom, undefined, { seat: witness })).hint, undefined);
      }
      const solved = await whoAction(witness, "who-solved", fields);
      assert.equal(solved.phase, "who-turn-result");
      assert.equal(solved.turn.identity, seeCard.turn.identity);
      assert.equal(typeof solved.turn.elapsed, "number");
      await whoAction(witness, "who-solved", fields, 409);
      whoState = await whoAction(witness, "who-continue", fields);
    }
    assert.equal(dealing.size, 8);
    assert.equal(whoState.phase, "who-reveal");
    assert.equal(whoState.places, 3);
    assert.equal(whoState.placements.length, 8);
    assert.deepEqual(whoState.placements.map(row => row.points),
      whoState.placements.map(({ place, hinted }) => Math.max(0, 4 - place - Number(hinted))));
    assert.equal((await call(whoRoom)).placements[0].identity, undefined);
    const switchLobby = await whoAction(whoHost, "who-lobby", { round: 1 });
    assert.equal(switchLobby.code, whoHost.code);
    assert.equal(switchLobby.players.length, 8);
    assert.equal(switchLobby.phase, "lobby");
    await whoAction(whoHost, "mode", { mode: "between" });
    assert.equal((await whoAction(whoHost, "start")).phase, "topic");

    const start = await api(new Request(`${url}/auth/google`));
    const target = new URL(start.headers.get("location"));
    assert.equal(start.status, 303);
    assert.equal(target.origin, "https://accounts.google.com");
    assert.equal(target.searchParams.get("code_challenge_method"), "S256");
    const stateCookie = start.headers.get("set-cookie").split(";")[0];
    const state = target.searchParams.get("state");
    const bad = await api(new Request(`${url}/auth/callback?code=test&state=wrong`, { headers: { cookie: stateCookie } }));
    assert.equal(bad.headers.get("location"), "/between?auth=failed");
    global.fetch = async (location, options) => {
      if (location === "https://oauth2.googleapis.com/token") {
        assert.ok(options.body.get("code_verifier"), "PKCE verifier accompanies the exchange");
        return Response.json({ access_token: "test-token" });
      }
      assert.equal(location, "https://openidconnect.googleapis.com/v1/userinfo");
      assert.equal(options.headers.authorization, "Bearer test-token");
      return Response.json({ sub: "1234" });
    };
    const callback = await api(new Request(`${url}/auth/callback?code=test&state=${state}`, { headers: { cookie: stateCookie } }));
    assert.equal(callback.headers.get("location"), "/between");
    cookie = callback.headers.get("set-cookie").match(/asimon_between=[^;]+/)[0];
    const gamesStart = await api(new Request(`${url}/auth/google?from=games`));
    const gamesState = new URL(gamesStart.headers.get("location")).searchParams.get("state");
    const gamesCookie = gamesStart.headers.get("set-cookie").split(";")[0];
    const gamesCallback = await api(new Request(`${url}/auth/callback?code=test&state=${gamesState}`, { headers: { cookie: gamesCookie } }));
    assert.equal(gamesCallback.headers.get("location"), "/games");
    const whoStart = await api(new Request(`${url}/auth/google?from=who&room=ABCD`));
    const whoOAuthState = new URL(whoStart.headers.get("location")).searchParams.get("state");
    const whoCookie = whoStart.headers.get("set-cookie").split(";")[0];
    const whoCallback = await api(new Request(`${url}/auth/callback?code=test&state=${whoOAuthState}`, { headers: { cookie: whoCookie } }));
    assert.equal(whoCallback.headers.get("location"), "/who?room=ABCD");
    global.fetch = realFetch;
    await call("/profile", { name: "נועה", face: "fox" }, { auth: true });
    assert.equal((await call("/session", undefined, { auth: true })).profile.name, "נועה");
    await call("/profile", { name: "בוט", face: "fox" }, { auth: true, origin: "https://other.test", status: 403 });

    const host = await call("/create", { name: "שם חד פעמי", face: "cat" }, { auth: true });
    const route = `/rooms/${host.code}`;
    const act = (seat, type, fields, status = 200) => call(`${route}/action`, { type, ...fields }, { seat, status });
    await act(host, "start", {}, 409);
    const seats = [host];
    for (let i = 1; i <= 7; i++) seats.push(await call("/join", { code: host.code, name: `חבר ${i}` }));
    await call("/join", { code: host.code, name: "חבר נוסף" }, { status: 409 });
    const ids = new Map();
    for (const seat of seats) ids.set((await call(route, undefined, { seat })).me, seat);
    const hostId = [...ids.keys()][0];
    await act(seats[1], "start", {}, 403);
    let lobby = await act(host, "start");
    assert.equal(lobby.phase, "topic");
    assert.equal(lobby.players[0].name, "נועה");
    assert.equal(lobby.players[0].face, "fox");
    const choosers = [];
    let firstFive = 0;

    for (let number = 1; number <= 10; number++) {
      assert.equal(lobby.round, number);
      choosers.push(lobby.chooser);
      const chooser = ids.get(lobby.chooser);
      await act(seats.find(seat => seat !== chooser), "topic", { topic: lobby.choices[0].key }, 403);
      const topic = lobby.choices.find(item => item.key === "room") || lobby.choices[0];
      const status = await act(chooser, "topic", { topic: topic.key });
      const item = questions.find(question => question.prompt === status.question.prompt);
      const answer = topic.key === "room" ? firstFive : item.answer;
      assert.equal(status.answer, undefined);
      await act(host, "guess", { number: -1, tier: 0 }, 400);
      const submitted = await act(host, "guess", { number: answer, tier: 0 });
      assert.deepEqual(submitted.entry, { number: answer, tier: 0 });
      await act(host, "guess", { number: answer, tier: 0 }, 409);
      const before = await call(route);
      assert.equal(before.entry, undefined);
      assert.equal(before.answer, undefined);
      assert.equal(before.results, undefined);
      assert.equal(before.roundWinners, undefined);
      assert.equal(JSON.stringify(before).includes(host.token), false);

      await Promise.all(seats.slice(1).map((seat, i) => act(seat, "guess", { number: answer + Number(i === 1), tier: i % 2 ? 2 : 1 })));
      let after = await call(route);
      if (number === 5) {
        assert.equal(after.phase, "tighten");
        assert.ok(after.hint);
        assert.equal(after.answer, undefined);
        await Promise.all(seats.slice(1).map((seat, i) => act(seat, "tighten", { shrink: i === 0 })));
        after = await call(route);
      }
      assert.equal(after.phase, "reveal");
      assert.equal(after.answer, answer);
      assert.equal(after.results.length, 8);
      assert.deepEqual(after.results.map(row => row.number), [answer, answer, answer + 1, answer, answer, answer, answer, answer]);
      assert.deepEqual(after.results.map(row => row.points), [3, number === 5 ? 3 : 2, 1, 2, 1, 2, 1, 2]);
      assert.deepEqual(after.results.map(row => row.exactBonus), [1, 1, 0, 1, 1, 1, 1, 1]);
      for (const row of after.results) assert.equal(row.total, row.points + row.exactBonus + row.bonus);
      if (number === 5) assert.equal(after.results[1].bonus, lobby.chooser === after.results[1].id ? 1 : 0);
      const hostRow = after.results.find(row => row.id === hostId);
      assert.equal(hostRow.bonus, lobby.chooser === hostId ? 1 : 0);
      const expectedWinners = number !== 5 || hostRow.bonus ? [hostId]
        : after.results[1].bonus ? [after.results[1].id] : [hostId, after.results[1].id];
      assert.deepEqual(after.roundWinners, expectedWinners);
      if (number <= 5) firstFive += after.results.reduce((sum, row) => sum + row.total, 0);
      lobby = await act(host, "next");
    }
    assert.equal(new Set(choosers.slice(0, 8)).size, 8);
    assert.equal(lobby.phase, "over");
    assert.deepEqual(lobby.winners, [hostId]);
    assert.deepEqual(lobby.reward, { xp: 60 });
    assert.equal((await call(route)).reward, undefined, "the TV does not see account rewards");
    await Promise.all([call(route), call(route), call(route)]);
    const { profile: saved, stats } = await call("/profile", undefined, { auth: true });
    assert.deepEqual(saved, { name: "נועה", face: "fox" });
    assert.deepEqual(stats.byGame, { between: { played: 1, wins: 1 } });
    assert.deepEqual(stats.progression, { xp: 100, level: 2, progress: 0, goal: 100 });
    assert.deepEqual((await call("/leaders?period=week")).leaders, [{ name: "נועה", face: "fox", wins: 1, played: 1 }]);
    const whoLeaders = (await call("/leaders?mode=who")).leaders;
    assert.equal(whoLeaders.length, 1);
    assert.equal(whoLeaders[0].wins, 1);
    assert.equal(whoLeaders[0].played, 1);
    assert.ok(["אורח 1", "אורח 2"].includes(whoLeaders[0].name));
    assert.deepEqual((await call("/leaders?mode=grid")).leaders, []);
    await call("/leaders?mode=unknown", undefined, { status: 400 });
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(filename, "utf8")).games).length, 2);
    const legacy = JSON.parse(fs.readFileSync(filename, "utf8"));
    delete Object.values(legacy.games)[0].mode;
    fs.writeFileSync(filename, JSON.stringify(legacy));
    assert.deepEqual((await fileStore(filename).stats("1234")).byGame, stats.byGame);
    assert.equal((await act(host, "again")).phase, "lobby");
    const logout = await api(new Request(`${url}/auth/logout`, { method: "POST", headers: { cookie } }));
    assert.match(logout.headers.get("set-cookie"), /Max-Age=0/);
    assert.equal(startDay("day", Date.parse("2026-11-14T22:30:00Z")), "2026-11-15");
    assert.equal(startDay("week", Date.parse("2026-11-14T21:30:00Z")), "2026-11-08");
    await testD1Store();
    console.log("Asimon rooms: Between scoring, Who Am I? card privacy and redeal, eight seats, mode switching, mock Google OAuth, profiles, D1 store and standings passed.");
  } finally {
    global.fetch = realFetch;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

async function testD1Store() {
  const calls = [];
  const d1 = d1Store({ accountId: "acc1", databaseId: "db1", apiToken: "tok1" }, async (target, init) => {
    assert.equal(target, "https://api.cloudflare.com/client/v4/accounts/acc1/d1/database/db1/query");
    assert.equal(init.headers.authorization, "Bearer tok1");
    const body = JSON.parse(init.body);
    calls.push(body);
    let results = [];
    if (body.sql.includes("FROM between_profiles WHERE id = ?")) results = [{ id: "u1", name: "נועה", face: "fox" }];
    else if (body.sql.includes("GROUP BY day, mode")) results = [{ day: "2026-12-05", mode: "between", played: 1, wins: 1 }];
    else if (body.sql.includes("ORDER BY ended DESC")) results = [{ score: 12, won: 1, day: "2026-12-05", mode: "between" }];
    else if (body.sql.includes("JOIN between_profiles p")) results = [{ name: "נועה", face: "fox", played: 1, wins: 1 }];
    return new Response(JSON.stringify({ success: true, result: [{ results }] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  });
  await d1.saveProfile({ id: "u1", name: "נועה", face: "fox" });
  assert.deepEqual(await d1.profile("u1"), { id: "u1", name: "נועה", face: "fox" });
  await d1.game("g1", Date.parse("2026-12-05T10:00:00Z"), [{ user: "u1", score: 12, won: true }], "between");
  const stats = await d1.stats("u1", Date.parse("2026-12-05T10:00:00Z"));
  assert.deepEqual(stats.byGame, { between: { played: 1, wins: 1 } });
  assert.equal(stats.recent[0].won, true);
  assert.deepEqual(await d1.leaders("week", Date.parse("2026-12-05T10:00:00Z")), [{ name: "נועה", face: "fox", played: 1, wins: 1 }]);
  assert.ok(calls[0].sql.includes("CREATE TABLE IF NOT EXISTS between_profiles"));
  assert.ok(calls.some(c => c.sql.includes("INSERT OR IGNORE INTO between_results")));

  const guestTmp = fs.mkdtempSync(path.join(os.tmpdir(), "asimon-guest-"));
  try {
    const guestStore = fileStore(path.join(guestTmp, "between.json"));
    const guestApi = createApi({ SESSION_SECRET: "test-only-key-at-least-thirty-two-characters" }, guestStore, memoryRooms(guestStore, () => true));
    const created = await guestApi(new Request("https://asimon.test/api/between/create", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "אורח", face: "owl" })
    }));
    assert.equal(created.status, 200);
    const guestCookie = created.headers.get("set-cookie").split(";")[0];
    assert.match(guestCookie, /^asimon_between_guest=/);
    const { profile, stats: guestStats } = await (await guestApi(new Request("https://asimon.test/api/between/profile", {
      headers: { cookie: guestCookie }
    }))).json();
    assert.deepEqual(profile, { name: "אורח", face: "owl" });
    assert.equal(guestStats.played, 0);
  } finally {
    fs.rmSync(guestTmp, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
