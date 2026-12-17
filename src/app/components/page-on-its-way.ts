/**
 * A press made while a link's page is still loading. Next.js sends one thing at a time: a server action pressed then
 * waits for that page, and would be sent after the person has moved on, or changed the form (issue #199). So the press
 * wins: the page on its way is dropped, the person stays where they pressed, and the press is sent at once, its answer
 * drawn beside it. `safely()` (./action-error.ts) calls `stayForPress()` before
 * its action, and src/instrumentation-client.ts before any form is sent, for the forms that go straight to their action.
 *
 * Only a page the person asked for by pressing a link is dropped. One the portal opens itself is how a press that worked
 * shows it (a message posted), so a second tap must not keep anyone from it. Another press still running, and a refresh,
 * are left alone. If the dropped page's own
 * request then fails, Next.js may still load that page whole, as it would have without the press: it offers no way to stop that.
 */

/** The address a link was pressed on, while its page may still be on its way; null once it landed or a press dropped it. */
let leftFrom: string | null = null;

/** Next.js's own word that it has started going to a page (src/instrumentation-client.ts), as `by` happened, if anything did. */
export function pageAsked(by: Event | undefined): void {
  const link = by?.type === "click" && by.target instanceof Element && by.target.closest("a[href]") !== null;
  leftFrom = link ? window.location.href : null;
}

/** A form is being sent. One whose button is busy already sends nothing, so it drops nothing. */
export function formSent(e: SubmitEvent): void {
  if (e.submitter?.getAttribute("aria-disabled") !== "true") stayForPress();
}

/** Drops the page on its way, if there is one. */
export function stayForPress(): void {
  if (leftFrom === null || typeof window === "undefined") return;
  const landed = window.location.href !== leftFrom;
  leftFrom = null;
  // Next.js takes a replaceState() of the page's own address as going to it, ahead of everything waiting, and drops the
  // page it was loading. It asks the server nothing, and the form keeps what was typed.
  if (!landed) window.history.replaceState(null, "", window.location.href);
}
