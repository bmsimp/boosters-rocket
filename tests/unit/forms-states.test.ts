import { describe, it, expect } from "vitest";
import type { Envelope, EnvelopeRecipient } from "@/plugins/documenso/client";
import { readDocument as readAt } from "@/plugins/documenso/reading";
import { STATE_WORDS, UNFINISHED, isMet, signersFor, stillRight, wordsFor, type SignerIdentity } from "@/lib/forms/states";

/** The state rules of a form to be signed (v1 spec 9.2, as the Documenso verification changed it). Pure. */
const recipient = (id: number, signingStatus = "NOT_SIGNED", role = "SIGNER"): EnvelopeRecipient => ({ id, role, email: `g${id}@example.org`, name: `G ${id}`, token: "t", signingStatus,
  signedAt: signingStatus === "SIGNED" ? `2026-11-15T0${id}:00:00.000Z` : null, signingOrder: id });
const doc = (status: string, recipients: EnvelopeRecipient[], o: Partial<Envelope> = {}): Envelope => ({ id: "envelope_doc0001", type: "DOCUMENT", status, externalId: "x", title: "t",
  updatedAt: "2026-11-15T00:00:00.000Z", completedAt: null, deletedAt: null, recipients, fields: [], ...o });

const ORIGIN = "https://sign.example";
const readDocument = (e: Envelope) => readAt(e, ORIGIN);

describe("reading a document's state", () => {
  it("is complete only when Documenso's status is COMPLETED", () => {
    expect(readDocument(doc("COMPLETED", [recipient(1, "SIGNED")], { completedAt: "2026-11-15T03:00:00.000Z" }))).toMatchObject({ state: "complete", status: "COMPLETED", completedAt: "2026-11-15T03:00:00.000Z", anySigned: true });
    // Every signer has signed and the sealed copy is not made yet: signed, not complete.
    expect(readDocument(doc("PENDING", [recipient(1, "SIGNED"), recipient(2, "SIGNED")])).state).toBe("signed");
    // A completedAt alone proves nothing: a rejected document has one too.
    expect(readDocument(doc("PENDING", [recipient(1)], { completedAt: "2026-11-15T03:00:00.000Z" })).state).toBe("waiting");
  });

  it("is waiting while a signer has not signed, and says who has", () => {
    const reading = readDocument(doc("PENDING", [recipient(1, "SIGNED"), recipient(2)]));
    expect(reading).toMatchObject({ state: "waiting", anySigned: true });
    expect([...reading.signedAt]).toEqual([["1", "2026-11-15T01:00:00.000Z"], ["2", null]]);
    expect(readDocument(doc("PENDING", [recipient(1), recipient(2)]))).toMatchObject({ state: "waiting", anySigned: false });
  });

  it("is declined when Documenso says REJECTED, or a recipient rejected", () => {
    expect(readDocument(doc("REJECTED", [recipient(1, "REJECTED")], { completedAt: "2026-11-15T03:00:00.000Z" })).state).toBe("declined");
    expect(readDocument(doc("PENDING", [recipient(1, "SIGNED"), recipient(2, "REJECTED")])).state).toBe("declined");
  });

  it("counts a draft, a cancelled or deleted document, a template and an unknown status as gone", () => {
    expect(readDocument(doc("DRAFT", [recipient(1)])).state).toBe("gone");
    expect(readDocument(doc("CANCELLED", [recipient(1, "SIGNED")])).state).toBe("gone");
    expect(readDocument(doc("PENDING", [recipient(1)], { deletedAt: "2026-11-15T03:00:00.000Z" })).state).toBe("gone");
    expect(readDocument(doc("PENDING", [recipient(1)], { type: "TEMPLATE" })).state).toBe("gone");
    expect(readDocument(doc("SOMETHING_NEW", [recipient(1)])).state).toBe("gone");
    // A pending document with no signer at all is not "signed by everyone".
    expect(readDocument(doc("PENDING", [])).state).toBe("waiting");
  });

  it("gives a signing place only to the signer it names, by their id and their address", () => {
    const reading = readDocument(doc("PENDING", [recipient(1), recipient(2, "NOT_SIGNED", "VIEWER"), { ...recipient(3), token: "" }]));
    const place = reading.signingPlace({ recipientId: "1", name: "G 1", email: "G1@example.org" });
    expect(place).toMatchObject({ origin: ORIGIN, finished: ["document-completed", "document-rejected"] });
    expect(place!.url.startsWith(`${ORIGIN}/embed/sign/t#`)).toBe(true);
    expect(reading.signingPlace({ recipientId: "1", name: "G 1", email: "g2@example.org" })).toBeNull();
    expect(reading.signingPlace({ recipientId: "2", name: "G 2", email: "g2@example.org" })).toBeNull(); // not a signer
    expect(reading.signingPlace({ recipientId: "3", name: "G 3", email: "g3@example.org" })).toBeNull(); // no token
    expect(reading.signingPlace({ recipientId: "9", name: "G 9", email: "g9@example.org" })).toBeNull();
  });
});

describe("the words for each state", () => {
  const unsigned = [{ parentId: "p1", signedAt: null }], half = [{ parentId: "p1", signedAt: "2026-11-15T01:00:00.000Z" }, { parentId: "p2", signedAt: null }];
  it("says each state in the words a parent reads", () => {
    expect(wordsFor("not_opened", [], null)).toBe("Not signed yet");
    expect(wordsFor("waiting", unsigned, null)).toBe("Not signed yet");
    expect(wordsFor("waiting", half, null)).toBe("Waiting for another guardian");
    expect(wordsFor("signed", half, null)).toBe("Signed, being finished");
    expect(wordsFor("complete", half, null)).toBe("Signed");
    expect(wordsFor("declined", unsigned, null)).toBe("Declined");
    expect(STATE_WORDS.notReady).toBe("Not ready yet");
  });
  it("tells a guardian who still has to sign that it isn't signed yet, though another guardian has", () => {
    expect(wordsFor("waiting", half, "p2")).toBe("Not signed yet");
    expect(wordsFor("waiting", half, "p1")).toBe("Waiting for another guardian");
    expect(wordsFor("waiting", half, "someone-else")).toBe("Waiting for another guardian");
    expect(wordsFor("signed", half, "p2")).toBe("Signed, being finished");
  });
  it("meets the requirement only when complete, and keeps asking about the two states in between", () => {
    expect((["not_opened", "waiting", "signed", "complete", "declined"] as const).filter(isMet)).toEqual(["complete"]);
    expect(UNFINISHED).toEqual(["waiting", "signed"]);
  });
});

describe("who a document is made for", () => {
  const ana: SignerIdentity = { parentId: "p-ana", name: "Ana Rivera", email: "ana@example.com" };
  const ben: SignerIdentity = { parentId: "p-ben", name: "Ben Rivera", email: "ben@example.com" };
  const cat: SignerIdentity = { parentId: "p-cat", name: "Cat Rivera", email: "cat@example.com" };

  it("any one guardian: the guardian who opens it", () => {
    expect(signersFor("any", 2, ben, [ana, ben])).toEqual([ben]);
  });
  it("every guardian: those with a sign-in, the opener first, up to the template's signers", () => {
    expect(signersFor("every", 2, ben, [ana, ben])).toEqual([ben, ana]);
    expect(signersFor("every", 2, ana, [ana])).toEqual([ana]);
    expect(signersFor("every", 1, ben, [ana, ben])).toEqual([ben]);
    expect(signersFor("every", 2, cat, [ana, ben, cat])).toEqual([cat, ana]);
  });

  const made = { templateId: "envelope_t1", templateUpdatedAt: 1000, mode: "every" as const, subjectName: "Leo Rivera", signers: [ana, ben] };
  const now = { templateId: "envelope_t1", templateUpdatedAt: 1000, mode: "every" as const, roles: 2, subjectName: "Leo Rivera", viewer: ana, guardians: [ana, ben] };
  it("keeps an unsigned document that is still right, whoever of its guardians opens it", () => {
    expect(stillRight(made, now)).toBe(true);
    expect(stillRight(made, { ...now, viewer: ben })).toBe(true);
    expect(stillRight({ ...made, signers: [{ ...ana, email: "ANA@example.com" }, ben] }, now)).toBe(true);
    // Made from a later state of the template than the one staff attached: still that template.
    expect(stillRight({ ...made, templateUpdatedAt: 2000 }, now)).toBe(true);
  });
  it.each([
    ["the student's name changed", made, { ...now, subjectName: "Leo Rivera-Cruz" }],
    ["a guardian's name changed", made, { ...now, guardians: [ana, { ...ben, name: "Benjamin Rivera" }] }],
    ["a guardian's address changed", made, { ...now, guardians: [ana, { ...ben, email: "ben@new.example" }] }],
    ["a guardian left the family", made, { ...now, guardians: [ana] }],
    ["a guardian joined and the template has room", { ...made, signers: [ana] }, now],
    ["staff attached another template", made, { ...now, templateId: "envelope_t2" }],
    ["staff attached the template again after changing it", made, { ...now, templateUpdatedAt: 3000 }],
    ["who must sign changed", made, { ...now, mode: "any" as const }],
    ["any one guardian, and the other guardian opens it", { ...made, mode: "any" as const, signers: [ana] }, { ...now, mode: "any" as const, viewer: ben }],
    ["the guardian who opens it is not on it", made, { ...now, viewer: cat, guardians: [ana, ben, cat] }],
    ["nothing was recorded of what it was made from", { ...made, templateUpdatedAt: null }, now],
  ])("makes it again when %s", (_why, was, is) => {
    expect(stillRight(was, is)).toBe(false);
  });
});
