/**
 * The line above the board: one thing to aim for at a time.
 *
 * Shown only where the screen has spare height (see fitLayout), so it never
 * takes space from the board.
 */

import { GAME_MODES, TIER_NAMES } from "./config.js";
import { formatScore, WORD_TIERS } from "./data.js";

const NOTE_MS = 5000;
const CLOSE_TO_GOAL = 3;

/** Points still needed to be ahead of a score, never shown as 0. */
const gap = (score, other) => formatScore(Math.max(0.1, other - score));

/**
 * @param rivals other players' best scores: [{ name, score }], highest first
 * @param best the player's own score to beat, 0 for none
 */
export function targetText({ mode, score, best, bestLabel, rivals }) {
  if (best > 0 && score <= best) return `${gap(score, best)} to beat ${bestLabel}`;
  if (mode === "daily") {
    if (!rivals.length) return "";
    return score > rivals[0].score ? "Ahead of everyone today!" : `${gap(score, rivals[0].score)} to beat #1`;
  }
  const next = rivals.filter((rival) => rival.score >= score).at(-1);
  if (next) return `${gap(score, next.score)} to pass ${next.name}`;
  if (rivals.length && score > 0) return "Ahead of everyone!";
  return best > 0 ? "New personal best!" : "";
}

/** One entry per other player, highest first. */
export function rivalsFrom(rows) {
  const best = new Map();
  for (const { client_id, player_name, score, is_me } of rows) {
    const points = Number(score);
    if (is_me || !(points > 0) || best.get(client_id)?.score >= points) continue;
    best.set(client_id, { name: String(player_name || "Unknown").slice(0, 16), score: points });
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

export class TargetStrip {
  constructor(wordBook) {
    this.wordBook = wordBook;
    this.el = document.getElementById("target-strip");
    this.start({ mode: "endless", best: 0, bestLabel: "" });
  }

  start({ mode, best, bestLabel }) {
    this.goal = { mode, best, bestLabel, rivals: [] };
    this.note = "";
    this.noteUntil = 0;
    this.show(this.fallback());
  }

  setRivals(rows) {
    this.goal.rivals = rivalsFrom(rows);
  }

  /** After a new word: mention a Word Book goal that is close or just reached. */
  onNewWord(word, now) {
    const tier = WORD_TIERS.get(word);
    const count = this.wordBook.found(tier).length;
    const total = this.wordBook.total(tier);
    const reached = count > 1 && this.wordBook.goal(count - 1, total) === count;
    const left = this.wordBook.goal(count, total) - count;
    if (reached) this.note = `${count} ${TIER_NAMES[tier]} words found!`;
    else if (left <= CLOSE_TO_GOAL) {
      this.note = `${left} more ${TIER_NAMES[tier]} ${left === 1 ? "word" : "words"} to reach ${count + left}`;
    } else return;
    this.noteUntil = now + NOTE_MS;
  }

  /** Something useful when there is no score to chase yet. */
  fallback() {
    const { label } = GAME_MODES[this.goal.mode];
    return this.goal.mode === "daily" ? "Same letters for everyone" : label;
  }

  update(score, now) {
    this.show(now < this.noteUntil ? this.note : targetText({ ...this.goal, score }) || this.fallback());
  }

  show(text) {
    if (this.el.textContent !== text) this.el.textContent = text;
  }
}
