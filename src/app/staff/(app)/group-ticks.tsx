"use client";
import { Checkbox } from "@/app/components/ui";

/** A group a form offers: its name, its count of active students, and whom it reaches, as numbers that stand for nothing outside the page. */
export type GroupOffer = { id: string; name: string; students: number; reaches: number[]; active: boolean };

/** How many the groups ticked reach between them, each counted once. */
export const reachOf = (groups: readonly GroupOffer[], ticked: readonly string[]): number =>
  new Set(groups.filter((g) => ticked.includes(g.id)).flatMap((g) => g.reaches)).size;

/** The groups to tick, each with how many students are in it: an event's form, a requirement's, a message's, a club file's and a student's. */
export function GroupTicks({ id, groups, ticked, onChange }: { id: string; groups: readonly Omit<GroupOffer, "reaches">[]; ticked: readonly string[]; onChange: (ticked: string[]) => void }) {
  return (
    <fieldset className="checks">
      <legend>Groups</legend>
      {groups.map((g) => (
        <Checkbox key={g.id} id={`${id}-group-${g.id}`} label={`${g.name} (${g.students} ${g.students === 1 ? "student" : "students"}${g.active ? "" : ", inactive"})`}
          checked={ticked.includes(g.id)} onChange={(e) => onChange(e.target.checked ? [...ticked, g.id] : ticked.filter((t) => t !== g.id))} />
      ))}
    </fieldset>
  );
}
