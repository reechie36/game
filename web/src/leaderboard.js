/**
 * Leaderboard client: talks to Supabase's REST API directly.
 *
 * Scores go through a queue in localStorage, so one earned offline is sent
 * once the connection is back. The game sends the words it was made of, and
 * submit_score() in the database works out the score (supabase/002_*.sql).
 */

import { ENDLESS_SEASON, LEADERBOARD_LIMIT, SUPABASE_CONFIG } from "./config.js";
import { today } from "./daily.js";
import { generateUUID } from "./profile.js";

const QUEUE_KEY = "shuffall_pending_scores";
const MAX_QUEUED = 50;
const TIMEOUT_MS = 15000;

/** What a leaderboard is split by: the season, or the day of the challenge. */
export function currentPeriod(mode) {
  if (mode === "endless") return ENDLESS_SEASON;
  return mode === "daily" ? today() : 0;
}

/** The word list as the server expects it: [["cat"], ["quiz", 2, 3], ...] */
export function postedWords(wordLog) {
  return wordLog.map(({ word, multipliers = [] }) => [word, ...multipliers]);
}

export class LeaderboardClient {
  constructor(profileManager) {
    this.profileManager = profileManager;
    this.rows = [];
    this.rank = null;
    this.error = null;
    this.loading = false;
    this.mode = "endless";
  }

  isConfigured() {
    const { url, anonKey } = SUPABASE_CONFIG;
    return Boolean(
      url &&
      anonKey &&
      url !== "https://your-project.supabase.co" &&
      anonKey !== "your-anon-key"
    );
  }

  request(path, options = {}) {
    const { url, anonKey } = SUPABASE_CONFIG;
    return fetch(`${url.replace(/\/+$/, "")}/rest/v1/${path}`, {
      ...options,
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        ...options.headers,
      },
      signal: AbortSignal.timeout?.(TIMEOUT_MS),
    });
  }

  async fetchLeaderboard(mode = this.mode, period = currentPeriod(mode)) {
    const query = new URLSearchParams({
      select: "player_name,score,rarest_word_found,client_id,created_at",
      order: "score.desc,created_at.asc",
      limit: LEADERBOARD_LIMIT,
    });
    if (mode === "endless") query.set("season", `eq.${period}`);
    if (mode === "daily") query.set("day", `eq.${new Date(period * 86400000).toISOString().slice(0, 10)}`);
    const response = await this.request(`${tableForMode(mode)}?${query}`);
    if (!response.ok) throw new Error(await errorMessage(response));
    const clientId = this.profileManager.profile.client_id;
    return (await response.json()).map((row, index) => ({
      ...row,
      rank: index + 1,
      is_me: row.client_id === clientId,
    }));
  }

  /** Other players' scores to aim for. Never fails: a game must not wait for it. */
  async scoresToBeat(mode, period) {
    if (!this.isConfigured()) return [];
    return this.fetchLeaderboard(mode, period).catch(() => []);
  }

  /** Adds one to the day's total for a mode. Sends nothing about the player. */
  countPlay(mode) {
    if (!this.isConfigured()) return;
    this.request("rpc/count_play", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ p_mode: mode }),
    }).catch(() => {});
  }

  async load(mode, period) {
    this.rows = await this.fetchLeaderboard(mode, period);
    this.rank = this.rows.find((r) => r.is_me)?.rank ?? null;
  }

  async refresh(mode = this.mode, period = currentPeriod(mode)) {
    this.mode = mode;
    if (!this.isConfigured()) {
      this.error = "Offline mode (Supabase not configured)";
      return;
    }
    this.loading = true;
    this.error = null;
    try {
      await this.load(mode, period);
    } catch (err) {
      console.warn("Leaderboard refresh error:", err);
      this.error = navigator.onLine === false
        ? "You're offline. The leaderboard needs a connection."
        : "Couldn't reach leaderboard";
    } finally {
      this.loading = false;
    }
  }

  async submitAndRefresh(wordLog, mode = this.mode, durationMs = 120000, period = currentPeriod(mode)) {
    this.mode = mode;
    this.rank = null;
    const profile = this.profileManager.profile;
    if (!profile.public) {
      this.error = "Global sharing is off in Settings";
      return;
    }
    if (!this.isConfigured()) {
      this.error = "Offline mode (score saved locally)";
      return;
    }

    if (!wordLog.length) {
      this.error = "Score a word to join the leaderboard.";
      return;
    }

    const id = generateUUID(); // lets the server spot a score it already has
    const game = {
      p_id: id,
      p_client_id: profile.client_id,
      p_player_name: profile.player_name || "Unknown",
      p_mode: mode,
      p_season: period,
      p_duration_ms: Math.round(durationMs),
      p_words: postedWords(wordLog),
    };

    this.loading = true;
    this.error = null;
    try {
      // Queue first: the score survives even if the page closes mid-request
      saveQueue([...loadQueue(), { id, game }].slice(-MAX_QUEUED));
      const rejected = await this.flush();
      if (rejected.has(id)) throw new Error(`Score submission failed: ${rejected.get(id)}`);
      if (loadQueue().some((entry) => entry.id === id)) {
        this.error = navigator.onLine === false
          ? "No connection. Your score will be posted when you're back online."
          : "Couldn't reach the leaderboard. Your score is saved and will be posted later.";
        return;
      }
      await this.load(mode, period);
    } catch (err) {
      console.warn("Leaderboard submit error:", err);
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
    }
  }

  /**
   * Send every queued score. Stops at the first connection problem and leaves
   * the rest queued. Returns the entries the server refused, id -> reason.
   */
  async flush() {
    if (!this.isConfigured() || !this.profileManager.profile.public) return new Map();
    const send = () => this.sendQueue();
    // Two open tabs must not post the same score twice
    return navigator.locks ? navigator.locks.request("shuffall-scores", send) : send();
  }

  async sendQueue() {
    const rejected = new Map();
    for (const { id, game, mode, payload } of loadQueue()) {
      // Scores saved by an older version have a payload and no word list
      const path = game ? "rpc/submit_score" : tableForMode(mode);
      let response;
      try {
        response = await this.request(path, {
          method: "POST",
          headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
          body: JSON.stringify(game || payload),
        });
      } catch {
        break;
      }
      // Overloaded, paused or not set up yet: worth another try later
      if (response.status >= 500 || [404, 408, 429].includes(response.status)) break;
      if (!response.ok) rejected.set(id, await errorMessage(response));
      saveQueue(loadQueue().filter((entry) => entry.id !== id));
    }
    return rejected;
  }
}

function loadQueue() {
  try {
    const queue = JSON.parse(localStorage.getItem(QUEUE_KEY));
    return Array.isArray(queue) ? queue : [];
  } catch {
    return [];
  }
}

function saveQueue(queue) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  } catch (err) {
    console.warn("Could not store pending scores:", err);
  }
}

async function errorMessage(response) {
  const body = await response.json().catch(() => null);
  return body?.message || `error ${response.status}`;
}

function tableForMode(mode) {
  if (mode === "daily") return "daily_leaderboard";
  return mode === "time_attack" ? "timetrial_leaderboard" : "endless_leaderboard";
}
