/**
 * Leaderboard client: talks to Supabase's REST API directly.
 *
 * Scores go through a queue in localStorage, so one earned offline is sent
 * once the connection is back.
 */

import { ENDLESS_SEASON, LEADERBOARD_LIMIT, SUPABASE_CONFIG } from "./config.js";

const QUEUE_KEY = "shuffall_pending_scores";
const MAX_QUEUED = 50;
const TIMEOUT_MS = 15000;
const TIME_TRIAL_SECONDS = 120;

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

  async fetchLeaderboard(mode = this.mode, season = ENDLESS_SEASON) {
    const query = new URLSearchParams({
      select: "player_name,score,rarest_word_found,client_id,created_at",
      order: "score.desc,created_at.asc",
      limit: LEADERBOARD_LIMIT,
    });
    if (mode === "endless") query.set("season", `eq.${season}`);
    const response = await this.request(`${tableForMode(mode)}?${query}`);
    if (!response.ok) throw new Error(await errorMessage(response));
    const clientId = this.profileManager.profile.client_id;
    return (await response.json()).map((row, index) => ({
      ...row,
      rank: index + 1,
      is_me: row.client_id === clientId,
    }));
  }

  async load(mode, season) {
    this.rows = await this.fetchLeaderboard(mode, season);
    this.rank = this.rows.find((r) => r.is_me)?.rank ?? null;
  }

  async refresh(mode = this.mode, season = ENDLESS_SEASON) {
    this.mode = mode;
    if (!this.isConfigured()) {
      this.error = "Offline mode (Supabase not configured)";
      return;
    }
    this.loading = true;
    this.error = null;
    try {
      await this.load(mode, season);
    } catch (err) {
      console.warn("Leaderboard refresh error:", err);
      this.error = navigator.onLine === false
        ? "You're offline. The leaderboard needs a connection."
        : "Couldn't reach leaderboard";
    } finally {
      this.loading = false;
    }
  }

  async submitAndRefresh(score, rarestWord, mode = this.mode, durationMs = 120000) {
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

    const payload = {
      player_name: profile.player_name || "Unknown",
      score: Math.round(score * 100) / 100,
      rarest_word_found: rarestWord || "-",
      client_id: profile.client_id,
    };
    if (mode === "endless") payload.season = ENDLESS_SEASON;
    if (mode === "time_attack") {
      payload.trial_seconds = TIME_TRIAL_SECONDS;
      payload.duration_ms = Math.round(durationMs);
    }

    this.loading = true;
    this.error = null;
    try {
      // Queue first: the score survives even if the page closes mid-request
      const id = `${Date.now()}-${Math.random()}`;
      saveQueue([...loadQueue(), { id, mode, payload }].slice(-MAX_QUEUED));
      const rejected = await this.flush();
      if (rejected.has(id)) throw new Error(`Score submission failed: ${rejected.get(id)}`);
      if (loadQueue().some((entry) => entry.id === id)) {
        this.error = "No connection. Your score will be posted when you're back online.";
        return;
      }
      await this.load(mode);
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
    for (const { id, mode, payload } of loadQueue()) {
      let response;
      try {
        response = await this.request(tableForMode(mode), {
          method: "POST",
          headers: { "Content-Type": "application/json", Prefer: "return=minimal" },
          body: JSON.stringify(payload),
        });
      } catch {
        break;
      }
      // Overloaded or paused: worth another try later
      if (response.status >= 500 || response.status === 429 || response.status === 408) break;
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
  return mode === "time_attack" ? "timetrial_leaderboard" : "endless_leaderboard";
}
