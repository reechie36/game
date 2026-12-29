#!/usr/bin/env node
/**
 * Estimate how long Endless games last for players of different skill.
 *
 *   node web/tools/simulate.mjs [games per skill]
 *
 * Bots play the real Board with simulated time. They model reaction speed,
 * vocabulary and how often a possible word goes unnoticed. They are a rough
 * guide for comparing rule sets, not a stand-in for people.
 */

import fs from "node:fs";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { Board, MultiplierToken } from "../src/board.js";
import { GAME_MODES, ROW_LEN } from "../src/config.js";
import { loadWords, WORD_TIERS } from "../src/data.js";

const TICK_MS = 50;
const CAP_MIN = 30;

// think/move/confirm in ms; notice: share of possible words the player spots
export const SKILLS = {
  weak: { think: 3200, move: 1500, confirm: 700, maxTier: 1, maxLen: 4, notice: 0.02 },
  average: { think: 2000, move: 1050, confirm: 500, maxTier: 2, maxLen: 5, notice: 0.05 },
  strong: { think: 1100, move: 700, confirm: 350, maxTier: 4, maxLen: 7, notice: 0.15 },
};

const { pacing, ...base } = GAME_MODES.endless;
// Add candidates here to compare them
const RULES = {
  "Season 1": { ...base, difficulty_interval_ms: 60000, spawn_interval_ms: 1000, row_growth_interval_ms: 17500 },
  "Season 2": { ...base, pacing },
};

export const vocabularyFor = (skill) =>
  [...WORD_TIERS].filter(([w, t]) => t <= skill.maxTier && w.length <= skill.maxLen).map(([w]) => w);

export function playGame(rules, skill, vocabulary, mode = "endless", day = null) {
  const board = new Board(0, mode, undefined, day);
  board.mode_config = rules;
  let now = 0;
  const run = (ms) => {
    for (const end = now + ms; now < end && !board.game_over; ) {
      now += TICK_MS;
      board.update(TICK_MS / 1000, now);
      board.sound_events.length = board.events.length = 0;
    }
  };
  const jitter = (ms) => ms * (0.7 + Math.random() * 0.6);

  while (!board.game_over && now < CAP_MIN * 60000) {
    run(jitter(skill.think));

    // Work on the row closest to being cleared; words go in from the left
    const open = board.rows.filter((row) => row.resolution_phase === null);
    if (!open.length) continue;
    const row = open.reduce((a, b) => (b.scored_cols.size > a.scored_cols.size ? b : a));
    const start = row.scored_cols.size;
    const space = ROW_LEN - start;

    const have = {};
    for (const fl of board.falling) if (fl.letter) have[fl.letter] = (have[fl.letter] || 0) + 1;
    let best = null;
    for (const word of vocabulary) {
      if (word.length > space || (best && word.length <= best.length)) continue;
      const left = { ...have };
      if (![...word].every((l) => (left[l] = (left[l] || 0) - 1) >= 0)) continue;
      // Finishing the row is the obvious move, so it is easier to spot
      const chance = word.length === 1 ? 0.5 : skill.notice * (word.length === space ? 3 : 1);
      if (Math.random() < chance) best = word;
    }
    if (!best) continue;

    let placed = 0;
    for (const letter of best) {
      run(jitter(skill.move));
      let idx = -1;
      for (let wait = 0; wait < 12 && !board.game_over; wait++) {
        idx = board.falling.findIndex((fl) => fl.letter === letter);
        if (idx !== -1) break;
        run(250); // it sank; hope for another one
      }
      if (idx === -1) break;
      board.falling.splice(idx, 1);
      row.cells[start + placed++] = letter;
    }
    if (board.game_over) break;
    if (placed < best.length) {
      row.cells.fill(null, start, start + placed);
      continue;
    }
    run(jitter(skill.confirm));
    const idx = board.rows.indexOf(row);
    if (idx !== -1) board.try_clear_segment(idx, start, start + best.length - 1, now);
  }
  const minutes = board.active_elapsed_ms(now) / 60000;
  return { board, minutes, words: board.words_made, score: board.score };
}

async function worker() {
  await loadWords(JSON.parse(fs.readFileSync(new URL("../assets/words.json", import.meta.url))));
  const { rules, skill, games } = workerData;
  const s = SKILLS[skill];
  const vocabulary = vocabularyFor(s);
  const results = Array.from({ length: games }, () => {
    const { minutes, score } = playGame(RULES[rules], s, vocabulary);
    return { minutes, score };
  });
  parentPort.postMessage({ rules, skill, results });
}

async function main() {
  const games = Number(process.argv[2]) || 40;
  const jobs = Object.keys(RULES).flatMap((rules) => Object.keys(SKILLS).map((skill) => ({ rules, skill, games })));
  const table = {};
  const scoreTable = {};
  const next = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { results } = await new Promise((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { workerData: job });
        w.once("message", resolve);
        w.once("error", reject);
      });
      const minutes = results.map((r) => r.minutes).sort((a, b) => a - b);
      const at = (q) => minutes[Math.min(minutes.length - 1, Math.floor(q * minutes.length))].toFixed(1);
      const endless = minutes.filter((m) => m >= CAP_MIN).length;
      (table[job.rules] ||= {})[job.skill] =
        `${at(0.5)} (${at(0.1)}-${at(0.9)})${endless ? ` ${endless} never ended` : ""}`;
      const scores = results.map((r) => r.score).sort((a, b) => a - b);
      (scoreTable[job.rules] ||= {})[job.skill] = Math.round(scores[Math.floor(scores.length / 2)]);
    }
  };
  await Promise.all([next(), next(), next(), next()]);
  console.log(`Endless game length in minutes: median (10th-90th percentile), ${games} games each`);
  console.table(Object.fromEntries(Object.keys(RULES).map((r) => [r, table[r]])), Object.keys(SKILLS));
  console.log("Median score");
  console.table(Object.fromEntries(Object.keys(RULES).map((r) => [r, scoreTable[r]])), Object.keys(SKILLS));
}

if (!isMainThread) await worker();
else if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
