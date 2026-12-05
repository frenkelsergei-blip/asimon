"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { questions } = require("./between-questions");
const { dayKey, startDay, summarize } = require("./progression");
const activeQuestionIds = new Set(questions.map(question => question.id));

function fileStore(filename) {
  let data;
  function get() {
    if (!data) {
      try { data = JSON.parse(fs.readFileSync(filename, "utf8")); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        data = { users: {}, games: {} };
      }
    }
    return data;
  }

  function save(next) {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    const temp = `${filename}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(temp, filename);
    data = next;
  }

  return {
    async bank() { return questions; },
    async profile(id) { return Object.hasOwn(get().users, id) ? get().users[id] : null; },
    async saveProfile(profile, newOnly = false) {
      if (newOnly && Object.hasOwn(get().users, profile.id)) return;
      const next = { ...get(), users: { ...get().users, [profile.id]: profile } };
      save(next);
    },
    async game(id, timestamp, entries, mode = "between") {
      if (Object.hasOwn(get().games, id)) return;
      const day = dayKey(timestamp);
      save({ ...get(), games: { ...get().games, [id]: { timestamp, day, mode, entries } } });
    },
    async stats(id, now = Date.now()) {
      const groups = new Map();
      const rows = [];
      for (const [gameId, { timestamp, day, mode = "between", entries }] of Object.entries(get().games)) {
        const entry = entries.find(row => row.user === id);
        if (!entry) continue;
        const { score, won } = entry;
        const key = `${day}:${mode}`;
        if (!groups.has(key)) groups.set(key, { day, mode, played: 0, wins: 0 });
        const counts = groups.get(key);
        counts.played++;
        if (won) counts.wins++;
        rows.push({ gameId, timestamp, score, won: !!won, day, mode });
      }
      const recent = rows.sort((a, b) => b.timestamp - a.timestamp || a.gameId.localeCompare(b.gameId))
        .slice(0, 10).map(({ score, won, day, mode }) => ({ score, won, day, mode }));
      return summarize(groups.values(), recent, now);
    },
    async leaders(period, now, mode = "between") {
      const minimum = startDay(period, now);
      const maximum = dayKey(now);
      const scores = new Map();
      for (const game of Object.values(get().games)) {
        if (game.day < minimum || game.day > maximum || mode !== "all" && (game.mode ?? "between") !== mode) continue;
        for (const row of game.entries) {
          if (!scores.has(row.user)) scores.set(row.user, { played: 0, wins: 0 });
          const counts = scores.get(row.user);
          counts.played++;
          if (row.won) counts.wins++;
        }
      }
      return [...scores.entries()].flatMap(([id, counts]) => {
        const profile = get().users[id];
        return profile && counts.wins ? [{ id, name: profile.name, face: profile.face, ...counts }] : [];
      }).sort((a, b) => b.wins - a.wins || Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)) || a.id.localeCompare(b.id))
        .slice(0, 50).map(({ name, face, played, wins }) => ({ name, face, played, wins }));
    }
  };
}

function postgresStore(connectionString) {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString, max: 4, connectionTimeoutMillis: 5_000 });
  pool.on("error", error => { console.error("Between database connection:", error.code || "disconnected"); });
  let ready;
  let cachedBank;

  async function query(sql, parameters) {
    if (!ready) {
      ready = pool.query(`
        CREATE TABLE IF NOT EXISTS between_profiles (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, face TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS between_results (
          game UUID NOT NULL, player TEXT REFERENCES between_profiles(id), score INTEGER NOT NULL,
          won BOOLEAN NOT NULL, ended BIGINT NOT NULL, day TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'between', PRIMARY KEY (game, player)
        );
        ALTER TABLE between_results ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'between';
        CREATE INDEX IF NOT EXISTS between_by_player ON between_results (player, ended DESC);
        CREATE INDEX IF NOT EXISTS between_results_period ON between_results (day, mode);
        CREATE TABLE IF NOT EXISTS between_questions (
          id TEXT PRIMARY KEY, content JSONB NOT NULL
        );
      `).then(() => pool.query(`
        INSERT INTO between_questions (id, content)
        SELECT question ->> 'id', question
        FROM jsonb_array_elements($1::jsonb) AS question
        ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content
      `, [JSON.stringify(questions)])).catch(error => { ready = null; throw error; });
    }
    await ready;
    return pool.query(sql, parameters);
  }

  return {
    async bank() {
      if (!cachedBank) {
        const { rows } = await query("SELECT content FROM between_questions ORDER BY id");
        // Old records may remain in the database for historical rooms; retired
        // questions must not re-enter the deal when a bank is refreshed.
        cachedBank = rows.map(row => row.content).filter(question => activeQuestionIds.has(question.id));
      }
      return cachedBank;
    },
    async profile(id) {
      const { rows } = await query("SELECT id, name, face FROM between_profiles WHERE id = $1", [id]);
      return rows[0] || null;
    },
    saveProfile({ id, name, face }, newOnly = false) {
      return query(`INSERT INTO between_profiles (id, name, face) VALUES ($1, $2, $3)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, face = excluded.face WHERE NOT $4::boolean`, [id, name, face, newOnly]);
    },
    game(id, timestamp, entries, mode = "between") {
      return query(`INSERT INTO between_results (game, player, score, won, ended, day, mode)
        SELECT $1, x."user", x.score, x.won, $2, $3, $5
        FROM jsonb_to_recordset($4::jsonb) AS x("user" TEXT, score INTEGER, won BOOLEAN)
        ON CONFLICT (game, player) DO NOTHING`, [id, timestamp, dayKey(timestamp), JSON.stringify(entries), mode]);
    },
    async stats(id, now = Date.now()) {
      const { rows: [result] } = await query(`SELECT
        (SELECT json_agg(grouped) FROM (
          SELECT day, mode, COUNT(*)::int AS played, COUNT(*) FILTER (WHERE won)::int AS wins
          FROM between_results WHERE player = $1 GROUP BY day, mode
        ) grouped) AS groups,
        (SELECT json_agg(json_build_object('score', score, 'won', won, 'day', day, 'mode', mode)
          ORDER BY ended DESC, game) FROM (
          SELECT score, won, day, mode, ended, game FROM between_results
          WHERE player = $1 ORDER BY ended DESC, game LIMIT 10
        ) latest) AS recent`, [id]);
      return summarize(result.groups || [], result.recent || [], now);
    },
    async leaders(period, now, mode = "between") {
      const { rows } = await query(`SELECT p.name, p.face, COUNT(*)::int AS played, COUNT(*) FILTER (WHERE r.won)::int AS wins
        FROM between_results r JOIN between_profiles p ON p.id = r.player
        WHERE r.day BETWEEN $1 AND $2 AND ($3 = 'all' OR r.mode = $3)
        GROUP BY p.id HAVING bool_or(r.won) ORDER BY wins DESC, p.name COLLATE "C", p.id LIMIT 50`,
      [startDay(period, now), dayKey(now), mode]);
      return rows;
    }
  };
}

function d1Store({ accountId, databaseId, apiToken }, fetchFn = fetch) {
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  let ready;

  async function execute(sql, params = []) {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(10_000)
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload?.success) {
      const detail = payload?.errors?.[0]?.message || `HTTP ${response.status}`;
      throw new Error(`Cloudflare D1 error: ${detail}`);
    }
    return payload.result?.[0]?.results || [];
  }

  async function query(sql, params = []) {
    if (!ready) {
      ready = execute(`
        CREATE TABLE IF NOT EXISTS between_profiles (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, face TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS between_results (
          game TEXT NOT NULL, player TEXT REFERENCES between_profiles(id), score INTEGER NOT NULL,
          won INTEGER NOT NULL, ended INTEGER NOT NULL, day TEXT NOT NULL,
          mode TEXT NOT NULL DEFAULT 'between', PRIMARY KEY (game, player)
        );
        CREATE INDEX IF NOT EXISTS between_by_player ON between_results (player, ended DESC);
        CREATE INDEX IF NOT EXISTS between_results_period ON between_results (day, mode);
      `).catch(error => { ready = null; throw error; });
    }
    await ready;
    return execute(sql, params);
  }

  return {
    async bank() { return questions; },
    async profile(id) {
      const rows = await query("SELECT id, name, face FROM between_profiles WHERE id = ?", [id]);
      return rows[0] || null;
    },
    async saveProfile({ id, name, face }, newOnly = false) {
      const sql = newOnly
        ? "INSERT OR IGNORE INTO between_profiles (id, name, face) VALUES (?, ?, ?)"
        : "INSERT INTO between_profiles (id, name, face) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, face = excluded.face";
      await query(sql, [id, name, face]);
    },
    async game(id, timestamp, entries, mode = "between") {
      if (!entries.length) return;
      const day = dayKey(timestamp);
      const placeholders = entries.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ");
      const params = entries.flatMap(entry => [id, entry.user, entry.score, entry.won ? 1 : 0, timestamp, day, mode]);
      await query(
        `INSERT OR IGNORE INTO between_results (game, player, score, won, ended, day, mode) VALUES ${placeholders}`,
        params
      );
    },
    async stats(id, now = Date.now()) {
      const [groups, recentRows] = await Promise.all([
        query(
          "SELECT day, mode, COUNT(*) AS played, SUM(CASE WHEN won != 0 THEN 1 ELSE 0 END) AS wins FROM between_results WHERE player = ? GROUP BY day, mode",
          [id]
        ),
        query(
          "SELECT score, won, day, mode FROM between_results WHERE player = ? ORDER BY ended DESC, game ASC LIMIT 10",
          [id]
        )
      ]);
      const recent = recentRows.map(({ score, won, day, mode }) => ({ score, won: !!won, day, mode }));
      return summarize(groups, recent, now);
    },
    async leaders(period, now, mode = "between") {
      return query(
        `SELECT p.name, p.face, COUNT(*) AS played, SUM(CASE WHEN r.won != 0 THEN 1 ELSE 0 END) AS wins
         FROM between_results r JOIN between_profiles p ON p.id = r.player
         WHERE r.day BETWEEN ? AND ? AND (? = 'all' OR r.mode = ?)
         GROUP BY p.id HAVING MAX(r.won) > 0
         ORDER BY wins DESC, p.name COLLATE BINARY ASC, p.id ASC LIMIT 50`,
        [startDay(period, now), dayKey(now), mode, mode]
      );
    }
  };
}

module.exports = { fileStore, postgresStore, d1Store, dayKey, startDay };
