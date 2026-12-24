"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { saveMyMessageEmails } from "@/lib/parents/message-emails";

/** Whether the session's own parent gets club messages by email (src/lib/parents/message-emails.ts): it takes no id. Home's offer of notifications says so too. */
export const saveMessageEmailsAction = parentAction(async (ctx, on: unknown) => {
  const r = await saveMyMessageEmails(ctx, on);
  if (r.ok) { revalidatePath("/display"); revalidatePath("/"); }
  return r;
});
