/*
 * The name a guardian types to sign a form in the portal: checked by the page before it is sent, and again by the
 * server. It needn't match the name on file (the owner's answer 4 in the signing spec): both are kept.
 */
export const TYPED_NAME_MAX = 200;
export const NAME_EMPTY = "Type your full name to sign this form.";
export const NAME_LONG = `Keep your name to ${TYPED_NAME_MAX} characters or fewer.`;
/** As it is kept: control characters taken out, runs of spaces made one, none at the ends; "" for anything that isn't text or holds nothing to see. */
export const cleanTypedName = (raw: unknown): string => {
  if (typeof raw !== "string") return "";
  const text = raw.replace(/[\p{Cc}\s]+/gu, " ").trim();
  return /[\p{L}\p{N}]/u.test(text) ? text : "";
};
