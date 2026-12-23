import { Card, Drawer } from "@/app/components/ui";
import { HealthNote } from "./health-note";
import { LentNote } from "./lent-note";
import { ActivateFamilyForm, DeactivateForm, NameForm } from "./write-forms";
import { activateFamilyAction, addStudentHereAction, deactivateHereAction, renameHereAction } from "./write-actions";

/** A student of the family's record with no link to a customer in QuickBooks, for the portal's own changes. */
export type HereStudent = { id: string; name: string };

/**
 * A family with no link, and students with none, changed in the portal only (stage 3's slice 9d; app-owned families
 * spec section 5: "A change to an unlinked family stays in the app"): nothing is sent to QuickBooks and there is no
 * balance to check. `unlinked`: the family itself has no link, so it is renamed, made inactive and given students here;
 * otherwise only `students` (active, with no link of their own) are. Offered only to staff who may change families,
 * for an active family whose own create isn't waiting on the queue; the actions check everything again. `byHand`: the
 * club keeps no books (stage 5's slice P2), so there is nothing to link and nothing is said about it: the family is
 * renamed, made inactive and given students here, and every active student changed.
 */
export function PortalChanges({ familyId, name, noun, unlinked, addStudents, students, rosterTag, byHand = false, addHere = false }: {
  familyId: string; name: string; noun: "family" | "member"; unlinked: boolean; addStudents: boolean; students: HereStudent[]; rosterTag: string; byHand?: boolean;
  /** The books keep no students (a shape with no student type): students are added here, to a linked family too, and never sent (slice P2). */
  addHere?: boolean;
}) {
  if (!unlinked && students.length === 0 && !addHere) return null;
  const only = byHand ? undefined : "Saved in the portal only.";
  const mainButton = byHand ? "filled" as const : "outlined" as const;
  return (
    <Card title={byHand ? "Change the family" : "Change in the portal"} titleId="portal-changes-h">
      {!byHand && <p>{unlinked ? `This ${noun} isn't linked to QuickBooks, so changes are saved here only.`
        : addHere ? "QuickBooks keeps no students for this club, so students are added and changed here only."
        : "These students aren't linked to QuickBooks, so changes to them are saved here only."}</p>}
      {unlinked && (
        <Drawer param="change-here" label={byHand ? `Rename or make ${name} inactive` : `Change the ${noun} ${name}`} description={only}>
          <NameForm field="New name" label="Rename" pendingLabel="Renaming…" initial={name} act={renameHereAction.bind(null, rosterTag, "family", familyId)} />
          <DeactivateForm answerOnPage label={`Make ${name} inactive`} note={<><LentNote of={{ kind: "family", id: familyId }} /><HealthNote of="its students" /></>}
            warning={byHand ? `Its students go inactive too, and its guardians can no longer sign in. Its season, forms and volunteer credit are kept. Its places on shifts that haven't started are freed.`
              : `This makes ${name} inactive${noun === "family" ? ", with its students" : ""}, and its guardians can no longer sign in. Its season, forms and volunteer credit are kept. Its places on shifts that haven't started are freed. Nothing is sent to QuickBooks.`}
            act={deactivateHereAction.bind(null, rosterTag, "family", familyId)} />
        </Drawer>
      )}
      {((unlinked && (addStudents || byHand)) || addHere) && (
        <Drawer param="add-student-here" label="Add a student" description={only}>
          <NameForm field="The student's name" label="Add the student" pendingLabel="Adding…" variant={mainButton} act={addStudentHereAction.bind(null, rosterTag, familyId)} />
        </Drawer>
      )}
      {students.map((s) => (
        <Drawer key={s.id} param="change-student-here" value={s.id} label={`Change the student ${s.name}`} description={only}>
          <NameForm field="New name" label="Rename" pendingLabel="Renaming…" initial={s.name} act={renameHereAction.bind(null, rosterTag, "student", s.id)} />
          <DeactivateForm answerOnPage label={`Make ${s.name} inactive`} note={<><LentNote of={{ kind: "student", id: s.id }} /><HealthNote /></>} warning={byHand ? `${s.name} is no longer counted in the family's season. Their places on volunteer shifts that haven't started are freed.`
            : `${s.name} is no longer counted in the family's season. Their places on volunteer shifts that haven't started are freed. Nothing is sent to QuickBooks: they aren't linked to a customer there.`}
            act={deactivateHereAction.bind(null, rosterTag, "student", s.id)} />
        </Drawer>
      ))}
    </Card>
  );
}

const listed = (names: readonly string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/**
 * An inactive family's way back (issue #254), the one thing its page offers to staff who may change families: a Drawer
 * with its inactive students, none ticked, and who will be able to sign in again. `linked`: students of it linked to
 * QuickBooks, never made active along with it, named so nobody looks for their box. With QuickBooks on it is drawn only
 * for a family with no link; the action checks everything again.
 */
export function MakeFamilyActive({ familyId, name, noun, students, linked = [], signins, rosterTag}: {
  familyId: string; name: string; noun: "family" | "member"; students: HereStudent[]; linked?: string[]; signins: { none: string; some: string }; rosterTag: string;
}) {
  const label = `Make ${name} active again`;
  const left = linked.length === 0 ? null : `${listed(linked)} ${linked.length === 1 ? "is" : "are"} linked to QuickBooks, so not listed here.`;
  return (
    <Card title={`This ${noun} is inactive`} titleId="make-active-h" description="Its season, forms and volunteer credit are kept.">
      <Drawer param="make-active" label="Make active again" title={label} variant="filled">
        <ActivateFamilyForm label={label} students={students} signins={signins} note={left ?? undefined}
          act={activateFamilyAction.bind(null, rosterTag, familyId)} />
      </Drawer>
    </Card>
  );
}
