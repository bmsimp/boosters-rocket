import { requireStaffPage } from "@/lib/guards";
import { listRoles } from "@/lib/staff/roles";
import { checklistView } from "@/lib/permissions/checklist";
import { ADMIN_ONLY, type Permission } from "@/lib/permissions/registry";
import { PERMISSION_AREAS, PERMISSION_WORDS, readTwinOf } from "@/lib/permissions/words";
import { permissionsLeftOut } from "./left-out";
import { DeleteRole, RoleForm } from "./role-form";

import { SettingsHeader } from "../back-to-settings";

export const metadata = { title: "Roles" };

const people = (n: number) => (n === 0 ? "Nobody holds this role yet." : `${n} ${n === 1 ? "person holds" : "people hold"} this role.`);

export default async function RolesPage() {
  const ctx = await requireStaffPage("Admin.Roles.ReadWrite");
  const roles = await listRoles();
  // A plugin's own permissions are left out while it is off, and lending's while lending is; a role keeps any it holds (./actions.ts).
  const hidden = await permissionsLeftOut();
  const shown = (p: Permission) => !hidden.has(p);
  const areas = PERMISSION_AREAS.map((a) => ({ area: a.area, permissions: a.permissions.filter(shown) })).filter((a) => a.permissions.length > 0);
  const view = (r: (typeof roles)[number]) => {
    const v = checklistView({ include: r.include, exclude: r.exclude });
    // What a kept permission brings stays ticked and can't be unticked here: a save would bring it back.
    const keptBrings = [...new Set(v.granted.filter((p) => hidden.has(p)).map(readTwinOf).filter((t): t is Permission => t !== null && shown(t)))];
    return { ...v, granted: v.granted.filter(shown), keptBrings };
  };
  return (
    <main className="wrap single roles-page">
      <SettingsHeader effective={ctx.effective} title="Roles" lede="A role is a set of things staff may do. Tick what each role lets its people do, then save. A person can hold more than one role, and gets everything their roles give." />
      <section className="box roles-admin-only" aria-labelledby="admin-only-h"><h2 id="admin-only-h">What only an Admin can do</h2>
        <p>No other role can be given these. The audit log is one, as its rows hold staff notes about parents.</p>
        <ul>{ADMIN_ONLY.filter(shown).map((p) => <li key={p}>{PERMISSION_WORDS[p]}</li>)}</ul>
      </section>
      {roles.map((r) => (
        <section className="box" key={r.id} aria-labelledby={`role-${r.id}`}>
          <h2 id={`role-${r.id}`}>{r.name}</h2>
          <p>{people(r.members)}</p>
          {r.builtin ? <p>Holds every permission, the Admin-only ones too. It can&apos;t be changed or deleted.</p> : (
            <>
              <RoleForm areas={areas} role={{ id: r.id, name: r.name, members: r.members, ...view(r) }} />
              <DeleteRole role={{ id: r.id, name: r.name, members: r.members }} />
            </>
          )}
        </section>
      ))}
      <section className="box" aria-labelledby="new-role"><h2 id="new-role">New role</h2><RoleForm areas={areas} /></section>
    </main>
  );
}
