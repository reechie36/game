#!/usr/bin/env node
/**
 * Write supabase/002_score_checks.sql from the game's own rules.
 *
 *   node web/tools/generate_score_sql.mjs
 *
 * Run it again, and run the result in Supabase, whenever the word list,
 * scoring, Endless pacing or ENDLESS_SEASON changes. test_score_sql.mjs fails
 * if the file is out of date.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Board } from "../src/board.js";
import { BINGO_BONUS_MULTIPLIER, ENDLESS_SEASON, ROW_LEN } from "../src/config.js";
import { calculateWordScore, LETTER_POOL, loadWords, WORD_TIERS } from "../src/data.js";
import { LETTER_THRESHOLDS, ROLL_MAX, TILE_CHANCE, TILE_DOUBLE } from "../src/daily.js";
import { BLOCKED_NAMES } from "../src/profile.js";

export const SQL_FILE = fileURLToPath(new URL("../../supabase/002_score_checks.sql", import.meta.url));
const TEMPLATE = new URL("./score_checks.template.sql", import.meta.url);
const STEP_MS = 10000;

/** Most letters that can have fallen by the end of each 10 second step. */
function letterBudget(mode, steps) {
  const board = new Board(0, mode);
  const budget = [];
  let fallen = 0;
  let next = board.spawn_interval(0);
  for (let step = 1; step <= steps; step++) {
    while (next <= step * STEP_MS) {
      fallen += 1;
      next += board.spawn_interval(next);
    }
    budget.push(fallen + 3); // rounding
  }
  return budget;
}

/** Words grouped by rarity and points, before any 2x or 3x tiles. */
function wordRows() {
  const groups = new Map();
  for (const [word, tier] of WORD_TIERS) {
    const bonus = word.length === ROW_LEN ? BINGO_BONUS_MULTIPLIER : 1;
    const key = `${tier}, ${Math.round(calculateWordScore(word) * bonus * 100) / 100}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(word);
  }
  return [...groups].map(([key, words]) => `  (${key}, '${words.sort().join(",")}')`).join(",\n");
}

export async function generate() {
  await loadWords(JSON.parse(fs.readFileSync(new URL("../assets/words.json", import.meta.url))));
  const values = {
    WORDS: wordRows(),
    WORD_COUNT: WORD_TIERS.size,
    SEASON: ENDLESS_SEASON,
    ENDLESS_BUDGET: letterBudget("endless", 360).join(","), // one hour
    TIME_BUDGET: letterBudget("time_attack", 12).join(","), // two minutes
    ROLL_MAX,
    TILE_CHANCE,
    TILE_DOUBLE,
    LETTER_POOL: LETTER_POOL.join(""),
    LETTER_THRESHOLDS: LETTER_THRESHOLDS.join(","),
    BLOCKED: BLOCKED_NAMES.map((name) => `'${name}'`).join(", "),
  };
  return fs.readFileSync(TEMPLATE, "utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`Unknown placeholder ${key}`);
    return values[key];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(SQL_FILE, await generate());
  console.log(`Wrote ${SQL_FILE} (${Math.round(fs.statSync(SQL_FILE).size / 1024)} KB)`);
}
