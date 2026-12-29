import { letterColor } from "./data.js";

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

export class MenuBackground {
  constructor(container, count = 30) {
    this.container = container;
    if (!container) return;

    for (let index = 0; index < count; index++) {
      const letter = document.createElement("span");
      letter.className = "menu-rain-letter";
      letter.textContent = LETTERS[Math.floor(Math.random() * LETTERS.length)];
      // Same colours as in the game
      letter.style.setProperty("--ink", `rgb(${letterColor(letter.textContent).join(", ")})`);
      letter.style.setProperty("--x", `${Math.random() * 100}%`);
      letter.style.setProperty("--delay", `${-Math.random() * 12}s`);
      letter.style.setProperty("--duration", `${9 + Math.random() * 9}s`);
      letter.style.setProperty("--drift", `${-45 + Math.random() * 90}px`);
      letter.style.setProperty("--size", `${20 + Math.random() * 34}px`);
      letter.style.setProperty("--rest", `${15 + Math.random() * 90}vh`); // when motion is off
      container.appendChild(letter);
    }
  }
}