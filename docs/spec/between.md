# אסימון · בין לבין

Between is a Hebrew numeric trivia game on the same Node server as the classic
game. Its phone route is `/between`, and `/between/tv?room=ABCD` has a read-only
living-room view. The TV shows the question and who has locked a range. It sees
the correct number and private ranges when the server reveals them.

## Rules

- A room starts with two to eight players and runs ten questions. The first
  chooser is randomized, then the turn rotates. The chooser has 16 seconds to
  select one of three topics. The first offered topic is the timeout default.
- Each player has 35 seconds to lock a whole-number guess and an inclusive range.
  The three half-widths are set per question. Ranges start at zero or higher.
  A narrow hit pays 3, a medium hit 2 and a broad hit 1. A miss or missing guess
  pays zero. More than one player can earn the same score.
- Guessing the exact number adds 1 point at any tier. The topic chooser earns
  another point if their tier points plus any exact-guess point match the highest
  positive score before the chooser bonus. This includes a shared lead.
- The round goes to whoever earns the most points including both bonuses. Ties
  are shared. If all players miss, the round has no winner.
- In round five, a hint lets a player with a medium or broad range tighten by
  one tier without moving the center. Round eight offers a room-memory question
  about the sum of points earned in the first five rounds.
- The highest total after question ten wins. Ties at a positive score are shared.
  The host may advance a reveal early, or the room advances after 24 seconds.

## Storage and hosting

The existing `asimon` Docker web service on Render serves both modes. It uses a
single instance because active rooms live in the process. Guests get a temporary
room seat. All four games in `/games` share the same Google account, nickname,
character and progression. The profile applies when finding an opponent,
opening a room or accepting an invitation. A signed-in player can complete a
game against guests and earn progress.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Internal Render PostgreSQL URL. Place PostgreSQL in the web service's region. |
| `PUBLIC_ORIGIN` | Canonical origin, e.g. `https://asimon.onrender.com`. |
| `GOOGLE_CLIENT_ID` | Google OAuth web application client ID. |
| `GOOGLE_CLIENT_SECRET` | Matching secret. Set in Render. |
| `SESSION_SECRET` | Random secret of at least 32 characters. Set in Render. |
| `BETWEEN_DATA_FILE` | Optional JSON path for local development or a persistent mount. |

Register `https://asimon.onrender.com/api/between/auth/callback` as an authorized
redirect URI for that Google web application. The server uses the Google subject
identifier and stores the player's chosen nickname and character. The schema and
question bank initialize on the first database-backed request. By default, local
development stores accounts and results in `.data/between.json`; Google needs its
OAuth configuration, and on Render also needs a configured persistent store.
Existing results keep their scores and are classified as Between. They also
contribute to progression.

`game/between.test.js` exercises the ten-round flow, eight seats, the chooser
bonus, public and private views, the Google callback with a mocked provider, and
leaderboard deduplication. `game/duel.test.js` covers per-game stats, challenge
rewards, completed spoken rounds and the weekly reset.
