import { stayForPress } from "./page-on-its-way";

/**
 * The one message for a server action that threw: refused (AccessDenied), signed out, or broken.
 * It is the same for every reason, so it never hints at why (spec §5.1).
 */
export const ACTION_FAILED = "That didn't go through. Please try again. If it keeps happening, sign out and back in.";

/**
 * Runs a server action; a throw becomes `fallback` instead of crashing the page. A press is sent at once: a link's page
 * still loading is dropped for it (./page-on-its-way.ts). `press: false` is for a check the page makes by itself, which
 * must not keep a person who has pressed a link.
 */
export async function safely<R>(fn: () => Promise<R>, fallback: R, { press = true }: { press?: boolean } = {}): Promise<R> {
  try {
    if (press) stayForPress();
    return await fn();
  } catch {
    return fallback;
  }
}
