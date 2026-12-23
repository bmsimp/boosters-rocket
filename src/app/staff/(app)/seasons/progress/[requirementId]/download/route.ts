import { writeAudit } from "@/lib/audit/log";
import { progressList } from "@/lib/families/download";
import { listAudit, listFile, noSuchList, staffForList } from "../../../../list-download";

export const dynamic = "force-dynamic";

/**
 * Download this list on a requirement's progress (issue #341): who is done, who isn't and who is waived, with no amount
 * and no reason, and a question's answers. `?choice=` narrows it as the page's own filter does. The staff session and Season.Progress.Read are checked first; guardians are in it only for someone who
 * also holds Roster.Read; an unknown id is Not found, with no download audited; the download is audited before a line
 * is sent.
 */
export async function GET(req: Request, { params }: { params: Promise<{ requirementId: string }> }): Promise<Response> {
  const s = await staffForList(req, "Season.Progress.Read");
  if (s instanceof Response) return s;
  const { requirementId } = await params;
  const choice = new URL(req.url).searchParams.get("choice") ?? "";
  const list = await progressList(requirementId, s.find, s.may, choice);
  if (!list) return noSuchList();
  await writeAudit({ actor: s.actor, action: "season.progress.downloaded", permission: "Season.Progress.Read", targetType: "requirement", targetId: requirementId.toLowerCase(), ip: s.ip, after: { ...listAudit(list, s), searched: s.find !== "" || choice !== "" } });
  return listFile("requirement-progress", list);
}
