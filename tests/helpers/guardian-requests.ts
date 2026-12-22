import { db } from "@/lib/db/client";
import { guardianRequest } from "@/lib/db/schema";
import type { AppFamilyId } from "@/lib/families/ids";

/** A request for another guardian as src/lib/parents/guardian-requests.ts stores one, waiting unless told otherwise. */
export async function seedGuardianRequest(o: { familyId: AppFamilyId; askedBy: string; name: string; email: string; createdAt?: Date;
  answered?: { state: "added" | "declined" | "taken_back"; by: string | null; note?: string; at?: Date } }): Promise<string> {
  const [row] = await db.insert(guardianRequest).values({
    familyId: o.familyId, askedBy: o.askedBy, name: o.name, email: o.email, ...(o.createdAt ? { createdAt: o.createdAt } : {}),
    ...(o.answered ? { state: o.answered.state, answeredBy: o.answered.by, note: o.answered.note ?? null, answeredAt: o.answered.at ?? new Date() } : {}),
  }).returning({ id: guardianRequest.id });
  return row!.id;
}

/** With seedTwoFamilies(): this family's one waiting request and its declined one, whose note no parent page may show (no apostrophe in it: a page's HTML writes one another way). */
export type FamilyGuardianRequests = { waitingId: string; declinedId: string; markers: string[]; page: string[]; staffOnly: string[] };

type Who = { familyId: AppFamilyId; parentId: string };
export async function seedTwoFamilyGuardianRequests(a: Who, b: Who, staffId: string): Promise<{ a: FamilyGuardianRequests; b: FamilyGuardianRequests }> {
  const one = async (who: Who, waiting: string, declined: string, domain: string, note: string): Promise<FamilyGuardianRequests> => {
    const email = (name: string) => `${name.toLowerCase().replace(" ", ".")}@${domain}`;
    const waitingId = await seedGuardianRequest({ familyId: who.familyId, askedBy: who.parentId, name: waiting, email: email(waiting) });
    const declinedId = await seedGuardianRequest({ familyId: who.familyId, askedBy: who.parentId, name: declined, email: email(declined), answered: { state: "declined", by: staffId, note } });
    return { waitingId, declinedId, markers: [waiting, declined, email(waiting), email(declined), waitingId, declinedId],
      page: [waiting, `The club didn&#x27;t add ${declined}.`], staffOnly: [note] };
  };
  return {
    a: await one(a, "Ottoline Fairweather", "Cosmo Ravensworth", "asked-by-a.example", "Ask the Ravensworth cousin again after court"),
    b: await one(b, "Percival Nightingale", "Drusilla Thornbury", "asked-by-b.example", "Drusilla is on no contact card at school"),
  };
}
