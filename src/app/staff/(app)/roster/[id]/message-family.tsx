import type { StaffCtx } from "@/lib/guards";
import type { AppFamilyId } from "@/lib/families/ids";
import { seesOneFamily } from "@/lib/messages/staff";
import { LinkButton } from "@/app/components/ui";
import { familyMessagePage } from "../../family-pages";

/**
 * The way to a message that one family alone can read, on its staff page with or without the books: for staff who may
 * message one family, while the family is active. Nothing for anyone else.
 */
export const messageFamily = ({ ctx, familyId, active }: { ctx: StaffCtx; familyId: AppFamilyId; active: boolean }) =>
  (active && seesOneFamily(ctx.effective) ? <LinkButton href={familyMessagePage(familyId)}>Message this family</LinkButton> : undefined);
