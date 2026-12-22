"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { checkIn } from "@/lib/volunteer/check-in";
import { cancelMySignup, NOT_OFFERED, signUpForShift, type Result } from "@/lib/volunteer/my-volunteer";
import { joinWaitlist, leaveWaitlist } from "@/lib/volunteer/my-waitlist";

/**
 * Draws the pages again after a press on a shift, refused or not, but for a shift the club has cancelled: its page is
 * not found by now, and drawing it again would take away the sentence that says why.
 */
function drawAgain(r: Result): Result {
  if (r.ok || !r.errors.includes(NOT_OFFERED)) revalidatePath("/", "layout");
  return r;
}

/**
 * Signing up for a volunteer shift and cancelling a sign-up (v1 spec §11.2). Both arguments come from the browser,
 * whatever their types say: the library checks each one's type and size, finds the shift as one that is offered, the
 * student among the session family's own active students, and the sign-up among the session family's own. The family
 * is the session's alone. Every page that shows a sign-up or a requirement's progress is shown again afterward; after a
 * refused sign-up too, so a shift that has filled offers its waitlist.
 */
export const signUpAction = parentAction(async (ctx, shiftId: unknown, who: unknown) => {
  return drawAgain(await signUpForShift(ctx, shiftId, who));
});

export const cancelSignupAction = parentAction(async (ctx, signupId: unknown) => {
  const r = await cancelMySignup(ctx, signupId);
  if (r.ok) revalidatePath("/", "layout");
  return r;
});

/**
 * Joining a full shift's waitlist, and leaving it: the arguments come from the browser and are checked as sign-up's
 * are, the wait being looked up among the session family's own. The pages are drawn
 * again after a refusal too: a shift that has a free place by now offers Sign up, and a wait that became a place shows it.
 */
export const joinWaitlistAction = parentAction(async (ctx, shiftId: unknown, who: unknown) => {
  return drawAgain(await joinWaitlist(ctx, shiftId, who));
});

export const leaveWaitlistAction = parentAction(async (ctx, waitId: unknown) => {
  const r = await leaveWaitlist(ctx, waitId);
  revalidatePath("/", "layout");
  return r;
});

/**
 * Checking in at a shift with its code (v1 spec §11.4, §12 invariant 8): `code` and `signupId` (or "all") come from the
 * browser. The library finds the shift by the code, the sign-up among the session family's own live sign-ups on it
 * that this guardian may check in (their own place or a student's), and checks the window again at the moment of writing.
 */
export const checkInAction = parentAction(async (ctx, code: unknown, signupId: unknown) => {
  const r = await checkIn(ctx, code, signupId);
  if (r.ok) revalidatePath("/", "layout");
  return r;
});
