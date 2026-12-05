"use strict";

const { randomInt } = require("node:crypto");
const engine = require("./between");
const duel = require("./duel");
const { auth } = require("./between-auth");
const { matchXP } = require("./progression");

function json(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers }
  });
}

async function readObject(request) {
  if (!request.body) return {};
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8192) {
      await reader.cancel();
      throw new engine.GameError("bad_request", 413);
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    const parsed = JSON.parse(text + decoder.decode());
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch { /* map malformed JSON to a single client error */ }
  throw new engine.GameError("bad_request", 400);
}

function failure(error) {
  if (error instanceof engine.GameError) return json({ error: error.message }, error.status);
  console.error("Between request failed:", error.message);
  return json({ error: "server_error" }, 500);
}

function publicProfile(profile) {
  return profile && { name: profile.name, face: profile.face };
}

function matchEntries(room, players) {
  if (room.format === "solo" || players.length < 2) return [];
  if (room.forfeit || room.phase === "duel-over" && room.duel.reason) return [];
  const spokenRound = room.phase === "who-reveal";
  if (spokenRound && room.who.order.length !== room.who.results.length) return [];
  const winners = spokenRound ? [room.who.placements[0]?.id]
    : room.phase === "duel-over" ? room.duel.winners : engine.winners(room);
  const points = spokenRound ? new Map(room.who.placements.map(row => [row.id, row.points])) : null;
  return players.filter(seat => seat.user).map(seat => ({
    user: seat.user, score: points ? points.get(seat.id) ?? 0 : seat.score, won: winners.includes(seat.id)
  }));
}

async function operate(room, operation, store, save) {
  const now = Date.now();
  if (!room || now - room.changedAt >= engine.idleMs) throw new engine.GameError("no_room", 404);
  const { op, data, token, profile } = operation;
  const privateState = duel.usesRoom(room) || room.mode === "auction" || room.format !== "invite";
  if (room.format === "quick" && room.phase === "lobby" && now - room.changedAt >= duel.matchIdleMs) {
    throw new engine.GameError("no_room", 404);
  }
  if (op === "join") {
    if (room.format !== "invite") throw new engine.GameError("no_room", 404);
    const seat = engine.addPlayer(room, data, profile, now);
    await save(room);
    return seat;
  }

  const player = engine.sessionPlayer(room, token);
  if ((op === "action" || token || privateState) && !player) throw new engine.GameError("no_seat", 404);
  const needsBank = room.mode === "between" && (room.phase !== "lobby" ||
    op === "action" && data.type !== "leave");
  const bank = needsBank ? await store.bank() : null;
  let dirty = false;
  if (privateState) {
    dirty = engine.refreshPlayer(room, player, now);
    dirty = engine.offline(room, player, now) || engine.advance(room, bank, now) || dirty;
  } else {
    dirty = engine.advance(room, bank, now);
    if (player) dirty = engine.refreshPlayer(room, player, now) || dirty;
  }
  const saveResult = async (players = room.players) => {
    if (!["over", "duel-over", "who-reveal"].includes(room.phase) || room.finalized) return;
    // A final reveal can settle as a player leaves. Keep its original roster
    // until the write succeeds so a retry uses the same result.
    room.matchEntries ??= matchEntries(room, players);
    if (room.matchEntries.length) await store.game(room.gameId, room.finishedAt, room.matchEntries, room.mode);
    room.finalized = true;
  };
  if (dirty) await save(room);
  await saveResult();
  if (op === "action") {
    const beforeLeave = data.type === "leave" ? room.players : undefined;
    engine.action(room, player, data, bank, now);
    await save(room.players.length ? room : null);
    await saveResult(room.phase === "who-reveal" ? room.players : beforeLeave);
  }
  if (op === "action" && data.type === "leave") return { ok: true };
  const state = engine.view(room, player, now);
  const result = player?.user && room.matchEntries?.find(row => row.user === player.user);
  if (result) state.reward = { xp: matchXP(1, Number(result.won)) };
  return state;
}

function memoryRooms(store, allowed, maxRooms) {
  const rooms = new Map();
  const pending = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [code, room] of rooms) {
      const idle = room.format === "quick" && room.phase === "lobby" ? duel.matchIdleMs : engine.idleMs;
      if (now - room.changedAt >= idle && !pending.has(code)) rooms.delete(code);
    }
  };
  return {
    async create(data, profile, request) {
      const mode = data.mode ?? "between";
      const format = data.format ?? "invite";
      if (!engine.modes.includes(mode)) throw new engine.GameError("mode_invalid", 400);
      if (!["invite", "quick", "solo"].includes(format) || mode === "auction" && format !== "invite") {
        throw new engine.GameError("mode_invalid", 400);
      }
      if (format !== "invite" && (typeof data.requestId !== "string" || !/^[a-f0-9]{32}$/.test(data.requestId))) {
        throw new engine.GameError("bad_request", 400);
      }
      sweep();
      if (format !== "invite") {
        // Matching and starting run synchronously so two arrivals cannot claim the same seat.
        for (const room of rooms.values()) {
          if (room.mode !== mode || room.format !== format) continue;
          const existing = room.players.find(player => player.requestId === data.requestId && player.user === (profile?.id ?? null));
          if (existing) return { code: room.code, token: existing.token };
        }
      }
      if (format === "quick") {
        for (const room of rooms.values()) {
          if (room.mode !== mode || room.format !== format || room.phase !== "lobby") continue;
          if (Date.now() - room.changedAt >= duel.matchIdleMs) continue;
          if (profile && room.players.some(player => player.user === profile.id)) continue;
          const now = Date.now();
          const seat = engine.addPlayer(room, data, profile, now);
          engine.sessionPlayer(room, seat.token).requestId = data.requestId;
          engine.startOpenPlay(room, now);
          return seat;
        }
      }
      if (!allowed(request)) throw new engine.GameError("slow_down", 429);
      if (rooms.size >= maxRooms) throw new engine.GameError("busy", 503);
      let code;
      do { code = engine.makeCode(); } while (rooms.has(code));
      const now = Date.now();
      const room = engine.makeRoom(code, now, mode, format);
      const seat = engine.addPlayer(room, data, profile, now);
      if (format !== "invite") engine.sessionPlayer(room, seat.token).requestId = data.requestId;
      if (format === "solo") engine.startOpenPlay(room, now);
      rooms.set(code, room);
      return seat;
    },
    async call(code, operation) {
      const next = (pending.get(code) || Promise.resolve()).catch(() => {}).then(() =>
        operate(rooms.get(code), operation, store, room => {
          if (room) rooms.set(code, room);
          else rooms.delete(code);
        }));
      pending.set(code, next);
      try { return await next; }
      finally { if (pending.get(code) === next) pending.delete(code); }
    }
  };
}

function createApi(env, store, rooms) {
  const google = auth(env);
  return async function handle(request) {
    const url = new URL(request.url);
    const path = url.pathname.slice("/api/between".length);
    const method = request.method;
    try {
      if (method === "POST" && request.headers.has("origin") && request.headers.get("origin") !== url.origin) {
        throw new engine.GameError("bad_request", 403);
      }
      const user = google.user(request);
      if (path === "/session" && method === "GET") {
        return json({ google: google.enabled, profile: user ? publicProfile(await store.profile(user)) : null,
          shareOrigin: request.headers.get("x-asimon-share-origin") || url.origin });
      }
      if (path === "/auth/google" && method === "GET" && google.enabled) return google.start(request);
      if (path === "/auth/callback" && method === "GET" && google.enabled) {
        return google.finish(request, async id => {
          await store.saveProfile({ id, name: `שחקן ${randomInt(1000, 10000)}`, face: "fox" }, true);
        });
      }
      if (path === "/auth/logout" && method === "POST") return json({ ok: true }, 200, { "set-cookie": google.logout(request) });
      if (path === "/profile" && (method === "GET" || method === "POST")) {
        const accountId = user || google.guest(request);
        if (!accountId) throw new engine.GameError("sign_in", 401);
        if (method === "POST") {
          const data = await readObject(request);
          const name = engine.nickname(data.name);
          if (!name || !engine.faces.includes(data.face)) throw new engine.GameError("profile_invalid", 400);
          await store.saveProfile({ id: accountId, name, face: data.face });
        }
        const [profile, stats] = await Promise.all([store.profile(accountId), store.stats(accountId)]);
        return json({ profile: publicProfile(profile), stats });
      }
      if (path === "/leaders" && method === "GET") {
        const period = url.searchParams.get("period") === "week" ? "week" : "day";
        const mode = url.searchParams.get("mode") ?? "between";
        if (mode !== "all" && !engine.modes.includes(mode)) throw new engine.GameError("mode_invalid", 400);
        return json({ period, mode, leaders: await store.leaders(period, Date.now(), mode) });
      }
      if ((path === "/create" || path === "/join") && method === "POST") {
        const data = await readObject(request);
        let profile = user && !data.guest ? await store.profile(user) : null;
        let headers = {};
        if (!user && !data.guest) {
          const guestName = engine.nickname(data.name);
          if (guestName || (path === "/create" && data.format === "quick")) {
            const ensured = google.ensureGuest(request);
            if (ensured.setCookie) headers = { "set-cookie": ensured.setCookie };
            const existing = await store.profile(ensured.id);
            const face = engine.faces.includes(data.face) ? data.face : existing?.face || engine.faces[randomInt(0, engine.faces.length)];
            const name = guestName || existing?.name || `אורח ${randomInt(100, 1000)}`;
            profile = { id: ensured.id, name, face };
            await store.saveProfile(profile, !guestName);
          }
        }
        if (path === "/create") return json(await rooms.create(data, profile, request), 200, headers);
        const code = String(data.code || "").toUpperCase();
        if (!/^[A-Z0-9]{4}$/.test(code)) throw new engine.GameError("no_room", 404);
        return json(await rooms.call(code, { op: "join", data, profile }), 200, headers);
      }
      const match = /^\/rooms\/([A-Z0-9]{4})(\/action)?$/.exec(path);
      if (match && method === (match[2] ? "POST" : "GET")) {
        const token = request.headers.get("authorization")?.match(/^Bearer ([\w-]+)$/)?.[1];
        const operation = match[2] ? { op: "action", token, data: await readObject(request) } : { op: "view", token };
        return json(await rooms.call(match[1], operation));
      }
      return json({ error: "not_found" }, 404);
    } catch (error) { return failure(error); }
  };
}

module.exports = { createApi, memoryRooms, operate, json, failure };
