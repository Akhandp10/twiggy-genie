// Does this user message clearly approve the order preview? Deliberately strict: the WHOLE message
// must be approval words plus filler ("yes please", "haan kar do na"). Anything else in it ("yes, but
// make it two", "yes and a coke", "yes, deliver to my office", "ok let me think") is a change, a new
// request or hesitation: not an approval, so nothing is ordered and Genie answers it instead.

const APPROVE = [
  "yes", "y", "yeah", "yea", "yep", "yup", "ya", "sure", "ok", "okay", "k", "confirm", "confirmed", "correct",
  "go ahead", "go for it", "do it", "place it", "place the order", "place order", "place my order", "order it", "proceed",
  "sounds good", "looks good", "perfect", "done", "fine", "great",
  // Hinglish
  "haan", "haa", "han", "ha", "haanji", "haan ji", "ji haan", "theek hai", "thik hai", "theek", "thik",
  "kar do", "kardo", "karo", "kr do", "krdo", "kar de", "karde", "chalo", "chalega", "bilkul", "pakka",
  "order kar do", "order karo", "mangwa do", "mangao", "bhej do",
]
  .map((p) => p.split(" "))
  .sort((a, b) => b.length - a.length); // longest first: "place the order" before "place it"

// Politeness that adds nothing: allowed anywhere, but never enough on its own.
const FILLER = new Set(["please", "pls", "plz", "thanks", "thank", "you", "thx", "ty", "ji", "bhai", "yaar", "sir", "now", "then", "so"]);
// "na" is "no" on its own, but "please" at the end of a request ("kar do na"): allowed only as the last word.
const TRAILING_FILLER = new Set(["na", "naa"]);

function words(s: string): string[] {
  return s.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9'\s]/g, " ").split(/\s+/).filter(Boolean);
}

export function isApproval(message: string): boolean {
  if (message.trim().length === 0 || message.length > 80) return false; // long messages say more than "yes"
  if (message.includes("?")) return false; // a question is not a yes
  const w = words(message);
  let approved = false;
  for (let i = 0; i < w.length;) {
    const phrase = APPROVE.find((p) => p.every((part, k) => w[i + k] === part));
    if (phrase) { approved = true; i += phrase.length; continue; }
    if (FILLER.has(w[i]!) || (TRAILING_FILLER.has(w[i]!) && i === w.length - 1 && approved)) { i++; continue; }
    return false; // any other word: not a pure approval
  }
  return approved;
}
