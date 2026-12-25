import type postgres from "postgres";

/**
 * The club calendar scripts/seed-e2e.ts seeds (the calendar spec, slice C1), with fixed ids so the specs can open each
 * event's page: an Everyone game, a weekly practice for a group the Quetzalcoatl family's Xochitl is in (two events in
 * one series), a cancelled meeting with the club's words, and a group event for the second family's Wolfgang alone,
 * which no list shows while Zelda's Quetzalcoatl family is showing, though its page opens for her, a guardian of both
 * (issue #471); and one for a group only Leo Rivera is in, whom she doesn't guard. Both events' titles and groups are in
 * OTHER_FAMILIES (tests/e2e/parent-session.spec.ts). Those are days from the seed's date, so the Agenda always shows them. The practice asks
 * families who can't make it (issue #344), and a rehearsal two days ago has who came marked: Xochitl wasn't there.
 */
export const E2E_CALENDAR = {
  game: "ca1e0000-0000-4000-8000-0000000000a1",
  practice: "ca1e0000-0000-4000-8000-0000000000a2",
  practiceNext: "ca1e0000-0000-4000-8000-0000000000a3",
  meeting: "ca1e0000-0000-4000-8000-0000000000a4",
  other: "ca1e0000-0000-4000-8000-0000000000a5",
  rehearsal: "ca1e0000-0000-4000-8000-0000000000a6",
  neighbor: "ca1e0000-0000-4000-8000-0000000000a7",
  ownGroup: "ca1e0000-0000-4000-8000-0000000000b1",
  otherGroup: "ca1e0000-0000-4000-8000-0000000000b2",
  neighborGroup: "ca1e0000-0000-4000-8000-0000000000b4",
  /** A group made inactive three weeks ago, with no students: offered for no event, listed under Inactive groups. */
  oldGroup: "ca1e0000-0000-4000-8000-0000000000b3",
  gameTitle: "Home game vs. Central",
  practiceTitle: "Drumline practice",
  meetingTitle: "Booster meeting",
  rehearsalTitle: "Full band rehearsal",
  otherTitle: "Tuba sectional for the Zephyr group",
  otherGroupName: "Zephyr tubas",
  neighborTitle: "Bassoon reed workshop",
  neighborGroupName: "Bassoons",
  /** A requirement asked of Drumline and one asked of the second family's group alone (requirements for groups, issue #309). */
  ownRequirement: "ca1e0000-0000-4000-8000-0000000000c1",
  otherRequirement: "ca1e0000-0000-4000-8000-0000000000c2",
  ownRequirementTitle: "Drum key bought",
  otherRequirementTitle: "Zephyr mouthpiece returned",
  staffNote: "Bus 14 is confirmed for the away trip",
} as const;

/** Stores the events, the groups and the requirements asked of them (optional, in the step given), the students by their app records (`studentOf`, by customer id). */
export async function storeCalendar(tx: postgres.TransactionSql, staffId: string, stepId: string, studentOf: (customer: string) => Promise<string>): Promise<void> {
  const c = E2E_CALENDAR;
  await tx`INSERT INTO club_group (id, name) VALUES (${c.ownGroup}, 'Drumline'), (${c.otherGroup}, ${c.otherGroupName}), (${c.neighborGroup}, ${c.neighborGroupName})`;
  await tx`INSERT INTO club_group (id, name, active, inactive_since) VALUES (${c.oldGroup}, 'Jazz band', false, current_date - 21)`;
  await tx`INSERT INTO club_group_member (group_id, student_id) VALUES (${c.ownGroup}, ${await studentOf("E2E-S1")}), (${c.otherGroup}, ${await studentOf("E2E-S3")}), (${c.neighborGroup}, ${await studentOf("E2E-12")})`;
  // Everyone joined before the past events here: who came starts a student who joined after an event as not marked (issue #479).
  await tx`UPDATE student SET created_at = now() - interval '60 days'`;
  await tx`UPDATE club_group_member SET created_at = now() - interval '60 days'`;
  await tx`INSERT INTO club_event (id, series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, details, audience, staff_note, created_by) VALUES
    (${c.game}, ${c.game}, ${c.gameTitle}, 'game', current_date + 2, current_date + 2, false, '19:00', '21:30', 'Panther Stadium',
      'Band call is 6:15 pm at the band room, in full uniform. The stands open at 6:30.', 'everyone', ${c.staffNote}, ${staffId}),
    (${c.practice}, ${c.practice}, ${c.practiceTitle}, 'practice', current_date + 4, current_date + 4, false, '18:00', '20:00', 'Band room',
      'Bring sticks and a water bottle.', 'groups', '', ${staffId}),
    (${c.practiceNext}, ${c.practice}, ${c.practiceTitle}, 'practice', current_date + 11, current_date + 11, false, '18:00', '20:00', 'Band room',
      'Bring sticks and a water bottle.', 'groups', '', ${staffId}),
    (${c.other}, ${c.other}, ${c.otherTitle}, 'practice', current_date + 5, current_date + 5, false, '16:00', '17:00', 'Room 12', '', 'groups', '', ${staffId}),
    (${c.neighbor}, ${c.neighbor}, ${c.neighborTitle}, 'practice', current_date + 6, current_date + 6, false, '16:00', '17:00', 'Room 14', '', 'groups', '', ${staffId})`;
  await tx`INSERT INTO club_event (id, series_id, title, kind, starts_on, ends_on, all_day, place, audience, created_by, cancelled_at, cancelled_by, cancel_words) VALUES
    (${c.meeting}, ${c.meeting}, ${c.meetingTitle}, 'meeting', current_date + 9, current_date + 9, true, 'School library', 'everyone', ${staffId},
      now(), ${staffId}, 'We''ll meet in January instead.')`;
  await tx`INSERT INTO club_event (id, series_id, title, kind, starts_on, ends_on, all_day, starts_at, ends_at, place, audience, asks_absence, created_by) VALUES
    (${c.rehearsal}, ${c.rehearsal}, ${c.rehearsalTitle}, 'practice', current_date - 2, current_date - 2, false, '18:00', '20:00', 'Band room', 'everyone', true, ${staffId})`;
  await tx`UPDATE club_event SET asks_absence = true, absence_told_to = ${staffId} WHERE id = ${c.practice}`;
  await tx`INSERT INTO event_attendance (event_id, student_id, came, marked_by) VALUES (${c.rehearsal}, ${await studentOf("E2E-S1")}, false, ${staffId}), (${c.rehearsal}, ${await studentOf("E2E-S2")}, true, ${staffId})`;
  await tx`INSERT INTO club_event_group (event_id, group_id) VALUES (${c.practice}, ${c.ownGroup}), (${c.practiceNext}, ${c.ownGroup}), (${c.other}, ${c.otherGroup}), (${c.neighbor}, ${c.neighborGroup})`;
  await tx`INSERT INTO requirement (id, step_id, kind, title, required, applies_to, covers, position) VALUES
    (${c.ownRequirement}, ${stepId}, 'checklist', ${c.ownRequirementTitle}, false, 'student', 'groups', 200),
    (${c.otherRequirement}, ${stepId}, 'checklist', ${c.otherRequirementTitle}, false, 'student', 'groups', 201)`;
  await tx`INSERT INTO requirement_cover_group (requirement_id, group_id) VALUES (${c.ownRequirement}, ${c.ownGroup}), (${c.otherRequirement}, ${c.otherGroup})`;
}
