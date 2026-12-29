// A student's groups on their family's page (docs/superpowers/specs/2026-12-21-groups-everywhere-design.md, section 6, slice
// G3): the one core component both pages draw, with QuickBooks (src/plugins/quickbooks/families/family-page.tsx) and with
// no books (../by-hand.tsx), as a cell of the student's row and the button beside it.
import type { ReactNode } from "react";
import type { StaffCtx } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import type { AppFamilyId } from "@/lib/families/ids";
import { listGroups } from "@/lib/groups/groups";
import { asksToLose, familyGroups } from "@/lib/groups/student-groups";
import { chooseGroupsAction } from "../../groups/actions";
import { ChooseGroups } from "./choose-groups";

type Row = { id: string; name: string; active: boolean };
export type StudentGroups = {
  /** The student's groups by name, or "None"; an inactive student's aren't shown, and the cell says so. */
  names: (s: Row) => ReactNode;
  /** Choose groups: for an active student, to staff who may keep groups, while the club has an active group. `menuId`: its Drawer alone, opened from the row's menu with this id. */
  choose: (s: Row, menuId?: string) => ReactNode;
};

/** Reads one family's groups for its page, which has checked Roster.Read and audited the read already. */
export async function studentGroups({ ctx, familyId }: { ctx: StaffCtx; familyId: AppFamilyId }): Promise<StudentGroups> {
  const groups = await familyGroups(familyId);
  const [offered, lose] = can(ctx.effective, "Calendar.Groups.ReadWrite") ? await Promise.all([listGroups(), asksToLose(familyId, groups)]) : [[], new Map<string, never>()];
  return {
    names: (s) => (s.active ? (groups.get(s.id) ?? []).map((g) => (g.active ? g.name : `${g.name} (inactive)`)).join(", ") || "None" : "Not shown while inactive"),
    choose: (s, menuId) => {
      if (!s.active || offered.length === 0) return null;
      const mine = groups.get(s.id) ?? [];
      return <ChooseGroups menuId={menuId} id={s.id} name={s.name} groups={offered} on={mine.filter((g) => g.active).map((g) => g.id)} inactive={mine.filter((g) => !g.active).map((g) => g.name)}
        asks={lose.get(s.id) ?? []} save={chooseGroupsAction.bind(null, s.id)} />;
    },
  };
}
