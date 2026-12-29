#!/usr/bin/env node
/**
 * Browser smoke test: drives the real page in headless Chrome over CDP.
 *
 *   npm run smoke                 run every scenario (in parallel)
 *   npm run smoke -- --shots DIR  also save screenshots to DIR
 *
 * Needs Node 22+ and Chrome/Chromium (set CHROME to override the binary).
 * env.js and all remote hosts are blocked, so no scores are ever submitted.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "dev_server.mjs");
const shotsArg = process.argv.indexOf("--shots");
const SHOTS = shotsArg > 0 ? path.resolve(process.argv[shotsArg + 1]) : null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PHONE = { width: 390, height: 844, touch: true };
const SMALL_PHONE = { width: 375, height: 553, touch: true };
const LANDSCAPE = { width: 844, height: 390, touch: true };
const TABLET = { width: 820, height: 1180, touch: true };
const DESKTOP = { width: 1280, height: 900, touch: false };

// -- helpers ---------------------------------------------------------------

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function retry(fn, what, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      // Not ready yet
    }
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(50);
  }
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error(`Cannot connect to ${url}`));
  });
  let nextId = 0;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (!msg.id) return listeners.forEach((fn) => fn(msg));
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message));
    else resolve(msg.result);
  };
  return {
    on: (fn) => listeners.push(fn),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        pending.set(++nextId, { resolve, reject });
        ws.send(JSON.stringify({ id: nextId, method, params }));
      }),
    close: () => ws.close(),
  };
}

class Page {
  constructor(cdp, name) {
    this.cdp = cdp;
    this.name = name;
    this.errors = [];
    cdp.on(({ method, params }) => {
      if (method === "Runtime.exceptionThrown") {
        const d = params.exceptionDetails;
        this.errors.push(d.exception?.description || d.text);
      }
    });
  }

  async eval(expression) {
    const res = await this.cdp.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || "eval failed");
    }
    return res.result.value;
  }

  viewport({ width, height, touch }) {
    return Promise.all([
      this.cdp.send("Emulation.setDeviceMetricsOverride", {
        width, height, deviceScaleFactor: touch ? 3 : 1, mobile: touch,
      }),
      this.cdp.send("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 }),
    ]);
  }

  touch(type, points) {
    return this.cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    });
  }

  mouse(type, [x, y]) {
    const down = type !== "mouseMoved";
    return this.cdp.send("Input.dispatchMouseEvent", {
      type, x, y, button: down ? "left" : "none", clickCount: down ? 1 : 0,
    });
  }

  async tap(point) {
    await this.touch("touchStart", [point]);
    await this.touch("touchEnd", []);
  }

  click(id) {
    return this.eval(`document.getElementById("${id}").click()`);
  }

  state() {
    return this.eval("shuffall.state");
  }

  /** Viewport position of the centre of a grid cell. */
  cell(row, col) {
    return this.eval(`(() => {
      const r = shuffall.canvas.getBoundingClientRect(), b = shuffall.board;
      const s = r.width / b.layout.width, c = b.cell_rect(${row}, ${col});
      return [r.left + (c.x + c.width / 2) * s, r.top + (c.y + c.height / 2) * s];
    })()`);
  }

  /** Viewport position of a point in board units. */
  point(x, y) {
    return this.eval(`(() => {
      const r = shuffall.canvas.getBoundingClientRect();
      const s = r.width / shuffall.board.layout.width;
      return [r.left + ${x} * s, r.top + ${y} * s];
    })()`);
  }

  /** Start a game with nothing spawning or growing on its own. */
  async play(mode = "endless") {
    await this.eval(`(() => {
      shuffall.profileManager.markHowtoSeen();
      shuffall.startNewGame("${mode}");
      shuffall.board.maybe_spawn = shuffall.board.maybe_spawn_multiplier = () => {};
      shuffall.board.maybe_grow = () => {};
    })()`);
  }

  fill(row, word) {
    return this.eval(
      `[..."${word}"].forEach((l, i) => { shuffall.board.rows[${row}].cells[i] = l; })`
    );
  }

  rowText(row) {
    return this.eval(`shuffall.board.rows[${row}].cells.map((c) => c || ".").join("")`);
  }

  spawn(letter, x, y) {
    return this.eval(`import("/web/src/board.js").then(({ FallingLetter }) => {
      shuffall.board.falling.push(new FallingLetter("${letter}", ${x}, ${y}));
    })`);
  }

  async shot(name) {
    if (!SHOTS) return;
    await sleep(120);
    const { data } = await this.cdp.send("Page.captureScreenshot");
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  }
}

// -- scenarios ---------------------------------------------------------------

const scenarios = {
  "first run: how-to, then straight into the game": [PHONE, async (p) => {
    await p.shot("phone-menu");
    await p.click("btn-menu-play");
    await p.shot("phone-modes");
    await p.click("btn-mode-endless");
    assert((await p.state()) === "howto", "how-to-play should show on the first game");
    await p.shot("phone-howto");
    await p.click("btn-howto-ok");
    assert((await p.state()) === "playing", "game should start without asking for a name");
    await retry(() => p.eval("shuffall.board.falling.length > 3"), "letters falling");
    await p.shot("phone-play");
    await p.eval(`shuffall.switchState("menu")`);
    await p.click("btn-menu-play");
    await p.click("btn-mode-endless");
    assert((await p.state()) === "playing", "how-to-play should show only once");
  }],

  "touch: drag, lift, select and confirm button": [PHONE, async (p) => {
    await p.play();
    await p.fill(0, "ca");
    await p.spawn("t", 300, 200);
    const from = await p.point(300, 200);
    const to = await p.cell(0, 2);
    await p.touch("touchStart", [from]);
    await p.touch("touchMove", [[from[0], from[1] + 60]]);
    const above = await p.eval(`(() => {
      const r = shuffall.canvas.getBoundingClientRect();
      return ${from[1] + 60} - (r.top + shuffall.inputHandler.dragging.y * r.width / shuffall.board.layout.width);
    })()`);
    assert(Math.abs(above - 48) < 2, `letter should float 48px above the finger, got ${above}`);
    await p.touch("touchMove", [[to[0] + 8, to[1] + 48 + 10]]);
    await p.shot("phone-drag");
    await p.touch("touchEnd", []);
    assert((await p.rowText(0)) === "cat....", `expected cat, got ${await p.rowText(0)}`);
    await sleep(60);
    assert((await p.eval("shuffall.ui.confirmWord.textContent")) === "CAT", "button should show CAT");
    await p.shot("phone-confirm");
    await p.tap(await p.eval(`(() => {
      const r = shuffall.ui.btnConfirm.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    })()`));
    await retry(() => p.eval("shuffall.board.score > 0"), "word scored", 3000);
    await p.shot("phone-score");
  }],

  "touch: taps keep tiles in place, double tap confirms": [PHONE, async (p) => {
    await p.play();
    await p.fill(0, "dog");
    const cell = await p.cell(0, 1);
    await p.tap(cell);
    assert((await p.rowText(0)) === "dog....", "a tap must not move the tile");
    await p.tap(cell);
    await retry(() => p.eval("shuffall.board.score > 0"), "double tap scored", 3000);
  }],

  "touch: a second finger cannot freeze the first letter": [PHONE, async (p) => {
    await p.play();
    await p.spawn("a", 100, 150);
    await p.spawn("z", 400, 150);
    const a = await p.point(100, 150);
    const z = await p.point(400, 150);
    await p.touch("touchStart", [a]);
    await p.touch("touchStart", [a, z]);
    await p.touch("touchEnd", []);
    const y = await p.eval("shuffall.board.falling.map((f) => f.y)");
    await sleep(300);
    const later = await p.eval("shuffall.board.falling.map((f) => f.y)");
    assert(later.length === 2 && later.every((v, i) => v > y[i]), "both letters should keep falling");
  }],

  "landscape: bottom row reachable, rotation keeps the game": [LANDSCAPE, async (p) => {
    await p.play();
    assert((await p.eval("shuffall.layout.name")) === "landscape", "expected landscape layout");
    await p.fill(0, "ca");
    await p.spawn("t", 400, 200);
    const from = await p.point(400, 200);
    const to = await p.cell(0, 2);
    await p.touch("touchStart", [from]);
    await p.touch("touchMove", [[to[0], from[1] + 60]]);
    await p.touch("touchMove", [[to[0], 372]]);
    await p.touch("touchEnd", []);
    assert((await p.rowText(0)) === "cat....", `bottom row unreachable: ${await p.rowText(0)}`);
    await p.spawn("e", 600, 120);
    await p.shot("landscape-play");
    await p.viewport(PHONE);
    await retry(() => p.eval(`shuffall.board.layout.name === "portrait"`), "portrait layout");
    assert((await p.rowText(0)) === "cat....", "rotation lost the board");
    assert(await p.eval("shuffall.board.falling.every((f) => f.x <= 512)"), "letter left the board");
    await p.shot("rotated-portrait");
  }],

  "layouts fit without overlap": [SMALL_PHONE, async (p) => {
    await p.play();
    await p.eval("shuffall.board.score = 12345.67");
    for (const [name, size] of Object.entries({ narrow: { ...SMALL_PHONE, width: 360 }, small: SMALL_PHONE, tablet: TABLET, wide: LANDSCAPE, phone: PHONE })) {
      await p.viewport(size);
      await sleep(200);
      const problem = await p.eval(`(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        const c = box("game-canvas"), h = box("pause-btn-hud"), b = box("btn-confirm");
        if (c.left < -1 || c.right > innerWidth + 1 || c.top < -1 || c.bottom > innerHeight + 1) return "board off screen";
        if (b.height < 44 || b.bottom > innerHeight || b.right > innerWidth) return "confirm button off screen";
        const hit = (a) => a.left < c.right - 1 && a.right > c.left + 1 && a.top < c.bottom - 1 && a.bottom > c.top + 1;
        if (hit(h) || hit(b)) return "controls overlap the board";
        const score = box("hud-score"), time = box("hud-time");
        const row = getComputedStyle(document.getElementById("hud")).display === "grid";
        if (row && (score.right > h.left || time.left < h.right || time.right > innerWidth)) return "score row is too wide";
        if (document.documentElement.scrollWidth > innerWidth) return "page overflows";
        return "";
      })()`);
      assert(!problem, `${name}: ${problem}`);
      await p.shot(`fit-${name}`);
    }
    await p.viewport(LANDSCAPE);
    await p.eval(`shuffall.switchState("menu")`);
    await sleep(200);
    const top = await p.eval(`document.querySelector("#menu-overlay .overlay-panel").getBoundingClientRect().top`);
    assert(top >= 0, "menu panel is cut off at the top");
    await p.shot("landscape-menu");
  }],

  "desktop: mouse drag, Space, rows rising": [DESKTOP, async (p) => {
    await p.play();
    await p.fill(0, "ca");
    await p.spawn("t", 300, 200);
    await p.mouse("mouseMoved", await p.point(300, 202));
    await p.mouse("mousePressed", await p.point(300, 202));
    await p.mouse("mouseMoved", await p.cell(0, 2));
    await p.mouse("mouseReleased", await p.cell(0, 2));
    assert((await p.rowText(0)) === "cat....", `expected cat, got ${await p.rowText(0)}`);
    await p.mouse("mouseMoved", await p.point(50, 300));
    // The highlighted word must follow its row when a new one pushes in below
    await p.eval(`import("/web/src/board.js").then(({ Row }) => shuffall.board.rows.unshift(new Row()))`);
    await sleep(60);
    await p.shot("desktop-play");
    for (const type of ["keyDown", "keyUp"]) {
      await p.cdp.send("Input.dispatchKeyEvent", { type, code: "Space", key: " ", text: type === "keyDown" ? " " : undefined, windowsVirtualKeyCode: 32 });
    }
    await retry(() => p.eval("shuffall.board.score > 0"), "Space scored the risen row", 3000);
  }],

  "desktop: names, settings and themes": [DESKTOP, async (p) => {
    await p.shot("desktop-menu");
    await p.eval(`document.getElementById("menu-player-name-input").focus()`);
    for (const ch of "a b") {
      await p.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", text: ch, key: ch, code: ch === " " ? "Space" : `Key${ch.toUpperCase()}` });
    }
    assert((await p.eval(`document.getElementById("menu-player-name-input").value`)) === "a b", "Space is swallowed in the name field");

    await p.play();
    await p.fill(0, "cat");
    await p.eval("shuffall.testBoard = shuffall.board; 0");
    await p.click("pause-btn-hud");
    await p.click("btn-pause-settings");
    await p.click("btn-settings-edit-name");
    await p.eval(`document.getElementById("player-name-input").value = "tester"; document.getElementById("name-form").requestSubmit()`);
    assert((await p.state()) === "settings", "editing the name should return to settings");
    await p.eval(`shuffall.handleThemeChange("gruvbox-light")`);
    await p.click("btn-settings-back");
    assert((await p.state()) === "paused", "settings should return to the paused game");
    await p.click("btn-pause-resume");
    assert(await p.eval("shuffall.board === shuffall.testBoard"), "the running game was replaced");
    await p.shot("desktop-light");
  }],

  "game over: name prompt, skip and late responses": [PHONE, async (p) => {
    const over = `shuffall.board.score = 12; shuffall.board.game_over = true; shuffall.board.ended_at = performance.now(); shuffall.handleGameOver(); if (shuffall.state === "ending") shuffall.finishGame(); 0`;
    await p.play();
    await p.eval(over);
    assert((await p.state()) === "game_over", "offline players should not be asked for a name");
    await p.shot("phone-gameover");

    // Pretend a leaderboard exists, with a reply we control
    await p.eval(`shuffall.leaderboard.isConfigured = () => true;
      shuffall.submits = 0;
      shuffall.leaderboard.submitAndRefresh = () => { shuffall.submits++; return new Promise((r) => { shuffall.reply = r; }); }; 0`);
    await p.play();
    await p.eval(over);
    assert((await p.state()) === "name_entry", "should ask for a name before publishing");
    await p.shot("phone-name");
    await p.click("btn-name-cancel");
    assert((await p.state()) === "game_over", "skipping should still show the results");
    assert((await p.eval("shuffall.submits")) === 0, "skipping must not publish the score");

    await p.play();
    await p.eval(over);
    await p.eval(`document.getElementById("player-name-input").value = "tester"; document.getElementById("name-form").requestSubmit()`);
    assert((await p.eval("shuffall.submits")) === 1, "score should be published once");
    await p.click("btn-gameover-restart");
    await p.eval("shuffall.reply()");
    await sleep(50);
    assert((await p.eval(`document.getElementById("gameover-overlay").classList.contains("hidden")`)), "a late reply covered the new game");
  }],
  "effects: streak, wrong word, danger countdown, collapse": [PHONE, async (p) => {
    await p.play();
    await p.eval(`import("/web/src/board.js").then(({ Row }) => shuffall.board.rows.push(new Row(), new Row()))`);
    const confirm = (row, end) => p.eval(`shuffall.board.try_clear_segment(${row}, 0, ${end}, performance.now()); 0`);
    await p.fill(0, "cat");
    await p.fill(1, "quizzed");
    await p.fill(2, "xqz");
    await confirm(0, 2);
    await sleep(200);
    await p.shot("fx-checking");
    await retry(() => p.eval("shuffall.board.words_made === 1"), "first word", 3000);
    await confirm(1, 6);
    await retry(() => p.eval("shuffall.board.words_made === 2"), "second word", 3000);
    await sleep(60);
    assert((await p.eval("shuffall.effects.streak")) === 2, "two quick words should be a streak");
    assert((await p.eval("shuffall.effects.particles.length")) > 50, "bingo should throw confetti");
    await p.shot("fx-bingo");
    await confirm(1, 2); // the full row has gone, so the last one moved down
    await retry(() => p.eval("shuffall.board.rows[1].isLocked(0)"), "wrong word locks", 3000);
    await sleep(500);
    await p.shot("fx-locked");

    // Stack over the line: countdown, then the collapse and the results
    await p.eval(`import("/web/src/board.js").then(({ Row }) => {
      for (let i = 0; i < 7; i++) {
        const row = new Row();
        [..."stonejw"].forEach((l, c) => { if ((i + c) % 3) row.cells[c] = l; });
        shuffall.board.rows.push(row);
      }
    })`);
    await retry(() => p.eval("shuffall.board.grace_active"), "grace period");
    await sleep(500);
    await p.shot("fx-danger");
    await p.eval("shuffall.board.grace_end = performance.now(); 0");
    await retry(async () => (await p.state()) === "ending", "collapse");
    await sleep(350);
    await p.shot("fx-collapse");
    await retry(async () => (await p.state()) === "game_over", "results after the collapse", 4000);
    await sleep(900);
    assert((await p.eval(`document.getElementById("gameover-words").textContent`)) === "2", "results should count 2 words");
    assert((await p.eval(`document.getElementById("gameover-longest").textContent`)) === "QUIZZED", "longest word");
    assert((await p.eval(`document.getElementById("gameover-score").textContent.split(": ")[1]`)) === (await p.eval("String(Math.round(shuffall.board.score * 100) / 100)")), "score should finish counting up");
    await p.shot("fx-results");
  }],

  "effects: off means still, skip works": [PHONE, async (p) => {
    await p.eval(`shuffall.handleOpenSettings()`);
    await p.shot("fx-settings");
    assert(await p.eval(`document.getElementById("btn-settings-vibration").offsetHeight > 0`), "vibration toggle missing on touch");
    await p.eval(`shuffall.handleEffectsChange("off")`);
    await p.play();
    await p.fill(0, "cat");
    await p.eval("shuffall.board.try_clear_segment(0, 0, 2, performance.now()); 0");
    await retry(() => p.eval("shuffall.board.words_made === 1"), "word", 3000);
    assert((await p.eval("shuffall.effects.particles.length")) === 0, "no particles when off");
    await p.eval("shuffall.board.game_over = true; shuffall.handleGameOver(); 0");
    assert((await p.state()) === "game_over", "no collapse when off");

    await p.eval(`shuffall.handleEffectsChange("full")`);
    await p.play();
    await p.eval("shuffall.board.end_reason = 'top_out'; shuffall.board.game_over = true; shuffall.handleGameOver(); 0");
    await p.tap([200, 400]);
    assert((await p.state()) === "ending", "a tap already in flight must not skip");
    await sleep(350);
    await p.tap([200, 400]);
    assert((await p.state()) === "game_over", "a tap should skip the collapse");
  }],
};

// Timings are only meaningful with the machine to itself, so these run last.
// This covers the game's own drawing code (about 0.5 ms). Painting the pixels is
// left out: headless Chrome does that without a GPU, so it says nothing about phones.
const soloScenarios = {
  "drawing code for a full board with confetti stays under 3 ms": [PHONE, async (p) => {
    await p.play();
    const ms = await p.eval(`import("/web/src/board.js").then(({ Row, FallingLetter }) => {
      const app = shuffall, b = app.board;
      for (let i = 0; i < 6; i++) { const r = new Row(); r.cells = [..."stonejw"]; b.rows.push(r); }
      for (let i = 0; i < 15; i++) b.falling.push(new FallingLetter("abcdefghijklmno"[i], 30 * i + 30, 60));
      app.effects.confetti(512); app.effects.confetti(512); app.effects.confetti(512);
      app.renderer.renderGame(b, performance.now());
      const frames = [];
      for (let i = 0; i < 120; i++) {
        const start = performance.now();
        app.renderer.renderGame(b, performance.now());
        frames.push(performance.now() - start);
      }
      return frames.sort((a, b) => a - b)[60];
    })`);
    console.log(`    median ${ms.toFixed(1)} ms per frame`);
    assert(ms < 3, `drawing takes ${ms.toFixed(1)} ms per frame`);
  }],
};

// -- runner ---------------------------------------------------------------

async function openPage(browser, debugPort, url, name, viewport) {
  const { browserContextId } = await browser.send("Target.createBrowserContext");
  const { targetId } = await browser.send("Target.createTarget", {
    url: "about:blank", browserContextId, newWindow: true,
  });
  const page = new Page(await connect(`ws://127.0.0.1:${debugPort}/devtools/page/${targetId}`), name);
  await Promise.all(["Page", "Runtime", "Network"].map((d) => page.cdp.send(`${d}.enable`)));
  await page.cdp.send("Network.setBlockedURLs", { urls: ["*env.js*", "https://*"] });
  await page.cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.viewport(viewport);
  await page.cdp.send("Page.navigate", { url });
  await retry(() => page.eval("Boolean(window.shuffall)"), "game to load");
  return page;
}

async function main() {
  const binaries = [process.env.CHROME, "google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  const dirs = (process.env.PATH || "").split(path.delimiter);
  const chromePath = binaries
    .filter(Boolean)
    .flatMap((b) => (path.isAbsolute(b) ? [b] : dirs.map((d) => path.join(d, b))))
    .find((f) => fs.existsSync(f));
  assert(chromePath, "Chrome not found; set CHROME to its path");

  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shuffall-smoke-"));
  const [port, debugPort] = [await freePort(), await freePort()];
  const server = spawn(process.execPath, [DEV_SERVER], { env: { ...process.env, PORT: String(port) }, stdio: "ignore" });
  const chrome = spawn(chromePath, [
    "--headless", "--no-first-run", "--mute-audio",
    "--disable-renderer-backgrounding", "--disable-background-timer-throttling",
    "--disable-backgrounding-occluded-windows",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore" });

  let failed = 0;
  try {
    const url = `http://localhost:${port}/web/index.html?debug`;
    const [info] = await Promise.all([
      retry(async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json(), "Chrome to start"),
      retry(async () => (await fetch(url)).ok, "dev server to start"),
    ]);
    const browser = await connect(info.webSocketDebuggerUrl);

    const worker = async (queue) => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [name, [viewport, run]] = next;
        try {
          const page = await openPage(browser, debugPort, url, name, viewport);
          await run(page);
          assert(!page.errors.length, `page error: ${page.errors[0]}`);
          console.log(`  ✓ ${name}`);
        } catch (err) {
          failed++;
          console.error(`  ✗ ${name}\n      ${err.message}`);
        }
      }
    };
    const queue = Object.entries(scenarios);
    await Promise.all(Array.from({ length: 4 }, () => worker(queue)));
    await worker(Object.entries(soloScenarios));
    await browser.send("Browser.close").catch(() => {});
  } finally {
    const exited = chrome.exitCode !== null || new Promise((r) => chrome.once("exit", r));
    await Promise.race([exited, sleep(3000)]);
    chrome.kill();
    server.kill();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  console.log(failed ? `\n${failed} scenario(s) failed` : "\nAll smoke scenarios passed");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
