/**
 * The reminders before a required payment's, checklist item's or question's due date (v1 spec §10.1.9), and before a lent
 * piece goes back (the lent items spec, section 4), as pure functions: which days to look for, which requirements and
 * pieces, which families, and what each email says of each. The sweep that reads the database and sends them is
 * ./due-reminders.ts. Nothing here reads the database or the clock: callers pass the club's
 * zone and the time it is.
 */
import { daysAfter, reminderDay } from "@/lib/volunteer/clock";
import type { AppFamilyId, AppStudentId } from "@/lib/families/ids";
import { piecesOf } from "@/lib/lent/family-words";
import { ownLines, type ReturnAsked, type SortLent } from "@/lib/lent/return-rules";
import { isCovered, NO_INVOICE_YET, type Requirement, type Standing, type SubjectId } from "./progress";

export type DueKind = "due_14" | "due_3";
/** How many days before a due date each reminder goes, and what each is called. */
export const DUE_REMINDERS: readonly { kind: DueKind; days: number }[] = [{ kind: "due_14", days: 14 }, { kind: "due_3", days: 3 }];

/**
 * Figures QuickBooks gave longer ago than this can't tell whether a family has paid since: the worker reads every
 * family once a day, so two days without a read is a read that failed. A payment whose figures are older sends nothing,
 * rather than ask a family that may have paid.
 */
export const FIGURES_TELL_MS = 48 * 3_600_000;

/**
 * What the club's date is and which due dates today's reminders are for, from 9:00 on the club's clock (the same hour
 * as the other scheduled mail); null before that. `zone` is the club's time zone, `now` the time it is.
 */
export function dueToday(zone: string, now: Date): { today: string; due: { kind: DueKind; days: number; dueOn: string }[] } | null {
  const day = reminderDay(zone, now);
  if (!day) return null;
  return { today: day.today, due: DUE_REMINDERS.map((d) => ({ ...d, dueOn: daysAfter(day.today, d.days) })) };
}

/** The kinds these reminders are about: volunteering and forms have reminders of their own. */
export const REMINDED_KINDS = ["payment", "checklist", "question", "return"] as const;
type RemindedKind = (typeof REMINDED_KINDS)[number];

/** Whether these reminders are about a requirement at all: a required payment, checklist item, question or return of lent items with a due date. */
export const isReminded = (r: Pick<Requirement, "kind" | "required" | "dueOn">): boolean => r.required && r.dueOn !== null && (REMINDED_KINDS as readonly string[]).includes(r.kind);

/** Whether one family or student is reminded of one requirement, and in what words. */
export type Verdict = { remind: false } | { remind: true; words: string };
const NO: Verdict = { remind: false };

/** A checklist item, a question or bringing back lent items: reminded while it isn't met and isn't waived, in its words on the parent's pages ("Not done yet", "Not answered yet", "2 uniform pieces to bring back"). */
export function checklistVerdict(standing: Standing, waived: boolean): Verdict {
  return waived || standing.met ? NO : { remind: true, words: standing.words };
}

/**
 * A payment: reminded only when the figures QuickBooks last gave the family may be shown and hold an invoice for it
 * still open. `standing` is paymentStanding()'s, worked out as a parent's page does (the amount only from figures
 * within freshSeconds), or undefined when no figures may be shown. Never when it is paid, whatever the figures' age;
 * never when there are no figures, or they are older than FIGURES_TELL_MS, since they can't tell whether it has been
 * paid since; and never when no invoice for it has been made yet, since there is nothing to pay. `readAt` is when the
 * figures were read, `nowMs` the time it is.
 */
export function paymentVerdict(o: { standing: Standing | undefined; readAt: Date | null; waived: boolean; nowMs: number }): Verdict {
  if (o.waived || !o.standing || o.standing.met || !o.readAt) return NO;
  if (o.nowMs - o.readAt.getTime() > FIGURES_TELL_MS) return NO;
  if (o.standing.words === NO_INVOICE_YET.words) return NO;
  return { remind: true, words: o.standing.words };
}

/** One requirement in a reminder, as the email says it: its title, who in the family it is for (null: the family), and how it stands. */
export type DueItem = { requirementId: string; kind: RemindedKind; title: string; forName: string | null; words: string };
/** One lent piece to bring back that day: "Marching jacket 114", and what the family calls the student who has it. */
export type DuePiece = { kind: "lent"; title: string; forName: string };
/** One family's reminder for one due date: every requirement of theirs due that day that they still have to do, then every piece still out that goes back that day. */
export type OwedReminder = { kind: DueKind; days: number; dueOn: string; familyId: AppFamilyId; items: (DueItem | DuePiece)[] };
/** A family as the reminders read it: the app's own records of the family and its active students. */
export type ReminderFamily = { id: AppFamilyId; students: readonly { id: AppStudentId; name: string }[] };

/**
 * Who is owed a reminder today: for each due date, each family with a requirement due that day that is asked of it (or
 * of one of its students) and that `verdict` says it still has to do. One reminder per family and due date, holding
 * all of them, in the order the requirements are given (the season's), then the pieces of its students in `lent` that go
 * back that day and no return requirement speaks for (ownLines(); `waived` says whether one is waived for a student). A
 * family with none is owed nothing. An optional return requirement is given too, since a waived one speaks for its pieces.
 */
export function owedReminders(o: { due: readonly { kind: DueKind; days: number; dueOn: string }[]; requirements: readonly Requirement[]; families: readonly ReminderFamily[];
  lent?: readonly { studentId: AppStudentId; sort: SortLent; item: string; number: string; dueOn: string }[];
  waived?: (r: Requirement, subject: SubjectId) => boolean;
  verdict: (r: Requirement, subject: SubjectId) => Verdict }): OwedReminder[] {
  const out: OwedReminder[] = [];
  for (const d of o.due) {
    const theirs = o.requirements.filter((r) => isReminded(r) && r.dueOn === d.dueOn);
    const back = (o.lent ?? []).filter((p) => p.dueOn === d.dueOn);
    if (theirs.length === 0 && back.length === 0) continue;
    const returns = o.requirements.filter((r) => r.kind === "return" && r.dueOn === d.dueOn);
    for (const f of o.families) {
      const items: OwedReminder["items"] = theirs.flatMap((r) => {
        const subjects: { id: SubjectId; name: string | null }[] = r.appliesTo === "family" ? [{ id: f.id, name: null }] : f.students.map((s) => ({ id: s.id, name: s.name }));
        return subjects.filter((s) => isCovered(r, s.id)).flatMap((s) => {
          const v = o.verdict(r, s.id);
          return v.remind ? [{ requirementId: r.id, kind: r.kind as RemindedKind, title: r.title, forName: s.name, words: v.words }] : [];
        });
      });
      const asked: ReturnAsked[] = f.students.flatMap((s) => returns.filter((r) => isCovered(r, s.id))
        .map((r) => ({ studentId: s.id, returnOf: r.returnOf!, dueOn: r.dueOn, required: r.required, waived: o.waived?.(r, s.id) ?? false })));
      items.push(...piecesOf(f.students, ownLines(back.map((p) => ({ ...p, backBy: p.dueOn })), asked, "email")).map((p) => ({ kind: "lent" as const, title: `${p.item} ${p.number}`, forName: p.call })));
      if (items.length > 0) out.push({ kind: d.kind, days: d.days, dueOn: d.dueOn, familyId: f.id, items });
    }
  }
  return out;
}
