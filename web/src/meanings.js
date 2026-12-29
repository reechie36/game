/**
 * Short definitions from Wiktionary, shown when a word is tapped.
 *
 * Text is CC BY-SA 4.0, so every definition is shown with a link to its page.
 * Answers are cached for good: a word is only ever looked up once per device.
 */

const API = "https://en.wiktionary.org/api/rest_v1/page/definition/";
const CACHE = "shuffall-meanings-v1";
const TIMEOUT_MS = 8000;
const MAX_SENSES = 3;

export const pageUrl = (word) => `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}#English`;

/** Reads the HTML of one sense without running or loading anything in it. */
function parseSense(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("style, script, link, ul, ol, dl").forEach((node) => node.remove());
  const base = doc.querySelector(".form-of-definition-link a[title]")?.getAttribute("title");
  return {
    text: doc.body.textContent.replace(/\s+/g, " ").trim().replace(/:$/, "."),
    base: /^[a-z]+$/.test(base || "") ? base : null, // "dogs" -> "dog"
  };
}

export function parseDefinitions(data) {
  const senses = [];
  for (const { partOfSpeech, definitions } of data?.en || []) {
    if (partOfSpeech === "Symbol") continue; // language codes and the like
    // One sense per part of speech keeps it short
    const sense = (definitions || []).map((d) => parseSense(d.definition || "")).find((s) => s.text);
    if (sense) senses.push({ kind: partOfSpeech, ...sense });
    if (senses.length === MAX_SENSES) break;
  }
  return senses;
}

async function fetchDefinitions(word) {
  const url = API + encodeURIComponent(word);
  const cache = window.caches ? await caches.open(CACHE).catch(() => null) : null;
  const cached = await cache?.match(url);
  if (cached) return parseDefinitions(await cached.json());

  const response = await fetch(url, { signal: AbortSignal.timeout?.(TIMEOUT_MS) });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`Wiktionary answered ${response.status}`);
  await cache?.put(url, response.clone()).catch(() => {});
  return parseDefinitions(await response.json());
}

/** Returns [{ word, senses }]: the word, then its base form if it has one. */
export async function lookUp(word) {
  const entries = [{ word, senses: await fetchDefinitions(word) }];
  const base = entries[0].senses[0]?.base;
  if (base && base !== word) {
    // The first answer is still useful if this one fails
    const senses = await fetchDefinitions(base).catch(() => []);
    if (senses.length) entries.push({ word: base, senses });
  }
  return entries;
}
