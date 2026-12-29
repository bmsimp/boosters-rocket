import Link from "next/link";
import { requireStaffPage } from "@/lib/guards";
import { can } from "@/lib/permissions/effective";
import { listSeasons, TEMPLATE_STEPS } from "@/lib/seasons/setup";
import { DataTable } from "@/app/components/data-table";
import { NewSeasonForm, SeasonDeleted } from "./forms";
import { createSeasonAction } from "./actions";
import { LinkButton, PageHeader } from "@/app/components/ui";

export const metadata = { title: "Seasons" };
export const dynamic = "force-dynamic";

export default async function SeasonsPage({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireStaffPage("Season.Steps.Read");
  const deleted = (await searchParams)?.deleted === "1"; // back from Delete this season
  const seasons = await listSeasons();
  const canChange = can(ctx.effective, "Season.Steps.ReadWrite");
  return (
    <main className="wrap single">
      <PageHeader title="Seasons"
        actions={can(ctx.effective, "Season.Progress.Read") ? <LinkButton variant="outlined" href="/staff/seasons/progress">See who has done what</LinkButton> : undefined} />
      {deleted && <div className="stack"><SeasonDeleted /></div>}

      <section className="box" aria-labelledby="seasons-h"><h2 id="seasons-h">Seasons</h2>
        {seasons.length === 0 ? <p>There are no seasons yet.</p> : (
          <DataTable caption="The club's seasons, newest first" captionHidden rows={seasons} rowKey={(s) => s.id} columns={[
            { key: "name", header: "Season", rowHeader: true, cell: (s) => <Link href={`/staff/seasons/${s.id}`}>{s.name}</Link> },
            { key: "current", header: "Parents see it", cell: (s) => (s.isCurrent ? "Yes, the current season" : "No") },
            { key: "steps", header: "Steps", numeric: true, cell: (s) => s.steps },
            { key: "requirements", header: "Requirements", numeric: true, cell: (s) => s.requirements },
          ]} />
        )}
      </section>

      {canChange && (
        <section className="box" aria-labelledby="new-h"><h2 id="new-h">{seasons.length === 0 ? "Start your first season" : "Start a season"}</h2>
          <p>Starts with {TEMPLATE_STEPS.length} steps you can rename or remove.
            {seasons.length > 0 && " A copy leaves out last season's dates, ticks and waivers."}</p>
          <NewSeasonForm lastName={seasons[0]?.name ?? null} create={createSeasonAction} />
        </section>
      )}
    </main>
  );
}
