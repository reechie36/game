/**
 * Player profile and settings persistence via localStorage.
 */

import { ENDLESS_SEASON } from "./config.js";
import { FX_LEVELS } from "./effects.js";

const STORAGE_KEY = "letter_rise_profile"; // the old name: changing it would lose saved profiles
const THEMES = new Set(["default", "gruvbox-dark", "gruvbox-light"]);

// Also checked by the server: run tools/generate_score_sql.mjs after a change.
// Names are compared without spaces and symbols, so keep out short words that
// turn up inside harmless names.
export const BLOCKED_NAMES = [
  "fuck", "shit", "bitch", "cunt", "nigger", "nigga", "faggot", "retard", "rapist", "whore",
  "nazi", "hitler", "kike", "tranny", "pussy", "penis", "vagina", "wanker", "dildo", "porn",
];
const LOOKALIKES = { 0: "o", 1: "i", 3: "e", 4: "a", 5: "s", 7: "t", "@": "a", $: "s", "!": "i" };

/**
 * Clean and validate display name.
 */
export function cleanName(name) {
  if (!name || typeof name !== "string") return "";
  const cleaned = name.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 16).trim();
  if (!cleaned) return "";
  const plain = cleaned
    .toLowerCase()
    .replace(/[013457@$!]/g, (c) => LOOKALIKES[c])
    .replace(/[^a-z]/g, "");
  return BLOCKED_NAMES.some((blocked) => plain.includes(blocked)) ? "" : cleaned;
}

export function generateUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export class ProfileManager {
  constructor() {
    this.profile = this.load();
  }

  load() {
    let data = {};
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        data = JSON.parse(raw);
      }
    } catch (e) {
      console.warn("Could not read profile from localStorage:", e);
    }

    // A new season starts a new Endless best; the old one is kept
    const pastBests = data.past_bests && typeof data.past_bests === "object" ? data.past_bests : {};
    const savedSeason = data.season || 1;
    if (savedSeason !== ENDLESS_SEASON) {
      const best = data.personal_bests?.endless ?? data.personal_best;
      if (best > 0) pastBests[savedSeason] = best;
      data.personal_best = 0;
      data.personal_bests = { ...data.personal_bests, endless: 0 };
    }

    return {
      season: ENDLESS_SEASON,
      past_bests: pastBests,
      client_id: data.client_id || generateUUID(),
      player_name: typeof data.player_name === "string" ? data.player_name : "",
      public: typeof data.public === "boolean" ? data.public : true,
      personal_best: typeof data.personal_best === "number" ? data.personal_best : 0,
      personal_bests: {
        endless: typeof data.personal_bests?.endless === "number"
          ? data.personal_bests.endless
          : (typeof data.personal_best === "number" ? data.personal_best : 0),
        time_attack: typeof data.personal_bests?.time_attack === "number"
          ? data.personal_bests.time_attack
          : 0,
        daily: typeof data.personal_bests?.daily === "number" ? data.personal_bests.daily : 0,
      },
      // The latest ranked daily run: { day, done, score, tiers, rank }
      daily: data.daily && typeof data.daily.day === "number" ? data.daily : null,
      streak: typeof data.streak?.last === "number" ? data.streak : { count: 0, last: 0 },
      sound_volume: typeof data.sound_volume === "number" ? data.sound_volume : 0.75,
      music_volume: typeof data.music_volume === "number" ? data.music_volume : 0.75,
      sound_muted: typeof data.sound_muted === "boolean" ? data.sound_muted : false,
      effects: FX_LEVELS.includes(data.effects) ? data.effects : "full",
      vibration: data.vibration !== false,
      seen_howto: data.seen_howto === true,
      theme: THEMES.has(data.theme) ? data.theme : "default",
    };
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.profile));
    } catch (e) {
      console.warn("Could not save profile to localStorage:", e);
    }
  }

  setPlayerName(name) {
    const cleaned = cleanName(name);
    if (!cleaned) return false;
    this.profile.player_name = cleaned;
    this.save();
    return true;
  }

  updatePersonalBest(score, mode = "endless") {
    const rounded = Math.round(score * 100) / 100;
    const currentBest = this.profile.personal_bests[mode] || 0;
    if (rounded > currentBest) {
      this.profile.personal_bests[mode] = rounded;
      if (mode === "endless") this.profile.personal_best = rounded;
      this.save();
      return true;
    }
    return false;
  }

  /** Whether the one ranked try of this day is still there. */
  canPlayRanked(day) {
    return this.profile.daily?.day !== day;
  }

  /** From here on the ranked try is used, even if the game is never finished. */
  startDaily(day) {
    this.profile.daily = { day, done: false };
    this.save();
  }

  finishDaily(day, score, tiers) {
    this.profile.daily = { day, done: true, score: Math.round(score * 100) / 100, tiers };
    this.save();
  }

  setDailyRank(day, rank) {
    if (this.profile.daily?.day !== day) return;
    this.profile.daily.rank = rank;
    this.save();
  }

  /** Any finished run counts, so a crash in the ranked one cannot end a streak. */
  extendStreak(day) {
    const { count, last } = this.profile.streak;
    if (day <= last) return;
    this.profile.streak = { count: last === day - 1 ? count + 1 : 1, last: day };
    this.save();
  }

  streak(day) {
    const { count, last } = this.profile.streak;
    return last >= day - 1 ? count : 0;
  }

  setAudioSettings(volume, muted) {
    this.profile.sound_volume = Math.max(0, Math.min(1, volume));
    this.profile.sound_muted = Boolean(muted);
    this.save();
  }

  setMusicVolume(volume) {
    this.profile.music_volume = Math.max(0, Math.min(1, volume));
    this.save();
  }

  setEffects(level) {
    if (!FX_LEVELS.includes(level)) return;
    this.profile.effects = level;
    this.save();
  }

  toggleVibration() {
    this.profile.vibration = !this.profile.vibration;
    this.save();
    return this.profile.vibration;
  }

  markHowtoSeen() {
    this.profile.seen_howto = true;
    this.save();
  }

  setTheme(theme) {
    if (!THEMES.has(theme)) return false;
    this.profile.theme = theme;
    this.save();
    return true;
  }

  togglePublic() {
    this.profile.public = !this.profile.public;
    this.save();
    return this.profile.public;
  }
}
