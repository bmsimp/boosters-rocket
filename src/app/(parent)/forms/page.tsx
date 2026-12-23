import { requireParentPage } from "@/lib/guards";
import { loadMyFamily } from "@/lib/parents/my-family";
import { firstName } from "@/lib/parents/first-name";
import { loadMyForms, type MyFormGroup, type MyFormLine } from "@/lib/forms/my-forms";
import { mySignedDownloads } from "@/lib/forms/my-evidence";
import { STATE_WORDS } from "@/lib/forms/states";
import { dueState } from "@/lib/due";
import { getClubSettings } from "@/lib/settings/club";
import { partInUse } from "@/lib/settings/parts";
import { buttonClass } from "../../components/ui/button";
import { Card } from "../../components/ui/card";
import { List, ListRow } from "../../components/ui/list";
import type { Tone } from "../../components/ui/tone";
import { NotSetUpBox } from "../family-boxes";
import { RequirementDue, RequirementTitle } from "../season-parts";
import { ComingSoon } from "../coming-soon";

export const metadata = { title: "Forms" };

/** What the link to a form says: it names the person a form is signed for, as the buttons on Home do. */
function linkWords(group: MyFormGroup, form: MyFormLine): string {
  const signing = form.line.state === "todo" && form.line.words === STATE_WORDS.notSigned;
  if (!signing) return "Open";
  return group.who === "student" ? `Sign for ${firstName(group.name) || group.name}` : "Sign";
}

/** The ring before a form: done, waived, or still to do (late once its date has passed), as its words say. */
function toneOf(line: MyFormLine["line"], today: string): Tone {
  if (line.state === "done") return "done";
  if (line.state === "waived") return "neutral";
  return line.dueOn && dueState(line.dueOn, today).tone === "late" ? "late" : "due";
}

/** One form (a ListRow): its state in words with its ring, its title, the step it belongs to and when it is due, and the way to it. */
function FormRow({ group, form, today, download }: { group: MyFormGroup; form: MyFormLine; today: string; download: boolean }) {
  const { line } = form;
  // A form that can't be opened yet has no link: there is nothing behind it. An address of a form never holds a
  // QuickBooks id: it is the portal's own id for the family's request. A plain link, not next/link: opening a form
  // makes its document and reads the signing service, which must happen when a guardian asks for it and never ahead of time.
  const canOpen = form.requestId !== null && line.words !== STATE_WORDS.notReady;
  return (
    <ListRow status={{ tone: toneOf(line, today), words: line.words }} title={<RequirementTitle line={line} />}
      meta={[<span key="set" className="when">{form.stepName}</span>, line.dueOn && <RequirementDue key="due" line={line} today={today} />]}
      action={(canOpen || download) && <>
        {/* Open (or Sign) is the row's compact secondary, as Home's are; Download its quiet companion. One family of buttons, no second outline. */}
        {canOpen && <a className={buttonClass("outlined", "sm", "form-open")} href={`/forms/${form.requestId}`}>{linkWords(group, form)}<span className="visually-hidden">: {line.title}</span></a>}
        {download && <a className={buttonClass("text", "sm", "form-open")} href={`/forms/${form.requestId}/signed`} download="signed-form.pdf">Download<span className="visually-hidden">: the signed {line.title}</span></a>}
      </>} />
  );
}

/** Whether any form is still to do. A note that forms can't be signed yet is about those alone: beside a form already
 * signed it would read as if that one weren't. */
const stillToSign = (groups: MyFormGroup[]) => groups.some((g) => g.forms.some((f) => f.line.state === "todo"));

/**
 * This season's forms for the signed-in family: for the family itself and for each student, every form with how it
 * stands, in words. The family comes from the session and nothing else. Until the club has set forms up, the page
 * says so calmly and asks nothing of the parent; while the club has forms set to coming soon, it says only that.
 */
export default async function FormsPage() {
  const ctx = await requireParentPage("/forms");
  // While the club has forms set to coming soon, the page says so and nothing else: nothing of the family is read.
  if (!(await partInUse("forms"))) return <main className="wrap single forms-page"><h1 className="page-title">Forms</h1><ComingSoon part="forms" /></main>;
  const [family, club] = await Promise.all([loadMyFamily(ctx), getClubSettings()]);
  const forms = family ? await loadMyForms(ctx, family) : null;
  // The signed copies the club has kept, of this family's own forms only.
  const downloads = forms ? await mySignedDownloads(ctx, forms.groups.flatMap((g) => g.forms.map((f) => f.requestId).filter((id): id is string => id !== null))) : new Map<string, number>();
  return (
    <main className="wrap single forms-page">
      <h1 className="page-title">Forms</h1>
      {!family ? <NotSetUpBox treasurerEmail={club.treasurerEmail} />
        : !forms || forms.groups.length === 0 ? <p className="lede">There&apos;s nothing for {family.name} to sign right now.</p>
        : (
          <>
            <p className="lede">{forms.seasonName}: the forms for {family.name}, and where each one stands.</p>
            {!forms.ready && stillToSign(forms.groups) && <p className="help" role="status">Some forms aren&apos;t ready to sign yet. You can sign them here once they are.</p>}
            {forms.groups.map((group, i) => (
              <Card key={group.key} title={group.who === "family" ? "Your family" : group.name} titleId={`forms-${i}`}
                description={group.who === "family" ? <>Signed once for {group.name}</> : undefined}>
                <List>{group.forms.map((form) => <FormRow key={form.line.requirementId} group={group} form={form} today={forms.today} download={form.requestId !== null && (downloads.get(form.requestId) ?? 0) > 0} />)}</List>
              </Card>
            ))}
          </>
        )}
    </main>
  );
}
