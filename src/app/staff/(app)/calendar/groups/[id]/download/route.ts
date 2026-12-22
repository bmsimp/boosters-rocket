import { writeAudit } from "@/lib/audit/log";
import { groupList } from "@/lib/families/download";
import { listAudit, listFile, noSuchList, staffForList } from "../../../../list-download";

export const dynamic = "force-dynamic";

/**
 * Download this list on a group's page (issue #341): its active students, with their families and guardians. The staff
 * session and Roster.Read are checked first; an unknown id is Not found, with no download audited; the download is
 * audited before a line is sent. The page's search finds students to add, so it narrows nothing here.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const s = await staffForList(req, "Roster.Read");
  if (s instanceof Response) return s;
  const { id } = await params;
  const list = await groupList(id, s.may);
  if (!list) return noSuchList();
  await writeAudit({ actor: s.actor, action: "calendar.group.downloaded", permission: "Roster.Read", targetType: "club_group", targetId: id.toLowerCase(), ip: s.ip, after: listAudit(list, { ...s, find: "" }) });
  return listFile("group", list);
}
