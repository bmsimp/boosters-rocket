import { describe, expect, it } from "vitest";
import { clubEventMailFile, type MailFileEvent } from "@/lib/calendar/mail-file";
import { clubEventCancelledMail, clubEventChangedMail } from "@/lib/mail/messages";

/**
 * The calendar's slice C5: the two emails about a club event (Event cancelled, Event changed) as their default words
 * draw them, and the calendar file they carry, with the UID the family's calendar link gives the event.
 */
const B = { clubName: "Lakeside <Band>", color: "#336699" };
const E: MailFileEvent = { id: "11111111-1111-4111-8111-111111111111", revision: 2, title: "Home game, vs. Central", place: "Stadium; north gate", details: "Wear blue.",
  startsOn: "2026-10-09", endsOn: "2026-10-09", allDay: false, startsAt: "19:00", endsAt: "21:30", cancelWords: "Rained out." };
const at = { timeZone: "America/Chicago", appUrl: "https://p.example", stamp: new Date("2026-10-01T12:00:00Z") };

describe("the calendar file of a club event's email", () => {
  it("changes the copy a calendar holds: the feed's UID, the revision as SEQUENCE, the club's wall clock as UTC, text escaped", () => {
    const f = clubEventMailFile([E], { ...at, cancelled: false });
    expect(f).toContain("METHOD:PUBLISH");
    expect(f).toContain(`UID:club-event-${E.id}@booster-rocket`);
    expect(f).toContain("SEQUENCE:2");
    expect(f).toContain("DTSTART:20261010T000000Z");
    expect(f).toContain("DTEND:20261010T023000Z");
    expect(f).toContain("SUMMARY:Home game\\, vs. Central");
    expect(f).toContain("LOCATION:Stadium\\; north gate");
    expect(f).toContain("DESCRIPTION:Wear blue.");
    expect(f).toContain("STATUS:CONFIRMED");
    expect(f.endsWith("END:VCALENDAR\r\n")).toBe(true);
  });

  it("cancels with one more SEQUENCE, the club's words, and an all-day event by its days", () => {
    const f = clubEventMailFile([E, { ...E, id: "22222222-2222-4222-8222-222222222222", allDay: true, startsAt: null, endsAt: null, startsOn: "2026-10-16", endsOn: "2026-10-17", place: "" }], { ...at, cancelled: true });
    expect(f).toContain("METHOD:CANCEL");
    expect(f.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(f).toContain("SEQUENCE:3");
    expect(f).toContain("SUMMARY:Cancelled: Home game\\, vs. Central");
    expect(f).toContain("DESCRIPTION:Cancelled. Rained out.");
    expect(f).toContain("DTSTART;VALUE=DATE:20261016");
    expect(f).toContain("DTEND;VALUE=DATE:20261018");
    expect(f.match(/STATUS:CANCELLED/g)).toHaveLength(2);
  });
});

describe("staff text in the calendar file", () => {
  it("can never start a line of its own: line breaks are escaped, so no property can be added", () => {
    const f = clubEventMailFile([{ ...E, title: "Game\r\nATTENDEE:mailto:x@evil.example", place: "Gym\nX-INJECTED:1", details: "a\r\nb", cancelWords: "c\nEND:VEVENT" }], { ...at, cancelled: true });
    const lines = f.split("\r\n").map((l) => l.replace(/^ /, ""));
    expect(lines.some((l) => /^(ATTENDEE|X-INJECTED)/.test(l))).toBe(false);
    expect(lines.filter((l) => l === "END:VEVENT")).toHaveLength(1);
    expect(f).toContain("SUMMARY:Cancelled: Game\\nATTENDEE:mailto:x@evil.example");
  });
});

describe("the emails' default words", () => {
  it("Event cancelled: one event, with the club's words, the link, the file and the contact", () => {
    const m = clubEventCancelledMail({ ...B, contact: "t@x.org" }, "a@x.org", { event: "Home game", events: [{ when: "Friday, October 9, 7:00 pm to 9:30 pm", place: "Stadium" }],
      words: "Rained <out>.", link: "https://p/calendar/1", calendar: "ICS" });
    expect(m.subject).toBe("Cancelled: Home game");
    expect(m.text).toContain("The club has cancelled Home game.\n\nWhen: Friday, October 9, 7:00 pm to 9:30 pm\n\nWhere: Stadium");
    expect(m.text).toContain("The club says: “Rained <out>.”");
    expect(m.html).toContain("Rained &lt;out&gt;.");
    expect(m.text).toContain("See it on your family's calendar: https://p/calendar/1");
    expect(m.text).toContain("Questions? Write to t@x.org.");
    expect(m.attachments).toEqual([{ filename: "club-event.ics", contentType: "text/calendar; charset=utf-8; method=CANCEL", content: "ICS" }]);
  });

  it("Event cancelled: several days listed, no words and no contact left out", () => {
    const m = clubEventCancelledMail(B, "a@x.org", { event: "Practice", events: [{ when: "Mon", place: "" }, { when: "Mon 2", place: "" }], words: null, link: "https://p/c", calendar: "ICS" });
    expect(m.text).toContain("These 2 days are cancelled:\n\nMon\n\nMon 2");
    expect(m.text).not.toContain("The club says");
    expect(m.text).not.toContain("Questions?");
  });

  it("Event changed: what it is now and what it was, only where it differs", () => {
    const m = clubEventChangedMail(B, "a@x.org", { event: "Home game", now: { when: "Fri 6 pm", place: "Gym" }, was: { when: "Fri 7 pm", place: "Gym" }, link: "https://p/c", calendar: "ICS" });
    expect(m.subject).toBe("Changed: Home game");
    expect(m.text).toContain("When: Fri 6 pm (it was Fri 7 pm)\n\nWhere: Gym\n");
    expect(m.attachments![0]!.contentType).toBe("text/calendar; charset=utf-8; method=PUBLISH");
    const placeGone = clubEventChangedMail(B, "a@x.org", { event: "X", now: { when: "Fri", place: "" }, was: { when: "Fri", place: "Gym" }, link: "https://p/c", calendar: "ICS" });
    expect(placeGone.text).toContain("Where: no place now (it was Gym)");
    const placeNew = clubEventChangedMail(B, "a@x.org", { event: "X", now: { when: "Fri", place: "Gym" }, was: { when: "Fri", place: "" }, link: "https://p/c", calendar: "ICS" });
    expect(placeNew.text).toContain("Where: Gym (no place was given before)");
  });
});
