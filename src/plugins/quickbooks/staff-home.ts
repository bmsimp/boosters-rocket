// What QuickBooks adds to the staff home (the `staff.homeLines` slot, stage 5's slice P3): the changes on their way to
// QuickBooks in the Today box, for staff who may read the roster, and "QuickBooks needs attention" for Admins. Counts
// and fixed sentences only, from staff-only reads; the core draws them (src/app/staff/(app)/page.tsx, today.tsx).
import { can, type Effective } from "@/lib/permissions/effective";
import { queueCounts } from "@/plugins/quickbooks/writes/queue";
import type { HomeLine, HomeWarning } from "@/plugins/types";
import { quickbooksProblems } from "./health";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const RECONCILIATION = { href: "/staff/reconciliation", link: "Open Reconciliation" };

/** The Today box's lines for the changes on their way to QuickBooks, for someone who may read the roster: none otherwise. */
export async function quickbooksToday(e: Effective): Promise<HomeLine[]> {
  if (!can(e, "Roster.Read")) return [];
  const queue = await queueCounts();
  const lines: HomeLine[] = [];
  if (queue.stuck > 0) lines.push({ key: "stuck", words: count(queue.stuck, "change stuck on its way to QuickBooks", "changes stuck on their way to QuickBooks"),
    detail: "It won't be tried again by itself. Try again, or give it up and make the change in QuickBooks.", ...RECONCILIATION, late: true });
  // A change saved in the portal first that didn't go through (stage 3's slice 9e): kept, never tried again by itself.
  if (queue.refused > 0) lines.push({ key: "refused", words: count(queue.refused, "change kept in the portal that QuickBooks didn't take", "changes kept in the portal that QuickBooks didn't take"),
    detail: "Send the portal's value again, or give it up.", ...RECONCILIATION });
  if (queue.waiting > 0) lines.push({ key: "waiting", words: count(queue.waiting, "change waiting to reach QuickBooks", "changes waiting to reach QuickBooks"),
    detail: "The worker tries again by itself, at longer and longer gaps.", ...RECONCILIATION });
  return lines;
}

/** "QuickBooks needs attention" (spec §5 The staff warning), for someone who may change QuickBooks' settings, while it does. */
export async function quickbooksWarnings(e: Effective): Promise<HomeWarning[]> {
  if (!can(e, "Settings.QuickBooks.ReadWrite")) return [];
  const problems = await quickbooksProblems();
  if (!problems.length) return [];
  return [{ key: "qbo", title: "QuickBooks needs attention", problems: problems.map((p) => ({ key: p.kind, text: p.text, fix: p.fix ?? null })),
    fix: { href: "/staff/settings/quickbooks", label: "Open QuickBooks settings" } }];
}
