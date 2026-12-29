/**
 * Board state, word checking, and falling letter physics.
 * 1:1 port of Python letter_rise/board.py & models.py (pure logic, no DOM).
 */

import { DailyLetters } from "./daily.js";
import {
  BINGO_BONUS_MULTIPLIER,
  BOARD_BOTTOM_Y,
  BUFFER_LINE_Y,
  CELL,
  CELL_GAP,
  FALL_SPEED,
  FALLING_DIAMETER,
  FALLING_RADIUS,
  GRACE_PERIOD_MS,
  MAX_FALLING,
  MAX_MULTIPLIER_TOKENS,
  MULTIPLIER_SPAWN_CHANCE,
  MULTIPLIER_SPAWN_CHECK_MS,
  MIN_ROW_GROWTH_INTERVAL_MS,
  MIN_SPAWN_INTERVAL_MS,
  ROW_FLICKER_MS,
  ROW_GROWTH_INTERVAL_STEP_MS,
  GAME_MODES,
  LAYOUTS,
  ROW_HOLD_MS,
  ROW_LEN,
  SCORE_POPUP_MS,
  SCREEN_H,
  SPAWN_INTERVAL_STEP_MS,
  SPAWN_Y,
  TIER_MULTIPLIERS,
} from "./config.js";
import {
  LETTER_POINTS,
  randomLetter,
  WORD_SET,
  WORD_TIERS,
} from "./data.js";

/**
 * A single row of ROW_LEN cells. Index 0 = bottom-most row in the stack.
 */
export class Row {
  constructor() {
    this.cells = new Array(ROW_LEN).fill(null); // each entry: letter char (lowercase) or null
    this.multiplier_cols = new Map(); // columns with a 2x or 3x token
    this.hole_cols = new Set(); // columns freshly vacated (visual only)
    this.locked_cols = new Set();
    this.scored_cols = new Set();
    this.resolution_phase = null; // "hold" | "flicker" | null
    this.resolution_until = 0;
    this.resolution_range = null; // [start, end]
  }

  isFull() {
    return this.cells.every((c) => c !== null);
  }

  word() {
    return this.cells.map((c) => (c ? c : "?")).join("");
  }

  segmentWord(start, end) {
    return this.cells.slice(start, end + 1).join("");
  }

  isLocked(col) {
    return this.locked_cols.has(col);
  }
}

/**
 * A letter falling from the sky or being dragged.
 */
export class FallingLetter {
  constructor(letter, x, y) {
    this.letter = letter;
    this.x = x;
    this.y = y;
    this.dragging = false;
    this.origin = "fall"; // "fall" | "grid"
  }
}

export class MultiplierToken {
  constructor(value, x, y) {
    this.value = value;
    this.x = x;
    this.y = y;
    this.dragging = false;
    this.origin = "fall";
  }
}

/**
 * Transient score notification after a word is confirmed.
 */
export class ScorePopup {
  constructor(base_points, multiplier, points, tier, bingo, x, y, created_at, multiplier_values = []) {
    this.base_points = base_points;
    this.multiplier = multiplier;
    this.points = points;
    this.tier = tier;
    this.bingo = bingo;
    this.x = x;
    this.y = y;
    this.created_at = created_at;
    this.multiplier_values = multiplier_values;
    this.note = ""; // extra line, set by the Word Book
  }
}

/**
 * Main game board managing stack rows, falling letters, timers, and score.
 */
export class Board {
  /** `day` picks the letters of the daily challenge; see daily.js */
  constructor(now = 0, mode = "endless", layout = LAYOUTS.square, day = null) {
    this.day = day;
    this.daily = day === null ? null : new DailyLetters(day);
    this.layout = layout;
    this.mode = GAME_MODES[mode] ? mode : "endless";
    this.mode_config = GAME_MODES[this.mode];
    this.rows = [new Row()]; // start with one open row at the bottom
    this.falling = [];
    this.sound_events = [];
    this.events = []; // cosmetic: consumed by effects.js
    this.words_made = 0;
    this.word_log = []; // { word, points, multipliers } in playing order
    this.best_word = null; // { word, points }
    this.longest_word = "";
    this.score = 0;
    this.started_at = now;
    this.ended_at = null;
    this.paused_at = null;
    this.paused_ms = 0;
    this.last_spawn = this.started_at;
    this.last_multiplier_spawn_check = this.started_at;
    this.last_growth = this.started_at;
    this.grace_active = false;
    this.grace_end = 0;
    this.game_over = false;
    this.end_reason = null;
    this.score_popups = [];
    this.rarest_word_found = "";
  }

  // -- geometry -----------------------------------------------------

  /** Switch screen shape mid-game (e.g. phone rotation). */
  set_layout(layout) {
    if (layout === this.layout) return;
    const ratio = layout.width / this.layout.width;
    for (const fl of this.falling) fl.x *= ratio;
    this.layout = layout;
  }

  /**
   * Top y-coordinate of row idx (0 = bottom).
   */
  row_top_y(idx) {
    return BOARD_BOTTOM_Y - (idx + 1) * (CELL + CELL_GAP) + CELL_GAP;
  }

  /**
   * Top edge y-coordinate of the whole stack (smallest y = highest row).
   */
  stack_top_y() {
    return this.row_top_y(this.rows.length - 1);
  }

  /**
   * Return how close the stack is to the danger line, from 0 to 1.
   */
  danger_level() {
    const safe_height = BOARD_BOTTOM_Y - BUFFER_LINE_Y;
    const stack_height = BOARD_BOTTOM_Y - this.stack_top_y();
    return Math.max(0.0, Math.min(1.0, stack_height / safe_height));
  }

  /**
   * Bounding box of a cell in row_idx, col.
   */
  cell_rect(row_idx, col) {
    const x = this.layout.boardLeft + col * (CELL + CELL_GAP);
    const y = this.row_top_y(row_idx);
    return { x, y, width: CELL, height: CELL };
  }

  // -- growth / spawning ---------------------------------------------

  /** Current pacing for modes that define a curve, otherwise null. */
  pacing(now) {
    const curve = this.mode_config.pacing;
    if (!curve) return null;
    const minute = this.active_elapsed_ms(now) / 60000;
    const next = curve.findIndex((point) => point.minute > minute);
    if (next === -1) return curve[curve.length - 1];
    const a = curve[next - 1];
    const b = curve[next];
    const t = (minute - a.minute) / (b.minute - a.minute);
    const between = (key) => a[key] + (b[key] - a[key]) * t;
    return {
      row_ms: between("row_ms"),
      spawn_ms: between("spawn_ms"),
      fall_speed: between("fall_speed"),
    };
  }

  difficulty_steps(now) {
    return Math.floor(this.active_elapsed_ms(now) / this.mode_config.difficulty_interval_ms);
  }

  active_elapsed_ms(now) {
    const endTime = this.ended_at !== null ? this.ended_at : now;
    let pausedMs = this.paused_ms;
    if (this.paused_at !== null) {
      pausedMs += now - this.paused_at;
    }
    return Math.max(0, endTime - this.started_at - pausedMs);
  }

  pause(now) {
    if (this.paused_at === null) {
      this.paused_at = now;
    }
  }

  resume(now) {
    if (this.paused_at === null) return;
    const pauseDuration = now - this.paused_at;
    this.paused_ms += pauseDuration;
    this.last_spawn += pauseDuration;
    this.last_growth += pauseDuration;
    if (this.grace_active) {
      this.grace_end += pauseDuration;
    }
    this.paused_at = null;
  }

  spawn_interval(now) {
    const pacing = this.pacing(now);
    if (pacing) return pacing.spawn_ms;
    return Math.max(
      MIN_SPAWN_INTERVAL_MS,
      this.mode_config.spawn_interval_ms - this.difficulty_steps(now) * SPAWN_INTERVAL_STEP_MS
    );
  }

  row_growth_interval(now) {
    const pacing = this.pacing(now);
    if (pacing) return pacing.row_ms;
    return Math.max(
      MIN_ROW_GROWTH_INTERVAL_MS,
      this.mode_config.row_growth_interval_ms - this.difficulty_steps(now) * ROW_GROWTH_INTERVAL_STEP_MS
    );
  }

  maybe_grow(now) {
    if (this.grace_active) return;
    if (now - this.last_growth >= this.row_growth_interval(now)) {
      this.last_growth = now;
      this.rows.unshift(new Row());
      this.sound_events.push("grow");
    }
  }

  maybe_spawn(now) {
    if (this.falling.length >= MAX_FALLING) return;
    if (now - this.last_spawn < this.spawn_interval(now)) return;
    this.last_spawn = now;
    const minX = Math.floor(CELL / 2);
    const maxX = this.layout.width - Math.floor(CELL / 2);
    const place = this.daily ? this.daily.nextPlace() : Math.random();
    const x = Math.floor(place * (maxX - minX + 1)) + minX;
    const letter = this.daily ? this.daily.nextLetter() : randomLetter();
    this.falling.push(new FallingLetter(letter, x, SPAWN_Y));
  }

  maybe_spawn_multiplier(now) {
    const tokenCount = this.falling.filter((fl) => fl instanceof MultiplierToken).length;
    if (tokenCount >= MAX_MULTIPLIER_TOKENS) return;
    let value;
    if (this.daily) {
      value = this.daily.nextTile(this.active_elapsed_ms(now));
      if (!value) return;
    } else {
      if (now - this.last_multiplier_spawn_check < MULTIPLIER_SPAWN_CHECK_MS) return;
      this.last_multiplier_spawn_check = now;
      if (Math.random() >= MULTIPLIER_SPAWN_CHANCE) return;
      value = Math.random() < 0.7 ? 2 : 3;
    }
    const minX = Math.floor(CELL / 2);
    const maxX = this.layout.width - Math.floor(CELL / 2);
    const x = Math.floor(Math.random() * (maxX - minX + 1)) + minX;
    this.falling.push(new MultiplierToken(value, x, SPAWN_Y));
  }

  separate_falling_letters() {
    for (let iter = 0; iter < 12; iter++) {
      for (let index = 0; index < this.falling.length; index++) {
        const first = this.falling[index];
        for (let next = index + 1; next < this.falling.length; next++) {
          const second = this.falling[next];
          const dx = second.x - first.x;
          const dy = second.y - first.y;
          const distance = Math.hypot(dx, dy);
          if (distance >= FALLING_DIAMETER) continue;

          let push_x, push_y;
          if (distance === 0) {
            push_x = FALLING_DIAMETER;
            push_y = 0.0;
          } else {
            push_x = (dx / distance) * (FALLING_DIAMETER - distance);
            push_y = (dy / distance) * (FALLING_DIAMETER - distance);
          }

          if (first.dragging) {
            second.x += push_x;
            second.y += push_y;
          } else if (second.dragging) {
            first.x -= push_x;
            first.y -= push_y;
          } else {
            first.x -= push_x / 2;
            first.y -= push_y / 2;
            second.x += push_x / 2;
            second.y += push_y / 2;
          }

          first.x = Math.max(FALLING_RADIUS, Math.min(this.layout.width - FALLING_RADIUS, first.x));
          second.x = Math.max(FALLING_RADIUS, Math.min(this.layout.width - FALLING_RADIUS, second.x));
        }
      }
    }
  }

  // -- per-frame update -------------------------------------------------

  update(dt, now) {
    if (this.game_over) return;

    const timeExpired = this.is_time_expired(now);
    if (!timeExpired) {
      this.maybe_grow(now);
      this.maybe_spawn(now);
      this.maybe_spawn_multiplier(now);
    }
    this.update_row_resolutions(now);
    this.score_popups = this.score_popups.filter(
      (popup) => now - popup.created_at < SCORE_POPUP_MS
    );

    // Without a pacing curve, fall speed eases down as the stack rises
    const rows_up = Math.max(0, this.rows.length - 3);
    const speed = this.pacing(now)?.fall_speed ?? Math.max(28.0, FALL_SPEED - rows_up * 3.0);

    const top_y = this.stack_top_y();
    const still_falling = [];
    for (const fl of this.falling) {
      if (fl.dragging) {
        still_falling.push(fl);
        continue;
      }
      fl.y += speed * dt;
      if (fl.y >= top_y - 4 + FALLING_DIAMETER || fl.y >= SCREEN_H) {
        this.events.push({ type: "lost", x: fl.x, y: fl.y, letter: fl.letter });
        continue; // Vanished
      }
      still_falling.push(fl);
    }
    this.falling = still_falling;
    this.separate_falling_letters();

    this.update_grace_period(now, top_y);

    if (timeExpired && !this.has_active_resolution()) {
      this.game_over = true;
      this.ended_at = now;
      this.end_reason = "time_up";
      this.sound_events.push("game_over");
    }
  }

  update_grace_period(now, top_y = null) {
    if (top_y === null) {
      top_y = this.stack_top_y();
    }
    const in_danger = top_y <= BUFFER_LINE_Y;
    if (in_danger && !this.grace_active) {
      this.grace_active = true;
      this.grace_end = now + GRACE_PERIOD_MS;
      this.last_growth = now;
      this.sound_events.push("warning");
    } else if (!in_danger && this.grace_active) {
      this.grace_active = false;
      this.grace_end = 0;
    }

    if (this.grace_active && now >= this.grace_end) {
      this.game_over = true;
      this.ended_at = now;
      this.end_reason = "top_out";
      this.sound_events.push("game_over");
    }
  }

  elapsed_seconds(now) {
    return Math.floor(this.active_elapsed_ms(now) / 1000);
  }

  time_remaining_seconds(now) {
    if (this.mode_config.time_limit_ms === null) return null;
    return Math.max(0, Math.ceil((this.mode_config.time_limit_ms - this.active_elapsed_ms(now)) / 1000));
  }

  is_time_expired(now) {
    return this.mode_config.time_limit_ms !== null
      && this.active_elapsed_ms(now) >= this.mode_config.time_limit_ms;
  }

  has_active_resolution() {
    return this.rows.some((row) => row.resolution_phase !== null);
  }

  grace_remaining_ms(now) {
    const reference_time = this.paused_at !== null ? this.paused_at : now;
    return Math.max(0, this.grace_end - reference_time);
  }

  on_row_cleared(now) {
    if (this.grace_active) {
      this.grace_end = now + GRACE_PERIOD_MS;
    }
  }

  update_row_resolutions(now) {
    for (const row of [...this.rows]) {
      if (row.resolution_phase === "hold" && now >= row.resolution_until) {
        row.resolution_phase = "flicker";
        row.resolution_until = now + ROW_FLICKER_MS;
      } else if (row.resolution_phase === "flicker" && now >= row.resolution_until) {
        this.finish_row_resolution(row, now);
      }
    }
  }

  finish_row_resolution(row, now) {
    const [start, end] = row.resolution_range;
    const word = row.segmentWord(start, end);
    row.resolution_phase = null;
    row.resolution_until = 0;
    row.resolution_range = null;

    if (WORD_SET.has(word)) {
      const tier = WORD_TIERS.get(word) || 1;
      const multiplier = TIER_MULTIPLIERS[tier] || 1.0;
      let base_points = 0;
      for (const letter of word.toUpperCase()) {
        base_points += LETTER_POINTS[letter] || 1;
      }
      let points = base_points * multiplier;
      const multiplier_values = [];
      for (let col = start; col <= end; col++) {
        if (row.multiplier_cols.has(col)) multiplier_values.push(row.multiplier_cols.get(col));
      }
      for (const value of multiplier_values) points *= value;
      const bingo = word.length === ROW_LEN;
      if (bingo) {
        points *= BINGO_BONUS_MULTIPLIER;
      }
      this.score += points;

      const currentRarestTier = WORD_TIERS.get(this.rarest_word_found) || 0;
      if (tier > currentRarestTier) {
        this.rarest_word_found = word;
      }

      const row_index = this.rows.indexOf(row);
      this.words_made += 1;
      this.word_log.push({ word, points, multipliers: multiplier_values });
      if (!this.best_word || points > this.best_word.points) this.best_word = { word, points };
      if (word.length > this.longest_word.length) this.longest_word = word;
      this.score_popups.push(
        new ScorePopup(
          base_points,
          multiplier,
          points,
          tier,
          bingo,
          this.layout.boardLeft + ((start + end + 1) * CELL + (start + end) * CELL_GAP) / 2,
          this.row_top_y(row_index) + CELL / 2,
          now,
          multiplier_values
        )
      );
      const popup = this.score_popups[this.score_popups.length - 1];
      this.events.push({ type: "score", row_index, start, end, tier, bingo, word, points, popup });

      for (let col = start; col <= end; col++) {
        row.cells[col] = null;
        row.multiplier_cols.delete(col);
        row.hole_cols.add(col);
        row.scored_cols.add(col);
      }

      this.unlock_adjacent_locked_cells(row, start, end);
      this.on_row_cleared(now);
      this.sound_events.push(bingo ? "bingo" : "success");

      if (row.scored_cols.size === ROW_LEN) {
        row.hole_cols.clear();
        const removeIdx = this.rows.indexOf(row);
        if (removeIdx !== -1) {
          this.rows.splice(removeIdx, 1);
        }
      }
    } else {
      for (let col = start; col <= end; col++) {
        row.locked_cols.add(col);
      }
      this.events.push({ type: "invalid", row, start, end });
      this.sound_events.push("error");
    }
  }

  unlock_adjacent_locked_cells(row, start, end) {
    let left = start - 1;
    while (left >= 0 && row.locked_cols.has(left)) {
      row.locked_cols.delete(left);
      left -= 1;
    }

    let right = end + 1;
    while (right < ROW_LEN && row.locked_cols.has(right)) {
      row.locked_cols.delete(right);
      right += 1;
    }
  }

  // -- word checking -------------------------------------------------

  try_clear_segment(row_idx, start, end, now) {
    const row = this.rows[row_idx];
    if (!row) return;
    if (row.resolution_phase !== null) return;
    for (let col = start; col <= end; col++) {
      if (
        row.cells[col] === null ||
        row.isLocked(col) ||
        row.scored_cols.has(col)
      ) {
        return;
      }
    }
    row.resolution_phase = "hold";
    row.resolution_until = now + ROW_HOLD_MS;
    row.resolution_range = [start, end];
    this.sound_events.push("confirm");
  }
}
