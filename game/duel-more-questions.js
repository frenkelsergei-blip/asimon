"use strict";

const { createHash } = require("node:crypto");
const { groups, pairs } = require("./duel-facts");
const families = require("./duel-families");

function order(options, seed) {
  return options.map(option => ({
    option, key: createHash("sha256").update(seed + "\0" + option).digest("hex")
  })).sort((a, b) => a.key.localeCompare(b.key)).map(({ option }) => option);
}

function question(prompt, answer, alternatives) {
  return [prompt, answer, ...order(alternatives.filter(option => option !== answer), prompt).slice(0, 3)];
}

function alternatives(prompt, right, wrong) {
  const cards = [];
  const sets = new Set();
  for (let seed = 0; seed < 96 && cards.length < 16; seed++) {
    const hitCount = 2 + seed % (Math.min(4, right.length) - 1);
    const hits = order(right, prompt + seed).slice(0, hitCount);
    const misses = order(wrong, prompt + seed).slice(0, 6 - hits.length);
    const options = [...hits, ...misses];
    const key = JSON.stringify([...options].sort());
    if (sets.has(key)) continue;
    sets.add(key);
    cards.push([prompt, options, hits.map((_, index) => index)]);
  }
  return cards;
}

const categories = {};
const confidence = [];
for (const topic of Object.keys(groups)) {
  const cards = categories[topic] = [];
  for (const [prompt, choices, oneAnswer = true] of [...groups[topic], families[topic]]) {
    const labels = choices.map(([label]) => label);
    for (const [label, multiPrompt, members] of choices) {
      const right = members.split("|");
      const wrong = choices.filter(([other]) => other !== label).flatMap(([, , list]) => list.split("|"));
      if (oneAnswer) cards.push(...right.map(member => question(prompt.replace("%s", member), label, labels)));
      confidence.push(...alternatives(multiPrompt, right, wrong));
    }
  }
  for (const [prompt, clues] of pairs[topic]) {
    const entries = clues.split("|").map(clue => clue.split(":"));
    const options = Array.from(new Set(entries.map(([, answer]) => answer)));
    cards.push(...entries.map(([subject, answer]) => question(prompt.replace("%s", subject), answer, options)));
  }
}

// Number cards are checked by a rule so each mix uses exact, reproducible answers.
const numbers = Array.from({ length: 95 }, (_, i) => i + 6);
const rules = [
  ["אילו מספרים מתחלקים ב־5?", n => n % 5 === 0],
  ["אילו מספרים מתחלקים ב־7?", n => n % 7 === 0],
  ["אילו מספרים מתחלקים ב־9?", n => n % 9 === 0],
  ["אילו מספרים מתחלקים גם ב־2 וגם ב־3?", n => n % 6 === 0],
  ["אילו מספרים מתחלקים ב־4 אבל לא ב־8?", n => n % 4 === 0 && n % 8 !== 0],
  ["באילו מספרים סכום הספרות הוא 10?", n => Math.floor(n / 10) + n % 10 === 10],
  ["אילו מספרים נשארים זהים כשקוראים את הספרות מהסוף להתחלה?", n => n > 9 && Math.floor(n / 10) === n % 10],
  ["אילו מספרים מסתיימים בספרה 3 ומתחלקים ב־3?", n => n % 10 === 3 && n % 3 === 0]
];
for (const [prompt, rule] of rules) {
  confidence.push(...alternatives(prompt, numbers.filter(rule).map(String), numbers.filter(n => !rule(n)).map(String)));
}

module.exports = { categories, confidence };
