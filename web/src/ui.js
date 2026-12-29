/**
 * DOM Overlay and UI Manager for Shuffall.
 */

import { calculateWordScore, formatScore, WORD_TIERS } from "./data.js";
import { BINGO_BONUS_MULTIPLIER, ENDLESS_SEASON, ROW_LEN } from "./config.js";

const NAME_RULES = "1–16 characters; public display name";

export class UIManager {
  constructor(options = {}) {
    this.onPlay = options.onPlay || (() => {});
    this.onModeSelect = options.onModeSelect || (() => {});
    this.onMenuNameSubmit = options.onMenuNameSubmit || (() => false);
    this.onDaily = options.onDaily || (() => {});
    this.onDailyScores = options.onDailyScores || (() => {});
    this.onShare = options.onShare || (() => {});
    this.onLeaderboard = options.onLeaderboard || (() => {});
    this.onLeaderboardModeSelect = options.onLeaderboardModeSelect || (() => {});
    this.onSeasonToggle = options.onSeasonToggle || (() => {});
    this.onSettings = options.onSettings || (() => {});
    this.onHowto = options.onHowto || (() => {});
    this.onWordBook = options.onWordBook || (() => {});
    this.onHowtoDone = options.onHowtoDone || (() => {});
    this.onEditName = options.onEditName || (() => {});
    this.onNameSubmit = options.onNameSubmit || (() => {});
    this.onNameCancel = options.onNameCancel || (() => {});
    this.onPublicToggle = options.onPublicToggle || (() => {});
    this.onEffectsChange = options.onEffectsChange || (() => {});
    this.onVibrationToggle = options.onVibrationToggle || (() => {});
    this.onThemeChange = options.onThemeChange || (() => {});
    this.onVolumeChange = options.onVolumeChange || (() => {});
    this.onMusicVolumeChange = options.onMusicVolumeChange || (() => {});
    this.onMuteToggle = options.onMuteToggle || (() => {});
    this.onSettingsBack = options.onSettingsBack || (() => {});
    this.onResume = options.onResume || (() => {});
    this.onRestart = options.onRestart || (() => {});
    this.onMenu = options.onMenu || (() => {});
    this.onPauseClick = options.onPauseClick || (() => {});

    this.cacheElements();
    this.bindEvents();
  }

  cacheElements() {
    this.appContainer = document.getElementById("app-container");
    this.menuOverlay = document.getElementById("menu-overlay");
    this.modeOverlay = document.getElementById("mode-overlay");
    this.nameOverlay = document.getElementById("name-overlay");
    this.settingsOverlay = document.getElementById("settings-overlay");
    this.leaderboardOverlay = document.getElementById("leaderboard-overlay");
    this.pauseOverlay = document.getElementById("pause-overlay");
    this.gameoverOverlay = document.getElementById("gameover-overlay");

    this.hudScore = document.getElementById("hud-score");
    this.hudTime = document.getElementById("hud-time");
    this.howtoOverlay = document.getElementById("howto-overlay");
    this.wordbookOverlay = document.getElementById("wordbook-overlay");
    this.btnMenuWordbook = document.getElementById("btn-menu-wordbook");
    this.btnWordbookBack = document.getElementById("btn-wordbook-back");
    this.btnMenuHowto = document.getElementById("btn-menu-howto");
    this.btnHowtoOk = document.getElementById("btn-howto-ok");
    this.nameHint = document.getElementById("name-hint");
    this.confirmHint = document.getElementById("confirm-hint");
    this.pauseBtnHud = document.getElementById("pause-btn-hud");
    this.startCountdown = document.getElementById("start-countdown");

    // Menu
    this.btnMenuPlay = document.getElementById("btn-menu-play");
    this.btnMenuLeaderboard = document.getElementById("btn-menu-leaderboard");
    this.btnMenuSettings = document.getElementById("btn-menu-settings");
    this.menuNameForm = document.getElementById("menu-name-form");
    this.menuPlayerNameInput = document.getElementById("menu-player-name-input");
    this.menuNameStatus = document.getElementById("menu-name-status");

    // Name
    this.nameForm = document.getElementById("name-form");
    this.playerNameInput = document.getElementById("player-name-input");
    this.btnNameCancel = document.getElementById("btn-name-cancel");

    // Settings
    this.settingsNameDisplay = document.getElementById("settings-name-display");
    this.btnSettingsEditName = document.getElementById("btn-settings-edit-name");
    this.btnSettingsPublic = document.getElementById("btn-settings-public");
    this.effectsSelect = document.getElementById("effects-select");
    this.btnSettingsVibration = document.getElementById("btn-settings-vibration");
    this.gameoverBestWord = document.getElementById("gameover-best-word");
    this.gameoverWords = document.getElementById("gameover-words");
    this.gameoverLongest = document.getElementById("gameover-longest");
    this.themeSelect = document.getElementById("theme-select");
    this.volumeSlider = document.getElementById("volume-slider");
    this.volumeLabel = document.getElementById("volume-label");
    this.musicVolumeSlider = document.getElementById("music-volume-slider");
    this.musicVolumeLabel = document.getElementById("music-volume-label");
    this.btnSettingsMute = document.getElementById("btn-settings-mute");
    this.btnSettingsBack = document.getElementById("btn-settings-back");

    // Leaderboard
    this.leaderboardStatus = document.getElementById("leaderboard-status");
    this.leaderboardTable = document.getElementById("leaderboard-table");
    this.leaderboardBody = document.getElementById("leaderboard-body");
    this.btnLeaderboardBack = document.getElementById("btn-leaderboard-back");
    this.btnLeaderboardEndless = document.getElementById("btn-leaderboard-endless");
    this.btnLeaderboardSeason = document.getElementById("btn-leaderboard-season");
    this.btnLeaderboardTime = document.getElementById("btn-leaderboard-time");

    // Pause
    this.btnPauseResume = document.getElementById("btn-pause-resume");
    this.btnPauseRestart = document.getElementById("btn-pause-restart");
    this.btnPauseSettings = document.getElementById("btn-pause-settings");
    this.btnPauseMenu = document.getElementById("btn-pause-menu");

    // Game Over
    this.gameoverScore = document.getElementById("gameover-score");
    this.gameoverBest = document.getElementById("gameover-best");
    this.gameoverRank = document.getElementById("gameover-rank");
    this.gameoverTitle = document.getElementById("gameover-title");
    this.gameoverTime = document.getElementById("gameover-time");
    this.btnGameoverRestart = document.getElementById("btn-gameover-restart");
    this.btnGameoverLeaderboard = document.getElementById("btn-gameover-leaderboard");
    this.btnGameoverMenu = document.getElementById("btn-gameover-menu");

    // Daily challenge
    this.dailyOverlay = document.getElementById("daily-overlay");
    this.btnMenuDaily = document.getElementById("btn-menu-daily");
    this.menuDailyStatus = document.getElementById("menu-daily-status");
    this.dailyDate = document.getElementById("daily-date");
    this.dailyStatus = document.getElementById("daily-status");
    this.dailyStreak = document.getElementById("daily-streak");
    this.btnDailyPlay = document.getElementById("btn-daily-play");
    this.btnDailyShare = document.getElementById("btn-daily-share");
    this.btnGameoverShare = document.getElementById("btn-gameover-share");
    this.shareStatuses = document.querySelectorAll(".share-status");
    this.btnLeaderboardDaily = document.getElementById("btn-leaderboard-daily");
    this.pauseNote = document.getElementById("pause-note");

    // Mode picker
    this.btnModeEndless = document.getElementById("btn-mode-endless");
    this.btnModeTimeAttack = document.getElementById("btn-mode-time-attack");
    this.btnModeBack = document.getElementById("btn-mode-back");
    this.modeEndlessBest = document.getElementById("mode-endless-best");
    this.modeTimeBest = document.getElementById("mode-time-best");
  }

  bindEvents() {
    this.btnMenuPlay.addEventListener("click", () => this.onPlay());
    this.btnMenuDaily.addEventListener("click", () => this.onDaily());
    this.btnDailyPlay.addEventListener("click", () => this.onModeSelect("daily"));
    this.btnDailyShare.addEventListener("click", () => this.onShare());
    this.btnGameoverShare.addEventListener("click", () => this.onShare());
    document.getElementById("btn-daily-scores").addEventListener("click", () => this.onDailyScores());
    document.getElementById("btn-daily-back").addEventListener("click", () => this.onMenu());
    this.btnLeaderboardDaily.addEventListener("click", () => this.onLeaderboardModeSelect("daily"));
    this.btnMenuLeaderboard.addEventListener("click", () => this.onLeaderboard());
    this.btnMenuSettings.addEventListener("click", () => this.onSettings());
    this.btnModeEndless.addEventListener("click", () => this.onModeSelect("endless"));
    this.btnModeTimeAttack.addEventListener("click", () => this.onModeSelect("time_attack"));
    this.btnModeBack.addEventListener("click", () => this.onMenu());
    this.menuNameForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const saved = this.onMenuNameSubmit(this.menuPlayerNameInput.value);
      this.menuNameStatus.textContent = saved
        ? "Username saved."
        : "Please choose a valid username.";
    });

    this.nameForm.addEventListener("submit", (e) => {
      e.preventDefault();
      this.onNameSubmit(this.playerNameInput.value);
    });
    this.btnNameCancel.addEventListener("click", () => this.onNameCancel());

    this.btnSettingsEditName.addEventListener("click", () => {
      this.onEditName();
    });
    this.btnMenuWordbook.addEventListener("click", () => this.onWordBook());
    this.btnWordbookBack.addEventListener("click", () => this.onMenu());
    this.btnMenuHowto.addEventListener("click", () => this.onHowto());
    this.btnHowtoOk.addEventListener("click", () => this.onHowtoDone());
    this.btnSettingsPublic.addEventListener("click", () => this.onPublicToggle());
    this.effectsSelect.addEventListener("change", (e) => this.onEffectsChange(e.target.value));
    this.btnSettingsVibration.addEventListener("click", () => this.onVibrationToggle());
    this.themeSelect.addEventListener("change", (e) => this.onThemeChange(e.target.value));
    this.volumeSlider.addEventListener("input", (e) => {
      this.onVolumeChange(parseFloat(e.target.value));
    });
    this.musicVolumeSlider.addEventListener("input", (e) => {
      this.onMusicVolumeChange(parseFloat(e.target.value));
    });
    this.btnSettingsMute.addEventListener("click", () => this.onMuteToggle());
    this.btnSettingsBack.addEventListener("click", () => this.onSettingsBack());

    this.btnLeaderboardBack.addEventListener("click", () => this.onMenu());
    this.btnLeaderboardEndless.addEventListener("click", () => this.onLeaderboardModeSelect("endless"));
    this.btnLeaderboardSeason.addEventListener("click", () => this.onSeasonToggle());
    this.btnLeaderboardTime.addEventListener("click", () => this.onLeaderboardModeSelect("time_attack"));

    this.btnPauseResume.addEventListener("click", () => this.onResume());
    this.btnPauseRestart.addEventListener("click", () => this.onRestart());
    this.btnPauseSettings.addEventListener("click", () => this.onSettings());
    this.btnPauseMenu.addEventListener("click", () => this.onMenu());

    this.btnGameoverRestart.addEventListener("click", () => this.onRestart());
    this.btnGameoverLeaderboard.addEventListener("click", () => this.onLeaderboard());
    this.btnGameoverMenu.addEventListener("click", () => this.onMenu());

    this.pauseBtnHud.addEventListener("click", () => this.onPauseClick());
  }

  showState(state) {
    this.appContainer?.classList.toggle("menu-state", state === "menu");
    // The backdrop layers (danger tint, grace pulse, stack/danger lines)
    // mirror the canvas, so they are only shown while the board is on screen.
    this.appContainer?.classList.toggle(
      "board-visible",
      state === "playing" || state === "paused" || state === "ending" || state === "game_over"
    );
    const overlays = [
      this.menuOverlay,
      this.modeOverlay,
      this.dailyOverlay,
      this.howtoOverlay,
      this.wordbookOverlay,
      this.nameOverlay,
      this.settingsOverlay,
      this.leaderboardOverlay,
      this.pauseOverlay,
      this.gameoverOverlay,
    ];
    overlays.forEach((o) => o?.classList.add("hidden"));

    this.appContainer?.classList.toggle("is-playing", state === "playing");
    this.startCountdown.classList.toggle("hidden", state !== "countdown");

    switch (state) {
      case "menu":
        this.menuOverlay?.classList.remove("hidden");
        break;
      case "mode_picker":
        this.modeOverlay?.classList.remove("hidden");
        break;
      case "daily":
        this.dailyOverlay?.classList.remove("hidden");
        break;
      case "wordbook":
        this.wordbookOverlay?.classList.remove("hidden");
        this.wordbookOverlay.scrollTop = 0;
        break;
      case "howto":
        this.howtoOverlay?.classList.remove("hidden");
        break;
      case "name_entry":
        this.nameOverlay?.classList.remove("hidden");
        this.playerNameInput?.focus();
        break;
      case "settings":
        this.settingsOverlay?.classList.remove("hidden");
        break;
      case "leaderboard":
        this.leaderboardOverlay?.classList.remove("hidden");
        break;
      case "paused":
        this.pauseOverlay?.classList.remove("hidden");
        break;
      case "game_over":
        this.gameoverOverlay?.classList.remove("hidden");
        break;
      case "playing":
      default:
        break;
    }
  }

  /** `hint` explains why we ask; `cancelLabel` what declining does. */
  promptName(currentName = "", hint = NAME_RULES, cancelLabel = "CANCEL") {
    this.playerNameInput.value = currentName;
    this.nameHint.textContent = hint;
    this.nameHint.classList.remove("warning");
    this.btnNameCancel.textContent = cancelLabel;
    this.showState("name_entry");
  }

  showNameError() {
    this.nameHint.textContent = "Please choose a different name.";
    this.nameHint.classList.add("warning");
  }

  setLayout({ layout, width, height, edge, strip }) {
    const el = this.appContainer;
    el.classList.toggle("has-strip", strip);
    for (const name of ["square", "portrait", "landscape"]) {
      el.classList.toggle(`layout-${name}`, name === layout.name);
    }
    el.style.setProperty("--stage-w", `${width}px`);
    el.style.setProperty("--board-edge", `${edge}px`);
    el.style.setProperty("--stage-h", `${height}px`);
  }

  /** Called every frame; only touches the DOM when the text changes. */
  updateHud(board, now, dt, animate) {
    const timed = board.mode_config.time_limit_ms !== null;
    const seconds = timed ? board.time_remaining_seconds(now) : board.elapsed_seconds(now);
    if (board !== this.hudBoard) {
      this.hudBoard = board;
      this.hudTarget = this.hudShown = board.score;
    }
    if (board.score !== this.hudTarget) {
      this.hudTarget = board.score;
      if (animate) {
        this.hudScore.classList.remove("bump");
        void this.hudScore.offsetWidth; // restart the animation
        this.hudScore.classList.add("bump");
      }
    }
    // Count up in whole numbers, then settle on the exact score
    const gap = this.hudTarget - this.hudShown;
    this.hudShown = !animate || gap < 1 ? this.hudTarget : this.hudShown + gap * Math.min(1, dt * 9);
    const settled = this.hudShown === this.hudTarget;
    setText(this.hudScore, `Score: ${settled ? formatScore(board.score) : Math.floor(this.hudShown)}`);
    setText(this.hudTime, `${timed ? "Left" : "Time"}: ${formatDuration(seconds)}`);
    this.hudTime.classList.toggle("urgent", timed && seconds <= 10 && !board.game_over);
  }

  updateSettingsUI(profile) {
    this.settingsNameDisplay.textContent = `Player: ${profile.player_name || "(not set)"}`;
    this.btnSettingsPublic.textContent = `GLOBAL SCORES: ${profile.public ? "ON" : "OFF"}`;
    this.btnSettingsPublic.dataset.tone = profile.public ? "play" : "plain";
    this.volumeSlider.value = profile.sound_volume;
    this.volumeLabel.textContent = profile.sound_muted
      ? "SOUND: MUTED"
      : `SOUND: ${Math.round(profile.sound_volume * 100)}%`;
    this.musicVolumeSlider.value = profile.music_volume;
    this.musicVolumeLabel.textContent = profile.sound_muted
      ? "MUSIC: MUTED"
      : `MUSIC: ${Math.round(profile.music_volume * 100)}%`;
    this.btnSettingsMute.textContent = profile.sound_muted ? "UNMUTE SOUND" : "MUTE SOUND";
    this.effectsSelect.value = profile.effects;
    this.btnSettingsVibration.textContent = `VIBRATION: ${profile.vibration ? "ON" : "OFF"}`;
    this.btnSettingsVibration.dataset.tone = profile.vibration ? "play" : "plain";
    this.btnSettingsMute.dataset.tone = profile.sound_muted ? "leave" : "plain";
    // Not supported on iPhone
    this.btnSettingsVibration.hidden = !navigator.vibrate;
    this.themeSelect.value = profile.theme;
  }

  updateMenuUI(profile) {
    this.menuPlayerNameInput.value = profile.player_name;
    this.menuNameStatus.textContent = profile.player_name
      ? "Username saved."
      : "Enter a name for leaderboard scores.";
  }

  updateModePickerUI(profile) {
    const personalBests = profile.personal_bests || {};
    this.modeEndlessBest.textContent = `BEST: ${formatScore(personalBests.endless ?? profile.personal_best ?? 0)}`;
    this.modeTimeBest.textContent = `BEST: ${formatScore(personalBests.time_attack ?? 0)}`;
  }

  /** `result` is today's ranked run, if it was started. */
  updateDailyUI({ date, result, streak, playedToday }) {
    const days = `${streak} day streak`;
    this.dailyDate.textContent = date;
    if (!result) {
      this.menuDailyStatus.textContent = streak ? `Keep your ${days}` : "Same letters for everyone";
      this.dailyStatus.textContent = "You get one ranked try. Once it starts, leaving uses it up.";
    } else if (result.done) {
      const rank = result.rank ? `, #${result.rank}` : "";
      this.menuDailyStatus.textContent = `Today: ${formatScore(result.score)}${rank}`;
      this.dailyStatus.textContent = `Your ranked score: ${formatScore(result.score)}${rank}. Practise as much as you like.`;
    } else {
      this.menuDailyStatus.textContent = "Ranked try used, practice open";
      this.dailyStatus.textContent = "Today's ranked try was not finished. You can still practise.";
    }
    this.dailyStreak.textContent = !streak
      ? "Finish a run every day to build a streak."
      : `🔥 ${days}${playedToday ? "" : ". Finish a run today to keep it."}`;
    this.btnDailyPlay.textContent = result ? "PRACTICE" : "START RANKED RUN";
    this.btnDailyShare.hidden = !result?.done;
    this.showShareStatus("");
  }

  showShareStatus(text) {
    this.shareStatuses.forEach((el) => {
      el.textContent = text;
    });
  }

  setPauseNote(ranked) {
    this.pauseNote.textContent = ranked
      ? "This is your ranked run. Leaving or restarting uses it up."
      : "Your game is waiting.";
  }

  /** Light up the hint while there is a word to confirm. */
  setCandidate(active) {
    if (active === this.hasCandidate) return;
    this.hasCandidate = active;
    this.confirmHint.classList.toggle("has-candidate", active);
  }

  /** Fade the hint about confirming words in or out. */
  setHint(visible) {
    if (visible === this.hintVisible) return;
    this.hintVisible = visible;
    this.confirmHint.classList.toggle("faded", !visible);
  }

  setCountdown(seconds) {
    this.startCountdown.textContent = seconds > 0 ? String(seconds) : "GO";
  }

  showGameOver(board, { isNewBest, rank, message, seconds, animate, canShare = false }) {
    const isTimeUp = board.end_reason === "time_up";
    this.gameoverTitle.textContent = isTimeUp ? "TIME'S UP" : "GAME OVER";
    this.gameoverTime.textContent = `Time survived: ${formatDuration(seconds)}`;
    this.gameoverTime.style.display = board.mode === "endless" ? "block" : "none";
    this.gameoverBest.style.display = isNewBest ? "block" : "none";
    this.btnGameoverShare.hidden = !canShare;
    this.btnGameoverRestart.firstChild.textContent = board.mode === "daily" ? "PRACTICE" : "PLAY AGAIN";
    const best = board.best_word;
    this.gameoverBestWord.textContent = best
      ? `${best.word.toUpperCase()} +${formatScore(best.points)}`
      : "-";
    this.gameoverWords.textContent = String(board.words_made);
    this.gameoverLongest.textContent = board.longest_word.toUpperCase() || "-";
    // Called again when the leaderboard answers; count up only once
    if (this.countedBoard !== board) {
      this.countedBoard = board;
      this.countUpFinalScore(board, animate ? 700 : 0);
    }

    if (rank !== null && rank !== undefined) {
      this.gameoverRank.textContent = `${board.mode === "daily" ? "Daily" : "Global"} Rank: #${rank}`;
      this.gameoverRank.className = "hint-text";
    } else if (message) {
      this.gameoverRank.textContent = message;
      this.gameoverRank.className = "hint-text warning";
    } else {
      this.gameoverRank.textContent = "";
    }
    this.showState("game_over");
  }

  countUpFinalScore(board, duration) {
    const start = performance.now();
    const step = () => {
      if (this.countedBoard !== board) return;
      const t = duration ? Math.min(1, (performance.now() - start) / duration) : 1;
      const shown = t < 1 ? Math.floor(board.score * (1 - (1 - t) ** 3)) : formatScore(board.score);
      this.gameoverScore.textContent = `Final Score: ${shown}`;
      if (t < 1) requestAnimationFrame(step);
    };
    step();
  }

  renderLeaderboard(rows, rank, loading, error, clientId) {
    if (loading) {
      this.leaderboardStatus.style.display = "block";
      this.leaderboardStatus.textContent = "Loading...";
      this.leaderboardStatus.className = "loading-text";
      this.leaderboardTable.style.display = "none";
      return;
    }

    if (error) {
      this.leaderboardStatus.style.display = "block";
      this.leaderboardStatus.textContent = error;
      this.leaderboardStatus.className = "error-text";
      this.leaderboardTable.style.display = "none";
      return;
    }

    this.leaderboardStatus.style.display = "none";
    this.leaderboardTable.style.display = "table";
    this.leaderboardBody.innerHTML = "";

    const positiveRows = rows
      .filter((r) => parseFloat(r.score || 0) > 0)
      .slice(0, 18);

    if (positiveRows.length === 0) {
      this.leaderboardStatus.style.display = "block";
      this.leaderboardStatus.textContent = "No scores submitted yet. Be the first!";
      this.leaderboardStatus.className = "hint-text";
      this.leaderboardTable.style.display = "none";
      return;
    }

    positiveRows.forEach((r, idx) => {
      const tr = document.createElement("tr");
      const isMe = r.is_me || r.client_id === clientId;
      if (isMe) tr.classList.add("is-me");

      const rankVal = r.rank || idx + 1;
      const playerName = String(r.player_name || "Unknown").slice(0, 16);
      const score = formatScore(parseFloat(r.score || 0));
      const word = this.hideWords ? "?" : String(r.rarest_word_found || "-").slice(0, 10);

      let wordPoints = 0;
      if (WORD_TIERS.has(word.toLowerCase())) {
        wordPoints = calculateWordScore(word);
        if (word.length === ROW_LEN) {
          wordPoints *= BINGO_BONUS_MULTIPLIER;
        }
      }

      tr.innerHTML = `
        <td>#${rankVal}</td>
        <td>${escapeHtml(playerName)}</td>
        <td>${score}</td>
        <td>${escapeHtml(word)}</td>
        <td>${wordPoints > 0 ? formatScore(wordPoints) : "-"}</td>
      `;
      this.leaderboardBody.appendChild(tr);
    });
  }

  setLeaderboardMode(mode, period, current, hideWords) {
    this.hideWords = hideWords;
    this.btnLeaderboardSeason.hidden = mode === "time_attack";
    if (mode === "daily") {
      this.btnLeaderboardSeason.textContent = current ? "Today · view yesterday" : "Yesterday · view today";
    } else {
      this.btnLeaderboardSeason.textContent = current
        ? `Season ${period} · view Season ${period - 1}`
        : `Season ${period} (ended) · view Season ${ENDLESS_SEASON}`;
    }
    this.btnLeaderboardDaily.classList.toggle("primary", mode === "daily");
    this.btnLeaderboardEndless.classList.toggle("primary", mode === "endless");
    this.btnLeaderboardTime.classList.toggle("primary", mode === "time_attack");
  }
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function escapeHtml(str) {
  return str.replace(/[&<>'"]/g, (tag) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "'": "&#39;",
    '"': "&quot;",
  }[tag] || tag));
}
