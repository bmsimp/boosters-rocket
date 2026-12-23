"use server";
import { revalidatePath } from "next/cache";
import { parentAction } from "@/lib/guards";
import { saveMyAnswers, type AnswerInput, type SaveResult } from "@/lib/seasons/my-questions";

/**
 * Saves the signed-in family's answers to the season's questions. `answers` comes from the browser, whatever its type
 * says: saveMyAnswers() checks each field, and looks every question, student and choice up again for the session's
 * family (ctx) inside its transaction. The pages that show an answer or what is left to do are shown again once
 * something was saved, also when another answer was refused.
 */
export const saveAnswersAction = parentAction(async (ctx, answers: AnswerInput[]): Promise<SaveResult> => {
  const result = await saveMyAnswers(ctx, answers as unknown);
  if (result.saved.length > 0) for (const path of ["/season/questions", "/season", "/calendar", "/"]) revalidatePath(path);
  return result;
});
