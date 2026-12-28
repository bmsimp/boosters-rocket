// Privacy: parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). What is behind each entry of the
// parent's More (src/app/components/parent-nav.ts), read for the session's parent and family alone: the frame and the More page
// pass ctx.parentId and ctx.familyId, never an id from an address. New messages are the person's own, by the one rule
// their list goes by; forms, files and the season are the family's.
import "server-only";
import { cache } from "react";
import type { MoreFacts } from "@/app/components/parent-nav";
import type { AppFamilyId } from "@/lib/families/ids";
import { activeFamilyOf } from "@/lib/families/session-family";
import { countMyClubFiles } from "@/lib/files/club-parent";
import { formsToSign } from "@/lib/forms/to-sign";
import { myMessagesSummary } from "@/lib/messages/parent";
import { storeWhere } from "@/lib/store/where";

/** Whether the club has a store this family can open: its pages are Not found for a family whose record isn't active. */
const storeOpen = async (familyId: AppFamilyId) => (await storeWhere()).kind !== "none" && (await activeFamilyOf(familyId)) !== null;

/**
 * Kept for the one request: Next.js draws the not-found page's frame into every page's data beside the layout's, and the
 * More page asks too, so the reads are made once.
 */
export const myMore = cache(async (familyId: AppFamilyId, parentId: string): Promise<MoreFacts> => {
  const [messages, forms, files, store] = await Promise.all([myMessagesSummary(parentId), formsToSign(familyId, parentId), countMyClubFiles(familyId), storeOpen(familyId)]);
  return { newMessages: messages.fresh, formsToSign: forms.toSign, season: forms.season, files, store };
});
