import { requireParentPage } from "@/lib/guards";
import { myClubFiles } from "@/lib/files/club-parent";
import { getClubSettings } from "@/lib/settings/club";
import { EmptyState, PageHeader } from "@/app/components/ui";
import { NotSetUpBox } from "../family-boxes";
import { ClubFileList } from "./file-parts";

export const metadata = { title: "Club files" };
export const dynamic = "force-dynamic";

/**
 * Club files (docs/superpowers/specs/2026-12-22-club-files-design.md, section 2): the papers families need all season, in
 * the order staff chose: those for every family, and those for a group one of this family's students is in. No tab: Home's card leads here. A family the portal may not show
 * gets the not-set-up box and no file. With none to show it never hints that other families have some.
 */
export default async function ClubFilesPage() {
  const ctx = await requireParentPage("/files");
  const files = await myClubFiles(ctx.familyId);
  return (
    <main className="wrap single">
      <PageHeader title="Club files" lede={files ? "Papers the club keeps here for you." : undefined} back={{ href: "/", label: "Back to Home" }} />
      {files === null ? <NotSetUpBox treasurerEmail={(await getClubSettings()).treasurerEmail} />
        : files.length === 0 ? <EmptyState title="No club files for your family yet." />
        : <ClubFileList files={files} />}
    </main>
  );
}
