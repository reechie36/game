/**
 * Player profile and settings persistence via localStorage.
 */

import { ENDLESS_SEASON } from "./config.js";
import { FX_LEVELS } from "./effects.js";

const STORAGE_KEY = "letter_rise_profile";
const THEMES = new Set(["default", "gruvbox-dark", "gruvbox-light"]);

const BLOCKED_WORDS = ["fuck", "shit", "bitch", "cunt", "nigger", "faggot"];

/**
 * Clean and validate display name.
 */
export function cleanName(name) {
  if (!name || typeof name !== "string") return "";
  const cleaned = name.trim().replace(/\s+/g, " ").slice(0, 16);
  if (!cleaned) return "";
  const lower = cleaned.toLowerCase();
  for (const blocked of BLOCKED_WORDS) {
    if (lower.includes(blocked)) return "";
  }
  return cleaned;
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
      },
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
