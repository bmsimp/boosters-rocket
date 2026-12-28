import { describe, it, expect, beforeEach } from "vitest";
import { db } from "@/lib/db/client";
import { rateLimitEvent } from "@/lib/db/schema";
import { RATE_LIMITS, giveBackRateLimit, takeRateLimit, takeRateLimitPlace } from "@/lib/parents/rate-limit";
import { resetDb } from "../helpers/db";

describe("database rate limits", () => {
  beforeEach(resetDb);

  it("allows the limit within 15 minutes, refuses the next, and counts each subject on its own", async () => {
    const t = new Date("2026-11-10T12:00:00Z");
    for (let i = 0; i < 3; i++) expect(await takeRateLimit("code_send_email", "ana@example.com", t)).toBe("taken");
    expect(await takeRateLimit("code_send_email", "ana@example.com", t)).toBe("first_refusal");
    expect(await takeRateLimit("code_send_email", "ben@example.com", t)).toBe("taken");
    expect(await takeRateLimit("code_send_ip", "ana@example.com", t)).toBe("taken");
  });

  it("is a sliding window, and drops events older than it", async () => {
    const t = new Date("2026-11-10T12:00:00Z");
    for (let i = 0; i < 3; i++) await takeRateLimit("code_send_email", "ana@example.com", t);
    expect(await takeRateLimit("code_send_email", "ana@example.com", new Date(t.getTime() + 14 * 60_000))).toBe("first_refusal");
    expect(await takeRateLimit("code_send_email", "ana@example.com", new Date(t.getTime() + 15 * 60_000 + 1))).toBe("taken");
    expect(await db.select().from(rateLimitEvent)).toHaveLength(1);
  });

  it("says a refusal is the first of its window only once, and refusals don't add rows or extend the window", async () => {
    const t = new Date("2026-11-10T12:00:00Z");
    const plus = (ms: number) => new Date(t.getTime() + ms);
    for (let i = 0; i < 3; i++) await takeRateLimit("code_send_email", "ana@example.com", plus(i * 60_000));
    const refusals = [];
    for (let i = 0; i < 5; i++) refusals.push(await takeRateLimit("code_send_email", "ana@example.com", plus(5 * 60_000 + i)));
    expect(refusals).toEqual(["first_refusal", "refused", "refused", "refused", "refused"]);
    expect(await db.select().from(rateLimitEvent)).toHaveLength(3);
    expect(await takeRateLimit("code_send_email", "ben@example.com", plus(5 * 60_000))).toBe("taken"); // its own subject
    // The window frees on the first event's schedule, not pushed out by the refusals; the next full window is new.
    expect(await takeRateLimit("code_send_email", "ana@example.com", plus(15 * 60_000 + 1))).toBe("taken");
    expect(await takeRateLimit("code_send_email", "ana@example.com", plus(15 * 60_000 + 2))).toBe("first_refusal");
    expect(await takeRateLimit("code_send_email", "ana@example.com", plus(15 * 60_000 + 3))).toBe("refused");
  });

  it("gives back the one place it is asked to, and nothing else", async () => {
    const t = new Date("2026-11-10T12:00:00Z");
    const places = [];
    for (let i = 0; i < 5; i++) places.push(await takeRateLimitPlace("password_try_email", "h", t));
    expect(places.map((p) => p.take)).toEqual(["taken", "taken", "taken", "taken", "taken"]);
    expect(await takeRateLimitPlace("password_try_email", "h", t)).toEqual({ take: "first_refusal", placeId: null });
    await giveBackRateLimit(places[4]!.placeId);
    await giveBackRateLimit(null);
    expect((await db.select().from(rateLimitEvent)).map((e) => e.id).sort((a, b) => a - b)).toEqual(places.slice(0, 4).map((p) => p.placeId));
    expect((await takeRateLimitPlace("password_try_email", "h", t)).take).toBe("taken");
    expect((await takeRateLimitPlace("password_try_email", "h", t)).take).toBe("refused");
  });

  it("holds under a burst of parallel requests", async () => {
    const t = new Date("2026-11-10T12:00:00Z");
    const got = await Promise.all(Array.from({ length: 75 }, () => takeRateLimit("code_send_ip", "203.0.113.9", t)));
    expect(got.filter((r) => r === "taken")).toHaveLength(60);
    expect(got.filter((r) => r === "first_refusal")).toHaveLength(1);
  }, 30_000);

  it("guards against guessing per address, and only against a flood per IP address", () => {
    // 3 codes to one address; 60 requests and 180 checks from one IP address, which a school's shared Wi-Fi needs on a
    // registration night (spec §1 Rate limits). All in 15 minutes.
    const window = { windowMs: 15 * 60 * 1000 };
    const { contact_save_parent, form_open_parent, volunteer_checkin_parent, volunteer_signup_parent, email_request_parent, email_confirm_parent, staff_email_person, email_link_ip, email_link_token, stop_emails_ip, stop_emails_token, buyout_parent,
      password_reask_parent, password_change_parent, signin_settings_parent, signin_reset_person, calendar_feed_token, calendar_feed_miss_ip, calendar_link_parent, absence_parent, store_check_parent, store_checkout_parent, store_code_parent, shop_checkout_ip, shop_check_order, staff_passkey_ip, staff_link_ip, staff_link_token, staff_link_person, staff_password_ip, staff_password_email, staff_code_ip, staff_second_step, staff_prove_again, staff_signin_settings, staff_ask_ip, staff_ask_email, staff_reset_person, staff_back_in, guardian_ask_parent, dues_start_parent, dues_check_parent, account_trip_state,
      register_ask_ip, register_ask_email, register_ask_day, register_send_ip, register_send_token, outside_calendar_read, outside_calendar_reads_club, ...signIn } = RATE_LIMITS;
    // A parent asking for another guardian: five a day per person, never per family.
    expect(guardian_ask_parent).toEqual({ max: 5, windowMs: 24 * 60 * 60 * 1000 });
    // The return from Google or Microsoft: one per state, for longer than the state's own ten minutes.
    expect(account_trip_state).toEqual({ max: 1, ...window });
    // A new family registering itself: its emailed link as a sign-in code is, and 300 a day for the club's link.
    expect({ register_ask_ip, register_ask_email, register_ask_day, register_send_ip, register_send_token }).toEqual({ register_ask_ip: { max: 60, ...window }, register_ask_email: { max: 3, ...window },
      register_ask_day: { max: 300, windowMs: 24 * 60 * 60 * 1000 }, register_send_ip: { max: 60, ...window }, register_send_token: { max: 30, ...window } });
    expect(signIn).toEqual({ code_send_email: { max: 3, ...window }, code_send_ip: { max: 60, ...window }, code_check_ip: { max: 180, ...window },
      // Choosing a password from a set-up or reset link (src/lib/parents/password-set.ts): a flood per IP address, as
      // the code request's, and the tries one link may take (a token can't be guessed).
      password_link_ip: { max: 60, ...window }, password_link_token: { max: 10, ...window },
      // Asking for a set-up or reset link by email (src/lib/parents/password-request.ts): as the code request, 3 per
      // address (counted under a keyed hash of it) and a flood stop per IP address.
      password_ask_email: { max: 3, ...window }, password_ask_ip: { max: 60, ...window },
      // Signing in with a password (src/lib/parents/password-signin.ts; the sign-in release, slice SI-3b): 5 wrong tries
      // per typed address (counted under a keyed hash of it; a right password gives its place back), or, on a device the
      // portal remembers for the person, 5 wrong tries per device in its place, and a flood stop per IP address, as the
      // code check.
      password_try_email: { max: 5, ...window }, password_try_device: { max: 5, ...window }, password_try_ip: { max: 180, ...window },
      // An authenticator app's code or a backup code as the second step (verifySecondFactor(), signin-codes.ts; the
      // sign-in release, slice SI-6a): 5 wrong tries per person, the one a pending step or a stamp names, as the emailed
      // code's 5 tries (a right code gives its place back); the per-IP flood stop is the code check's.
      second_step_parent: { max: 5, ...window } });
    // Staff portal sign-in (src/lib/staff/signin/, issue #312): a passkey's sign-ins and a set-up link's presses per IP
    // address, a flood stop each; the tries one link may take; and the links one person may be mailed in an hour.
    expect({ staff_passkey_ip, staff_link_ip, staff_link_token, staff_link_person }).toEqual({ staff_passkey_ip: { max: 180, ...window }, staff_link_ip: { max: 60, ...window },
      staff_link_token: { max: 10, ...window }, staff_link_person: { max: 5, windowMs: 60 * 60 * 1000 } });
    // A staff password and its second step (issue #405), at the parents' numbers.
    expect({ staff_password_ip, staff_password_email, staff_code_ip, staff_second_step }).toEqual({ staff_password_ip: { max: 180, ...window }, staff_password_email: { max: 5, ...window },
      staff_code_ip: { max: 180, ...window }, staff_second_step: { max: 5, ...window } });
    // On Your account (issue #424), both per person: showing it's you again, and the changes in an hour.
    expect({ staff_prove_again, staff_signin_settings }).toEqual({ staff_prove_again: { max: 5, ...window }, staff_signin_settings: { max: 20, windowMs: 60 * 60 * 1000 } });
    // Asking for a staff password link, at the parents' numbers; an Admin's reset of one person, three a day; letting an Admin back in from setup.
    expect({ staff_ask_ip, staff_ask_email, staff_reset_person, staff_back_in }).toEqual({ staff_ask_ip: { max: 60, ...window }, staff_ask_email: { max: 3, ...window },
      staff_reset_person: { max: 3, windowMs: 24 * 60 * 60 * 1000 }, staff_back_in: { max: 30, ...window } });
    // A parent's own phone and address (src/lib/parents/contact-edits.ts), counted per person: a handful of saves an
    // hour. Opening the edit page takes no count.
    expect(contact_save_parent).toEqual({ max: 6, windowMs: 60 * 60 * 1000 });
    // A family's calendar link (src/lib/calendar/feed.ts): 60 fetches an hour per link, misses alone per IP address,
    // and a guardian's presses on it, 10 an hour.
    expect(calendar_feed_token).toEqual({ max: 60, windowMs: 60 * 60 * 1000 });
    expect(calendar_feed_miss_ip).toEqual({ max: 600, windowMs: 60 * 60 * 1000 });
    expect(calendar_link_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    // Staff's presses that read an outside calendar (its spec, section 5): once a minute per calendar, 20 an hour for the club.
    expect({ outside_calendar_read, outside_calendar_reads_club }).toEqual({ outside_calendar_read: { max: 1, windowMs: 60 * 1000 }, outside_calendar_reads_club: { max: 20, windowMs: 60 * 60 * 1000 } });
    // Saying a student can't make an event (src/lib/calendar/my-absences.ts): each press may email a staff member.
    expect(absence_parent).toEqual({ max: 60, windowMs: 60 * 60 * 1000 });
    // The club store (src/lib/store/states.ts and bag.ts), counted per person: Check again asks the store service, 30
    // in 15 minutes; a checkout may make a payment page there, 10 an hour.
    expect(store_check_parent).toEqual({ max: 30, ...window });
    expect(store_checkout_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    // The public shop (src/lib/store/shop-checkout.ts and shop-order.ts): a buyer's checkouts, 5 an hour per IP address, and
    // Check again on one order, as a family's.
    expect({ shop_checkout_ip, shop_check_order }).toEqual({ shop_checkout_ip: { max: 5, windowMs: 60 * 60 * 1000 }, shop_check_order: { max: 30, ...window } });
    // Dues paid online (src/lib/dues/mine.ts), counted per person: a start may make a payment page, 10 an hour; Check
    // again and Cancel ask the payment service, 30 in 15 minutes.
    expect(dues_start_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    expect(dues_check_parent).toEqual({ max: 30, ...window });
    // A discount code typed in the bag, per person (the discount codes spec, section 7).
    expect(store_code_parent).toEqual({ max: 10, ...window });
    // Opening a form to sign and checking how it stands (src/lib/forms/signing.ts), counted per person: each asks the
    // club's Documenso once. A family signing a dozen forms in a sitting stays well under it.
    expect(form_open_parent).toEqual({ max: 120, ...window });
    // Checking in at a volunteer shift (src/lib/volunteer/check-in.ts), counted per person: a press for each person a
    // guardian checks in, a family's busiest evening well under it.
    expect(volunteer_checkin_parent).toEqual({ max: 30, ...window });
    // Signing up for a volunteer shift (src/lib/volunteer/my-volunteer.ts), counted per person: each place taken emails
    // the guardian, and a family signing up for a season's shifts in a sitting stays well under it.
    expect(volunteer_signup_parent).toEqual({ max: 30, ...window });
    // A parent's change of their own sign-in address (src/lib/parents/email-change.ts), counted per person: each ask
    // mails two addresses, and each confirmation reads, and may write, the club's QuickBooks.
    expect(email_request_parent).toEqual({ max: 5, windowMs: 60 * 60 * 1000 });
    expect(email_confirm_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    // Staff changing a parent's sign-in email (issue #192), counted per person changed; and its link, opened with no
    // session, held as a set-up link is.
    expect(staff_email_person).toEqual({ max: 5, windowMs: 60 * 60 * 1000 });
    expect(email_link_ip).toEqual({ max: 60, ...window });
    expect(email_link_token).toEqual({ max: 10, ...window });
    // The link that stops a parent's club message emails (issue #279), held the same way.
    expect(stop_emails_ip).toEqual({ max: 60, ...window });
    expect(stop_emails_token).toEqual({ max: 10, ...window });
    // Paying instead of volunteering, and switching back (src/plugins/quickbooks/buyouts/writes.ts), counted per person: each press
    // may make or void an invoice in the club's QuickBooks.
    expect(buyout_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    // A parent's sign-in settings (src/lib/parents/signin-settings.ts; the sign-in release, slice SI-5a), counted per
    // person: a password change, each try a breach-service call and a 32 MiB hash, and signing out everywhere, each a
    // write and an audit row. Asking again counts password tries against the person, 5 wrong in 15 minutes as at the
    // door, never against the address's count; its codes and its flood stop per IP address are the door's, and the
    // set-up link offered there the request page's.
    expect(password_reask_parent).toEqual({ max: 5, ...window });
    expect(password_change_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    expect(signin_settings_parent).toEqual({ max: 10, windowMs: 60 * 60 * 1000 });
    // An Admin's reset of a parent's sign-in (src/lib/parents/signin-reset.ts; the sign-in release, slice SI-9a), counted
    // per person reset: each ends every session of one person and mails their address, so three a day is far more than
    // a genuine need, and one mailbox can't be flooded. Never per Admin: resetting several parents is the expected case.
    expect(signin_reset_person).toEqual({ max: 3, windowMs: 24 * 60 * 60 * 1000 });
  });
});
