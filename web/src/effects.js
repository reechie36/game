/**
 * Visual effects: motion, particles, shake and the game-over collapse.
 *
 * Purely cosmetic. It reads the board and its events but never changes them.
 * All timing runs on an internal clock that stops while the game is paused.
 */

import { CELL, CELL_GAP, FALLING_RADIUS, ROW_LEN } from "./config.js";
import { letterColor, tierColor } from "./data.js";

export const FX_LEVELS = ["full", "reduced", "off"];

const MAX_PARTICLES = 350;
const ROW_STEP = CELL + CELL_GAP;
const POP_S = 0.24;
const WOBBLE_S = 0.4;
const STREAK_WINDOW_MS = 8000;
const STREAK_SEMITONES = [0, 2, 4, 5, 7, 9, 11, 12];
const CONFETTI = [[255, 215, 70], [235, 105, 45], [70, 175, 80], [50, 150, 190], [190, 60, 145]];
export const COLLAPSE_MS = 1200;

const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** 0 -> 1 with a small overshoot. */
export function easeOutBack(t) {
  const u = clamp01(t) - 1;
  return 1 + 2.7 * u * u * u + 1.7 * u * u;
}

export class Effects {
  /** @param shakeEl element moved by screen shake */
  constructor(shakeEl) {
    this.shakeEl = shakeEl;
    this.setting = "full";
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.reset();
  }

  /** The chosen setting, capped at "reduced" when the device asks for less motion. */
  get level() {
    return this.setting === "full" && this.reducedMotion.matches ? "reduced" : this.setting;
  }

  setLevel(level) {
    this.setting = FX_LEVELS.includes(level) ? level : "full";
  }

  reset() {
    this.time = 0;
    this.particles = [];
    this.debris = null; // tiles flying off after the game ends
    this.rows = new WeakMap(); // Row -> { y, offset }
    this.tiles = new WeakMap(); // Row -> per-column { type, at }
    this.births = new WeakMap(); // falling letter -> time first seen
    this.primed = false;
    this.topY = null;
    this.tilt = 0;
    this.lastDragX = null;
    this.heartPhase = 0;
    this.streak = 0;
    this.lastScoreAt = -Infinity;
    this.shakePower = 0;
    this.applyShake();
  }

  // -- per frame ----------------------------------------------------

  update(dt, board, dragged, now) {
    this.time += dt;
    this.trackRows(board, dt);

    // Lean into the direction of travel
    const vx = dragged && this.lastDragX !== null && dt > 0 ? (dragged.x - this.lastDragX) / dt : 0;
    this.lastDragX = dragged ? dragged.x : null;
    const lean = this.level === "full" ? Math.max(-0.35, Math.min(0.35, vx / 2200)) : 0;
    this.tilt += (lean - this.tilt) * Math.min(1, dt * 14);

    // Heartbeat: 80 bpm, rising to 170 as the grace period runs out
    if (board.grace_active) {
      const left = clamp01(board.grace_remaining_ms(now) / 10000);
      this.heartPhase = (this.heartPhase + (dt * (170 - 90 * left)) / 60) % 1;
    } else {
      this.heartPhase = 0;
    }

    for (const p of this.particles) {
      p.age += dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.spin * dt;
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
    this.updateDebris(dt);

    this.shakePower = Math.max(0, this.shakePower - dt * 26);
    this.applyShake();
  }

  /** Slide rows instead of letting them jump when the stack changes. */
  trackRows(board, dt) {
    const animate = this.primed && this.level !== "off";
    const decay = Math.exp(-dt * 13);
    board.rows.forEach((row, i) => {
      const y = board.row_top_y(i);
      let state = this.rows.get(row);
      if (!state) {
        state = { y, offset: animate ? ROW_STEP : 0 };
        this.rows.set(row, state);
      } else if (state.y !== y) {
        if (animate) state.offset += state.y - y;
        state.y = y;
      }
      state.offset = Math.abs(state.offset) < 0.3 ? 0 : state.offset * decay;
    });
    const top = board.stack_top_y();
    this.topY = this.topY === null || !animate ? top : top + (this.topY - top) * decay;
    this.primed = true;
  }

  rowOffset(row) {
    return this.rows.get(row)?.offset || 0;
  }

  // -- board events -------------------------------------------------

  consume(board, now) {
    for (const event of board.events) {
      if (event.type === "score") this.onScore(event, board, now);
      else if (event.type === "invalid") this.onInvalid(event);
      else if (event.type === "lost") this.onLost(event);
    }
    board.events.length = 0;
  }

  onScore({ row_index, start, end, tier, bingo, firstOfTier }, board, now) {
    const at = board.active_elapsed_ms(now);
    this.streak = at - this.lastScoreAt < STREAK_WINDOW_MS ? this.streak + 1 : 1;
    this.lastScoreAt = at;

    const color = tierColor(tier);
    const boost = 1 + tier * 0.22 + Math.min(this.streak - 1, 6) * 0.12;
    for (let col = start; col <= end; col++) {
      const rect = board.cell_rect(row_index, col);
      const x = rect.x + CELL / 2;
      const y = rect.y + CELL / 2;
      this.burst(x, y, color, 7 * boost, 170 * boost);
    }
    const midX = (board.cell_rect(row_index, start).x + board.cell_rect(row_index, end).x + CELL) / 2;
    const midY = board.row_top_y(row_index) + CELL / 2;
    if (tier >= 3 || bingo) this.ring(midX, midY, color, 90 + tier * 22);
    if (bingo) {
      this.shake(9);
    }
    if (bingo || firstOfTier) this.confetti(board.layout.width);
  }

  onInvalid({ row, start, end }) {
    for (let col = start; col <= end; col++) this.setTile(row, col, "wobble");
  }

  onLost({ x, y, letter }) {
    this.burst(x, y, letterColor(letter), 5, 70);
  }

  onPlace(row, col) {
    this.setTile(row, col, "pop");
  }

  /** Playback rate for score sounds: climbs a major scale during a streak. */
  streakRate() {
    const step = Math.max(0, Math.min(this.streak - 1, STREAK_SEMITONES.length - 1));
    return 2 ** (STREAK_SEMITONES[step] / 12);
  }

  // -- tiles and letters --------------------------------------------

  setTile(row, col, type) {
    if (this.level === "off") return;
    if (!this.tiles.has(row)) this.tiles.set(row, new Array(ROW_LEN).fill(null));
    this.tiles.get(row)[col] = { type, at: this.time };
  }

  /** { pop: 0..1 (1 = settled), dx } for a grid tile. */
  tileMotion(row, col) {
    const fx = this.tiles.get(row)?.[col];
    if (!fx) return STILL;
    const age = this.time - fx.at;
    if (fx.type === "pop" && age < POP_S) return { pop: age / POP_S, dx: 0 };
    if (fx.type === "wobble" && age < WOBBLE_S && this.level === "full") {
      return { pop: 1, dx: Math.sin(age * 48) * 6 * (1 - age / WOBBLE_S) };
    }
    return STILL;
  }

  /** Falling letters pop in when they first appear. */
  letterScale(letter) {
    if (this.level === "off") return 1;
    if (!this.births.has(letter)) this.births.set(letter, this.time);
    return 0.4 + 0.6 * easeOutBack((this.time - this.births.get(letter)) / 0.25);
  }

  // -- particles ----------------------------------------------------

  add(particle) {
    if (this.level === "off" || this.particles.length >= MAX_PARTICLES) return;
    this.particles.push({
      vx: 0, vy: 0, gravity: 0, rot: 0, spin: 0, age: 0, kind: "spark", ...particle,
    });
  }

  burst(x, y, color, count, speed) {
    const n = Math.round(this.level === "full" ? count : count * 0.35);
    for (let i = 0; i < n; i++) {
      const angle = Math.random() * Math.PI * 2;
      const v = speed * rand(0.35, 1.2);
      this.add({
        x: x + rand(-12, 12),
        y: y + rand(-12, 12),
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v - speed * 0.4,
        gravity: 520,
        size: rand(3, 8),
        rot: angle,
        spin: rand(-9, 9),
        life: rand(0.35, 0.75),
        color,
      });
    }
  }

  ring(x, y, color, size) {
    this.add({ kind: "ring", x, y, color, size, life: 0.45 });
  }

  confetti(width) {
    const n = this.level === "full" ? 110 : 30;
    for (let i = 0; i < n; i++) {
      this.add({
        kind: "confetti",
        x: rand(0, width),
        y: rand(-120, -10),
        vx: rand(-50, 50),
        vy: rand(140, 330),
        gravity: 130,
        size: rand(7, 13),
        rot: rand(0, 6),
        spin: rand(-8, 8),
        life: rand(1.4, 2.4),
        color: CONFETTI[i % CONFETTI.length],
      });
    }
  }

  // -- shake --------------------------------------------------------

  shake(power) {
    if (this.level === "full") this.shakePower = Math.max(this.shakePower, power);
  }

  applyShake() {
    const p = this.shakePower;
    const value = p > 0.2 ? `translate(${rand(-p, p).toFixed(1)}px, ${rand(-p, p).toFixed(1)}px)` : "";
    if (value !== this.shakeValue) {
      this.shakeValue = value;
      this.shakeEl.style.transform = value;
    }
  }

  // -- game over ----------------------------------------------------

  /**
   * Take the tiles off the board: they tumble down after a top-out and pop
   * one by one when time runs out. Returns how long to wait for it, in ms.
   */
  collapse(board) {
    const popping = board.end_reason === "time_up";
    if (this.level !== "full") return 0;
    this.debris = [];
    const add = (letter, value, x, y, tile, locked) => {
      this.debris.push({
        letter, value, x, y, tile, locked,
        vx: rand(-90, 90),
        vy: rand(-260, -60),
        rot: 0,
        spin: rand(-5, 5),
        delay: popping ? rand(0, 0.75) : rand(0, 0.25),
        popping,
      });
    };
    board.rows.forEach((row, r) => {
      for (let c = 0; c < ROW_LEN; c++) {
        if (row.scored_cols.has(c)) continue;
        const rect = board.cell_rect(r, c);
        add(row.cells[c], null, rect.x + CELL / 2, rect.y + CELL / 2, true, row.isLocked(c));
      }
    });
    for (const fl of board.falling) add(fl.letter, fl.value, fl.x, fl.y, false, false);
    if (!popping) this.shake(12);
    return COLLAPSE_MS;
  }

  updateDebris(dt) {
    if (!this.debris) return;
    this.debris = this.debris.filter((d) => {
      d.delay -= dt;
      if (d.delay > 0) return true;
      if (d.popping) {
        const color = d.letter ? letterColor(d.letter) : [120, 120, 140];
        this.burst(d.x, d.y, color, d.letter ? 8 : 2, 200);
        return false;
      }
      // Starts in slow motion, then gravity takes over
      d.speed = Math.min(1, (d.speed ?? 0.35) + dt);
      const step = dt * d.speed;
      d.vy += 1900 * step;
      d.x += d.vx * step;
      d.y += d.vy * step;
      d.rot += d.spin * step;
      return d.y < 900 + FALLING_RADIUS;
    });
  }
}

const STILL = { pop: 1, dx: 0 };
