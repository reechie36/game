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

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "dev_server.mjs");
const BUILD = path.join(path.dirname(DEV_SERVER), "build.mjs");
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

  "touch: drag, then tap twice to confirm; the hint fades": [PHONE, async (p) => {
    await p.play();
    await p.fill(0, "ca");
    await p.spawn("t", 300, 200);
    const from = await p.point(300, 200);
    const to = await p.cell(0, 2);
    await p.touch("touchStart", [from]);
    await p.touch("touchMove", [[from[0], from[1] + 60]]);
    const offset = await p.eval(`(() => {
      const r = shuffall.canvas.getBoundingClientRect();
      return ${from[1] + 60} - (r.top + shuffall.inputHandler.dragging.y * r.width / shuffall.board.layout.width);
    })()`);
    assert(Math.abs(offset) < 2, `letter should stay under the finger, off by ${offset}px`);
    await p.touch("touchMove", [[to[0] + 8, to[1] + 10]]);
    await p.shot("phone-drag");
    await p.touch("touchEnd", []);
    assert((await p.rowText(0)) === "cat....", `expected cat, got ${await p.rowText(0)}`);
    await p.shot("phone-confirm");
    // Two different tiles of the word, as a thumb would
    await sleep(500);
    await p.tap(await p.cell(0, 0));
    await p.tap(await p.cell(0, 2));
    await retry(() => p.eval("shuffall.board.score > 0"), "word scored", 3000);
    await p.shot("phone-score");
    const faded = () => p.eval(`document.getElementById("confirm-hint").classList.contains("faded")`);
    assert(!(await faded()), "the hint should show at first");
    await p.eval("shuffall.board.started_at -= 8000; 0");
    await retry(faded, "hint to fade", 2000);
    await p.shot("phone-no-hint");
    // Someone who never scored a word still needs it
    await p.eval("shuffall.wordBook.words.clear(); 0");
    await retry(async () => !(await faded()), "hint to stay for new players", 2000);

    // Moving two tiles in quick succession must not confirm anything
    await p.eval("shuffall.board.words_made = 0; 0");
    await p.fill(0, "dog");
    const [d, o] = [await p.cell(0, 0), await p.cell(0, 1)];
    await p.touch("touchStart", [d]);
    await p.touch("touchMove", [[d[0] + 20, d[1] - 60]]);
    await p.touch("touchMove", [d]);
    await p.touch("touchEnd", []);
    await p.tap(o);
    await sleep(700);
    assert((await p.eval("shuffall.board.words_made")) === 0 && (await p.rowText(0)).startsWith("dog"), "a drag is not a tap");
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
    await p.touch("touchMove", [to]);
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
        const c = box("game-canvas"), h = box("pause-btn-hud"), b = box("confirm-hint");
        if (c.left < -1 || c.right > innerWidth + 1 || c.top < -1 || c.bottom > innerHeight + 1) return "board off screen";
        if (b.height < 10 || b.bottom > innerHeight || b.right > innerWidth || b.left < 0) return "hint off screen";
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

  "leaderboard: scores earned offline are sent later, once": [PHONE, async (p) => {
    await p.eval(`import("/web/src/config.js").then(({ SUPABASE_CONFIG }) => {
      Object.assign(SUPABASE_CONFIG, { url: "http://leaderboard.test", anonKey: "k" });
      window.net = "down"; window.posts = []; window.ids = [];
      const real = window.fetch;
      window.fetch = async (url, options = {}) => {
        if (!String(url).startsWith("http://leaderboard.test")) return real(url, options);
        if (net === "down") throw new TypeError("offline");
        if (net === "paused") return new Response("{}", { status: 503 });
        if (options.method !== "POST") {
          window.lastQuery = decodeURIComponent(url);
          return Response.json(url.includes("season=eq.1") ? [{ player_name: "Old Champ", score: 99, client_id: "x" }] : []);
        }
        const body = JSON.parse(options.body);
        if (body.p_words?.[0][0] === "bad") return Response.json({ message: "refused" }, { status: 400 });
        posts.push([String(url).split("/").pop(), body.p_mode ?? body.score, body.p_season ?? body.season, body.p_words ?? null]);
        if (window.loseAnswer) { window.loseAnswer = false; ids.push(body.p_id); throw new TypeError("connection lost"); }
        ids.push(body.p_id);
        return new Response(null, { status: 201 });
      };
      shuffall.profileManager.setPlayerName("tester");
    })`);
    const pending = () => p.eval(`JSON.parse(localStorage.getItem("shuffall_pending_scores") || "[]").length`);
    await p.eval(`shuffall.leaderboard.submitAndRefresh([{ word: "cat", points: 10, multipliers: [2] }], "endless", 60000)`);
    assert((await p.eval("shuffall.leaderboard.error")).includes("will be posted"), "should explain the delay");
    await p.eval(`net = "paused"; shuffall.leaderboard.submitAndRefresh([{ word: "dog", points: 5 }], "time_attack", 120000)`);
    // A score left over from the previous version of the game
    await p.eval(`(() => { const k = "shuffall_pending_scores", q = JSON.parse(localStorage.getItem(k)); q.push({ id: "old", mode: "endless", payload: { player_name: "t", score: 7, season: 2 } }); localStorage.setItem(k, JSON.stringify(q)); })()`);
    assert((await pending()) === 3, "all scores should wait");
    await p.eval(`net = "up"; window.dispatchEvent(new Event("online")); shuffall.leaderboard.flush().then(() => 0)`);
    assert((await pending()) === 0, "queue should be empty");
    assert((await p.eval("JSON.stringify(posts)")) === '[["submit_score","endless",2,[["cat",2]]],["submit_score","time_attack",0,[["dog"]]],["endless_leaderboard",7,2,null]]', `posted ${await p.eval("JSON.stringify(posts)")}`);
    await p.eval(`shuffall.leaderboard.submitAndRefresh([{ word: "bad", points: 6 }], "endless")`);
    assert((await p.eval("shuffall.leaderboard.error")).includes("refused") && (await pending()) === 0, "refused scores must not be retried");
    // The server got it but the answer was lost: the resend carries the same id
    await p.eval(`ids.length = 0; loseAnswer = true; shuffall.leaderboard.submitAndRefresh([{ word: "cow", points: 8 }], "endless")`);
    await p.eval(`shuffall.leaderboard.flush().then(() => 0)`);
    assert(await p.eval(`ids.length === 2 && ids[0] === ids[1] && /^[0-9a-f-]{36}$/.test(ids[0])`), "a resend must keep its id");
    await p.eval(`posts.length = 0; shuffall.leaderboard.submitAndRefresh([], "endless")`);
    assert((await p.eval("posts.length")) === 0 && (await p.eval("shuffall.leaderboard.error")).includes("Score a word"), "an empty game is not posted");

    const board = () => p.eval(`document.getElementById("leaderboard-body").textContent + document.getElementById("leaderboard-status").textContent`);
    await p.eval(`shuffall.handleOpenLeaderboard("endless")`);
    await retry(async () => (await board()).includes("Be the first"), "empty Season 2");
    assert((await p.eval("lastQuery")).includes("season=eq.2"), "should ask for Season 2");
    await p.shot("season-2");
    await p.click("btn-leaderboard-season");
    await retry(async () => (await board()).includes("Old Champ"), "Season 1 scores");
    await p.shot("season-1");
    await p.click("btn-leaderboard-time");
    await sleep(100);
    assert(!(await p.eval("lastQuery")).includes("season"), "Time Attack has no seasons");
    assert(await p.eval(`document.getElementById("btn-leaderboard-season").hidden`), "season switch is for Endless only");

    // An old profile keeps its best as a past season
    const bests = await p.eval(`(() => {
      localStorage.setItem("letter_rise_profile", JSON.stringify({ client_id: "c", player_name: "tester", personal_best: 763, personal_bests: { endless: 763, time_attack: 50 } }));
      const { profile } = new shuffall.profileManager.constructor();
      return JSON.stringify([profile.personal_bests, profile.past_bests, profile.player_name]);
    })()`);
    assert(bests === '[{"endless":0,"time_attack":50,"daily":0},{"1":763},"tester"]', `season change broke the profile: ${bests}`);
  }],

  "word book: collect, browse, hints, sets, backup": [PHONE, async (p) => {
    const text = (id) => p.eval(`document.getElementById("${id}").textContent`);
    const score = async (word) => {
      const made = await p.eval("shuffall.board.words_made");
      await p.eval(`import("/web/src/board.js").then(({ Row }) => {
        const row = new Row();
        [..."${word}"].forEach((l, i) => { row.cells[i] = l; });
        shuffall.board.rows = [row];
        shuffall.board.try_clear_segment(0, 0, ${word.length - 1}, performance.now());
      })`);
      await retry(() => p.eval(`shuffall.board.words_made === ${made + 1}`), `scoring ${word}`, 3000);
      return p.eval("shuffall.board.score_popups.at(-1).note");
    };
    await p.click("btn-menu-wordbook");
    assert((await p.state()) === "wordbook" && (await text("wordbook-total")) === "0 words found", "empty book");
    assert((await text("wordbook-body")).includes("None yet"), "empty page should say so");

    await p.play();
    assert((await score("cat")) === "FIRST COMMON WORD!", "first of a rarity");
    await sleep(150);
    await p.shot("wordbook-first");
    assert((await score("dog")) === "NEW WORD", "new word");
    assert((await score("dog")) === "", "a repeat is not new");
    for (const word of ["qi", "kayak", "quiz"]) await score(word);

    await p.eval(`shuffall.switchState("menu")`);
    await p.click("btn-menu-wordbook");
    assert((await text("wordbook-total")) === "5 words found", await text("wordbook-total"));
    assert(/DOGbest 5 · 2x/.test(await text("wordbook-body")), "repeats should be counted");
    assert((await text("wordbook-body")).includes("Almost there"), "hints expected");
    await p.shot("wordbook-tier");
    const wide = await p.eval(`[...document.querySelectorAll(".wordbook-panel, .wordbook-panel *")].some((e) => e.getBoundingClientRect().right > innerWidth + 1)`);
    assert(!wide, "word book is wider than the phone");
    // Hints never give the answer away
    assert(await p.eval(`[1,2,3,4,5,6,7,8].every((t) => shuffall.wordBook.hints(t).every((h) => !shuffall.wordBook.words.has(h.word)))`), "hinted at a found word");

    await p.eval(`[...document.querySelectorAll(".wordbook-tab")].find((t) => t.textContent.startsWith("Q without U")).click()`);
    assert((await text("wordbook-body")).includes("1 of 20"), "set progress");
    await p.shot("wordbook-set");
    await p.eval(`(() => { const s = document.getElementById("wordbook-search"); s.value = "Q"; s.dispatchEvent(new Event("input")); })()`);
    assert((await text("wordbook-body")).startsWith('2 found with "Q"'), "search");

    const result = await p.eval(`(() => {
      const book = shuffall.wordBook, file = book.serialize();
      const again = book.importFrom(file), times = book.words.get("dog").times;
      const added = book.importFrom(JSON.stringify({ v: 1, words: { zebra: [1, 16], notaword: [1, 1], cow: ["<b>", 2] } }));
      let refused = false;
      try { book.importFrom('{"hello":1}'); } catch { refused = true; }
      book.load();
      return JSON.stringify([again, times, added, refused, book.size]);
    })()`);
    assert(result === "[0,2,1,true,6]", `backup: ${result}`);

    // A big collection must not slow down scoring or opening the book
    const ms = JSON.parse(await p.eval(`import("/web/src/data.js").then(({ WORD_TIERS }) => {
      const book = shuffall.wordBook;
      [...WORD_TIERS.keys()].filter((w, i) => i % 4 === 0).forEach((w) => book.words.set(w, { times: 1, best: 5 }));
      const t0 = performance.now(); book.record("zoo", 12);
      const t1 = performance.now(); shuffall.wordBookView.open();
      return JSON.stringify([t1 - t0, performance.now() - t1]);
    })`));
    console.log(`    9,500 words: record ${ms[0].toFixed(0)} ms, open ${ms[1].toFixed(0)} ms`);
    assert(await p.eval(`Promise.all([import("/web/src/wordbook_view.js"), import("/web/src/data.js")]).then(([v, d]) =>
      Object.entries(v.TIER_EXAMPLES).every(([t, words]) => words.every((w) => d.WORD_TIERS.get(w) === Number(t))))`), "a rarity example is in the wrong rarity");
    await p.cdp.send("Page.reload");
    await sleep(300);
    await retry(() => p.eval("Boolean(window.shuffall) && shuffall.wordBook.words.has('zebra')"), "book to survive a reload");
  }],

  "daily: one ranked try, practice, streak, share": [PHONE, async (p) => {
    const text = (id) => p.eval(`document.getElementById("${id}").textContent`);
    await p.eval(`import("/web/src/config.js").then(({ SUPABASE_CONFIG }) => {
      Object.assign(SUPABASE_CONFIG, { url: "http://leaderboard.test", anonKey: "k" });
      window.posts = []; window.queries = []; window.plays = [];
      const real = window.fetch;
      window.fetch = async (url, options = {}) => {
        if (!String(url).startsWith("http://leaderboard.test")) return real(url, options);
        if (String(url).endsWith("count_play")) { plays.push(JSON.parse(options.body).p_mode); return Response.json(null); }
        if (options.method === "POST") { posts.push(JSON.parse(options.body)); return Response.json(5); }
        queries.push(decodeURIComponent(url));
        const me = shuffall.profileManager.profile.client_id;
        return Response.json([{ player_name: "Ann", score: 50, rarest_word_found: "quiz", client_id: "x" }, { player_name: "tester", score: 5, rarest_word_found: "cat", client_id: me }]);
      };
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.shared = t; } } });
      Object.defineProperty(navigator, "share", { value: undefined });
      shuffall.profileManager.setPlayerName("tester"); shuffall.profileManager.markHowtoSeen();
      const day = Math.floor(Date.now() / 86400000);
      shuffall.profileManager.profile.streak = { count: 2, last: day - 1 };
      shuffall.switchState("settings"); shuffall.switchState("menu");
    })`);
    const day = Math.floor(Date.now() / 86400000);
    assert((await text("menu-daily-status")) === "Keep your 2 day streak", await text("menu-daily-status"));
    await p.shot("daily-menu");

    // The leaderboard must not give today's words away
    await p.eval(`shuffall.handleOpenLeaderboard("daily")`);
    await retry(async () => (await text("leaderboard-body")).includes("Ann"), "daily scores");
    assert(!(await text("leaderboard-body")).includes("quiz"), "rarest words are hidden before playing");
    assert((await p.eval("queries.at(-1)")).includes(`day=eq.${new Date(day * 86400000).toISOString().slice(0, 10)}`), "asks for today");
    await p.click("btn-leaderboard-season");
    await retry(async () => (await text("leaderboard-body")).includes("quiz"), "yesterday's words are fine");

    await p.eval(`shuffall.switchState("menu")`);
    await p.click("btn-menu-daily");
    await p.shot("daily-start");
    assert((await text("btn-daily-play")) === "START RANKED RUN", "ranked first");
    const run = async (words) => {
      await p.eval(`shuffall.countdownEnd = 0; 0`);
      await retry(async () => (await p.state()) === "playing", "daily game");
      await p.eval(`(() => { const b = shuffall.board; b.word_log = ${JSON.stringify(words)}; b.words_made = b.word_log.length; b.score = 5;
        b.ended_at = performance.now(); b.game_over = true; b.end_reason = "stack"; shuffall.handleGameOver(); if (shuffall.state === "ending") shuffall.finishGame(); })()`);
      await sleep(150);
    };
    await p.click("btn-daily-play");
    assert(await p.eval("shuffall.profileManager.canPlayRanked(" + day + ")"), "the countdown must not use the try");
    await run([{ word: "cat", points: 5, multipliers: [] }]);
    await retry(async () => (await text("gameover-rank")) === "Daily Rank: #2", "daily rank");
    const sent = JSON.parse(await p.eval("JSON.stringify(posts)"));
    assert(sent.length === 1 && sent[0].p_mode === "daily" && sent[0].p_season === day, "posts the day");
    await p.shot("daily-results");
    await p.click("btn-gameover-share");
    const shared = await p.eval("window.shared");
    assert(shared.includes("5 points, 1 word, #2 so far") && shared.includes("🟥1") && shared.includes("3 day streak"), shared);
    assert(!/cat/i.test(shared), "no spoilers");

    await p.click("btn-gameover-restart");
    await run([{ word: "dog", points: 5, multipliers: [] }]);
    assert((await p.eval("posts.length")) === 1, "practice must not be posted");
    assert((await p.eval("plays.join()")) === "daily,daily_practice", await p.eval("plays.join()"));
    assert((await text("gameover-rank")) === "Practice run. Your ranked score is 5.", await text("gameover-rank"));
    assert(await p.eval(`document.getElementById("btn-gameover-share").hidden`), "no share for practice");
    await p.eval(`shuffall.switchState("menu")`);
    assert((await text("menu-daily-status")) === "Today: 5, #2", await text("menu-daily-status"));
    await p.click("btn-menu-daily");
    await p.shot("daily-done");

    // A new day; leaving midway uses the try, finishing practice keeps the streak
    await p.eval(`(() => { const pr = shuffall.profileManager.profile; pr.daily.day -= 1; pr.streak.last -= 1; shuffall.openDaily(); })()`);
    await p.click("btn-daily-play");
    await p.eval(`shuffall.countdownEnd = 0; 0`);
    await retry(async () => (await p.state()) === "playing", "second day");
    await p.eval("shuffall.pauseGame()");
    assert((await text("pause-note")).includes("ranked run"), "pause should warn");
    await p.click("btn-pause-menu");
    assert((await text("menu-daily-status")).includes("Ranked try used"), "try is used");
    const saved = JSON.parse(await p.eval(`localStorage.getItem("letter_rise_profile")`));
    assert(saved.daily.day === day && !saved.daily.done && saved.streak.count === 3, "try is remembered");
    await p.click("btn-menu-daily");
    await p.click("btn-daily-play");
    await run([]);
    assert((await p.eval("shuffall.profileManager.streak(" + day + ")")) === 4, "practice keeps the streak");

    // Same letters at any frame rate and on any screen
    const same = await p.eval(`Promise.all([import("/web/src/board.js"), import("/web/src/config.js")]).then(([{ Board }, { LAYOUTS }]) => {
      const play = (layout, step, first) => {
        const b = new Board(0, "daily", layout, ${day}), out = [];
        const push = b.falling.push;
        for (let t = 0; t < 119000 && !b.game_over; t += step) {
          b.update(step / 1000, t);
          for (const f of b.falling) if (!f.seen) { f.seen = true; if (f.letter) out.push(f.letter); }
          b.falling = b.falling.slice(-first);
          b.rows.length = 1;
        }
        return out.join("");
      };
      const a = play(LAYOUTS.square, 16, 14), c = play(LAYOUTS.portrait, 33, 3);
      return a.length > 150 && c.length > 150 && (a.startsWith(c) || c.startsWith(a));
    })`);
    assert(same, "letters must not depend on the device");
  }],

  "targets: one goal at a time, only where there is room; plays are counted": [PHONE, async (p) => {
    const strip = () => p.eval(`document.getElementById("target-strip").innerText`);
    await p.eval(`import("/web/src/config.js").then(({ SUPABASE_CONFIG }) => {
      Object.assign(SUPABASE_CONFIG, { url: "http://leaderboard.test", anonKey: "k" });
      window.calls = [];
      const real = window.fetch;
      window.fetch = async (url, options = {}) => {
        if (!String(url).startsWith("http://leaderboard.test")) return real(url, options);
        if (options.method === "POST") { calls.push([String(url).split("/").pop(), options.body]); return new Response(null, { status: 204 }); }
        const me = shuffall.profileManager.profile.client_id;
        return Response.json([["a", "Ann", 90], ["b", "<b>Bo", 60], ["a", "Ann", 50], [me, "me", 40]].map(([client_id, player_name, score]) => ({ client_id, player_name, score })));
      };
      shuffall.profileManager.profile.personal_bests.endless = 40;
    })`);
    await p.play();
    const at = async (score, text) => {
      await p.eval(`shuffall.board.score = ${score}; 0`);
      await retry(async () => (await strip()) === text, `"${text}", not "${await strip()}"`, 3000);
    };
    await at(12.5, "27.5 to beat your best");
    await p.shot("target-strip");
    await at(41, "19 to pass <b>Bo");
    await at(60, "0.1 to pass <b>Bo");
    await at(61, "29 to pass Ann");
    await at(91, "Ahead of everyone!");
    await p.eval(`(() => { const b = shuffall.wordBook; ["the","and","for","that","this","with","you"].forEach((w) => b.record(w, 5)); shuffall.targets.onNewWord("you", performance.now()); })()`);
    await retry(async () => (await strip()) === "3 more Common words to reach 10", "word book goal", 3000);
    assert((await p.eval("JSON.stringify(calls)")) === JSON.stringify([["count_play", '{"p_mode":"endless"}']]), `counted ${await p.eval("JSON.stringify(calls)")}`);

    // Nothing may cover the board or leave the screen, on any phone
    for (const [width, height] of [[390, 844], [390, 664], [360, 640], [320, 568], [412, 915], [844, 390]]) {
      await p.cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
      await sleep(150);
      const fits = JSON.parse(await p.eval(`(() => {
        const r = (id) => document.getElementById(id).getBoundingClientRect();
        const s = r("target-strip");
        return JSON.stringify([s.height === 0, s.height === 0 || (s.top >= 0 && s.bottom <= r("hud").top + 1 && s.left >= 0 && s.right <= innerWidth)]);
      })()`));
      assert(fits[1], `strip does not fit at ${width}x${height}`);
      if (height === 844) {
        assert(!fits[0], "strip expected on a tall phone");
        const m = JSON.parse(await p.eval(`(() => {
          const r = (id) => document.getElementById(id).getBoundingClientRect();
          const s = r("target-strip"), c = r("game-canvas"), b = shuffall.board, k = c.width / b.layout.width;
          const first = b.cell_rect(0, 0), last = b.cell_rect(0, 6);
          return JSON.stringify({ top: s.top, bottom: innerHeight - (c.top + (first.y + first.height) * k), gap: r("pause-btn-hud").top - s.bottom,
            left: r("hud-score").left - (c.left + first.x * k), right: r("hud-time").right - (c.left + (last.x + last.width) * k) });
        })()`));
        assert(Math.abs(m.top - m.bottom) <= 4 && m.gap >= 16 && Math.abs(m.left) <= 1 && Math.abs(m.right) <= 1, `uneven margins: ${JSON.stringify(m)}`);
      }
      if (height < 640) assert(fits[0], `strip should be hidden at ${width}x${height}`);
    }
  }],

  "menus: glass over the falling letters, solid when effects are off": [PHONE, async (p) => {
    const look = (id) => p.eval(`(() => { const s = getComputedStyle(document.querySelector("#${id} .overlay-panel")); return s.backdropFilter + "|" + s.backgroundImage.slice(0, 6); })()`);
    assert((await look("menu-overlay")).startsWith("blur"), "menu should be glass");
    assert((await look("pause-overlay")).startsWith("none"), "pause must keep the board covered");
    await sleep(300);
    await p.shot("glass-menu");
    await p.play();
    await p.eval("shuffall.pauseGame(); 0");
    await sleep(100);
    await p.shot("tone-pause");
    for (const [name, open] of Object.entries({
      settings: "shuffall.handleOpenSettings()", daily: "shuffall.openDaily()", book: "shuffall.openWordBook()", howto: "shuffall.openHowto(false)",
    })) {
      await p.eval(`shuffall.switchState("menu"); ${open}; 0`);
      await sleep(150);
      await p.shot(`glass-${name}`);
    }
    // Labels stay readable on every coloured button, title and theme
    for (const theme of ["default", "gruvbox-dark", "gruvbox-light"]) {
      await p.eval(`shuffall.handleThemeChange("${theme}"); shuffall.switchState("menu"); 0`);
      await sleep(300);
      await p.shot(`tone-${theme}`);
      const worst = JSON.parse(await p.eval(`(() => {
        const ctx = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
        const paint = (...layers) => { ctx.clearRect(0, 0, 1, 1); for (const c of layers) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); } return ctx.getImageData(0, 0, 1, 1).data; };
        const lum = (d) => [0.2126, 0.7152, 0.0722].reduce((sum, k, i) => { const v = d[i] / 255; return sum + k * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0);
        const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
        const page = getComputedStyle(document.documentElement).getPropertyValue("--bg-color");
        return JSON.stringify([...document.querySelectorAll("[data-tone]")].map((el) => {
          const s = getComputedStyle(el);
          return [ratio(paint(page, s.color), paint(page, s.backgroundColor)), el.id || el.textContent];
        }).sort((a, b) => a[0] - b[0])[0]);
      })()`));
      assert(worst[0] >= 4.5, `${theme}: "${worst[1]}" has contrast ${worst[0].toFixed(1)}`);
    }
    assert(await p.eval(`document.querySelector("#btn-settings-public").dataset.tone === "play"`), "a setting that is on is green");
    await p.eval(`shuffall.handleEffectsChange("off"); 0`);
    assert((await look("menu-overlay")) === "none|none", `effects off: ${await look("menu-overlay")}`);
  }],

  "learning: results, better words, meanings": [PHONE, async (p) => {
    // Stand-in for Wiktionary, using the shape and markup of its real answers
    await p.eval(`(() => {
      const form = (base) => '<span class="form-of-definition">plural of <span class="form-of-definition-link"><a title="' + base + '">' + base + '</a></span></span><style>.x{}</style>';
      const pages = {
        stones: { en: [{ partOfSpeech: "Noun", definitions: [{ definition: "" }, { definition: form("stone") }] }] },
        stone: { en: [{ partOfSpeech: "Symbol", definitions: [{ definition: "Language code" }] }, { partOfSpeech: "Noun", definitions: [{ definition: 'A <a href="/wiki/hard">hard</a> <img src=x onerror="window.pwned=1">substance:' }] }] },
      };
      window.lookups = [];
      const real = window.fetch;
      window.fetch = async (url, options) => {
        if (!String(url).includes("wiktionary.org")) return real(url, options);
        const word = String(url).split("/").pop();
        lookups.push(word);
        if (word === "cat") throw new TypeError("offline");
        return pages[word] ? Response.json(pages[word]) : Response.json({}, { status: 404 });
      };
    })()`);
    await p.play();
    await p.eval(`shuffall.board.word_log = [["cat", 5], ["stones", 6], ["cat", 10], ["qi", 13.2]].map(([word, points]) => ({ word, points }));
      shuffall.board.words_made = 4; shuffall.board.score = 34.2; shuffall.board.game_over = true; shuffall.handleGameOver(); shuffall.finishGame(); 0`);
    const cards = JSON.parse(await p.eval(`JSON.stringify([...document.querySelectorAll("#results-words .word-card")].map((c) => c.textContent))`));
    assert(cards.includes("CATCommon +10") && cards.filter((c) => c.startsWith("CAT")).length === 1, `word list: ${cards}`);
    assert(cards.indexOf("QIUncommon +13.2") < cards.indexOf("CATCommon +10"), "rarest words first");
    assert(cards.some((c) => c.includes("from STONES")), `expected a better word from STONES: ${cards}`);
    assert(await p.eval(`(() => { const r = document.getElementById("btn-gameover-restart").getBoundingClientRect(); return r.bottom <= innerHeight; })()`), "Play Again must stay on the first screen");
    await sleep(900);
    await p.shot("learn-results");
    await p.eval(`document.getElementById("results-words").scrollIntoView(); 0`);
    await p.shot("learn-results-words");

    const tap = (word) => p.eval(`[...document.querySelectorAll("#results-words .word-card")].find((c) => c.textContent.startsWith("${word}")).click()`);
    const meaning = () => p.eval(`document.getElementById("word-dialog-body").innerText`);
    await tap("STONES");
    await retry(async () => (await meaning()).includes("A hard substance."), "base word meaning");
    assert((await meaning()).includes("plural of stone"), await meaning());
    assert(!(await meaning()).includes("Language code"), "symbols are not meanings");
    assert(!(await p.eval("window.pwned")), "dictionary HTML must never run");
    await p.shot("learn-meaning");
    await p.cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "m", code: "KeyM", text: "m" });
    assert((await p.state()) === "game_over", "shortcuts must not act behind the pop-up");
    await p.click("btn-word-dialog-close");
    await tap("STONES");
    await retry(async () => (await meaning()).includes("A hard substance."), "cached meaning");
    assert((await p.eval("lookups.join()")) === "stones,stone", "a known word must not be looked up again");
    await p.click("btn-word-dialog-close");
    await tap("CAT");
    await retry(async () => (await meaning()).includes("Couldn't load"), "failure message");
    await p.click("btn-word-dialog-close");
    await tap("QI");
    await retry(async () => (await meaning()).includes("No short meaning"), "missing word message");
    await p.click("btn-word-dialog-close");

    await p.eval(`shuffall.switchState("menu"); shuffall.openWordBook(); document.querySelector(".rarity-guide").open = true; 0`);
    await p.shot("learn-guide");
    const unsafe = await p.eval(`Promise.all([import("/web/src/wordbook.js"), import("/web/src/data.js"), import("/web/src/wordfilter.js")]).then(([b, d, f]) =>
      b.betterWords([...d.WORD_TIERS.keys()].filter((w, i) => i % 9 === 0), 9999).filter(({ word, from, gain }) => !f.isSuggestable(word) || gain <= 0 || d.WORD_TIERS.get(word) <= d.WORD_TIERS.get(from)).length)`);
    assert(unsafe === 0, "a suggestion was offensive or not better");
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
    await p.eval("shuffall.board.end_reason = 'top_out'; shuffall.board.game_over = true; shuffall.handleGameOver(); shuffall.endingUntil += 60000; 0");
    // Straight after the end, whatever the drawing speed of this machine
    assert(await p.eval(`shuffall.endingStart = performance.now(); window.dispatchEvent(new PointerEvent("pointerdown")); shuffall.state === "ending"`), "a tap already in flight must not skip");
    await p.eval("shuffall.endingStart -= 350; 0");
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

/** The built site: installability, offline play, music ranges and updates. */
async function pwaScenario(p, site) {
  const loaded = () => retry(() => p.eval("Boolean(window.shuffall)"), "built game to load");
  const version = () => p.eval(`document.querySelector('meta[name="app-version"]').content`);
  const barHidden = () => p.eval(`document.getElementById("update-bar").hidden`);
  const manifest = await p.cdp.send("Page.getAppManifest");
  assert(!manifest.errors.length, `manifest: ${manifest.errors[0]?.message}`);
  const { installabilityErrors } = await p.cdp.send("Page.getInstallabilityErrors");
  // Test pages run in private windows, where installing is never offered
  const blockers = installabilityErrors.filter((e) => e.errorId !== "in-incognito");
  assert(!blockers.length, `not installable: ${blockers.map((e) => e.errorId)}`);

  await p.eval("navigator.serviceWorker.ready.then(() => 0)");
  assert(await barHidden(), "a first install is not an update");
  await p.cdp.send("Page.reload");
  await sleep(300);
  await loaded();
  assert(await p.eval("Boolean(navigator.serviceWorker.controller)"), "service worker should be in control");

  const ranges = JSON.parse(await p.eval(`(async () => {
    const { tracks } = await (await fetch("assets/bg-music/manifest.json")).json();
    const get = async (range) => {
      const r = await fetch("assets/bg-music/" + tracks[0], { headers: { Range: range } });
      return [r.status, (await r.arrayBuffer()).byteLength, r.headers.get("Content-Range")];
    };
    return JSON.stringify([await get("bytes=0-"), await get("bytes=0-1"), await get("bytes=100-299")]);
  })()`));
  const size = ranges[0][1];
  assert(ranges.every(([status]) => status === 206), `music ranges need status 206: ${JSON.stringify(ranges)}`);
  assert(ranges[1][1] === 2 && ranges[2][1] === 200, "wrong range length");
  assert(ranges[2][2] === `bytes 100-299/${size}`, `wrong range header ${ranges[2][2]}`);

  // Release a new version while a game is running
  const before = await version();
  site.build("next release");
  await p.play();
  await p.eval("navigator.serviceWorker.getRegistration().then((r) => r.update()).then(() => 0)");
  await retry(async () => !(await barHidden()), "update to be offered");
  assert((await p.state()) === "playing" && (await version()) === before, "an update must not touch a running game");
  assert(await p.eval(`document.getElementById("menu-overlay").classList.contains("hidden")`), "update offer should wait in the menu");
  await p.eval(`shuffall.switchState("menu")`);
  await p.shot("pwa-update");
  await p.click("btn-update");
  await retry(async () => (await version()) !== before && (await p.eval("Boolean(window.shuffall)")), "new version after updating");
  assert(await barHidden(), "update bar should be gone");
  assert((await p.eval(`caches.keys().then((k) => k.filter((n) => n.startsWith("shuffall-app-")).length)`)) === 1, "old version should be deleted");

  // Pull the plug
  await site.stop();
  await p.cdp.send("Page.reload");
  await sleep(300);
  await loaded();
  await p.play();
  await p.fill(0, "cat");
  await p.eval("shuffall.board.try_clear_segment(0, 0, 2, performance.now()); 0");
  await retry(() => p.eval("shuffall.board.score > 0"), "scoring offline", 3000);
  await p.eval("shuffall.audio.preloadAll().then(() => 0)");
  assert((await p.eval("shuffall.audio.buffers.size")) === 9, "sound effects should work offline");
  const tracks = await p.eval(`caches.open("shuffall-music-v1").then((c) => c.keys()).then((k) => k.length)`);
  assert(tracks >= 1, "played music should stay available offline");
}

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

/** Build into a temporary directory and serve it. */
async function serveBuild(dir) {
  const port = await freePort();
  const build = (salt) => {
    const result = spawnSync(process.execPath, [BUILD], {
      env: { ...process.env, OUT: dir, BUILD_SALT: salt }, encoding: "utf-8",
    });
    assert(result.status === 0, `build failed: ${result.stderr}`);
    // Never ship real leaderboard credentials into a test page
    fs.writeFileSync(path.join(dir, "env.js"), "window.ENV = {};\n");
  };
  build("");
  const server = spawn(process.execPath, [DEV_SERVER], {
    env: { ...process.env, ROOT: dir, PORT: String(port) }, stdio: "ignore",
  });
  const exited = new Promise((r) => server.once("exit", r));
  return { port, build, stop: () => { server.kill(); return exited; } };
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

  const site = await serveBuild(path.join(profile, "site"));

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

    try {
      const page = await openPage(browser, debugPort, `http://localhost:${site.port}/index.html?debug`, "pwa", PHONE);
      await pwaScenario(page, site);
      assert(!page.errors.length, `page error: ${page.errors[0]}`);
      console.log("  ✓ built site: installs, updates politely, works offline");
    } catch (err) {
      failed++;
      console.error(`  ✗ built site: installs, updates politely, works offline\n      ${err.message}`);
    }
    await browser.send("Browser.close").catch(() => {});
  } finally {
    const exited = chrome.exitCode !== null || new Promise((r) => chrome.once("exit", r));
    await Promise.race([exited, sleep(3000)]);
    chrome.kill();
    server.kill();
    await site.stop();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  console.log(failed ? `\n${failed} scenario(s) failed` : "\nAll smoke scenarios passed");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
