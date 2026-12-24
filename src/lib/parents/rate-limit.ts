import { and, asc, eq, gt, lte, sql, count } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { rateLimitEvent } from "@/lib/db/schema";

export type RateLimitKind = "code_send_email" | "code_send_ip" | "code_check_ip" | "contact_save_parent" | "form_open_parent"
  | "volunteer_checkin_parent" | "volunteer_signup_parent" | "email_request_parent" | "email_confirm_parent" | "staff_email_person" | "email_link_ip" | "email_link_token" | "stop_emails_ip" | "stop_emails_token" | "buyout_parent"
  | "password_link_ip" | "password_link_token" | "password_ask_email" | "password_ask_ip" | "password_try_email" | "password_try_device"
  | "password_try_ip" | "password_reask_parent" | "password_change_parent" | "signin_settings_parent" | "second_step_parent"
  | "signin_reset_person" | "calendar_feed_token" | "calendar_feed_miss_ip" | "calendar_link_parent" | "absence_parent" | "store_check_parent" | "store_checkout_parent" | "store_code_parent"
  | "shop_checkout_ip" | "shop_check_order"
  | "dues_start_parent" | "dues_check_parent"
  | "staff_passkey_ip" | "staff_link_ip" | "staff_link_token" | "staff_link_person"
  | "staff_password_ip" | "staff_password_email" | "staff_code_ip" | "staff_second_step"
  | "staff_prove_again" | "staff_signin_settings"
  | "staff_ask_ip" | "staff_ask_email" | "staff_reset_person" | "staff_back_in"
  | "guardian_ask_parent" | "account_trip_state"
  | "register_ask_ip" | "register_ask_email" | "register_ask_day" | "register_send_ip" | "register_send_token"
  | "outside_calendar_read" | "outside_calendar_reads_club";
const WINDOW_MS = 15 * 60 * 1000;
/**
 * Guessing is stopped per code (5 tries, 10 minutes: signin-codes.ts) and per address (3 codes in 15 minutes). The two
 * per-IP limits only stop a flood: on a registration night a whole room of parents shares the school's one address, so
 * they sit well above what a full room asks for (spec §1 Rate limits). With no address they are not applied at all
 * (signin-codes.ts): every visitor would share one count.
 */
export const RATE_LIMITS: Record<RateLimitKind, { max: number; windowMs: number }> = {
  code_send_email: { max: 3, windowMs: WINDOW_MS },
  code_send_ip: { max: 60, windowMs: WINDOW_MS },
  code_check_ip: { max: 180, windowMs: WINDOW_MS },
  // Choosing a password from a set-up or reset link (password-set.ts). A token is 32 random bytes, so it can't be
  // guessed: the limit per token only bounds the tries one link takes (a password too short, or found in a breach, is
  // tried again) and the breach-service calls and password hashes one link can cause; 10 is far more than choosing a
  // password takes. The limit per IP address stops a flood only, set as the code request's is (code_send_ip), since a
  // registration night may have a room of parents choosing passwords on the school's one address. With no address it
  // is not applied, as with the codes.
  password_link_ip: { max: 60, windowMs: WINDOW_MS },
  password_link_token: { max: 10, windowMs: WINDOW_MS },
  // Asking for a set-up or reset link by email (the page "Set up or reset my password", password-request.ts). Each ask
  // may mail the address, so it is held as the code request is: 3 per address, as code_send_email, since nobody needs
  // more than a few links in a quarter of an hour and each new one replaces the last; counted under a keyed hash of the
  // address, never the address, so no count holds an outsider's address. 60 per IP address, as code_send_ip, a flood
  // stop only, for a room of parents on the school's one address; not applied with no address.
  password_ask_email: { max: 3, windowMs: WINDOW_MS },
  password_ask_ip: { max: 60, windowMs: WINDOW_MS },
  // Signing in with a password (password-signin.ts; the sign-in release, slice SI-3b). 5 wrong tries per typed address
  // in 15 minutes (open question 27), counted under a keyed hash of the address (never the address), whatever it names,
  // so the answer and the count are the same for an address on file and one that isn't. A try takes its place before
  // anything is read, so tries sent at once can't slip past, and a password that proves right gives its place back
  // (giveBackRateLimit()), so only wrong and refused tries stay counted and a parent's own right password never uses
  // one up. A try made on a device the portal remembers for the person the address names is counted against that
  // device instead (`password_try_device`, keyed by the device's row, 5 wrong tries in 15 minutes, given back the same
  // way), so a stranger who keeps the address's count full doesn't keep the parent out on their own device, and a
  // stolen device cookie gets no more guesses than the address would. 180 per IP address, as code_check_ip, a flood
  // stop only, for a room of parents signing in on the school's one address; not applied with no address.
  password_try_email: { max: 5, windowMs: WINDOW_MS },
  password_try_device: { max: 5, windowMs: WINDOW_MS },
  password_try_ip: { max: 180, windowMs: WINDOW_MS },
  // A parent's sign-in settings (signin-settings.ts; the sign-in release, slice SI-5a), counted per person. Changing the
  // password: each try may ask the breach service and make a 32 MiB hash, so it is held to 10 an hour, far more than a
  // parent choosing a new password takes, mistyped or refused a few times. Signing out everywhere (and from SI-5b,
  // forgetting a device; from SI-6b, setting an authenticator app up, new backup codes and turning the app off): each
  // press is a write and an audit row, and the first press ends the session that made it, so 10 an hour is far more
  // than anyone needs. Asking again counts a signed-in parent's password tries, 5 wrong in 15
  // minutes as at the door, a right password giving its place back: since SI-5b, in a session made on one of the
  // person's unexpired devices, against that device (`password_try_device`, the door's own count for a password typed on
  // it, so whoever holds that session can fill that one device's count, as anyone holding the device could at the door);
  // otherwise against the person (`password_reask_parent`, keyed by the person's id; checkPasswordSignin()'s TryCount).
  // Never against the address's count, so a stranger who keeps `password_try_email` full at the door can't stop the
  // parent proving it's them, and a thief holding only the session can't fill the address's. The per-IP flood stop
  // (password_try_ip), the code's limits (code_send_*, code_check_ip and its five tries) are the door's, and the set-up
  // link offered here is the request page's (password_ask_*).
  password_reask_parent: { max: 5, windowMs: WINDOW_MS },
  // An authenticator app's code or a backup code as the second step (verifySecondFactor(), signin-codes.ts; the sign-in
  // release, slice SI-6a), at the door and in asking again, and since SI-6b the code that confirms an app's set-up in
  // sign-in settings (one count with the door's, so set-up tries and sign-in tries share the 5), counted per person, the
  // one a pending step, a stamp or the session names (never a typed address). A six-digit code has a million values and three are
  // live at once (a step either way), so 5 wrong tries in 15 minutes, as the emailed code's 5 tries, keeps a guess
  // at about one in sixty thousand a quarter of an hour; a right code gives its place back (giveBackRateLimit()), so a
  // parent's own codes never use one up, and so does a try whose app's secret won't open (no guess was possible), so it
  // never shuts the parent out of their backup codes. Taken before the person's app or codes are read, so tries sent at once can't
  // slip past. The per-IP flood stop is the code check's (code_check_ip).
  second_step_parent: { max: 5, windowMs: WINDOW_MS },
  password_change_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  signin_settings_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  // An Admin's reset of a parent's sign-in (resetSignin(), signin-reset.ts; the sign-in release, slice SI-9a), counted
  // per person reset, by their id. Each reset ends every session of one person and mails their address, so three in a
  // day is far more than a genuine need (a mail that failed and was tried again, a second call), and the bound keeps
  // one mailbox from being flooded and one person's sign-in from being torn down again and again by a mistaken or
  // stolen Admin session. Per person, never per Admin: an Admin who resets several parents after a change of the
  // portal's address is the expected case (the press that removes every passkey made at an earlier address at once,
  // removeOldAddressPasskeys(), slice SI-9b, is the better tool for that, and needs no limit: it is Admin-only and a
  // second press finds none).
  signin_reset_person: { max: 3, windowMs: 24 * 60 * 60 * 1000 },
  // A parent's own phone and address (contact-edits.ts), counted per person: nobody changes their address more than a
  // few times an hour. Opening the edit page reads the portal alone and takes no count.
  contact_save_parent: { max: 6, windowMs: 60 * 60 * 1000 },
  // Opening a form to sign, and checking how one stands (src/lib/forms/signing.ts), counted per person: each asks the
  // club's Documenso once, and Documenso counts every call the portal makes against one limit of its own. A family
  // signing a dozen forms in a sitting opens and checks each a few times, so this sits well above that.
  form_open_parent: { max: 120, windowMs: WINDOW_MS },
  // Checking in at a volunteer shift (src/lib/volunteer/check-in.ts), counted per person: a guardian checks in
  // themselves and a student or two, a press each, so this sits well above a family's busiest evening.
  volunteer_checkin_parent: { max: 30, windowMs: WINDOW_MS },
  // Signing up for a volunteer shift (src/lib/volunteer/my-volunteer.ts), counted per person: each place taken emails
  // the guardian a confirmation and locks the shift's row. A guardian signing up themselves and a few students for a
  // season's shifts in one sitting stays well under it.
  volunteer_signup_parent: { max: 30, windowMs: WINDOW_MS },
  // A parent's change of their own sign-in address (email-change.ts), counted per person. Each ask mails two
  // addresses, one of them typed by the parent, so it is kept low; each confirmation reads and may write the club's
  // QuickBooks. Nobody changes their address more than once or twice, and a link that met a busy moment is tried again.
  email_request_parent: { max: 5, windowMs: 60 * 60 * 1000 },
  email_confirm_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  // Staff changing a parent's sign-in email (staff-email-change.ts; issue #192), counted per person changed, by their id:
  // each may mail two addresses, one of them typed by staff, so it is held as the parent's own ask is (the owner's 5 an
  // hour). Its link, opened with no session (email-link.ts), is held as a set-up link is (password_link_ip,
  // password_link_token): a flood stop per IP address, not applied with no address, and 10 presses per link.
  staff_email_person: { max: 5, windowMs: 60 * 60 * 1000 },
  email_link_ip: { max: 60, windowMs: WINDOW_MS },
  email_link_token: { max: 10, windowMs: WINDOW_MS },
  // Stop these emails, at the end of a club message's email (message-emails.ts): held as the link above is. Its signature
  // can't be guessed; the second bounds the writes one link can cause.
  stop_emails_ip: { max: 60, windowMs: WINDOW_MS },
  stop_emails_token: { max: 10, windowMs: WINDOW_MS },
  // A guardian choosing to pay instead of volunteering, or switching back (src/plugins/quickbooks/buyouts/writes.ts), counted per
  // person: each press may make or void an invoice in the club's QuickBooks. A family with a few students chooses for
  // each in a sitting, and may change its mind once or twice; this sits above that.
  buyout_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  // A family's private calendar link (src/lib/calendar/feed.ts; the calendar spec, section 5). Calendar services fetch
  // from a few shared addresses, so a link is limited by itself: 60 fetches an hour per link, counted under its keyed
  // hash (never the token), far more than a service that checks every few hours. Only a fetch that names no link (an
  // unknown, replaced or turned-off one, or a guess) counts against its IP address, 600 an hour, which bounds the work
  // one address's misses cause; a full count never shuts out a live link fetched from that address (a service's shared
  // fetcher), since a token of 32 random bytes can't be guessed whatever the count. Not applied with no address.
  calendar_feed_token: { max: 60, windowMs: 60 * 60 * 1000 },
  calendar_feed_miss_ip: { max: 600, windowMs: 60 * 60 * 1000 },
  // A guardian making a new calendar link or turning theirs off (the Add to my calendar Drawer), counted per person:
  // each press is a write and an audit row, and nobody needs more than a few in an hour.
  calendar_link_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  // A guardian saying a student can't make an event, taking it back or writing a reason (src/lib/calendar/my-absences.ts),
  // counted per person: each press may email a staff member, so 60 an hour, enough for a season of weekly events said at
  // one sitting, keeps one parent from flooding a mailbox.
  absence_parent: { max: 60, windowMs: 60 * 60 * 1000 },
  // The club store (src/lib/store/; the store spec, section 2), counted per person: "Check again" on an order waiting
  // for payment asks the club's store service each time, 30 in 15 minutes; a checkout may make a payment page there,
  // 10 an hour, far more than a family checking out a bag or two needs.
  store_check_parent: { max: 30, windowMs: WINDOW_MS },
  store_checkout_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  // A discount code typed in the bag, right or wrong, counted per person, so codes can't be found by trying them.
  store_code_parent: { max: 10, windowMs: WINDOW_MS },
  // The public shop (src/lib/store/shop-checkout.ts, shop-order.ts), where nobody is signed in: a checkout holds the
  // club's stock and makes a payment page, so 5 an hour from one address (not applied with none); Check again asks the
  // payment service about one order, counted under the order's keyed hash, as often as a family may.
  shop_checkout_ip: { max: 5, windowMs: 60 * 60 * 1000 },
  shop_check_order: { max: 30, windowMs: WINDOW_MS },
  // Dues paid online (src/lib/dues/mine.ts): each start makes a page at the payment service, each check or cancel asks it.
  dues_start_parent: { max: 10, windowMs: 60 * 60 * 1000 },
  dues_check_parent: { max: 30, windowMs: WINDOW_MS },
  // Staff portal sign-in (src/lib/staff/signin/). A passkey can't be guessed, nor a link's 32 random bytes: the two
  // limits per IP address are flood stops, at the parents' numbers, not applied with no address; a link's own (counted
  // under its keyed hash) bounds the tries at adding a passkey from it; and an Admin emails one person at most five links an hour.
  staff_passkey_ip: { max: 180, windowMs: WINDOW_MS },
  staff_link_ip: { max: 60, windowMs: WINDOW_MS },
  staff_link_token: { max: 10, windowMs: WINDOW_MS },
  staff_link_person: { max: 5, windowMs: 60 * 60 * 1000 },
  // A staff password and its second step (password-signin.ts; the staff sign-in spec, section 3), at the parents' numbers:
  // 5 wrong tries for a typed address, counted under a keyed hash of it whatever it names, and 5 wrong codes for a person
  // whose password was right; a right one gives its place back. The two per IP address stop a flood, not applied with none.
  staff_password_ip: { max: 180, windowMs: WINDOW_MS },
  staff_password_email: { max: 5, windowMs: WINDOW_MS },
  staff_code_ip: { max: 180, windowMs: WINDOW_MS },
  staff_second_step: { max: 5, windowMs: WINDOW_MS },
  // A signed-in staff member showing it's them again before a change (proof.ts), counted per person, a right one giving
  // its place back; and their changes to how they sign in (account.ts), each press that may write counted, refused or not.
  staff_prove_again: { max: 5, windowMs: WINDOW_MS },
  staff_signin_settings: { max: 20, windowMs: 60 * 60 * 1000 },
  // The ways back (the staff sign-in spec, section 5), at the parents' numbers: asking for a password reset link, per IP
  // address (not applied with none) and per typed address under a keyed hash (reset-request.ts); an Admin's reset of one
  // person, by their id (admin-reset.ts). The link itself is held as a set-up link is (staff_link_ip, staff_link_token).
  // Get an Admin back in (back-in.ts) has one count, whoever presses: only a browser that entered the setup code can.
  staff_ask_ip: { max: 60, windowMs: WINDOW_MS },
  staff_ask_email: { max: 3, windowMs: WINDOW_MS },
  staff_reset_person: { max: 3, windowMs: 24 * 60 * 60 * 1000 },
  staff_back_in: { max: 30, windowMs: WINDOW_MS },
  // A parent asking the club for another guardian (guardian-requests.ts), five a day counted per person, never per
  // family: a family's count would tell one guardian that another had asked. Only an ask that was stored stays counted.
  guardian_ask_parent: { max: 5, windowMs: 24 * 60 * 60 * 1000 },
  // A new family registering itself (src/lib/registration/; its spec, section 6), a page anyone holding the club's link
  // can open. Asking for the emailed link is held as a sign-in code is: 60 per IP address and 3 per address, counted
  // under the address's keyed hash. 300 a day for the whole club bounds the mail a leaked link can cause; it counts every
  // ask that passes the other two, whatever the address, so a full day says nothing about one. Sending the form is held
  // per IP address, a flood stop for a registration night on the school's one address, and per emailed link, since a
  // family may correct a few mistakes before it goes. The two per IP address are not applied with no address.
  // The return from Google or Microsoft (parent-account-trip.ts): one per state, counted under its hash, so a return loaded twice,
  // or two at once, is believed once. Kept longer than the state's own ten minutes.
  account_trip_state: { max: 1, windowMs: WINDOW_MS },
  register_ask_ip: { max: 60, windowMs: WINDOW_MS },
  register_ask_email: { max: 3, windowMs: WINDOW_MS },
  register_ask_day: { max: 300, windowMs: 24 * 60 * 60 * 1000 },
  register_send_ip: { max: 60, windowMs: WINDOW_MS },
  register_send_token: { max: 30, windowMs: WINDOW_MS },
  // An Admin's press that sends the server to an outside calendar (src/plugins/outside-calendars/staff.ts; its spec,
  // section 5): once a minute per calendar, by its id, and 20 an hour for the whole club, whoever presses, so the form
  // can't be used to ask a site again and again, or to try addresses one after another. The worker's reads aren't counted.
  outside_calendar_read: { max: 1, windowMs: 60 * 1000 },
  outside_calendar_reads_club: { max: 20, windowMs: 60 * 60 * 1000 },
};

/**
 * "taken": counted. "first_refusal": the window is full and this is the first refusal since it filled, so the caller
 * audits it. "refused": the window is full and its refusal was already audited, so the caller writes nothing.
 */
export type RateLimitTake = "taken" | "first_refusal" | "refused";

/**
 * Counts one event for (kind, subject), or refuses without counting when the sliding window is full. Held in the
 * database, so it survives restarts and holds across servers; a per-subject advisory lock (the setup code's try counter
 * uses the same reserve-then-compare idea) makes a parallel burst count exactly.
 *
 * A full window is audited once: the first refusal marks the window's oldest event. The window stays full, with the
 * same oldest event, until that event ages out (refusals add no rows, so they neither extend the window nor grow the
 * table), and the mark goes with it. The next full window has a new, unmarked oldest event.
 */
export async function takeRateLimit(kind: RateLimitKind, subject: string, now = new Date()): Promise<RateLimitTake> {
  return (await takeRateLimitPlace(kind, subject, now)).take;
}

/**
 * A place taken in a window: the event's row, which giveBackRateLimit() can give back, or null when nothing was counted;
 * and, for a place taken, its number among the window's live events (`number`, 1 for the first), counted under the
 * limit's lock in the transaction that took it, so tries made at once each get their own (a try's audit row,
 * verifySecondFactor()).
 */
export type RateLimitPlace = { take: RateLimitTake; placeId: number | null; number?: number };

/** As takeRateLimit(), with the row of the event it counted, for a caller that may give the place back. */
export async function takeRateLimitPlace(kind: RateLimitKind, subject: string, now = new Date()): Promise<RateLimitPlace> {
  const { max, windowMs } = RATE_LIMITS[kind];
  const since = new Date(now.getTime() - windowMs);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`booster.rate:${kind}:${subject}`}))`);
    const scope = and(eq(rateLimitEvent.kind, kind), eq(rateLimitEvent.subject, subject));
    await tx.delete(rateLimitEvent).where(and(scope, lte(rateLimitEvent.at, since)));
    const live = and(scope, gt(rateLimitEvent.at, since));
    const [{ n }] = (await tx.select({ n: count() }).from(rateLimitEvent).where(live)) as [{ n: number }];
    if (n < max) {
      const [row] = await tx.insert(rateLimitEvent).values({ kind, subject, at: now }).returning({ id: rateLimitEvent.id });
      return { take: "taken" as const, placeId: row!.id, number: n + 1 };
    }
    const [oldest] = await tx.select({ id: rateLimitEvent.id, refusalAudited: rateLimitEvent.refusalAudited }).from(rateLimitEvent)
      .where(live).orderBy(asc(rateLimitEvent.at), asc(rateLimitEvent.id)).limit(1);
    if (!oldest || oldest.refusalAudited) return { take: "refused" as const, placeId: null };
    await tx.update(rateLimitEvent).set({ refusalAudited: true }).where(eq(rateLimitEvent.id, oldest.id));
    return { take: "first_refusal" as const, placeId: null };
  });
}

/**
 * Gives back a place takeRateLimitPlace() counted: its one row, by id, and nothing else, so the window is as if the
 * event had never been counted (a right password's try, password-signin.ts). A row already gone (aged out, or cleaned
 * up) is nothing to give back.
 */
export async function giveBackRateLimit(placeId: number | null): Promise<void> {
  if (placeId === null) return;
  await db.delete(rateLimitEvent).where(eq(rateLimitEvent.id, placeId));
}
