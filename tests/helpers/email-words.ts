import { db } from "@/lib/db/client";
import { emailTemplateVersion } from "@/lib/db/schema";
import { field, para } from "@/lib/email-templates/body";
import { defaultTemplate, emailByKey } from "@/lib/email-templates/catalog";
import { seedStaff } from "./db";

/** The line the club's words below add, before and after the family's name, so a test finds it in the mail's text. */
export const FAMILY_LINE = { before: "This is for the ", after: "." };

/**
 * Saves the club's words for one email: its default words with one paragraph first that holds the Family name field
 * ("This is for the {Family name}."), as a staff member's save would, so the next send reads them (currentBrand()).
 */
export async function saveFamilyNameWords(key: string): Promise<void> {
  const e = emailByKey(key);
  if (!e) throw new Error(`saveFamilyNameWords: no email ${key}`);
  const d = defaultTemplate(e);
  const staff = await seedStaff({ email: `words-${key.replaceAll("_", "-")}@club.example`, name: "Wren Words" });
  await db.insert(emailTemplateVersion).values({ emailKey: key, n: 1, subject: d.subject, savedBy: staff.id,
    body: { ...d.body, content: [para(FAMILY_LINE.before, field("familyName"), FAMILY_LINE.after), ...d.body.content] } });
}

/** The family-name line as a mail's text carries it, for a family of this name. */
export const familyLine = (name: string): string => `${FAMILY_LINE.before}${name}${FAMILY_LINE.after}`;
