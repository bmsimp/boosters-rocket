import { requireParentPage } from "@/lib/guards";
import { loadMyFamily } from "@/lib/parents/my-family";
import { loadMyQuestions } from "@/lib/seasons/my-questions";
import { getClubSettings } from "@/lib/settings/club";
import { EmptyState, Card, PageHeader } from "../../../components/ui";
import { NotSetUpBox } from "../../family-boxes";
import { QuestionsForm } from "./questions-form";

export const metadata = { title: "Questions" };

/**
 * Every question the current season asks of the signed-in family, a card for each student and one for the family, with
 * its own answers (docs/superpowers/specs/2026-12-22-questions-for-families-design.md, section 2). Reached from Home's
 * To do, Season and the calendar; it has no tab. Everything is read for the session's family alone (loadMyQuestions()).
 */
export default async function QuestionsPage() {
  const ctx = await requireParentPage("/season/questions");
  const [family, club] = await Promise.all([loadMyFamily(ctx), getClubSettings()]);
  const mine = family ? await loadMyQuestions(ctx) : null;
  const questions = mine?.groups.flatMap((g) => g.questions) ?? [];
  // Said only while a due date is ahead for something they can still answer: with none, an answer stays open to change.
  const untilDue = questions.some((q) => q.state === "open" && q.dueOn !== null);
  return (
    <main className="wrap single">
      <PageHeader back={{ href: "/", label: "Back to Home" }} title="Questions" lede={untilDue ? "You can change an answer until its due date." : undefined} />
      {!family ? <NotSetUpBox treasurerEmail={club.treasurerEmail} />
        : questions.length === 0 ? <Card><EmptyState title="The club has no questions for you right now." /></Card>
        : <QuestionsForm groups={mine!.groups} today={mine!.today} />}
    </main>
  );
}
