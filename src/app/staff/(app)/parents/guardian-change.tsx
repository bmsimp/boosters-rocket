import { RowMenu } from "@/app/components/row-menu";
import { reinstateGuardianAction, removeGuardianAction } from "./actions";

/**
 * One guardian row's menu, for staff with `Roster.Family.ReadWrite` (src/lib/parents/guardians.ts): reinstate a closed
 * row, or remove an open one, with a note only staff see. A row a change of company closed is offered nothing. Used on
 * a family's roster page and a person's page, whose rows are guardians or families: `label` is the button's words and
 * `name` the row's, and `removeLabel` says whom Remove takes out of which family. The answer stays under the button,
 * whatever the row's state is by then.
 */
export function GuardianChange({ label, name, removeLabel, guardianId, open, reinstatable }: { label: string; name: string; removeLabel: string; guardianId: string; open: boolean; reinstatable: boolean }) {
  if (!open && !reinstatable) return null;
  return (
    <RowMenu label={label} context={name} entries={[
      { key: "reinstate", label: "Reinstate", off: open, busy: "Reinstating…", act: reinstateGuardianAction.bind(null, guardianId) },
      { key: "remove", label: "Remove from this family", danger: true, off: !open, act: removeGuardianAction.bind(null, guardianId), ask: {
        title: `${removeLabel}?`, confirmLabel: "Remove", busyLabel: "Removing…",
        consequence: "They can't sign in to this family any more and are signed out of it at once, and forms waiting for their signature start again.",
        reason: { label: "Why? (staff only)", maxLength: 500 } } },
    ]} />
  );
}
