import { describe, it, expect } from "vitest";
import type { CalendarItem, ClubItem, DueItem, SignupItem } from "@/lib/calendar/my-calendar";
import type { OutsideEvent } from "@/plugins/types";
import { agendaItem, comingUp, monthItem, monthStart, outsideAgendaItem, outsideMonthItem } from "@/app/(parent)/calendar/items";
import { dayWords, whenOnHome } from "@/app/(parent)/calendar/coming-up";

/** The calendar's slice C2: how the family's items are drawn in the Month and on Home's Coming up. */
const club = (o: Partial<ClubItem> = {}): ClubItem => ({
  type: "club", id: "e1", title: "Drumline practice", kind: "practice", kindWords: "Practice", place: "Band room", details: "", forWords: "Everyone",
  cancelled: false, cancelWords: null, revision: 0, startsOn: "2026-12-01", endsOn: "2026-12-01", allDay: false, startsAt: "18:00", endsAt: "20:00", ...o,
});
const signup = (): SignupItem => ({
  type: "signup", key: "signup-1", title: "You're signed up: Setup", eventName: "Winter concert", place: "Fine Arts Center", who: "You",
  startsOn: "2026-12-12", endsOn: "2026-12-12", allDay: false, startsAt: "11:00", endsAt: "13:00",
});
const due = (state: DueItem["state"], o: Partial<DueItem> = {}): DueItem => ({
  type: "due", key: `due-${state}`, title: "Band camp permission form due for Maya", requirementKind: "form", state,
  stateWords: { done: "Done", waived: "Waived", todo: "To do" }[state], href: "/forms", startsOn: "2026-12-04", endsOn: "2026-12-04", allDay: true, startsAt: null, endsAt: null, ...o,
});

describe("the Month's items", () => {
  it("leads each with words first: its time, Cancelled, All day, or where a due date stands", () => {
    expect(monthItem(club())).toMatchObject({ lead: "6:00 pm", leadIsTime: true, title: "Drumline practice", look: "club", href: "/calendar/e1", start: "2026-12-01T18:00:00", allDay: false });
    expect(monthItem(club({ cancelled: true }))).toMatchObject({ lead: "Cancelled:", leadIsTime: false, look: "settled", cancelled: true });
    expect(monthItem(club({ allDay: true, startsAt: null, endsAt: null, endsOn: "2026-12-02" }))).toMatchObject({ lead: "All day:", leadIsTime: true, start: "2026-12-01", end: "2026-12-03" });
    expect(monthItem(signup())).toMatchObject({ lead: "11:00 am", look: "own", href: "/volunteer" });
    expect(monthItem(due("todo"))).toMatchObject({ lead: "To do:", leadIsTime: false, look: "due", href: "/forms", cancelled: false });
    expect(monthItem(due("done"))).toMatchObject({ lead: "Done:", look: "settled", cancelled: false });
    expect(monthItem(due("todo", { requirementKind: "lent", title: "Maya: 3 things to bring back", href: "/family" }))).toMatchObject({ lead: "To do:", title: "Maya: 3 things to bring back", look: "due", href: "/family" });
    expect(agendaItem(due("todo", { requirementKind: "lent", href: "/family" })).meta).toContain("Lent items");
    expect(monthItem(due("waived"))).toMatchObject({ lead: "Waived:", look: "settled" });
  });

  it("carries words and addresses only, never an event's details or the club's cancel words", () => {
    const drawn = monthItem(club({ details: "Bring sticks", cancelled: true, cancelWords: "Rained out" }));
    expect(Object.keys(drawn).sort()).toEqual(["allDay", "cancelled", "end", "href", "key", "lead", "leadIsTime", "look", "start", "title"]);
    expect(JSON.stringify(drawn)).not.toMatch(/Bring sticks|Rained out/);
    expect(JSON.stringify(agendaItem(club({ details: "Bring sticks" })))).not.toContain("Bring sticks");
  });

  it("moves between last month and the eleven after this one", () => {
    expect(monthStart("2026-11-28")).toBe("2026-11-01");
    expect(monthStart("2026-11-28", -1)).toBe("2026-10-01");
    expect(monthStart("2026-11-28", 12)).toBe("2027-11-01");
    expect(monthStart("2026-01-31", -1)).toBe("2025-12-01");
  });
});

describe("an outside calendar's event", () => {
  const outside = (o: Partial<OutsideEvent> = {}): OutsideEvent => ({ key: "ab12", calendar: "Lakeside High School", title: "Fall play", place: "Auditorium", details: "Doors at 6:30",
    startsOn: "2026-12-04", endsOn: "2026-12-04", allDay: false, startsAt: "19:00", endsAt: "21:00", cancelled: false, readAt: new Date("2026-12-01T12:00:00Z"), ...o });

  it("says whose calendar it is from: first on the Agenda's second line, last in the Month", () => {
    expect(outsideAgendaItem(outside())).toEqual({ key: "outside-ab12", title: "Fall play", meta: "From Lakeside High School · Auditorium", timeWords: "7:00 pm to 9:00 pm",
      start: "2026-12-04T19:00:00", end: "2026-12-04T21:00:00", allDay: false, href: "/calendar/outside/ab12", cancelled: false, badge: null });
    expect(outsideAgendaItem(outside({ place: "" })).meta).toBe("From Lakeside High School");
    expect(outsideMonthItem(outside())).toEqual({ key: "outside-ab12", lead: "7:00 pm", leadIsTime: true, title: "Fall play · Lakeside High School", start: "2026-12-04T19:00:00",
      end: "2026-12-04T21:00:00", allDay: false, href: "/calendar/outside/ab12", look: "outside", cancelled: false, outside: true });
  });

  it("is given no end when its calendar gives none, and says its start alone, noon and midnight included", () => {
    expect(outsideAgendaItem(outside({ endsAt: null }))).toMatchObject({ timeWords: "7:00 pm", start: "2026-12-04T19:00:00", end: null });
    expect(outsideMonthItem(outside({ endsAt: null }))).toMatchObject({ lead: "7:00 pm", end: null });
    expect(outsideMonthItem(outside({ startsAt: "12:00", endsAt: null })).lead).toBe("noon");
    expect(outsideAgendaItem(outside({ startsAt: "00:00", endsAt: null }))).toMatchObject({ timeWords: "midnight", start: "2026-12-04T00:00:00" });
  });

  it("runs over several days, and reads as cancelled as a club event does", () => {
    expect(outsideMonthItem(outside({ endsOn: "2026-12-06", allDay: true, startsAt: null, endsAt: null }))).toMatchObject({ lead: "All day:", start: "2026-12-04", end: "2026-12-07" });
    expect(outsideAgendaItem(outside({ cancelled: true }))).toMatchObject({ cancelled: true, badge: { tone: "neutral", words: "Cancelled" } });
    expect(outsideMonthItem(outside({ cancelled: true }))).toMatchObject({ lead: "Cancelled:", leadIsTime: false, look: "settled", outside: true });
  });

  it("sends the browser neither its details nor when it was read, and an address that can't leave its page's path", () => {
    for (const drawn of [outsideAgendaItem(outside({ key: "../x?y" })), outsideMonthItem(outside({ key: "../x?y" }))]) {
      expect(JSON.stringify(drawn)).not.toMatch(/Doors|2026-12-01|readAt/);
      expect(drawn.href).toBe("/calendar/outside/..%2Fx%3Fy");
    }
  });
});

describe("Home's Coming up", () => {
  it("is the next three items, leaving out a due date already done or waived, and keeping a cancelled event", () => {
    const items: CalendarItem[] = [due("done"), club({ cancelled: true }), due("waived"), signup(), due("todo"), club({ id: "e2" })];
    expect(comingUp(items, "2026-11-28", "09:00").map((i) => (i.type === "club" ? `club ${i.cancelled ? "cancelled" : i.id}` : i.key))).toEqual(["club cancelled", "signup-1", "due-todo"]);
    expect(comingUp([], "2026-11-28", "09:00")).toEqual([]);
  });

  it("leaves out what ended earlier today, keeping what is still on and what runs into tomorrow", () => {
    const today = "2026-12-01";
    const morning = club({ id: "m", startsAt: "08:00", endsAt: "10:00" }), evening = club({ id: "e" }), overnight = club({ id: "n", startsAt: "22:00", endsAt: "02:00", endsOn: "2026-12-02" });
    expect(comingUp([morning, evening, overnight], today, "10:00").map((i) => (i as ClubItem).id)).toEqual(["e", "n"]);
    expect(comingUp([morning, evening, overnight], today, "09:59").map((i) => (i as ClubItem).id)).toEqual(["m", "e", "n"]);
    expect(comingUp([club({ allDay: true, startsAt: null, endsAt: null })], today, "23:59")).toHaveLength(1);
  });

  it("says when, or until when for something under way since an earlier day", () => {
    expect(whenOnHome(club(), "2026-12-01")).toBe("Today, 6:00 pm to 8:00 pm");
    expect(whenOnHome(club({ allDay: true, startsAt: null, endsAt: null }), "2026-11-28")).toBe("Tuesday, December 1, all day");
    expect(whenOnHome(club({ startsOn: "2026-11-30", startsAt: "18:00", endsAt: "21:00" }), "2026-12-01")).toBe("Under way, until today at 9:00 pm");
    expect(whenOnHome(club({ startsOn: "2026-11-30", endsOn: "2026-12-02", allDay: true, startsAt: null, endsAt: null }), "2026-12-01")).toBe("Under way, until tomorrow");
  });

  it("says Today and Tomorrow, else the day in words", () => {
    expect(dayWords("2026-11-28", "2026-11-28")).toBe("Today");
    expect(dayWords("2026-11-29", "2026-11-28")).toBe("Tomorrow");
    expect(dayWords("2026-12-01", "2026-11-28")).toBe("Tuesday, December 1");
  });
});
