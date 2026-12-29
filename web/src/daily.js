/**
 * The daily challenge: the same letters, places and bonus tiles for everyone,
 * changing at midnight UTC.
 *
 * Everything follows from the day number, using whole numbers only, so that
 * the database can work out the same letters and check scores against them
 * (see private.daily_* in tools/score_checks.template.sql).
 */

import { TIER_NAMES } from "./config.js";
import { CUMULATIVE_WEIGHTS, formatScore, LETTER_POOL, TOTAL_WEIGHT, WORD_TIERS } from "./data.js";

const DAY_MS = 86400000;
export const DAILY_SECONDS = 120;
export const ROLL_MAX = 2147483647;
export const TILE_CHANCE = Math.floor(ROLL_MAX * 0.025); // per second
export const TILE_DOUBLE = Math.floor(ROLL_MAX * 0.7); // the rest are 3x
/** A roll picks the letter after the last threshold it reaches. */
export const LETTER_THRESHOLDS = CUMULATIVE_WEIGHTS.slice(0, -1).map((weight) =>
  Math.floor((weight / TOTAL_WEIGHT) * ROLL_MAX)
);

/** Days since 1970 in UTC. */
export function today(time = Date.now()) {
  return Math.floor(time / DAY_MS);
}

export function dayLabel(day) {
  return new Date(day * DAY_MS).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** Endless rolls between 1 and ROLL_MAX - 1 (Lehmer generator). */
function rolls(day, stream) {
  let state = ((day * 10 + stream) * 69621) % ROLL_MAX;
  const next = () => (state = (state * 48271) % ROLL_MAX);
  next();
  next();
  next();
  return next;
}

export class DailyLetters {
  constructor(day) {
    this.letterRoll = rolls(day, 1);
    this.placeRoll = rolls(day, 2);
    this.tiles = []; // { second, value }, in order
    const tileRoll = rolls(day, 3);
    for (let second = 1; second <= DAILY_SECONDS; second++) {
      const falls = tileRoll() < TILE_CHANCE;
      const value = tileRoll() < TILE_DOUBLE ? 2 : 3;
      if (falls) this.tiles.push({ second, value });
    }
  }

  nextLetter() {
    const roll = this.letterRoll();
    return LETTER_POOL[LETTER_THRESHOLDS.filter((threshold) => threshold <= roll).length];
  }

  /** 0 to 1 across the screen. */
  nextPlace() {
    return this.placeRoll() / ROLL_MAX;
  }

  /** The bonus tile that is due, or null. */
  nextTile(elapsedMs) {
    return this.tiles[0]?.second * 1000 <= elapsedMs ? this.tiles.shift().value : null;
  }
}

const TIER_EMOJI = { 1: "🟥", 2: "🟧", 3: "🟨", 4: "🟩", 5: "💚", 6: "🟦", 7: "🟪", 8: "🌟" };

/** How many words of each rarity: { 1: 12, 3: 1 }. Enough to share, no spoilers. */
export function countTiers(wordLog) {
  const counts = {};
  for (const { word } of wordLog) {
    const tier = WORD_TIERS.get(word);
    counts[tier] = (counts[tier] || 0) + 1;
  }
  return counts;
}

export function shareText({ day, score, tiers, rank }, streak, url) {
  const words = Object.values(tiers).reduce((a, b) => a + b, 0);
  const rarities = Object.keys(TIER_NAMES)
    .filter((tier) => tiers[tier])
    .map((tier) => `${TIER_EMOJI[tier]}${tiers[tier]}`);
  return [
    `Shuffall Daily, ${dayLabel(day)}`,
    `${formatScore(score)} points, ${words} ${words === 1 ? "word" : "words"}${rank ? `, #${rank} so far` : ""}`,
    rarities.join(" "),
    streak > 1 ? `🔥 ${streak} day streak` : "",
    url,
  ]
    .filter(Boolean)
    .join("\n");
}
