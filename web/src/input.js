/**
 * Pointer (mouse & touch) and keyboard input handler for Shuffall.
 */

import { BOARD_BOTTOM_Y, CELL, ROW_LEN } from "./config.js";
import { FallingLetter, MultiplierToken } from "./board.js";

// All in CSS pixels, so they feel the same at any board scale.
const TOUCH_LIFT = 48; // how far a dragged letter floats above the finger
const TOUCH_SLOP = 8; // movement below this is a tap, not a drag
const MOUSE_SLOP = 3;
const MIN_TOUCH_TARGET = 48;
const DOUBLE_TAP_MS = 350;
const SNAP_DISTANCE = CELL * 0.75; // board units, centre to centre

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class InputHandler {
  constructor(canvas, board, options = {}) {
    this.canvas = canvas;
    this.board = board;
    this.onSound = options.onSound || (() => {});
    this.onPlace = options.onPlace || (() => {});
    this.isActive = options.isActive || (() => true);
    this.reset();

    this.boundPointerDown = this.handlePointerDown.bind(this);
    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);
    this.boundPointerCancel = this.handlePointerCancel.bind(this);
    this.boundKeyDown = this.handleKeyDown.bind(this);

    this.attach();
  }

  reset() {
    this.dragging = null; // entity currently being dragged
    this.drag = null; // { pointerId, touch, startX, startY, moved, home }
    this.hoverPos = null; // board position of a hovering mouse; null for touch
    // Selected word, held as a Row reference because rows change index as the
    // stack grows.
    this.selection = null; // { row, col }
    this.lastTap = null; // { row, col, time }
  }

  setBoard(board) {
    this.board = board;
    this.reset();
  }

  attach() {
    this.canvas.addEventListener("pointerdown", this.boundPointerDown);
    window.addEventListener("pointermove", this.boundPointerMove);
    window.addEventListener("pointerup", this.boundPointerUp);
    window.addEventListener("pointercancel", this.boundPointerCancel);
    window.addEventListener("keydown", this.boundKeyDown);
  }

  detach() {
    this.canvas.removeEventListener("pointerdown", this.boundPointerDown);
    window.removeEventListener("pointermove", this.boundPointerMove);
    window.removeEventListener("pointerup", this.boundPointerUp);
    window.removeEventListener("pointercancel", this.boundPointerCancel);
    window.removeEventListener("keydown", this.boundKeyDown);
  }

  // -- geometry -----------------------------------------------------

  /** Pointer position in board units, not clamped to the board. */
  locate(e) {
    const rect = this.canvas.getBoundingClientRect();
    const scale = rect.width / this.board.layout.width || 1;
    return {
      x: (e.clientX - rect.left) / scale,
      y: (e.clientY - rect.top) / scale,
      scale,
      // Lowest board y a finger can comfortably reach on this screen.
      reachY: (window.innerHeight - 16 - rect.top) / scale,
    };
  }

  clampPos(x, y) {
    const { width, height } = this.board.layout;
    return [clamp(x, 0, width), clamp(y, 0, height)];
  }

  findFallingAt(pos, reach) {
    let best = null;
    let bestDistance = Infinity;
    for (const fl of this.board.falling) {
      const dx = Math.abs(fl.x - pos[0]);
      const dy = Math.abs(fl.y - pos[1]);
      if (fl.dragging || dx >= reach || dy >= reach) continue;
      const distance = Math.hypot(dx, dy);
      if (distance < bestDistance) {
        best = fl;
        bestDistance = distance;
      }
    }
    return best;
  }

  findGridCellAt(pos) {
    if (!pos) return null;
    for (let rIdx = 0; rIdx < this.board.rows.length; rIdx++) {
      for (let c = 0; c < ROW_LEN; c++) {
        const rect = this.board.cell_rect(rIdx, c);
        if (
          pos[0] >= rect.x &&
          pos[0] <= rect.x + rect.width &&
          pos[1] >= rect.y &&
          pos[1] <= rect.y + rect.height
        ) {
          return [rIdx, c];
        }
      }
    }
    return null;
  }

  // -- word selection -----------------------------------------------

  /** The run of confirmable letters through a cell: [rowIdx, start, end]. */
  runAt(rowIdx, col) {
    const row = this.board.rows[rowIdx];
    if (!row || row.resolution_phase !== null) return null;
    const usable = (c) =>
      row.cells[c] !== null && !row.isLocked(c) && !row.scored_cols.has(c);
    if (!usable(col)) return null;

    let start = col;
    while (start > 0 && usable(start - 1)) start--;
    let end = col;
    while (end < ROW_LEN - 1 && usable(end + 1)) end++;
    return [rowIdx, start, end];
  }

  select(rowIdx, col) {
    if (this.runAt(rowIdx, col)) {
      this.selection = { row: this.board.rows[rowIdx], col };
    }
  }

  /** What Space / the confirm button would act on right now. */
  getActiveCandidate() {
    if (this.dragging) return null;
    const cell = this.findGridCellAt(this.hoverPos);
    const hovered = cell && this.runAt(cell[0], cell[1]);
    if (hovered) return hovered;
    if (!this.selection) return null;
    return this.runAt(this.board.rows.indexOf(this.selection.row), this.selection.col);
  }

  confirmCurrentSegment(now = performance.now()) {
    if (this.board.game_over || !this.isActive()) return;
    const candidate = this.getActiveCandidate();
    if (!candidate) return;
    this.board.try_clear_segment(candidate[0], candidate[1], candidate[2], now);
    this.selection = null;
  }

  // -- dropping -----------------------------------------------------

  canDrop(row, col, entity) {
    if (
      !row ||
      row.resolution_phase !== null ||
      row.isLocked(col) ||
      row.scored_cols.has(col)
    ) {
      return false;
    }
    if (entity instanceof MultiplierToken) return !row.multiplier_cols.has(col);
    // Falling letters may replace a placed one; moved letters need a free cell.
    return row.cells[col] === null || entity.origin === "fall";
  }

  /** Cell the dragged entity would land in, snapping to the nearest one. */
  getDropTarget() {
    const fl = this.dragging;
    if (!fl) return null;
    const exact = this.findGridCellAt([fl.x, fl.y]);
    if (exact && this.canDrop(this.board.rows[exact[0]], exact[1], fl)) return exact;
    if (!this.drag.moved) return null;

    let best = null;
    let bestDistance = SNAP_DISTANCE;
    for (let rIdx = 0; rIdx < this.board.rows.length; rIdx++) {
      for (let c = 0; c < ROW_LEN; c++) {
        if (!this.canDrop(this.board.rows[rIdx], c, fl)) continue;
        const rect = this.board.cell_rect(rIdx, c);
        const distance = Math.hypot(
          fl.x - rect.x - rect.width / 2,
          fl.y - rect.y - rect.height / 2
        );
        if (distance < bestDistance) {
          best = [rIdx, c];
          bestDistance = distance;
        }
      }
    }
    return best;
  }

  place(entity, rowIdx, col) {
    const row = this.board.rows[rowIdx];
    const idx = this.board.falling.indexOf(entity);
    if (idx !== -1) this.board.falling.splice(idx, 1);

    if (entity instanceof MultiplierToken) {
      row.multiplier_cols.set(col, entity.value);
      return;
    }
    const evicted = row.cells[col];
    row.cells[col] = entity.letter;
    row.hole_cols.delete(col);
    if (evicted !== null) {
      // The replaced letter resumes falling from this spot.
      this.board.falling.push(new FallingLetter(evicted, entity.x, entity.y));
    }
  }

  endDrag() {
    const { pointerId } = this.drag;
    this.dragging.dragging = false;
    this.dragging = null;
    this.drag = null;
    try {
      this.canvas.releasePointerCapture?.(pointerId);
    } catch {
      // Not captured
    }
  }

  /** Abort a drag: tiles go back to their cell, falling letters keep falling. */
  cancelDrag() {
    if (!this.dragging) return;
    const entity = this.dragging;
    const { home } = this.drag;
    this.endDrag();
    if (!home) return;
    const rowIdx = this.board.rows.indexOf(home.row);
    if (rowIdx !== -1 && this.canDrop(home.row, home.col, entity)) {
      this.place(entity, rowIdx, home.col);
      this.select(rowIdx, home.col);
    }
  }

  // -- events -------------------------------------------------------

  handlePointerDown(e) {
    if (this.board.game_over || !this.isActive()) return;
    if (this.dragging) return; // one finger per drag
    if (e.button !== 0 && e.pointerType === "mouse") return;

    const touch = e.pointerType === "touch";
    const at = this.locate(e);
    const pos = this.clampPos(at.x, at.y);
    this.hoverPos = touch ? null : pos;

    const cell = this.findGridCellAt(pos);
    const row = cell ? this.board.rows[cell[0]] : null;
    const now = performance.now();

    // Double tap on a word confirms it
    const last = this.lastTap;
    this.lastTap = cell ? { row, col: cell[1], time: now } : null;
    if (cell && last && last.row === row && last.col === cell[1] && now - last.time < DOUBLE_TAP_MS) {
      const run = this.runAt(cell[0], cell[1]);
      if (run) {
        this.board.try_clear_segment(run[0], run[1], run[2], now);
        this.lastTap = null;
        this.selection = null;
        return;
      }
    }

    let entity = this.findFallingAt(pos, CELL / 2);
    let home = null;

    if (
      !entity &&
      row &&
      row.resolution_phase === null &&
      !row.isLocked(cell[1]) &&
      !row.scored_cols.has(cell[1])
    ) {
      const col = cell[1];
      const rect = this.board.cell_rect(cell[0], col);
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      if (row.multiplier_cols.has(col)) {
        entity = new MultiplierToken(row.multiplier_cols.get(col), x, y);
        row.multiplier_cols.delete(col);
      } else if (row.cells[col] !== null) {
        entity = new FallingLetter(row.cells[col], x, y);
        row.cells[col] = null;
        row.hole_cols.delete(col);
      }
      if (entity) {
        home = { row, col };
        this.board.falling.push(entity);
      }
    }

    // Near misses still grab a falling letter: fingers need a bigger target
    if (!entity && touch) {
      entity = this.findFallingAt(pos, Math.max(CELL / 2, MIN_TOUCH_TARGET / 2 / at.scale));
    }
    if (!entity) return;

    entity.dragging = true;
    entity.origin = home ? "grid" : "fall";
    this.dragging = entity;
    this.drag = {
      pointerId: e.pointerId,
      touch,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      home,
    };
    try {
      this.canvas.setPointerCapture?.(e.pointerId);
    } catch {
      // Pointer already gone
    }
    this.onSound("pickup");
  }

  dragTo(e) {
    const { drag } = this;
    const travelled = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
    const slop = drag.touch ? TOUCH_SLOP : MOUSE_SLOP;
    if (!drag.moved && travelled < slop) return;
    drag.moved = true;

    const at = this.locate(e);
    let y = at.y;
    if (drag.touch) {
      drag.lift = Math.max(drag.lift || 0, Math.min(1, (travelled - slop) / 24));
      y = liftedY(at.y, (TOUCH_LIFT * drag.lift) / at.scale, at.reachY);
    }
    [this.dragging.x, this.dragging.y] = this.clampPos(at.x, y);
  }

  handlePointerMove(e) {
    if (this.dragging) {
      if (e.pointerId === this.drag.pointerId) this.dragTo(e);
      return;
    }
    if (e.pointerType === "touch") return;
    const at = this.locate(e);
    this.hoverPos = this.clampPos(at.x, at.y);
    const cell = this.findGridCellAt(this.hoverPos);
    if (cell) this.select(cell[0], cell[1]);
  }

  handlePointerUp(e) {
    if (!this.dragging || e.pointerId !== this.drag.pointerId) return;
    this.dragTo(e);
    if (!this.drag.touch) {
      const at = this.locate(e);
      this.hoverPos = this.clampPos(at.x, at.y);
    }

    // A tap on a placed tile selects its word and leaves the tile alone
    if (!this.drag.moved && this.drag.home) {
      this.cancelDrag();
      return;
    }

    const entity = this.dragging;
    const target = this.getDropTarget();
    this.endDrag();
    if (!target) return; // resumes falling from where it was released
    this.place(entity, target[0], target[1]);
    this.onPlace(this.board.rows[target[0]], target[1]);
    this.select(target[0], target[1]);
    this.onSound("place");
  }

  handlePointerCancel(e) {
    if (this.dragging && e.pointerId === this.drag.pointerId) this.cancelDrag();
  }

  handleKeyDown(e) {
    // Outside play, Space must keep working in text fields and on buttons
    if (e.code !== "Space" || !this.isActive()) return;
    e.preventDefault();
    this.confirmCurrentSegment();
  }
}

/**
 * Lift a dragged letter above the finger. Where the screen ends just below the
 * board, the lift shrinks near the edge so the bottom row stays reachable.
 */
export function liftedY(y, lift, reachY) {
  const bottomRow = BOARD_BOTTOM_Y - CELL / 2;
  if (reachY - lift >= bottomRow) return y - lift;
  const from = reachY - 2 * lift;
  if (y <= from || lift <= 0) return y - lift;
  const t = Math.min(1, (y - from) / (reachY - from));
  return from - lift + t * (bottomRow - (from - lift));
}
