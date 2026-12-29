/** The pop-up that explains one word: rarity, points and meaning. */

import { TIER_MULTIPLIERS, TIER_NAMES } from "./config.js";
import { calculateWordScore, formatScore, tierColor, WORD_TIERS } from "./data.js";
import { lookUp, pageUrl } from "./meanings.js";

export class WordDialog {
  constructor() {
    const id = (name) => document.getElementById(name);
    this.dialog = id("word-dialog");
    this.title = id("word-dialog-title");
    this.rarity = id("word-dialog-rarity");
    this.body = id("word-dialog-body");
    this.source = id("word-dialog-source");
    id("btn-word-dialog-close").addEventListener("click", () => this.dialog.close());
    // A tap outside the box lands on the dialog element itself
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  close() {
    if (this.dialog.open) this.dialog.close();
  }

  async open(word) {
    const tier = WORD_TIERS.get(word);
    this.word = word;
    this.title.textContent = word.toUpperCase();
    this.rarity.textContent =
      `${TIER_NAMES[tier]} · x${TIER_MULTIPLIERS[tier]} · ${formatScore(calculateWordScore(word))} points`;
    this.dialog.style.setProperty("--tier", `rgb(${tierColor(tier).join(", ")})`);
    this.source.href = pageUrl(word);
    this.source.hidden = true;
    this.message("Looking it up…");
    if (!this.dialog.open) this.dialog.showModal();

    try {
      const entries = await lookUp(word);
      if (this.word !== word) return; // another word was opened meanwhile
      if (entries[0].senses.length) this.show(entries);
      else this.message("No short meaning found for this one.");
      this.source.hidden = false;
    } catch (err) {
      console.warn("Meaning lookup failed:", err);
      if (this.word !== word) return;
      this.message(
        navigator.onLine === false
          ? "Meanings need a connection."
          : "Couldn't load the meaning. Try again in a moment."
      );
    }
  }

  message(text) {
    const p = document.createElement("p");
    p.textContent = text;
    this.body.replaceChildren(p);
  }

  show(entries) {
    const parts = [];
    for (const { word, senses } of entries) {
      if (word !== this.word) {
        const heading = document.createElement("h3");
        heading.textContent = word.toUpperCase();
        parts.push(heading);
      }
      for (const { kind, text } of senses) {
        const p = document.createElement("p");
        const label = document.createElement("em");
        label.textContent = `${kind}: `;
        p.append(label, text);
        parts.push(p);
      }
    }
    this.body.replaceChildren(...parts);
  }
}
