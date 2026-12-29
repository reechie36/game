/**
 * Chooses the board layout for the space available on the page.
 *
 * Only the width and the visible height differ between layouts. Fall distance,
 * speed and the danger line are identical, so scores stay comparable.
 */

import { LAYOUTS } from "./config.js";

export const HUD_H = 56; // portrait: strip above the board
export const ACTION_H = 44; // portrait: hint below the board
export const STRIP_H = 104; // target line with its margins, only where height is left over
export const SIDE_W = 112; // landscape: column on each side of the board

/**
 * Returns { layout, width, height, edge, strip }: the board size and the space
 * beside its grid in CSS pixels, and whether the target line fits above it.
 */
export function fitLayout(availW, availH) {
  let layout;
  let scale;
  if (availW / availH < 0.8) {
    layout = LAYOUTS.portrait;
    scale = Math.min(availW / layout.width, (availH - HUD_H - ACTION_H) / layout.height, 1.25);
  } else if (availH < 500) {
    layout = LAYOUTS.landscape;
    scale = Math.min((availW - 2 * SIDE_W) / layout.width, availH / layout.height);
  } else {
    layout = LAYOUTS.square;
    scale = Math.min(availW / layout.width, availH / layout.height, 1);
  }
  scale = Math.max(scale, 0.2);
  const height = Math.round(layout.height * scale);
  const bars = layout === LAYOUTS.portrait ? HUD_H + ACTION_H : 0;
  return {
    layout,
    width: Math.round(layout.width * scale),
    height,
    edge: Math.round(layout.boardLeft * scale),
    strip: layout !== LAYOUTS.landscape && availH - bars - height >= STRIP_H,
  };
}
