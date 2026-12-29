/**
 * Words the game must never point players towards. They stay playable, and
 * show up in the Word Book once found, but are never hinted at or suggested.
 *
 * Matching is by substring, so a few harmless words are skipped too.
 */

const STEMS = [
  "anal", "anus", "arse", "bastard", "bitch", "boob", "bugger", "clit", "cock", "coon",
  "cunt", "darkie", "dago", "dick", "dildo", "dyke", "fag", "fuck", "gook", "homo", "honky",
  "incest", "jism", "jizz", "kike", "lesbo", "molest", "nazi", "negro", "nig", "nonce",
  "orgasm", "paki", "penis", "piss", "poof", "porn", "prick", "pube", "pussy", "queer", "rape",
  "raping", "rapist", "retard", "semen", "sex", "shit", "slag", "slut", "spastic", "spaz",
  "spic", "sperm", "squaw", "tard", "tit", "tosser", "tranny", "turd", "twat", "vagina",
  "wank", "whore", "wog", "wop", "yid",
];

export function isSuggestable(word) {
  return !STEMS.some((stem) => word.includes(stem));
}
