// Does this user message clearly approve the order preview? Deliberately strict: anything that
// also asks for a change ("yes, but make it two") is an edit, not an approval, and needs a new preview.

const APPROVE = [
  "yes", "y", "yeah", "yea", "yep", "yup", "ya", "sure", "ok", "okay", "k", "confirm", "confirmed", "correct",
  "go ahead", "go for it", "do it", "place it", "place the order", "place order", "order it", "proceed",
  "sounds good", "looks good", "perfect", "done", "fine", "great",
  // Hinglish
  "haan", "haa", "han", "ha", "haanji", "haan ji", "ji", "ji haan", "theek hai", "thik hai", "theek", "thik",
  "kar do", "kardo", "karo", "kr do", "krdo", "kar de", "karde", "chalo", "chalega", "bilkul", "pakka",
  "order kar do", "order karo", "mangwa do", "mangao", "bhej do",
];

// Words that signal a change, a refusal, a question or hesitation.
const BLOCK = [
  "no", "nope", "nah", "not", "dont", "don't", "do not", "cancel", "stop", "wait", "hold", "later", "nahi", "nahin", "na", "mat", "ruko", "ruk",
  "but", "however", "except", "instead", "change", "make it", "make that", "swap", "replace", "remove", "add", "also", "plus",
  "more", "less", "another", "extra", "without", "with", "only", "just", "different", "other", "cheaper", "spicier", "milder",
  "aur", "bhi", "lekin", "par", "magar", "badal", "hata", "kam", "zyada",
  "?", "how", "what", "which", "why", "when", "kya", "kitna", "kaun",
];
const NUMBER_WORDS = /\b(one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|char|paanch|half|double)\b|\d/;

function normalise(s: string): string {
  return ` ${s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'?\s]/g, " ").replace(/\s+/g, " ").trim()} `;
}

const has = (text: string, phrase: string) => (phrase === "?" ? text.includes("?") : text.includes(` ${phrase} `));

export function isApproval(message: string): boolean {
  const t = normalise(message);
  if (t.trim().length === 0 || t.length > 80) return false; // long messages say more than "yes"
  if (!APPROVE.some((p) => has(t, p))) return false;
  if (BLOCK.some((p) => has(t, p))) return false;
  // "do" is Hindi for two *and* part of "kar do"; ignore it inside approval phrases
  const withoutPhrases = APPROVE.filter((p) => p.includes(" ")).reduce((acc, p) => acc.replaceAll(` ${p} `, " "), t);
  if (NUMBER_WORDS.test(withoutPhrases.replace(/\bkar do\b|\bkr do\b|\bmangwa do\b|\bbhej do\b/g, ""))) return false;
  return true;
}
