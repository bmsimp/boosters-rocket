// Privacy: how many forms the session's family still has to sign, for More's count (src/lib/parents/more.ts). The family is the
// session's (ctx.familyId) and nothing else, only while its record is active, and its students are its own active ones
// (sessionFamily()). It is judged by the season's own rules (loadFacts(), lineFor()), so it agrees with the Forms page, but
// reads the current season's form requirements alone: the frame around every parent page asks it. Parent code.
import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { requirement, season, seasonStep } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";
import { sessionFamily } from "@/lib/families/session-family";
import { lineFor, subjectsOf } from "@/lib/seasons/progress";
import { loadCovers, loadFacts, toRequirement } from "@/lib/seasons/recorded";
import { partInUse } from "@/lib/settings/parts";
import { STATE_WORDS } from "./states";

/**
 * Whether the club has a current season, and how many of its required forms, in any step, wait for this parent to sign:
 * those the Forms page offers them to sign. An optional form is left out, as it holds nothing open anywhere else, and so
 * are one waived, one waiting for another guardian and one not ready yet. None while the club has forms set to coming soon.
 */
export async function formsToSign(familyId: AppFamilyId, parentId: string): Promise<{ season: boolean; toSign: number }> {
  // One read says both whether there is a season and which required forms it asks for: a row with no requirement when none.
  const rows = await db.select({ requirement }).from(season).leftJoin(seasonStep, eq(seasonStep.seasonId, season.id))
    .leftJoin(requirement, and(eq(requirement.stepId, seasonStep.id), eq(requirement.kind, "form"), eq(requirement.required, true)))
    .where(eq(season.isCurrent, true));
  const forms = rows.flatMap((r) => (r.requirement ? [r.requirement] : []));
  const none = { season: rows.length > 0, toSign: 0 };
  if (forms.length === 0 || !(await partInUse("forms"))) return none;
  const mine = await sessionFamily(familyId);
  if (!mine) return none;
  const asked = { families: [mine.familyId], students: mine.students.map((s) => s.id) };
  const covers = await loadCovers(forms, asked);
  const asks = forms.map((r) => toRequirement(r, covers)).filter((r) => subjectsOf(r, mine).length > 0);
  const { facts } = await loadFacts(asks, asked, { amounts: "fresh", parentId });
  const lines = asks.flatMap((r) => subjectsOf(r, mine).map((subject) => lineFor(r, subject, facts)));
  return { season: true, toSign: lines.filter((l) => l.state === "todo" && l.words === STATE_WORDS.notSigned).length };
}
