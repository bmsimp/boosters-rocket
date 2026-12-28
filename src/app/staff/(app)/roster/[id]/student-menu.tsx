import type { ReactNode } from "react";
import { RowMenu } from "@/app/components/row-menu";
import type { WriteResult } from "../write-forms";
import type { StudentGroups } from "./student-groups";

/**
 * A student's one button on their family's page, with a menu (docs/agents/ui.md, "A row's actions"): Choose groups while
 * they are active, their other changes (a Drawer the page draws, on the page with no books) and, for an inactive one,
 * Make active again, which asks first when it would let the family's guardians sign in again (`opens` says whom). An
 * entry the page offers on none of its rows is left out; one that isn't for this row is gray.
 */
export function StudentMenu({ student: s, groups, choosing, change, back, activate }: {
  student: { id: string; name: string; active: boolean }; groups: StudentGroups;
  /** Whether any row of the page has Choose groups. */
  choosing: boolean;
  /** Their changes' Drawer, handed the menu's id; left out where the page offers none. */
  change?: (menuId: string) => ReactNode;
  /** Whether any row of the page is offered Make active again, and what it does for this one. */
  back: boolean; activate: { opens: string | null; act: () => Promise<WriteResult> } | null;
}) {
  const id = `student-menu-${s.id}`, choose = groups.choose(s, id);
  const again = { key: "activate", label: "Make active again" };
  return (
    <RowMenu id={id} label="Change this student" context={s.name} entries={[
      ...(choosing ? [{ key: "groups", label: "Choose groups", off: choose === null, drawer: { param: "groups", value: s.id } }] : []),
      ...(change ? [{ key: "change", label: "Rename, move or make inactive", off: !s.active, drawer: { param: "change-student-here", value: s.id } }] : []),
      ...(back ? [activate ? { ...again, busy: "Making them active…", onPage: true, act: activate.act, ask: activate.opens === null ? undefined
        : { title: `Make ${s.name} active again?`, consequence: activate.opens, busyLabel: "Making them active…" } } : { ...again, off: true as const }] : []),
    ]}>
      {choose}
      {s.active && change?.(id)}
    </RowMenu>
  );
}
