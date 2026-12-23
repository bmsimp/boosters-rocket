import { parentLayoutCtx } from "@/lib/guards";
import { fileAnswer, noSuchFile } from "@/lib/files/answer";
import { myClubFile } from "@/lib/files/club-parent";

export const dynamic = "force-dynamic";

/**
 * A club file opened by a parent (the club files spec, section 6). A route handler has no page guard, so the parent
 * session is checked here, first (parentLayoutCtx(): a signed-in parent with a family chosen), then that the session's
 * family is active, then that the file is there and is for that family (myClubFile()). Without a session, a staff one
 * among them, for an inactive family, a file for groups none of its students is in, an unknown id and anything that isn't
 * one, the answer is the same 404 with no bytes. Never cached. Not audited.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const ctx = await parentLayoutCtx();
  if (!ctx) return noSuchFile();
  const found = await myClubFile(ctx.familyId, (await params).id);
  return found ? fileAnswer(found) : noSuchFile();
}
