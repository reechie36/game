/**
 * The Word Book: every word the player has scored, kept in localStorage.
 *
 * Stored as { v: 1, words: { word: [times, bestPoints] } }. Keys stay in the
 * order words were found, which is what "newest first" relies on.
 */

import { calculateWordScore, WORD_TIERS } from "./data.js";
import { isSuggestable } from "./wordfilter.js";

const STORAGE_KEY = "shuffall_word_book";
const GOALS = [10, 25, 50, 100, 250, 500, 1000, 2500];
const MAX_HINTS = 6;

/** Collections small enough to finish. */
export const WORD_SETS = [
  { id: "two", name: "Two letters", about: "Every two-letter word", test: (w) => w.length === 2 },
  { id: "noU", name: "Q without U", about: "Q with no U after it", test: (w) => /q(?!u)/.test(w) },
  {
    id: "noVowel",
    name: "No vowels",
    about: "No A, E, I, O, U or Y",
    test: (w) => w.length > 1 && !/[aeiouy]/.test(w),
  },
  {
    id: "vowels",
    name: "Vowel rush",
    about: "Up to five letters, at least four of them vowels",
    test: (w) => w.length <= 5 && (w.match(/[aeiou]/g) || []).length >= 4,
  },
  {
    id: "mirror",
    name: "Mirrors",
    about: "Five letters or more, the same backwards",
    test: (w) => w.length >= 5 && w === [...w].reverse().join(""),
  },
  {
    id: "power",
    name: "Tiny but mighty",
    about: "Up to three letters with J, Q, X or Z",
    test: (w) => w.length <= 3 && /[jqxz]/.test(w),
  },
];

const signature = (letters) => [...letters].sort().join("");
let bySignature = null;

/** Every word that uses exactly these letters, in any order. */
export function wordsWithLetters(letters) {
  if (!bySignature) {
    bySignature = new Map();
    for (const word of WORD_TIERS.keys()) {
      const key = signature(word);
      if (bySignature.has(key)) bySignature.get(key).push(word);
      else bySignature.set(key, [word]);
    }
  }
  return bySignature.get(signature(letters)) || [];
}

/**
 * Rarer, better scoring words hidden in the ones just played: the same letters,
 * or all but one of them. At most one per played word: [{ word, from, gain }].
 */
export function betterWords(played, limit = 3) {
  const taken = new Set(played);
  const found = [];
  for (const from of taken) {
    if (from.length < 3) continue;
    const letterSets = [from, ...[...from].map((_, i) => from.slice(0, i) + from.slice(i + 1))];
    let best = null;
    for (const letters of letterSets) {
      for (const word of wordsWithLetters(letters)) {
        if (taken.has(word) || WORD_TIERS.get(word) <= WORD_TIERS.get(from)) continue;
        const gain = calculateWordScore(word) - calculateWordScore(from);
        if (gain <= 0 || (best && gain <= best.gain) || !isSuggestable(word)) continue;
        best = { word, from, gain };
      }
    }
    if (best) {
      found.push(best);
      taken.add(best.word);
    }
  }
  return found.sort((a, b) => b.gain - a.gain).slice(0, limit);
}

function parse(text) {
  const words = new Map();
  const data = JSON.parse(text);
  if (data?.v !== 1 || !data.words || typeof data.words !== "object") {
    throw new Error("Not a Word Book file");
  }
  for (const [word, entry] of Object.entries(data.words)) {
    const [times, best] = Array.isArray(entry) ? entry : [];
    // Ignore anything that is not a word of this game
    if (!WORD_TIERS.has(word) || !(times > 0) || !(best >= 0)) continue;
    words.set(word, { times: Math.floor(times), best: Number(best) });
  }
  return words;
}

export class WordBook {
  constructor() {
    this.load();
    // Another tab found something
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY) this.load();
    });
  }

  load() {
    this.words = new Map();
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) this.words = parse(saved);
    } catch (err) {
      console.warn("Could not read the Word Book:", err);
    }
  }

  serialize() {
    const words = {};
    for (const [word, { times, best }] of this.words) words[word] = [times, best];
    return JSON.stringify({ v: 1, words });
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, this.serialize());
      return true;
    } catch (err) {
      console.warn("Could not save the Word Book:", err);
      return false;
    }
  }

  /** Add a scored word. Returns whether it, or its rarity, is a first. */
  record(word, points) {
    const best = Math.round(points * 100) / 100;
    const known = this.words.get(word);
    const tier = WORD_TIERS.get(word);
    const firstOfTier = !known && this.found(tier).length === 0;
    if (known) {
      known.times += 1;
      known.best = Math.max(known.best, best);
    } else {
      this.words.set(word, { times: 1, best });
    }
    this.save();
    return { isNew: !known, firstOfTier };
  }

  /** Merge an exported file. Returns how many words were new. */
  importFrom(text) {
    let added = 0;
    for (const [word, entry] of parse(text)) {
      const known = this.words.get(word);
      if (known) {
        // Not a sum: importing the same file twice must change nothing
        known.times = Math.max(known.times, entry.times);
        known.best = Math.max(known.best, entry.best);
      } else {
        this.words.set(word, entry);
        added += 1;
      }
    }
    if (!this.save()) throw new Error("This device has no room to save the words");
    return added;
  }

  get size() {
    return this.words.size;
  }

  /** Found words of one rarity, oldest first. */
  found(tier) {
    return [...this.words.keys()].filter((word) => WORD_TIERS.get(word) === tier);
  }

  /** How many words of one rarity exist. */
  total(tier) {
    if (!this.totals) {
      this.totals = {};
      for (const t of WORD_TIERS.values()) this.totals[t] = (this.totals[t] || 0) + 1;
    }
    return this.totals[tier] || 0;
  }

  /** The next small milestone rather than a discouraging total. */
  goal(count, total) {
    return Math.min(GOALS.find((goal) => goal > count) ?? total, total);
  }

  setWords(set) {
    this.setCache ||= new Map();
    if (!this.setCache.has(set.id)) {
      this.setCache.set(set.id, [...WORD_TIERS.keys()].filter(set.test).sort());
    }
    return this.setCache.get(set.id);
  }

  /**
   * Missing words of a rarity that are one letter away from a found word,
   * newest finds first: [{ word, from }].
   */
  hints(tier) {
    const hints = [];
    const seen = new Set();
    for (const from of [...this.words.keys()].reverse()) {
      if (from.length < 2) continue;
      for (const extra of "abcdefghijklmnopqrstuvwxyz") {
        for (const word of wordsWithLetters(from + extra)) {
          if (WORD_TIERS.get(word) !== tier || this.words.has(word) || seen.has(word)) continue;
          if (!isSuggestable(word)) continue;
          seen.add(word);
          hints.push({ word, from });
          if (hints.length === MAX_HINTS) return hints;
          break; // variety: one hint per added letter
        }
      }
    }
    return hints;
  }
}
