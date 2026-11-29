import { describe, it, expect } from "vitest";
import { feedFile, paymentWords } from "@/lib/calendar/ics";
import type { CalendarItem, ClubItem, DueItem, SignupItem } from "@/lib/calendar/my-calendar";

// A family's calendar file (src/lib/calendar/ics.ts): what each item becomes, and nothing more.
const F = { clubName: "Fernwood Band; Boosters", timeZone: "America/Chicago", appUrl: "https://portal.example.org", stamp: new Date("2026-11-28T12:00:00Z") };
const club = (over: Partial<ClubItem> = {}): ClubItem => ({
  type: "club", id: "0b6f1c8e-2b8a-4f0e-9a51-1f2d3c4b5a69", title: "Home game vs. Central", kind: "game", kindWords: "Game", place: "Stadium, gate B",
  details: "Wear the red shirt.\nBring water.", forWords: "Everyone", cancelled: false, cancelWords: null, revision: 2,
  startsOn: "2026-12-04", endsOn: "2026-12-04", allDay: false, startsAt: "18:30", endsAt: "21:00", ...over,
});
const unfold = (s: string) => s.replace(/\r\n /g, "");

describe("the family's calendar file", () => {
  it("writes a club event in UTC from the club's wall clock, its UID and SEQUENCE, with staff's words escaped as text", () => {
    const out = unfold(feedFile([club()], F));
    expect(out).toContain("UID:club-event-0b6f1c8e-2b8a-4f0e-9a51-1f2d3c4b5a69@booster-rocket\r\n");
    expect(out).toContain("SEQUENCE:2\r\n");
    expect(out).toContain("DTSTART:20261205T003000Z\r\n"); // 6:30 pm in Chicago, in December
    expect(out).toContain("DTEND:20261205T030000Z\r\n");
    expect(out).toContain("LOCATION:Stadium\\, gate B\r\n");
    expect(out).toContain("DESCRIPTION:Game\\, for Everyone\\nWear the red shirt.\\nBring water.\r\n");
    expect(out).toContain("STATUS:CONFIRMED\r\n");
    expect(out).toContain("X-WR-CALNAME:Fernwood Band\\; Boosters\r\n");
    // A name can't break out onto a line of its own.
    expect(feedFile([], { ...F, clubName: "Band\r\nBEGIN:VEVENT" })).toContain("X-WR-CALNAME:Band BEGIN:VEVENT\r\n");
    expect(out).toContain("URL;VALUE=URI:https://portal.example.org/calendar/0b6f1c8e-2b8a-4f0e-9a51-1f2d3c4b5a69\r\n");
  });

  it("marks a cancelled event in words and as CANCELLED, with the club's words", () => {
    const out = unfold(feedFile([club({ cancelled: true, cancelWords: "Rained out. We'll practice Thursday instead." })], F));
    expect(out).toContain("SUMMARY:Cancelled: Home game vs. Central\r\n");
    expect(out).toContain("STATUS:CANCELLED\r\n");
    expect(out).toContain("DESCRIPTION:Cancelled. Rained out. We'll practice Thursday instead.\\nGame\\, for Everyone");
  });

  it("writes an all-day event over several days as dates, its end the day after its last", () => {
    const out = unfold(feedFile([club({ allDay: true, startsAt: null, endsAt: null, startsOn: "2027-07-12", endsOn: "2027-07-16" })], F));
    expect(out).toContain("DTSTART;VALUE=DATE:20270712\r\n");
    expect(out).toContain("DTEND;VALUE=DATE:20270717\r\n");
  });

  it("keeps a sign-up's UID as its own calendar file gives it", () => {
    const s: SignupItem = { type: "signup", key: "signup-5d1c", title: "You're signed up: Concessions", eventName: "Fall Classic", place: "Snack bar", who: "You",
      startsOn: "2026-12-05", endsOn: "2026-12-05", allDay: false, startsAt: "17:00", endsAt: "19:00" };
    const out = unfold(feedFile([s], F));
    expect(out).toContain("UID:volunteer-signup-5d1c@booster-rocket\r\n");
    expect(out).toContain("SUMMARY:You're signed up: Concessions\r\n");
  });

  it("says Payment due for a payment, never more than its name and the student's, and the state of anything else", () => {
    expect(paymentWords("Spring trip deposit due")).toBe("Payment due: Spring trip deposit");
    expect(paymentWords("Spring trip deposit due for Maya")).toBe("Payment due: Spring trip deposit for Maya");
    expect(paymentWords("odd")).toBe("Payment due");
    const due = (over: Partial<DueItem>): DueItem => ({ type: "due", key: "due-0-f", title: "Band camp form due for Maya", requirementKind: "form", state: "todo", stateWords: "To do",
      href: "/forms", startsOn: "2026-12-10", endsOn: "2026-12-10", allDay: true, startsAt: null, endsAt: null, ...over });
    const out = unfold(feedFile([due({}), due({ key: "due-1-f", title: "Spring trip deposit due", requirementKind: "payment", href: "/season" })], F));
    expect(out).toContain("SUMMARY:Band camp form due for Maya\r\n");
    expect(out).toContain("DESCRIPTION:To do\r\n");
    expect(out).toContain("SUMMARY:Payment due: Spring trip deposit\r\n");
    // A due date's UID names nothing, and is the same at every fetch.
    expect(out).toMatch(/UID:due-[0-9a-f]{32}@booster-rocket/);
    expect(feedFile([due({})], F).match(/UID:[^\r]+/)![0]).toBe(feedFile([due({ key: "due-7-f" })], F).match(/UID:[^\r]+/)![0]);
  });

  it("keeps a plugin's invoice in its own words, with a UID from its record and no amount", () => {
    expect(paymentWords("Payment due: Invoice 1042")).toBe("Payment due: Invoice 1042");
    expect(paymentWords("Payment due")).toBe("Payment due");
    const invoice: DueItem = { type: "due", key: "plugin-quickbooks-invoice-9174", title: "Payment due: Invoice 1042", requirementKind: "payment", state: "todo",
      stateWords: "To pay", href: "/payments", startsOn: "2026-12-12", endsOn: "2026-12-12", allDay: true, startsAt: null, endsAt: null };
    const out = unfold(feedFile([invoice], F));
    expect(out).toContain("UID:plugin-quickbooks-invoice-9174@booster-rocket\r\n");
    expect(out).toContain("SUMMARY:Payment due: Invoice 1042\r\n");
    expect(out).not.toMatch(/\$\d/);
  });

  it("gives each item a SEQUENCE and a LAST-MODIFIED: a club event its revision, one more once cancelled", () => {
    let out = unfold(feedFile([club({ modified: new Date("2026-11-27T09:15:00Z") })], F));
    expect(out).toContain("SEQUENCE:2\r\n");
    expect(out).toContain("LAST-MODIFIED:20261127T091500Z\r\n");
    out = unfold(feedFile([club({ cancelled: true })], F));
    expect(out).toContain("SEQUENCE:3\r\n");
    expect(out).not.toContain("LAST-MODIFIED");
  });

  it("gives a sign-up its shift's revision, as its emailed file does", () => {
    const s: SignupItem = { type: "signup", key: "signup-5d1c", title: "You're signed up: Concessions", eventName: "Fall Classic", place: "Snack bar", who: "You",
      startsOn: "2026-12-05", endsOn: "2026-12-05", allDay: false, startsAt: "17:00", endsAt: "19:00", revision: 4, modified: new Date("2026-11-20T00:00:00Z") };
    const out = unfold(feedFile([s], F));
    expect(out).toContain("SEQUENCE:4\r\n");
    expect(out).toContain("LAST-MODIFIED:20261120T000000Z\r\n");
  });

  it("names a season due date by its records, the same however it is renamed or moved, and by no id", () => {
    const req = "6a0f1e2d-3c4b-4a59-8d7e-112233445566", kid = "9b8a7c6d-5e4f-4a3b-9c2d-aabbccddeeff";
    const due = (over: Partial<DueItem>): DueItem => ({ type: "due", key: "due-0-s", title: "Band camp form due for Maya", requirementKind: "form", state: "todo", stateWords: "To do",
      href: "/forms", startsOn: "2026-12-10", endsOn: "2026-12-10", allDay: true, startsAt: null, endsAt: null, record: `${req}:${kid}`, sequence: 0, ...over });
    const uid = (i: DueItem) => unfold(feedFile([i], F)).match(/UID:([^\r]+)/)![1];
    const first = uid(due({}));
    expect(first).toMatch(/^due-[0-9a-f]{32}@booster-rocket$/);
    // Renamed, moved, done, and at another place in the list: the same UID, with the SEQUENCE the reader gives.
    const moved = due({ key: "due-4-s", title: "Band camp permission due for Maya", startsOn: "2026-12-12", endsOn: "2026-12-12", state: "done", stateWords: "Done", sequence: 7 });
    expect(uid(moved)).toBe(first);
    expect(unfold(feedFile([moved], F))).toContain("SEQUENCE:7\r\n");
    // The family's, or another student's: another UID.
    expect(uid(due({ record: `${req}:family` }))).not.toBe(first);
    expect(uid(due({ record: `${req}:0c0c0c0c-1d1d-4e2e-9f3f-404040404040` }))).not.toBe(first);
    const out = feedFile([due({})], F);
    expect(out).not.toContain(req);
    expect(out).not.toContain(kid);
  });

  it("leaves out an item of a kind it doesn't know", () => {
    const strange = { ...club(), type: "invoice", title: "Spring trip invoice: $250.00 owed" } as unknown as CalendarItem;
    const out = feedFile([strange], F);
    expect(out).not.toContain("BEGIN:VEVENT");
    expect(out).not.toContain("$250");
  });
});
