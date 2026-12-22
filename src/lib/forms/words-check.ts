import { checkBody, hasContent, type MessageBody } from "@/lib/messages/body";

/*
 * The check of a form's words, the editor's own allowlist (checkBody()) with no picture allowed, in a form's own
 * sentences. Pure: the staff form asks it before it sends, and the server asks it again.
 */
export const NO_WORDS = "Write the words families will sign.";
export const WORDS_TOO_LONG = "The form is too long: it can hold at most 20,000 characters.";
export const WORDS_REFUSED = "The form has something that can't be kept: only headings, bold, italic, underline, lists and links to full addresses can. Remove it and save again.";

export function checkWords(input: unknown): { ok: true; body: MessageBody } | { ok: false; error: string } {
  const r = checkBody(input, new Set());
  if (!r.ok) return { ok: false, error: /too long/.test(r.error) ? WORDS_TOO_LONG : WORDS_REFUSED };
  // Checked again as it is kept: rebuilding writes an address out longer, and what is kept must pass on the way out.
  if (!checkBody(r.body, new Set()).ok) return { ok: false, error: WORDS_TOO_LONG };
  return hasContent(r.body) ? { ok: true, body: r.body } : { ok: false, error: NO_WORDS };
}
