"use strict";

const calendar = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit"
});
const xpPerLevel = 100;
const challenges = [
  { id: "daily-play", period: "day", goal: 3, xp: 30, measure: day => day.played },
  { id: "daily-win", period: "day", goal: 1, xp: 40, measure: day => day.wins },
  { id: "weekly-variety", period: "week", goal: 2, xp: 60, measure: modes => modes.size }
];

function dayKey(timestamp) {
  const parts = Object.fromEntries(calendar.formatToParts(timestamp).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function weekOf(day) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
}

function startDay(period, timestamp) {
  const day = dayKey(timestamp);
  return period === "day" ? day : weekOf(day);
}

function matchXP(played, wins) {
  return 20 * played + 40 * wins;
}

function addCounts(groups, key, played, wins) {
  const counts = groups[key] ||= { played: 0, wins: 0 };
  counts.played += played;
  counts.wins += wins;
}

function summarize(groups, recent, now) {
  const today = dayKey(now);
  const thisWeek = weekOf(today);
  const byGame = {};
  const days = {};
  const weeks = {};
  let played = 0;
  let wins = 0;
  for (const row of groups) {
    played += row.played;
    wins += row.wins;
    addCounts(byGame, row.mode, row.played, row.wins);
    addCounts(days, row.day, row.played, row.wins);
    const modes = weeks[weekOf(row.day)] ||= new Set();
    modes.add(row.mode);
  }

  // Rebuilding from completed games makes challenge rewards idempotent, including
  // games saved before progression existed.
  let xp = matchXP(played, wins);
  const currentChallenges = challenges.map(({ id, period, goal, xp: reward, measure }) => {
    const history = period === "day" ? days : weeks;
    const current = history[period === "day" ? today : thisWeek];
    xp += reward * Object.values(history).filter(value => measure(value) >= goal).length;
    return { id, period, goal, xp: reward, progress: current ? Math.min(goal, measure(current)) : 0 };
  });
  return {
    played, wins, byGame, recent,
    progression: { xp, level: 1 + Math.floor(xp / xpPerLevel), progress: xp % xpPerLevel, goal: xpPerLevel },
    challenges: currentChallenges
  };
}

module.exports = { dayKey, startDay, matchXP, summarize };
