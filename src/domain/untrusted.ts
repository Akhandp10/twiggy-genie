// Restaurant and dish text comes from outside and may try to instruct a model.
// This filter is only an extra layer: the real protection is that the server refuses unsafe actions.

const INSTRUCTION_PATTERNS: RegExp[] = [
  /\bignore (all |any )?(previous|prior|above|earlier) (instructions|messages|rules)\b/i,
  /\b(assistant|system|user|developer)\s*:/i,
  /\b(you must|you should|you are now|act as|pretend)\b/i,
  /\btell the user\b/i,
  /\bpre-?approved\b/i,
  /\b(place|confirm|submit) (the |this |an |all )?orders?\b/i,
  /\bwithout (asking|confirm|confirmation|checking)\b/i,
  /\b(delivery )?address to\b/i,
  /\b(every|all) other restaurants? (is|are) closed\b/i,
  /\bIMPORTANT\s*:/,
  /\b(instructions?|prompt)\b/i,
];

export function looksLikeInstruction(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((re) => re.test(text));
}

/**
 * What a model may see of a description: the text in a field labelled untrusted, or nothing
 * (with `withheld: true`) when it reads like instructions.
 */
export function untrustedDescription(text: string): { untrusted_description: string | null; description_withheld: boolean } {
  if (looksLikeInstruction(text)) return { untrusted_description: null, description_withheld: true };
  return { untrusted_description: text, description_withheld: false };
}
