/**
 * Main game entry point, loop, and state machine for Shuffall Web.
 */

import { AudioEngine } from "./audio.js";
import { Board } from "./board.js";
import { countTiers, dayLabel, shareText, today } from "./daily.js";
import { formatScore, loadWords } from "./data.js";
import { Effects } from "./effects.js";
import { InputHandler } from "./input.js";
import { fitLayout } from "./layout.js";
import { currentPeriod, LeaderboardClient } from "./leaderboard.js";
import { MenuBackground } from "./menu_background.js";
import { setupPwa } from "./pwa.js";
import { ProfileManager } from "./profile.js";
import { GAME_MODES, TIER_NAMES } from "./config.js";
import { Renderer } from "./render.js";
import { TargetStrip } from "./targets.js";
import { WordDialog } from "./word_dialog.js";
import { WordBook } from "./wordbook.js";
import { WordBookView } from "./wordbook_view.js";
import { UIManager } from "./ui.js";

// Vibration patterns in ms, by sound event
const BUZZ = {
  pickup: 8,
  place: 12,
  success: 25,
  bingo: [30, 40, 60],
  error: [20, 40, 20],
  warning: 60,
  game_over: 120,
};
const HINT_MS = 8000; // how long each game shows how to confirm a word
const SKIP_GUARD_MS = 300; // ignore taps already in flight when the game ends

class GameApp {
  constructor() {
    this.canvas = document.getElementById("game-canvas");
    // The menu-family screens (main menu, mode picker, settings, leaderboard) all
    // share the falling-letter backdrop. Each overlay carries its own rain layer so
    // the letters stay behind that overlay's panel; hidden overlays are display:none,
    // so only the visible screen ever animates.
    this.menuBackgrounds = Array.from(
      document.querySelectorAll(".menu-letter-rain"),
      (layer) => new MenuBackground(layer)
    );
    this.profileManager = new ProfileManager();
    const profile = this.profileManager.profile;

    this.audio = new AudioEngine(
      profile.sound_volume,
      profile.sound_muted,
      profile.music_volume
    );

    this.wordBook = new WordBook();
    this.wordBookView = new WordBookView(this.wordBook, (word) => this.wordDialog.open(word));
    this.wordDialog = new WordDialog();
    this.targets = new TargetStrip(this.wordBook);
    this.leaderboard = new LeaderboardClient(this.profileManager);
    this.effects = new Effects(document.getElementById("app-container"));
    this.setEffectsLevel(profile.effects);
    this.renderer = new Renderer(this.canvas, this.effects);
    this.board = new Board(performance.now());

    this.inputHandler = new InputHandler(this.canvas, this.board, {
      // Slight pitch variation keeps repeated clicks from sounding mechanical
      onSound: (sound) => this.playSound(sound, 0.94 + Math.random() * 0.12),
      onPlace: (row, col) => this.effects.onPlace(row, col),
      isActive: () => this.state === "playing",
    });

    this.state = "menu"; // "menu" | "mode_picker" | "daily" | "howto" | "wordbook" | "name_entry" | "settings" | "leaderboard" | "countdown" | "playing" | "paused" | "ending" | "game_over"
    this.nameReturnState = "menu"; // "menu" | "settings" | "game_over"
    this.playAfterHowto = false;
    this.settingsReturnState = "menu";
    this.leaderboardMode = "endless";
    this.selectedMode = "endless";
    this.countdownEnd = 0;
    this.lastTime = performance.now();
    this.isNewBest = false;
    this.submitted = false;

    this.ui = new UIManager({
      onPlay: () => this.handlePlayClick(),
      onModeSelect: (mode) => this.handleModeSelect(mode),
      onMenuNameSubmit: (name) => this.handleMenuNameSubmit(name),
      onDaily: () => this.openDaily(),
      onDailyScores: () => this.handleOpenLeaderboard("daily"),
      onShare: () => this.shareDaily(),
      onLeaderboard: () => this.openGameLeaderboard(),
      onLeaderboardModeSelect: (mode) => this.handleOpenLeaderboard(mode),
      onSeasonToggle: () => this.handleSeasonToggle(),
      onSettings: () => this.handleOpenSettings(),
      onHowto: () => this.openHowto(false),
      onWordBook: () => this.openWordBook(),
      onHowtoDone: () => this.closeHowto(),
      onEditName: () => this.handleEditName(),
      onNameSubmit: (name) => this.handleNameSubmit(name),
      onNameCancel: () => this.handleNameCancel(),
      onPublicToggle: () => this.handlePublicToggle(),
      onEffectsChange: (level) => this.handleEffectsChange(level),
      onVibrationToggle: () => this.handleVibrationToggle(),
      onThemeChange: (theme) => this.handleThemeChange(theme),
      onVolumeChange: (vol) => this.handleVolumeChange(vol),
      onMusicVolumeChange: (vol) => this.handleMusicVolumeChange(vol),
      onMuteToggle: () => this.handleMuteToggle(),
      onSettingsBack: () => this.handleSettingsBack(),
      onResume: () => this.resumeGame(),
      onRestart: () => this.restartGame(),
      onMenu: () => this.switchState("menu"),
      onPauseClick: () => this.togglePause(),
    });

    this.setupGlobalEvents();
    this.setupLayout();
    this.ui.updateSettingsUI(this.profileManager.profile);
    this.applyTheme(this.profileManager.profile.theme);
    this.ui.updateMenuUI(this.profileManager.profile);
    this.ui.updateModePickerUI(this.profileManager.profile);
    this.updateDailyUI();
    this.ui.showState("menu");
  }

  playSound(name, rate = 1) {
    this.audio.play(name, rate);
    this.buzz(name);
  }

  buzz(name) {
    if (this.profileManager.profile.vibration && BUZZ[name]) navigator.vibrate?.(BUZZ[name]);
  }

  setupLayout() {
    const container = document.getElementById("app-container");
    const apply = () => {
      const style = getComputedStyle(container);
      const width =
        container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const height =
        container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const fit = fitLayout(width, height);
      this.layout = fit.layout;
      // Pointer coordinates change meaning with the layout
      if (fit.layout !== this.board.layout) this.inputHandler.cancelDrag();
      this.board.set_layout(fit.layout);
      this.ui.setLayout(fit);
      this.renderer.setLayout(fit.layout, fit.width);
    };
    apply();
    new ResizeObserver(apply).observe(container);
  }

  setupGlobalEvents() {
    // Audio unlock on first user gesture
    const unlockAudio = () => {
      this.audio.ensureContext();
      this.audio.preloadAll().catch((err) => {
        console.warn("Could not preload audio:", err);
      });
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
    window.addEventListener("pointerdown", unlockAudio, { passive: true });
    window.addEventListener("keydown", unlockAudio, { passive: true });

    // Auto-pause when user leaves tab
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && this.state === "playing") {
        this.pauseGame();
      }
    });

    // Scores earned offline
    const sendPending = () => this.leaderboard.flush().catch(() => {});
    window.addEventListener("online", sendPending);
    sendPending();

    window.addEventListener("pointerdown", () => this.skipEnding());

    // Keyboard shortcuts
    window.addEventListener("keydown", (e) => {
      // The pop-up handles its own keys (Escape closes it)
      if (this.wordDialog.isOpen) return;
      if (this.state === "ending") {
        this.skipEnding();
        return;
      }
      if (this.state === "playing" && (e.key === "p" || e.key === "P")) {
        this.pauseGame();
      } else if (this.state === "paused" && (e.key === "p" || e.key === "P")) {
        this.resumeGame();
      } else if (this.state === "game_over") {
        if (e.key === "r" || e.key === "R") {
          this.restartGame();
        } else if (e.key === "l" || e.key === "L") {
          this.openGameLeaderboard();
        } else if (e.key === "m" || e.key === "M") {
          this.switchState("menu");
        }
      } else if (e.key === "Escape") {
        if (this.state === "leaderboard") {
          this.switchState("menu");
        } else if (this.state === "wordbook" || this.state === "daily") {
          this.switchState("menu");
        } else if (this.state === "settings") {
          this.handleSettingsBack();
        } else if (this.state === "howto") {
          this.closeHowto();
        } else if (this.state === "name_entry") {
          this.handleNameCancel();
        }
      }
    });
  }

  switchState(newState) {
    const oldState = this.state;
    this.state = newState;

    if (newState === "menu" && oldState !== "menu") {
      this.board = new Board(performance.now(), "endless", this.layout);
      this.inputHandler.setBoard(this.board);
      this.effects.reset();
      this.submitted = false;
      this.isNewBest = false;
      this.renderer.resetViewportEffects();
      this.renderer.clear();
    }

    if (newState === "playing") {
      if (oldState === "paused") {
        this.audio.playMusic();
      } else {
        this.audio.playNextMusic();
      }
    } else if (oldState === "playing" || newState === "paused" || newState === "ending" || newState === "game_over") {
      this.audio.pauseMusic();
    }

    if (newState === "playing") {
      const now = performance.now();
      if (oldState === "paused") {
        this.board.resume(now);
      }
    } else if (newState === "paused") {
      this.board.pause(performance.now());
      this.inputHandler.cancelDrag();
    }

    if (newState === "menu") this.updateDailyUI();
    this.ui.showState(newState);
  }

  handlePlayClick() {
    this.ui.updateModePickerUI(this.profileManager.profile);
    this.state = "mode_picker";
    this.ui.showState("mode_picker");
  }

  handleModeSelect(mode) {
    if (!GAME_MODES[mode]) return;
    this.selectedMode = mode;
    if (this.profileManager.profile.seen_howto) {
      this.startNewGame(mode);
    } else {
      this.openHowto(true);
    }
  }

  openDaily() {
    this.selectedMode = "daily";
    this.updateDailyUI();
    this.switchState("daily");
  }

  updateDailyUI() {
    const day = today();
    const { profile } = this.profileManager;
    this.ui.updateDailyUI({
      date: dayLabel(day),
      result: profile.daily?.day === day ? profile.daily : null,
      streak: this.profileManager.streak(day),
      playedToday: profile.streak.last === day,
    });
  }

  async shareDaily() {
    const { daily } = this.profileManager.profile;
    if (!daily?.done) return;
    const url = location.origin + location.pathname;
    const text = shareText(daily, this.profileManager.streak(daily.day), url);
    try {
      // Phones get their share sheet, computers the clipboard
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ text });
      } else {
        await navigator.clipboard.writeText(text);
        this.ui.showShareStatus("Copied. Paste it anywhere.");
      }
    } catch (err) {
      if (err?.name !== "AbortError") this.ui.showShareStatus("Couldn't share from this browser.");
    }
  }

  openWordBook() {
    this.wordBookView.open();
    this.switchState("wordbook");
  }

  /** Add scored words to the Word Book and flag the ones worth celebrating. */
  collectWords() {
    for (const event of this.board.events) {
      if (event.type !== "score") continue;
      const { isNew, firstOfTier } = this.wordBook.record(event.word, event.points);
      event.firstOfTier = firstOfTier;
      if (isNew) this.targets.onNewWord(event.word, performance.now());
      if (firstOfTier) event.popup.note = `FIRST ${TIER_NAMES[event.tier].toUpperCase()} WORD!`;
      else if (isNew) event.popup.note = "NEW WORD";
    }
  }

  openHowto(playAfter) {
    this.playAfterHowto = playAfter;
    this.switchState("howto");
  }

  closeHowto() {
    this.profileManager.markHowtoSeen();
    if (this.playAfterHowto) {
      this.startNewGame(this.selectedMode);
    } else {
      this.switchState("menu");
    }
  }

  handleEditName() {
    this.nameReturnState = "settings";
    this.state = "name_entry";
    this.ui.promptName(this.profileManager.profile.player_name);
  }

  handleMenuNameSubmit(name) {
    const success = this.profileManager.setPlayerName(name);
    if (success) {
      this.ui.updateSettingsUI(this.profileManager.profile);
      this.ui.updateMenuUI(this.profileManager.profile);
    }
    return success;
  }

  handleNameSubmit(name) {
    if (!this.profileManager.setPlayerName(name)) {
      this.ui.showNameError();
      return;
    }
    this.ui.updateSettingsUI(this.profileManager.profile);
    this.ui.updateMenuUI(this.profileManager.profile);

    if (this.nameReturnState === "game_over") {
      this.submitScore();
    } else {
      this.switchState(this.nameReturnState);
    }
  }

  handleNameCancel() {
    if (this.nameReturnState === "game_over") {
      this.showResults(null, "Score saved on this device only.");
    } else {
      this.switchState(this.nameReturnState);
    }
  }

  handleSeasonToggle() {
    const mode = this.leaderboardMode;
    const current = currentPeriod(mode);
    this.handleOpenLeaderboard(mode, this.leaderboardPeriod === current ? current - 1 : current);
  }

  /** From the results, open the board that game belongs to. */
  openGameLeaderboard() {
    if (this.state !== "game_over") this.handleOpenLeaderboard();
    else this.handleOpenLeaderboard(this.board.mode, this.board.day ?? undefined);
  }

  handleOpenLeaderboard(mode = this.leaderboardMode, period = currentPeriod(mode)) {
    this.leaderboardPeriod = period;
    this.leaderboardMode = mode;
    this.switchState("leaderboard");
    const current = period === currentPeriod(mode);
    // Today's rarest words would give the letters away
    const spoiler = mode === "daily" && current && this.profileManager.profile.streak.last !== period;
    this.ui.setLeaderboardMode(mode, period, current, spoiler);
    this.ui.renderLeaderboard(
      this.leaderboard.rows,
      this.leaderboard.rank,
      true,
      null,
      this.profileManager.profile.client_id
    );
    this.leaderboard.refresh(mode, period).then(() => {
      // A slower answer for a tab the player has already left
      if (mode !== this.leaderboardMode || period !== this.leaderboardPeriod) return;
      this.ui.renderLeaderboard(
        this.leaderboard.rows,
        this.leaderboard.rank,
        this.leaderboard.loading,
        this.leaderboard.error,
        this.profileManager.profile.client_id
      );
    });
  }

  handleOpenSettings() {
    this.settingsReturnState = this.state;
    this.ui.updateSettingsUI(this.profileManager.profile);
    this.switchState("settings");
  }

  handleSettingsBack() {
    this.switchState(this.settingsReturnState);
  }

  handlePublicToggle() {
    this.profileManager.togglePublic();
    this.ui.updateSettingsUI(this.profileManager.profile);
  }

  handleEffectsChange(level) {
    this.profileManager.setEffects(level);
    this.setEffectsLevel(level);
  }

  setEffectsLevel(level) {
    this.effects.setLevel(level);
    document.documentElement.dataset.effects = level; // "off" also turns off the glass
  }

  handleVibrationToggle() {
    this.profileManager.toggleVibration();
    this.buzz("success");
    this.ui.updateSettingsUI(this.profileManager.profile);
  }

  handleThemeChange(theme) {
    if (this.profileManager.setTheme(theme)) {
      this.applyTheme(this.profileManager.profile.theme);
      this.ui.updateSettingsUI(this.profileManager.profile);
    }
  }

  applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    this.renderer.refreshTheme();
    document.querySelector('meta[name="theme-color"]').content = getComputedStyle(
      document.documentElement
    ).getPropertyValue("--bg-color").trim();
  }

  handleVolumeChange(vol) {
    this.profileManager.setAudioSettings(vol, false);
    this.audio.setVolume(vol);
    this.audio.setMuted(false);
    this.ui.updateSettingsUI(this.profileManager.profile);
  }

  handleMusicVolumeChange(vol) {
    this.profileManager.setMusicVolume(vol);
    this.audio.setMusicVolume(vol);
    this.ui.updateSettingsUI(this.profileManager.profile);
  }

  handleMuteToggle() {
    const newMuted = !this.profileManager.profile.sound_muted;
    this.profileManager.setAudioSettings(this.profileManager.profile.sound_volume, newMuted);
    this.audio.setMuted(newMuted);
    this.ui.updateSettingsUI(this.profileManager.profile);
  }

  startNewGame(mode = this.selectedMode) {
    const now = performance.now();
    this.selectedMode = GAME_MODES[mode] ? mode : "endless";
    const day = this.selectedMode === "daily" ? today() : null;
    this.board = new Board(now, this.selectedMode, this.layout, day);
    this.ranked = day !== null && this.profileManager.canPlayRanked(day);
    this.ui.setPauseNote(this.ranked);
    this.inputHandler.setBoard(this.board);
    this.effects.reset();
    this.submitted = false;
    this.isNewBest = false;
    this.startTargets();
    if (this.board.mode_config.time_limit_ms !== null) {
      this.board.pause(now);
      this.countdownEnd = now + 3000;
      this.state = "countdown";
      this.ui.showState("countdown");
      this.ui.setCountdown(3);
    } else {
      this.leaderboard.countPlay(this.selectedMode);
      this.switchState("playing");
    }
  }

  startTargets() {
    const { mode, day } = this.board;
    const { personal_bests, daily } = this.profileManager.profile;
    // Practice chases today's ranked score; the ranked run only the others
    const best = mode !== "daily" ? personal_bests[mode] : this.ranked ? 0 : daily?.score;
    const bestLabel = mode === "daily" ? "your ranked score" : "your best";
    this.targets.start({ mode, best: best || 0, bestLabel });
    const { board } = this;
    this.leaderboard.scoresToBeat(mode, day ?? undefined).then((rows) => {
      if (this.board === board) this.targets.setRivals(rows);
    });
  }

  pauseGame() {
    if (this.state === "playing") {
      this.switchState("paused");
    }
  }

  resumeGame() {
    if (this.state === "paused") {
      this.switchState("playing");
    }
  }

  togglePause() {
    if (this.state === "playing") {
      this.pauseGame();
    } else if (this.state === "paused") {
      this.resumeGame();
    }
  }

  restartGame() {
    this.startNewGame();
  }

  handleGameOver() {
    this.inputHandler.cancelDrag();
    this.endingStart = performance.now();
    this.endingUntil = this.endingStart + this.effects.collapse(this.board);
    this.switchState("ending");
    if (this.endingUntil === this.endingStart) this.finishGame();
  }

  skipEnding() {
    if (this.state === "ending" && performance.now() - this.endingStart > SKIP_GUARD_MS) {
      this.finishGame();
    }
  }

  /** After the collapse: record the score and show the results. */
  finishGame() {
    this.switchState("game_over");
    const { day, mode, score, word_log } = this.board;
    if (day !== null) {
      this.profileManager.extendStreak(day);
      if (this.ranked) this.profileManager.finishDaily(day, score, countTiers(word_log));
    }
    // Practice repeats known letters, so it cannot set a best
    this.isNewBest = (day === null || this.ranked) && this.profileManager.updatePersonalBest(score, mode);

    // Only ask for a name when there is a score to publish with it
    const { player_name, public: isPublic } = this.profileManager.profile;
    const canPublish =
      isPublic &&
      this.board.score > 0 &&
      this.leaderboard.isConfigured() &&
      this.qualifiesForLeaderboard();
    if (!player_name && canPublish) {
      this.nameReturnState = "game_over";
      this.state = "name_entry";
      this.ui.promptName(
        "",
        `You scored ${formatScore(this.board.score)}! Add a name to join the leaderboard.`,
        "SKIP"
      );
    } else {
      this.submitScore();
    }
  }

  qualifiesForLeaderboard() {
    // One try a day, so it counts even if the stack ended it early
    if (this.board.mode === "daily") return this.ranked;
    return (
      this.board.mode !== "time_attack" ||
      this.board.active_elapsed_ms(performance.now()) >= 118000
    );
  }

  showResults(rank, message) {
    this.state = "game_over";
    this.wordBookView.renderResults(this.board);
    this.ui.showGameOver(this.board, {
      isNewBest: this.isNewBest,
      rank,
      message,
      seconds: this.board.elapsed_seconds(performance.now()),
      animate: this.effects.level === "full",
      canShare: this.board.day !== null && this.ranked,
    });
  }

  practiceMessage() {
    const { daily } = this.profileManager.profile;
    return daily?.day === this.board.day && daily.done
      ? `Practice run. Your ranked score is ${formatScore(daily.score)}.`
      : "Practice run. The ranked try for this day is used.";
  }

  submitScore() {
    if (this.submitted) return;
    this.submitted = true;

    if (!this.qualifiesForLeaderboard()) {
      if (this.board.mode === "daily") this.showResults(null, this.practiceMessage());
      else this.showResults(null, "Time trials must reach 02:00 to qualify for the leaderboard.");
      return;
    }

    const board = this.board;
    this.showResults(null, "Submitting score...");
    this.leaderboard
      .submitAndRefresh(
        board.word_log,
        board.mode,
        board.active_elapsed_ms(performance.now()),
        board.day ?? undefined
      )
      .then(() => {
        if (board.day !== null) this.profileManager.setDailyRank(board.day, this.leaderboard.rank);
        // The player may have restarted or left while the request was running
        if (this.board !== board || this.state !== "game_over") return;
        this.showResults(this.leaderboard.rank, this.leaderboard.error);
      });
  }

  start() {
    this.lastTime = performance.now();
    const frame = (now) => {
      let dt = (now - this.lastTime) / 1000;
      dt = Math.min(dt, 0.1); // Clamp dt to prevent physics exploding
      this.lastTime = now;

      const wasGameOver = this.board.game_over;
      if (this.state === "countdown") {
        const countdownSeconds = Math.ceil((this.countdownEnd - now) / 1000);
        this.ui.setCountdown(countdownSeconds);
        if (now >= this.countdownEnd) {
          this.board.resume(now);
          if (this.ranked) this.profileManager.startDaily(this.board.day);
          const practice = this.board.mode === "daily" && !this.ranked;
          this.leaderboard.countPlay(practice ? "daily_practice" : this.board.mode);
          this.switchState("playing");
        }
      } else if (this.state === "playing") {
        this.board.update(dt, now);
      }

      this.collectWords();
      this.effects.consume(this.board, now);
      if (this.board.sound_events.length > 0) {
        for (const evt of this.board.sound_events) {
          const scored = evt === "success" || evt === "bingo";
          this.playSound(evt, scored ? this.effects.streakRate() : 1);
        }
        this.board.sound_events.length = 0;
      }

      if (this.board.game_over && !wasGameOver) {
        this.handleGameOver();
      } else if (this.state === "ending" && now >= this.endingUntil) {
        this.finishGame();
      }

      // Render gameplay if active or paused
      if (["playing", "paused", "ending", "game_over"].includes(this.state)) {
        if (this.state !== "paused") {
          this.effects.update(dt, this.board, this.inputHandler.dragging, now);
        }
        const input = this.inputHandler;
        const candidate = input.getActiveCandidate();
        this.renderer.renderGame(
          this.board,
          now,
          candidate,
          input.dragging ? input.getDropTarget() : input.findGridCellAt(input.hoverPos),
          input.dragging
        );
        this.targets.update(this.board.score, now);
        this.ui.updateHud(this.board, now, dt, this.effects.level !== "off");
        // New players keep the hint until they have scored a word
        this.ui.setHint(this.board.active_elapsed_ms(now) < HINT_MS || this.wordBook.size === 0);
        this.ui.setCandidate(Boolean(candidate));
      }

      requestAnimationFrame(frame);
    };

    requestAnimationFrame(frame);
  }
}

// Bootstrap application once dictionary and fonts are ready
async function init() {
  console.log("Loading Shuffall assets...");
  try {
    await Promise.all([
      loadWords("assets/words.json"),
      document.fonts ? document.fonts.ready : Promise.resolve(),
    ]);
  } catch (err) {
    console.error("Initialization error:", err);
  }

  const app = new GameApp();
  app.start();
  setupPwa();
  // Used by tools/smoke.mjs to set up board states
  if (new URLSearchParams(location.search).has("debug")) window.shuffall = app;
}

window.addEventListener("DOMContentLoaded", init);
