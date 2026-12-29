/** Draws the Word Book screen. */

import { TIER_MULTIPLIERS, TIER_NAMES } from "./config.js";
import { calculateWordScore, formatScore, tierColor, WORD_TIERS } from "./data.js";
import { betterWords, WORD_SETS } from "./wordbook.js";

const TIERS = Object.keys(TIER_NAMES).map(Number);
const MAX_SHOWN = 300;
export const TIER_EXAMPLES = {
  1: ["newly", "triple", "beta"],
  2: ["bison", "dove", "trooper"],
  3: ["trusty", "blatant", "nicest"],
  4: ["salvo", "trestle", "biopic"],
  5: ["dour", "bimodal", "hotdogs"],
  6: ["blared", "tritone", "humors"],
  7: ["doomy", "nereid", "hungers"],
  8: ["biddies", "nemeses", "humbugs"],
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const rgb = (color) => `rgb(${color.join(", ")})`;

export class WordBookView {
  /** @param onWord called with a word when it is tapped */
  constructor(book, onWord) {
    this.book = book;
    this.onWord = onWord;
    this.page = { tier: 1 }; // { tier } or { set }
    const id = (name) => document.getElementById(name);
    this.total = id("wordbook-total");
    this.tabs = id("wordbook-tabs");
    this.body = id("wordbook-body");
    this.search = id("wordbook-search");
    this.sort = id("wordbook-sort");
    this.status = id("wordbook-status");
    this.file = id("wordbook-file");

    this.results = id("results-words");
    this.renderGuide(id("rarity-guide"));

    this.search.addEventListener("input", () => this.renderBody());
    this.sort.addEventListener("change", () => this.renderBody());
    id("btn-wordbook-export").addEventListener("click", () => this.exportFile());
    id("btn-wordbook-import").addEventListener("click", () => this.file.click());
    this.file.addEventListener("change", () => this.importFile());
  }

  open() {
    this.search.value = "";
    this.status.textContent = "";
    this.render();
  }

  render() {
    this.renderTabs();
    this.renderBody();
  }

  renderTabs() {
    const { book, page } = this;
    this.total.textContent = book.size === 1 ? "1 word found" : `${book.size} words found`;
    this.tabs.replaceChildren(
      ...TIERS.map((tier) => {
        const count = book.found(tier).length;
        return this.tab(TIER_NAMES[tier], count, tierColor(tier), page.tier === tier, { tier });
      }),
      ...WORD_SETS.map((set) => {
        const words = book.setWords(set);
        const count = words.filter((w) => book.words.has(w)).length;
        return this.tab(set.name, `${count}/${words.length}`, null, page.set === set, { set });
      })
    );
  }

  tab(name, count, color, active, page) {
    const button = el("button", "wordbook-tab");
    button.type = "button";
    button.setAttribute("aria-pressed", String(active));
    if (color) button.style.setProperty("--tier", rgb(color));
    button.append(el("span", "", name), el("strong", "", String(count)));
    button.addEventListener("click", () => {
      this.page = page;
      this.search.value = "";
      this.render();
    });
    return button;
  }

  renderBody() {
    const query = this.search.value.trim().toLowerCase();
    if (query) this.renderSearch(query);
    else if (this.page.set) this.renderSet(this.page.set);
    else this.renderTier(this.page.tier);
  }

  renderSearch(query) {
    const words = [...this.book.words.keys()].filter((word) => word.includes(query));
    this.body.replaceChildren(
      el("p", "wordbook-about", `${words.length} found with "${query.toUpperCase()}"`),
      ...this.wordList(words)
    );
  }

  renderTier(tier) {
    const { book } = this;
    const words = book.found(tier);
    const total = [...WORD_TIERS.values()].filter((t) => t === tier).length;
    const parts = [
      el("p", "wordbook-about", `${TIER_NAMES[tier]} words score x${TIER_MULTIPLIERS[tier]}`),
      ...this.progress(words.length, book.goal(words.length, total), tierColor(tier)),
    ];
    if (!words.length) parts.push(el("p", "wordbook-empty", "None yet. Score one to add it here."));
    parts.push(...this.wordList(words));

    const hints = book.hints(tier);
    if (hints.length) {
      parts.push(el("h3", "wordbook-heading", "Almost there"));
      const list = el("ul", "wordbook-hints");
      for (const { word, from } of hints) {
        const item = el("li");
        const blanks = `${word[0].toUpperCase()}${" _".repeat(word.length - 1)}`;
        item.append(el("strong", "", blanks), el("span", "", `${from.toUpperCase()} + 1 letter`));
        list.append(item);
      }
      parts.push(list);
    }
    this.body.replaceChildren(...parts);
  }

  renderSet(set) {
    const { book } = this;
    const all = book.setWords(set);
    const words = [...book.words.keys()].filter(set.test);
    const missing = all.length - words.length;
    this.body.replaceChildren(
      el("p", "wordbook-about", set.about),
      ...this.progress(words.length, all.length, null),
      ...this.wordList(words),
      el("p", "wordbook-empty", missing ? `${missing} still to find` : "Set complete!")
    );
  }

  progress(count, goal, color) {
    const track = el("div", "wordbook-progress");
    if (color) track.style.setProperty("--tier", rgb(color));
    const bar = el("div");
    bar.style.width = `${Math.min(100, (count / goal) * 100)}%`;
    track.append(bar);
    return [track, el("p", "wordbook-goal", count >= goal ? `All ${goal} found` : `${count} of ${goal}`)];
  }

  /** A tappable word with a line of detail underneath. */
  wordItem(word, detail) {
    const item = el("li");
    const button = el("button", "word-card");
    button.type = "button";
    button.style.setProperty("--tier", rgb(tierColor(WORD_TIERS.get(word))));
    button.append(el("strong", "", word.toUpperCase()), el("span", "", detail));
    button.addEventListener("click", () => this.onWord(word));
    item.append(button);
    return item;
  }

  renderGuide(container) {
    container.append(
      ...TIERS.map((tier) => {
        const row = el("li");
        row.style.setProperty("--tier", rgb(tierColor(tier)));
        const examples = el("span", "guide-examples");
        TIER_EXAMPLES[tier].forEach((word) => {
          const button = el("button", "", word);
          button.type = "button";
          button.addEventListener("click", () => this.onWord(word));
          examples.append(button);
        });
        row.append(el("strong", "", `${TIER_NAMES[tier]} x${TIER_MULTIPLIERS[tier]}`), examples);
        return row;
      })
    );
  }

  /** Words of the finished game, rarest first, and what they could have been. */
  renderResults(board) {
    if (this.resultsBoard === board) return;
    this.resultsBoard = board;
    const parts = [];
    const better = betterWords(board.word_log.map(({ word }) => word));
    if (better.length) {
      const list = el("ul", "wordbook-words");
      for (const { word, from } of better) {
        const points = formatScore(calculateWordScore(word));
        list.append(this.wordItem(word, `${points} points, from ${from.toUpperCase()}`));
      }
      parts.push(el("h3", "wordbook-heading", "You could have made…"), list);
    }
    if (board.word_log.length) {
      const best = new Map();
      for (const { word, points } of board.word_log) best.set(word, Math.max(points, best.get(word) || 0));
      const byRarity = [...best].sort(
        ([a, pa], [b, pb]) => WORD_TIERS.get(b) - WORD_TIERS.get(a) || pb - pa
      );
      const list = el("ul", "wordbook-words");
      for (const [word, points] of byRarity) {
        list.append(this.wordItem(word, `${TIER_NAMES[WORD_TIERS.get(word)]} +${formatScore(points)}`));
      }
      parts.push(el("h3", "wordbook-heading", "Your words"), list);
      parts.push(el("p", "wordbook-empty", "Tap a word to see what it means."));
    }
    this.results.replaceChildren(...parts);
  }

  wordList(words) {
    if (!words.length) return [];
    const { book } = this;
    const sorted = {
      newest: () => [...words].reverse(),
      az: () => [...words].sort(),
      best: () => [...words].sort((a, b) => book.words.get(b).best - book.words.get(a).best),
    }[this.sort.value]();
    const list = el("ul", "wordbook-words");
    for (const word of sorted.slice(0, MAX_SHOWN)) {
      const { times, best } = book.words.get(word);
      list.append(this.wordItem(word, `best ${formatScore(best)}${times > 1 ? ` · ${times}x` : ""}`));
    }
    const parts = [list];
    if (words.length > MAX_SHOWN) {
      parts.push(el("p", "wordbook-empty", `Showing ${MAX_SHOWN} of ${words.length}. Search to find the rest.`));
    }
    return parts;
  }

  exportFile() {
    const url = URL.createObjectURL(new Blob([this.book.serialize()], { type: "application/json" }));
    const link = el("a");
    link.href = url;
    link.download = "shuffall-word-book.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    this.status.textContent = "Word Book exported.";
  }

  async importFile() {
    const [file] = this.file.files;
    this.file.value = ""; // allow picking the same file again
    if (!file) return;
    try {
      const added = this.book.importFrom(await file.text());
      this.render();
      this.status.textContent = added === 1 ? "1 new word added." : `${added} new words added.`;
    } catch (err) {
      console.warn("Word Book import failed:", err);
      this.status.textContent = "That file is not a Shuffall Word Book.";
    }
  }
}
