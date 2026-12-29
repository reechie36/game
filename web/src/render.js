/**
 * Canvas 2D Renderer for Letter Rise.
 * Implements 1:1 visual parity with Python/Pygame draw() sequence.
 */

import {
  BINGO_BONUS_MULTIPLIER,
  BOARD_BOTTOM_Y,
  BUFFER_LINE_Y,
  CELL,
  COLORS,
  DELETION_ZONE_HEIGHT,
  FALLING_RADIUS,
  LAYOUTS,
  MULTIPLIER_COLOR,
  MULTIPLIER_GLOW_COLOR,
  ROW_FLICKER_MS,
  ROW_HOLD_MS,
  ROW_LEN,
  SCORE_POPUP_INTRO_MS,
  SCORE_POPUP_MS,
} from "./config.js";
import { formatScore, letterColor, tierColor, tierName } from "./data.js";
import { easeOutBack } from "./effects.js";

function rgbStr([r, g, b]) {
  return `rgb(${r}, ${g}, ${b})`;
}

const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

function rgbaStr([r, g, b], a) {
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/**
 * CSS gradient mirroring the canvas deletion zone. The canvas paints a 2px
 * stroke centred on the stack line and a falloff that starts at that same
 * centre, so the CSS layer offsets its stops by half a line thickness.
 */
function buildStackZoneGradient(lineHeight, zoneHeight) {
  const origin = lineHeight / 2;
  const stops = [
    `rgba(${STACK_LINE_RGB.join(", ")}, ${STACK_LINE_ALPHA}) 0 ${lineHeight}px`,
  ];
  for (const [pos, alpha] of DELETION_ZONE_STOPS) {
    stops.push(
      `rgba(${DELETION_ZONE_RGB.join(", ")}, ${alpha}) ${origin + zoneHeight * pos}px`
    );
  }
  return `linear-gradient(to bottom, ${stops.join(", ")})`;
}

function cssColorToRgb(value, fallback) {
  const normalized = String(value || "").trim();
  if (!normalized) return fallback;

  const rgbMatch = normalized.match(
    /^rgba?\(\s*([\d.]+)(?:%?)\s*[,\s]\s*([\d.]+)(?:%?)\s*[,\s]\s*([\d.]+)(?:%?)/i
  );
  if (rgbMatch) return rgbMatch.slice(1, 4).map((v) => Math.round(Number(v)));

  const hexMatch = normalized.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (hexMatch) {
    const hex = hexMatch[1];
    const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
    return [
      parseInt(full.slice(0, 2), 16),
      parseInt(full.slice(2, 4), 16),
      parseInt(full.slice(4, 6), 16),
    ];
  }

  // Last resort: let the browser normalise any other CSS color syntax.
  if (typeof document !== "undefined") {
    if (!cssColorToRgb.parser) {
      cssColorToRgb.parser = document.createElement("canvas").getContext("2d");
    }
    const parser = cssColorToRgb.parser;
    parser.fillStyle = "#010203"; // sentinel: unchanged means the value was invalid
    parser.fillStyle = normalized;
    const resolved = typeof parser.fillStyle === "string" ? parser.fillStyle : "";
    if (resolved && resolved !== "#010203") return cssColorToRgb(resolved, fallback);
  }

  return fallback;
}

/* ----------------------------------------------------------------------
 * Backdrop effects shared between the canvas and the surrounding page.
 * The renderer publishes these values as CSS custom properties every frame
 * so the area left/right/above/below the square canvas always matches what
 * is painted inside it (see #app-container layers in css/style.css).
 * -------------------------------------------------------------------- */
const DANGER_TINT_RGB = [150, 35, 35];
const GRACE_TINT_RGB = [255, 90, 90];
const STACK_LINE_RGB = [245, 75, 75];
const STACK_LINE_ALPHA = 0.706;
const DELETION_ZONE_RGB = [220, 45, 45];
// [gradient position, alpha] — used by both the canvas and the CSS backdrop.
const DELETION_ZONE_STOPS = [
  [0.0, 0.412],
  [0.25, 0.231],
  [0.5, 0.103],
  [0.75, 0.026],
  [1.0, 0.0],
];
const LOCKED_RGB = [104, 34, 40];
const LOCKED_LETTER_RGB = [240, 175, 175];
const INK_RGB = [30, 30, 30];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
const SPRITE_PAD = 24; // room for shadows around cached letters
const RESTING = { glow: 0, lift: 0, scale: 1 };

const DANGER_TINT_STRENGTH = 16; // max alpha = 16 / 255 at danger level 1
const GRACE_TINT_BASE = 18;
const GRACE_TINT_PEAK = 55;

const BACKDROP_VARS = [
  "--game-bg",
  "--danger-line-color",
  "--danger-tint-rgb",
  "--danger-tint-height",
  "--danger-overlay-opacity",
  "--grace-tint-rgb",
  "--grace-overlay-opacity",
  "--line-height",
  "--danger-line-top",
  "--stack-line-top",
  "--stack-zone-height",
  "--stack-zone-gradient",
];

export class Renderer {
  constructor(canvas, effects) {
    this.fx = effects;
    this.sprites = new Map();
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.fontFamily = "'Fira Mono', monospace";
    this.themeColors = null;
    this.setLayout(LAYOUTS.square, LAYOUTS.square.width);
  }

  /** Match the backing store to the displayed size (capped at 2x density). */
  setLayout(layout, cssWidth) {
    this.layout = layout;
    this.cssWidth = cssWidth;
    this.dpr = window.devicePixelRatio || 1;
    this.scale = (cssWidth * Math.min(2, this.dpr)) / layout.width;
    this.canvas.width = Math.round(layout.width * this.scale);
    this.canvas.height = Math.round(layout.height * this.scale);
    this._layout = null;
    this.sprites.clear();
  }

  clear() {
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.ctx.restore();
  }

  /**
   * Reset context transform with DPR scaling.
   */
  beginFrame() {
    if ((window.devicePixelRatio || 1) !== this.dpr) {
      this.setLayout(this.layout, this.cssWidth);
    }
    this.ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.textBaseline = "middle";
  }

  /** Call after the theme changes; colours are cached between frames. */
  refreshTheme() {
    this.themeColors = null;
  }

  getThemeColors() {
    return (this.themeColors ||= this.readThemeColors());
  }

  readThemeColors() {
    const styles = getComputedStyle(document.documentElement);
    const color = (name, fallback) =>
      cssColorToRgb(styles.getPropertyValue(name), fallback);

    return {
      ...COLORS,
      CELL_HOLE: color("--cell-hole", COLORS.CELL_HOLE),
      SCORE_POPUP_COLOR: color("--score-popup", COLORS.SCORE_POPUP_COLOR),
      BG: color("--bg-color", COLORS.BG),
      GRID_LINE: color("--grid-line", COLORS.GRID_LINE),
      CELL_EMPTY: color("--cell-empty", COLORS.CELL_EMPTY),
      TEXT_COLOR: color("--text-color", COLORS.TEXT_COLOR),
      DANGER_LINE_COLOR: color("--danger-color", COLORS.DANGER_LINE_COLOR),
      FALLING_COLOR: color("--accent-gold", COLORS.FALLING_COLOR),
      FALLING_DRAG_COLOR: color("--accent-gold-hover", COLORS.FALLING_DRAG_COLOR),
      GRACE_COLOR: color("--danger-color", COLORS.GRACE_COLOR),
    };
  }

  /**
   * Heartbeat alpha (0..1) for the grace-period pulse.
   */
  gracePulseAlpha() {
    const beat = this.fx.heartPhase;
    const pulse = Math.min(
      1.0,
      Math.exp(-Math.pow((beat - 0.12) / 0.055, 2)) +
        0.55 * Math.exp(-Math.pow((beat - 0.27) / 0.08, 2))
    );
    return (GRACE_TINT_BASE + pulse * GRACE_TINT_PEAK) / 255;
  }

  /**
   * Canvas -> page geometry used to position the backdrop layers. Cached for
   * a short while because getBoundingClientRect() forces layout.
   */
  getBackdropLayout() {
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (!this._layout || now - this._layout.at > 250) {
      const canvasRect = this.canvas.getBoundingClientRect();
      const containerRect = this.getContainer().getBoundingClientRect();
      this._layout = {
        at: now,
        scale: canvasRect.height > 0 ? canvasRect.height / this.layout.height : 1,
        offsetY: canvasRect.top - containerRect.top,
      };
    }
    return this._layout;
  }

  /**
   * Publish the canvas' dynamic backdrop state (base color, danger tint,
   * grace heartbeat, stack/danger lines) as CSS custom properties so the
   * page around the square canvas mirrors the game screen exactly.
   */
  updateViewportEffects({ disappearY, dangerAlpha, graceAlpha, colors }) {
    const { scale, offsetY } = this.getBackdropLayout();

    // A 2px canvas stroke is centred on its logical Y coordinate, so the
    // matching CSS layer must start half a line higher to stay seamless.
    const lineHeight = Math.max(1, 2 * scale);
    const toContainerY = (logicalY) => offsetY + logicalY * scale;
    const stackTopPx = toContainerY(disappearY);
    const zonePx = DELETION_ZONE_HEIGHT * scale;

    const root = document.documentElement;
    const cache = (this._backdropCache ||= {});
    const set = (name, value) => {
      if (cache[name] !== value) {
        cache[name] = value;
        root.style.setProperty(name, value);
      }
    };

    set("--game-bg", rgbStr(colors.BG));
    set("--danger-line-color", rgbStr(colors.DANGER_LINE_COLOR));
    set("--danger-tint-rgb", DANGER_TINT_RGB.join(", "));
    set("--grace-tint-rgb", GRACE_TINT_RGB.join(", "));
    set("--danger-overlay-opacity", `${dangerAlpha}`);
    set("--grace-overlay-opacity", `${graceAlpha}`);
    set("--line-height", `${lineHeight}px`);
    set("--danger-line-top", `${toContainerY(BUFFER_LINE_Y) - lineHeight / 2}px`);
    set("--stack-line-top", `${stackTopPx - lineHeight / 2}px`);
    set("--stack-zone-height", `${zonePx}px`);
    // The canvas stops tinting where the deletion zone repaints it, so the
    // page tint stops at the exact same line (it still covers the letterboxed
    // strip above the canvas, which is tinted as well).
    set("--danger-tint-height", `${Math.max(0, stackTopPx)}px`);
    set("--stack-zone-gradient", buildStackZoneGradient(lineHeight, zonePx));
  }

  /**
   * Clear all backdrop overrides (menu, countdown, after a game ends).
   */
  resetViewportEffects() {
    const root = document.documentElement;
    this._backdropCache = {};
    this._layout = null;
    for (const name of BACKDROP_VARS) root.style.removeProperty(name);
    this.currentDangerLevel = 0;
  }

  getContainer() {
    if (!this.containerEl || !this.containerEl.isConnected) {
      this.containerEl =
        this.canvas.closest("#app-container") ||
        this.canvas.parentElement ||
        document.body;
    }
    return this.containerEl;
  }

  /**
   * Draw rounded rectangle path.
   */
  drawRoundRect(x, y, w, h, radius) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
  }

  // -- sprites --------------------------------------------------------

  /**
   * Shaded letters are drawn once and reused; gradients and shadows are too
   * slow to repeat for every tile on every frame.
   */
  sprite(key, size, paint) {
    let sprite = this.sprites.get(key);
    if (!sprite) {
      const span = size + SPRITE_PAD * 2;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = Math.ceil(span * this.scale);
      const ctx = canvas.getContext("2d");
      ctx.scale(this.scale, this.scale);
      ctx.translate(span / 2, span / 2);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      paint(ctx);
      sprite = { canvas, span: canvas.width / this.scale };
      this.sprites.set(key, sprite);
    }
    return sprite;
  }

  drawSprite(sprite, x, y, scale = 1, rot = 0) {
    const ctx = this.ctx;
    const { canvas, span } = sprite;
    if (scale === 1 && rot === 0) {
      ctx.drawImage(canvas, x - span / 2, y - span / 2, span, span);
      return;
    }
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(scale, scale);
    ctx.drawImage(canvas, -span / 2, -span / 2, span, span);
    ctx.restore();
  }

  discSprite(letter, dragging) {
    return this.sprite(`disc${letter}${dragging}`, FALLING_RADIUS * 2, (ctx) => {
      const R = FALLING_RADIUS;
      const color = letterColor(letter, dragging);
      ctx.save();
      this.castShadow(ctx, dragging);
      const body = ctx.createRadialGradient(-R * 0.35, -R * 0.45, R * 0.1, 0, 0, R);
      body.addColorStop(0, rgbStr(mix(color, WHITE, 0.4)));
      body.addColorStop(0.55, rgbStr(color));
      body.addColorStop(1, rgbStr(mix(color, BLACK, 0.25)));
      ctx.fillStyle = body;
      ctx.beginPath();
      ctx.arc(0, 0, R, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = "rgba(255, 255, 255, 0.28)";
      ctx.beginPath();
      ctx.ellipse(0, -R * 0.58, R * 0.6, R * 0.25, 0, 0, Math.PI * 2);
      ctx.fill();
      this.paintGlyph(ctx, letter.toUpperCase(), 30, INK_RGB);
    });
  }

  tileSprite(letter, locked) {
    return this.sprite(`tile${letter}${locked}`, CELL, (ctx) => {
      const color = locked ? LOCKED_RGB : letterColor(letter);
      this.paintTileBody(ctx, color, 9);
      if (locked) {
        ctx.save();
        ctx.beginPath();
        ctx.roundRect(-CELL / 2 + 1, -CELL / 2 + 1, CELL - 2, CELL - 2, 9);
        ctx.clip();
        ctx.strokeStyle = "rgba(0, 0, 0, 0.28)";
        ctx.lineWidth = 6;
        for (let x = -CELL * 1.5; x < CELL; x += 16) {
          ctx.beginPath();
          ctx.moveTo(x, CELL / 2);
          ctx.lineTo(x + CELL, -CELL / 2);
          ctx.stroke();
        }
        ctx.restore();
      }
      this.paintGlyph(ctx, letter.toUpperCase(), 32, locked ? LOCKED_LETTER_RGB : INK_RGB);
    });
  }

  paintTileBody(ctx, color, radius) {
    const h = CELL / 2 - 1;
    // Dark lip underneath gives the tile some thickness
    ctx.fillStyle = rgbStr(mix(color, BLACK, 0.42));
    ctx.beginPath();
    ctx.roundRect(-h, -h, h * 2, h * 2, radius);
    ctx.fill();
    const face = ctx.createLinearGradient(0, -h, 0, h);
    face.addColorStop(0, rgbStr(mix(color, WHITE, 0.24)));
    face.addColorStop(0.5, rgbStr(color));
    face.addColorStop(1, rgbStr(mix(color, BLACK, 0.12)));
    ctx.fillStyle = face;
    ctx.beginPath();
    ctx.roundRect(-h, -h, h * 2, h * 2 - 5, radius);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
    ctx.beginPath();
    ctx.roundRect(-h + 4, -h + 3, h * 2 - 8, 13, radius - 3);
    ctx.fill();
  }

  paintGlyph(ctx, text, size, color) {
    ctx.fillStyle = rgbStr(color);
    ctx.font = `bold ${size}px ${this.fontFamily}`;
    ctx.fillText(text, 0, 0);
  }

  castShadow(ctx, lifted) {
    // Shadow sizes are in device pixels, unlike everything else
    ctx.shadowColor = `rgba(0, 0, 0, ${lifted ? 0.5 : 0.35})`;
    ctx.shadowBlur = (lifted ? 12 : 5) * this.scale;
    ctx.shadowOffsetY = (lifted ? 9 : 3) * this.scale;
  }

  multiplierSprite(value, dragging) {
    return this.sprite(`mult${value}${dragging}`, FALLING_RADIUS * 2, (ctx) => {
      const R = FALLING_RADIUS;
      const diamond = () => {
        ctx.beginPath();
        ctx.moveTo(0, -R);
        ctx.lineTo(R, 0);
        ctx.lineTo(0, R);
        ctx.lineTo(-R, 0);
        ctx.closePath();
      };
      ctx.save();
      this.castShadow(ctx, dragging);
      const body = ctx.createLinearGradient(0, -R, 0, R);
      body.addColorStop(0, rgbStr(mix(MULTIPLIER_GLOW_COLOR, WHITE, 0.5)));
      body.addColorStop(1, rgbStr(MULTIPLIER_COLOR));
      ctx.fillStyle = body;
      diamond();
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = rgbStr(mix(MULTIPLIER_COLOR, BLACK, 0.2));
      ctx.lineWidth = 3;
      diamond();
      ctx.stroke();
      this.paintGlyph(ctx, `${value}x`, 22, INK_RGB);
    });
  }

  entitySprite(entity, dragging = false) {
    return entity.value
      ? this.multiplierSprite(entity.value, dragging)
      : this.discSprite(entity.letter, dragging);
  }

  // -- frame ----------------------------------------------------------

  /**
   * Draw one frame, back to front: background, danger countdown, danger line,
   * falling letters, deletion zone (hides letters that sank into it), grid,
   * particles, dragged letter, grace pulse, score popups.
   * The score/time HUD is DOM (see ui.js), so it can sit outside the board.
   */
  renderGame(board, now, candidate = null, hoveredCell = null, dragged = null) {
    this.beginFrame();
    const ctx = this.ctx;
    const fx = this.fx;
    const colors = this.getThemeColors();
    const { width, height } = this.layout;
    const over = fx.debris !== null; // the tiles have left the board

    ctx.fillStyle = rgbStr(colors.BG);
    ctx.fillRect(0, 0, width, height);

    const dangerLevel = board.danger_level();
    this.currentDangerLevel = dangerLevel;
    const dangerAlpha = (DANGER_TINT_STRENGTH * dangerLevel) / 255;
    if (dangerAlpha > 0) {
      ctx.fillStyle = rgbaStr(DANGER_TINT_RGB, dangerAlpha);
      ctx.fillRect(0, 0, width, height);
    }

    const inGrace = board.grace_active && !board.game_over;
    const disappearY = (fx.topY ?? board.stack_top_y()) - 4;
    const graceAlpha = inGrace ? this.gracePulseAlpha() : 0;
    this.updateViewportEffects({ disappearY, dangerAlpha, graceAlpha, colors });

    const underGradientY = disappearY + DELETION_ZONE_HEIGHT;
    if (underGradientY < height) {
      ctx.fillStyle = rgbStr(colors.BG);
      ctx.fillRect(0, underGradientY, width, height - underGradientY);
    }

    this.strokeLine(BUFFER_LINE_Y, rgbStr(colors.DANGER_LINE_COLOR));

    if (!over) {
      for (const fl of board.falling) {
        if (!fl.dragging) this.drawSprite(this.entitySprite(fl), fl.x, fl.y, fx.letterScale(fl));
      }
    }

    // Deletion zone (mirrored by the CSS backdrop layer)
    ctx.fillStyle = rgbStr(colors.BG);
    ctx.fillRect(0, disappearY, width, DELETION_ZONE_HEIGHT);
    const grad = ctx.createLinearGradient(0, disappearY, 0, underGradientY);
    for (const [pos, alpha] of DELETION_ZONE_STOPS) {
      grad.addColorStop(pos, rgbaStr(DELETION_ZONE_RGB, alpha));
    }
    ctx.fillStyle = grad;
    ctx.fillRect(0, disappearY, width, DELETION_ZONE_HEIGHT);
    this.strokeLine(disappearY, rgbaStr(STACK_LINE_RGB, STACK_LINE_ALPHA));

    if (over) this.drawDebris(colors);
    else this.drawGrid(board, now, candidate, hoveredCell, colors);

    if (inGrace) this.drawCountdown(board.grace_remaining_ms(now), colors);
    this.drawParticles();

    if (dragged !== null) {
      this.drawSprite(this.entitySprite(dragged, true), dragged.x, dragged.y, 1.12, fx.tilt);
    }

    if (graceAlpha > 0) {
      ctx.fillStyle = rgbaStr(GRACE_TINT_RGB, graceAlpha);
      ctx.fillRect(0, 0, width, height);
    }

    this.drawPopups(board, now, colors);
  }

  strokeLine(y, style) {
    const ctx = this.ctx;
    ctx.strokeStyle = style;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.layout.width, y);
    ctx.stroke();
  }

  drawGrid(board, now, candidate, hoveredCell, colors) {
    const ctx = this.ctx;
    board.rows.forEach((row, rIdx) => {
      const offset = this.fx.rowOffset(row);
      if (board.row_top_y(rIdx) + offset < -CELL) return;

      for (let c = 0; c < ROW_LEN; c++) {
        if (row.scored_cols.has(c)) continue; // Scored cells are cleared
        const rect = board.cell_rect(rIdx, c);
        const x = rect.x;
        const y = rect.y + offset;
        const letter = row.cells[c];

        this.drawRoundRect(x, y, CELL, CELL, 9);
        ctx.fillStyle = rgbStr(row.hole_cols.has(c) ? colors.CELL_HOLE : colors.CELL_EMPTY);
        ctx.fill();
        ctx.strokeStyle = rgbStr(colors.GRID_LINE);
        ctx.lineWidth = 2;
        ctx.stroke();

        if (letter !== null) this.drawTile(row, c, x, y, now);
        if (row.multiplier_cols.has(c)) this.drawMultiplierBadge(x, y, row.multiplier_cols.get(c));

        if (candidate && candidate[0] === rIdx && c >= candidate[1] && c <= candidate[2]) {
          this.outlineCell(x, y, colors.TEXT_COLOR, 3);
        }
        if (hoveredCell && hoveredCell[0] === rIdx && hoveredCell[1] === c) {
          this.outlineCell(x, y, colors.FALLING_COLOR, 4);
        }
      }
    });
  }

  drawTile(row, col, x, y, now) {
    const ctx = this.ctx;
    const letter = row.cells[col];
    const locked = row.isLocked(col);
    const { pop, dx } = this.fx.tileMotion(row, col);
    const cx = x + CELL / 2 + dx;
    const cy = y + CELL / 2;

    if (pop < 0.35) {
      // Landing: the disc squashes out before snapping into a tile
      this.drawSprite(this.discSprite(letter, false), cx, cy, 1.12 + pop * 0.3);
      return;
    }
    const { glow, lift, scale } = this.checkMotion(row, col, now);
    const settle = pop < 1 ? 0.8 + 0.2 * easeOutBack((pop - 0.35) / 0.65) : 1;
    this.drawSprite(this.tileSprite(letter, locked), cx, cy - lift, settle * scale);
    if (glow > 0) {
      const half = (CELL / 2 - 1) * scale;
      this.drawRoundRect(cx - half, cy - lift - half, half * 2, half * 2, 9);
      ctx.fillStyle = `rgba(255, 250, 225, ${glow})`;
      ctx.fill();
    }
  }

  /** Letters light up one after another while a word is being checked. */
  checkMotion(row, col, now) {
    const range = row.resolution_range;
    if (!range || col < range[0] || col > range[1]) return RESTING;
    if (row.resolution_phase === "flicker") {
      const t = Math.max(0, Math.min(1, 1 - (row.resolution_until - now) / ROW_FLICKER_MS));
      return { glow: 0.35 + 0.5 * t, lift: 5, scale: 1 + 0.1 * t };
    }
    const count = range[1] - range[0] + 1;
    const t = 1 - (row.resolution_until - now) / ROW_HOLD_MS;
    const mine = Math.max(0, Math.min(1, t * count - (col - range[0])));
    return { glow: 0.35 * mine, lift: 5 * mine, scale: 1 };
  }

  outlineCell(x, y, color, lineWidth) {
    this.drawRoundRect(x, y, CELL, CELL, 9);
    this.ctx.strokeStyle = rgbStr(color);
    this.ctx.lineWidth = lineWidth;
    this.ctx.stroke();
  }

  drawMultiplierBadge(x, y, value) {
    const ctx = this.ctx;
    this.outlineCell(x, y, MULTIPLIER_COLOR, 4);
    this.drawRoundRect(x + CELL - 25, y - 6, 31, 21, 7);
    ctx.fillStyle = rgbStr(MULTIPLIER_COLOR);
    ctx.fill();
    ctx.strokeStyle = rgbStr(INK_RGB);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = rgbStr(INK_RGB);
    ctx.font = `bold 15px ${this.fontFamily}`;
    ctx.textAlign = "center";
    ctx.fillText(`${value}x`, x + CELL - 9.5, y + 5);
  }

  /** Seconds left before the stack tops out, large but see-through. */
  drawCountdown(remainingMs, colors) {
    const ctx = this.ctx;
    const seconds = Math.ceil(remainingMs / 1000);
    const tick = 1 - ((remainingMs / 1000) % 1); // 0..1 within this second
    const scale = this.fx.level === "off" ? 1 : 1.25 - 0.25 * easeOutBack(tick * 4);
    ctx.save();
    ctx.translate(this.layout.width / 2, (BUFFER_LINE_Y + BOARD_BOTTOM_Y) / 2);
    ctx.scale(scale, scale);
    ctx.globalAlpha = seconds <= 3 ? 0.34 : 0.18;
    ctx.textAlign = "center";
    ctx.font = `bold 330px ${this.fontFamily}`;
    ctx.fillStyle = rgbStr(colors.TEXT_COLOR);
    ctx.fillText(String(seconds), 0, 0);
    ctx.restore();
  }

  drawDebris(colors) {
    for (const d of this.fx.debris) {
      // Fade out before the canvas edge would cut the tile off
      this.ctx.globalAlpha = Math.max(0, Math.min(1, (this.layout.height - CELL / 2 - d.y) / 70));
      if (d.value) this.drawSprite(this.multiplierSprite(d.value, false), d.x, d.y, 1, d.rot);
      else if (!d.tile) this.drawSprite(this.discSprite(d.letter, false), d.x, d.y, 1, d.rot);
      else if (d.letter) this.drawSprite(this.tileSprite(d.letter, d.locked), d.x, d.y, 1, d.rot);
      else {
        const ctx = this.ctx;
        ctx.save();
        ctx.translate(d.x, d.y);
        ctx.rotate(d.rot);
        this.drawRoundRect(-CELL / 2, -CELL / 2, CELL, CELL, 9);
        ctx.fillStyle = rgbStr(colors.CELL_EMPTY);
        ctx.fill();
        ctx.strokeStyle = rgbStr(colors.GRID_LINE);
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }
    this.ctx.globalAlpha = 1;
  }

  drawParticles() {
    const ctx = this.ctx;
    for (const p of this.fx.particles) {
      const t = p.age / p.life;
      ctx.save();
      ctx.translate(p.x, p.y);
      if (p.kind === "ring") {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = rgbStr(p.color);
        ctx.lineWidth = 7 * (1 - t) + 1;
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (0.25 + 0.75 * (1 - (1 - t) ** 3)), 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.rotate(p.rot);
        ctx.fillStyle = rgbStr(p.color);
        ctx.globalAlpha = Math.min(1, (1 - t) * 2);
        const size = p.kind === "confetti" ? p.size : p.size * (1 - t * 0.6);
        const h = p.kind === "confetti" ? size * 0.5 * Math.abs(Math.cos(p.rot * 1.7)) + 1 : size;
        ctx.fillRect(-size / 2, -h / 2, size, h);
      }
      ctx.restore();
    }
  }

  drawPopups(board, now, colors) {
    const { width, height } = this.layout;
    const animated = this.fx.level !== "off";
    // Under the grid where there is room, otherwise just below the danger line
    const tierY = height > BOARD_BOTTOM_Y + 125 ? BOARD_BOTTOM_Y + 60 : BUFFER_LINE_Y + 50;
    const latest = board.score_popups[board.score_popups.length - 1];

    for (const popup of board.score_popups) {
      const age = now - popup.created_at;
      const progress = age / SCORE_POPUP_MS;
      const intro = age < SCORE_POPUP_INTRO_MS;
      const alpha = intro ? 1 : Math.max(0, Math.min(1, (1 - progress) * 2.2));
      const since = intro ? age : age - SCORE_POPUP_INTRO_MS;
      const punch = animated ? 0.6 + 0.4 * easeOutBack(since / 160) : 1;

      let text = `+${formatScore(popup.points)}`;
      if (intro) {
        text = [popup.base_points, popup.multiplier, ...popup.multiplier_values].join(" x ");
        if (popup.bingo) text += ` x ${BINGO_BONUS_MULTIPLIER}`;
      }
      const size = intro ? 28 : 34 + Math.min(popup.tier, 6) * 2;
      this.drawLabel(text, popup.x, popup.y - 42 * progress, size, colors.SCORE_POPUP_COLOR, alpha, punch, colors);

      // Words scored together would print over each other here
      if (popup !== latest) continue;
      const tierPunch = animated ? 0.6 + 0.4 * easeOutBack(age / 220) : 1;
      this.drawLabel(tierName(popup.tier), width / 2, tierY, 28 + popup.tier * 2, tierColor(popup.tier), alpha, tierPunch, colors);
      if (popup.note) {
        this.drawLabel(popup.note, width / 2, tierY - 30, 18, colors.TEXT_COLOR, alpha, tierPunch, colors);
      }
      if (popup.bingo) {
        this.drawLabel("BINGO!", width / 2, tierY + 48, 50, colors.SCORE_POPUP_COLOR, alpha, tierPunch, colors);
      } else if (this.fx.streak > 1) {
        this.drawLabel(`${this.fx.streak} IN A ROW`, width / 2, tierY + 36, 20, colors.TEXT_COLOR, alpha, tierPunch, colors);
      }
    }
  }

  /** Outlined text that stays readable over tiles and never leaves the board. */
  drawLabel(text, x, y, size, color, alpha, scale, colors) {
    const ctx = this.ctx;
    ctx.save();
    ctx.font = `bold ${size}px ${this.fontFamily}`;
    ctx.textAlign = "center";
    const half = ctx.measureText(text).width / 2 + 8;
    ctx.translate(Math.max(half, Math.min(this.layout.width - half, x)), y);
    ctx.scale(scale, scale);
    ctx.globalAlpha = alpha;
    ctx.lineJoin = "round";
    ctx.lineWidth = 6;
    ctx.strokeStyle = rgbStr(colors.BG);
    ctx.strokeText(text, 0, 0);
    ctx.fillStyle = rgbStr(color);
    ctx.fillText(text, 0, 0);
    ctx.restore();
  }
}
