/**
 * Chooses the board layout for the space available on the page.
 *
 * Only the width and the visible height differ between layouts. Fall distance,
 * speed and the danger line are identical, so scores stay comparable.
 */

import { LAYOUTS } from "./config.js";

export const HUD_H = 56; // portrait: strip above the board
export const ACTION_H = 84; // portrait: strip below the board
export const SIDE_W = 112; // landscape: column on each side of the board

/** Returns { layout, width, height } with the board size in CSS pixels. */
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
  return {
    layout,
    width: Math.round(layout.width * scale),
    height: Math.round(layout.height * scale),
  };
}
