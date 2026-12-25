import { describe, expect, it } from "vitest";
import { cleanReason, dayWords, endsAtInstant, hasEnded, listOpen, mayMark, maySay, monthDayWords, outWords, standingWords, startWords, startingMark, startsAtInstant, type AbsenceWhen } from "@/lib/calendar/absence-rules";

/** When a family may say it and staff may mark (docs/superpowers/specs/2026-12-22-cant-make-it-design.md), by the club's clock in Chicago (UTC-6 in January). */
const ZONE = "America/Chicago";
const at = (iso: string) => new Date(iso);
const evening: AbsenceWhen = { startsOn: "2027-01-12", endsOn: "2027-01-12", allDay: false, startsAt: "18:00", endsAt: "20:00" };
const camp: AbsenceWhen = { startsOn: "2027-01-12", endsOn: "2027-01-14", allDay: true, startsAt: null, endsAt: null };

describe("when", () => {
  it("a timed event: said until it starts, marked from then, ended at its end", () => {
    expect(startsAtInstant(evening, ZONE)).toEqual(at("2027-01-13T00:00:00Z"));
    expect(endsAtInstant(evening, ZONE)).toEqual(at("2027-01-13T02:00:00Z"));
    for (const [now, say, mark, ended] of [["2027-01-12T23:59:59Z", true, false, false], ["2027-01-13T00:00:00Z", false, true, false], ["2027-01-13T02:00:00Z", false, true, true]] as const) {
      expect([maySay(evening, at(now), ZONE), mayMark(evening, at(now), ZONE), hasEnded(evening, at(now), ZONE)], now).toEqual([say, mark, ended]);
    }
  });

  it("an all-day event: said through its first day, marked from that day's start, ended after its last", () => {
    for (const [now, say, mark, ended] of [["2027-01-12T05:59:59Z", true, false, false], ["2027-01-12T06:00:00Z", true, true, false], ["2027-01-13T05:59:59Z", true, true, false],
      ["2027-01-13T06:00:00Z", false, true, false], ["2027-01-15T06:00:00Z", false, true, true]] as const) {
      expect([maySay(camp, at(now), ZONE), mayMark(camp, at(now), ZONE), hasEnded(camp, at(now), ZONE)], now).toEqual([say, mark, ended]);
    }
  });

  it("the list closes when the 14th day after the last one is over", () => {
    expect(listOpen(evening, at("2027-01-27T05:59:59Z"), ZONE)).toBe(true);
    expect(listOpen(evening, at("2027-01-27T06:00:00Z"), ZONE)).toBe(false);
    expect(mayMark(camp, at("2027-01-29T06:00:00Z"), ZONE)).toBe(false);
  });
});

it("a student starts as marked, else as the family has it, and not marked once anyone is or when they joined after the end", () => {
  const end = endsAtInstant(evening, ZONE), before = new Date(end.getTime() - 1);
  const start = (came: boolean | null, out: boolean, joinedAt: Date, anyMarked: boolean) => startingMark({ came, out, joinedAt }, anyMarked, end);
  expect([start(null, false, before, false), start(null, true, before, false)]).toEqual([true, false]);
  expect([start(null, false, before, true), start(null, true, before, true), start(null, false, end, false)]).toEqual([null, null, null]);
  expect([start(true, true, end, true), start(false, false, end, true)]).toEqual([true, false]);
});

it("the words", () => {
  expect(dayWords("2027-01-14")).toBe("Thursday, January 14");
  expect(monthDayWords("2027-01-12")).toBe("January 12");
  expect(startWords(evening)).toBe("Tuesday, January 12, 6:00 pm");
  expect(startWords(camp)).toBe("Tuesday, January 12");
  expect(outWords(2, 38)).toBe("2 of 38 can't make it.");
  expect(cleanReason("  Away \n this week ")).toBe("Away this week");
  expect(cleanReason(" \t ")).toBeNull();
});

it("says where a student stands: expected, out, or asked again after the day moved", () => {
  expect(standingWords("Maya", { out: false, dayMoved: false })).toBe("Expected");
  expect(standingWords("Maya", { out: true, dayMoved: false })).toBe("The club knows Maya can't make it.");
  expect(standingWords("Maya", { out: false, dayMoved: true })).toBe("Expected. The day changed. If Maya can't make the new one, please tell us again.");
});
