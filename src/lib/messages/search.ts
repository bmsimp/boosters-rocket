// Find a message (docs/superpowers/specs/2026-12-21-messages-next-design.md, section 6): the text a version is found by,
// what a reader typed, and the condition that joins them. It decides nothing about who may see a message: the parent's
// list (./parent.ts) and the staff list (./staff.ts) each add this to their own condition. What is typed is never logged,
// audited or stored. Parent code (PARENT_CODE_ELSEWHERE in tests/integration/page-guards.test.ts). Server only.
import "server-only";
import { and, eq, exists, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { clubMessage, messageVersion } from "@/lib/db/schema";
import type { BodyBlock, BodyInline, MessageBody } from "./body";

/** The box is there once a reader has more messages than this. */
export const SEARCH_AFTER = 10;
export const SEARCH_MAX = 100;

/**
 * Text as it is compared: no accents, no capitals, one space between words. Migration 0113 does exactly this in SQL to
 * the versions saved before it, and tests/integration/migrate-message-search.test.ts holds the two together: change one
 * and every stored `search_text` needs filling again.
 */
export const plainText = (s: string): string =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/ς/g, "σ").replace(/[ \t\n\r]+/g, " ").replace(/^ | $/g, "");

const inline = (nodes: BodyInline[] | undefined): string => (nodes ?? []).map((n) => (n.type === "text" ? n.text : "\n")).join("");
/** A body's words, each paragraph and heading apart; a word part bold stays one word. Never a link's address or a picture's words. */
const words = (blocks: BodyBlock[]): string => blocks.map((b) => {
  if (b.type === "image") return "";
  if (b.type === "bulletList" || b.type === "orderedList") return b.content.map((li) => words(li.content)).join("");
  return `${inline(b.content)}\n`;
}).join("");

/** What a version is found by (`message_version.search_text`): its title and its words. Every save of a version writes it. */
export const searchText = (title: string, body: MessageBody): string => plainText(`${title}\n${words(body.content)}`);

/** What was typed, from the address's `?q=`: trimmed, at most 100 characters; empty for nothing, for more than one, or for accents alone. */
export function typedSearch(raw: string | string[] | undefined): string {
  if (typeof raw !== "string") return "";
  const typed = [...raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, SEARCH_MAX).join("").trim();
  return plainText(typed) ? typed : "";
}

/**
 * The condition on `message` that its current version has every word typed, in any order, each anywhere in a word;
 * undefined when nothing was typed. strpos() compares the characters themselves, so `%`, `_` and `\` mean only themselves.
 */
export function foundBy(typed: string): SQL | undefined {
  const each = plainText(typed).split(" ").filter(Boolean);
  if (!each.length) return undefined;
  const newest = sql`(select max(n) from message_version where message_id = ${clubMessage.id})`;
  return exists(db.select({ one: sql`1` }).from(messageVersion).where(and(eq(messageVersion.messageId, clubMessage.id), sql`${messageVersion.n} = ${newest}`,
    ...each.map((w) => sql`strpos(${messageVersion.searchText}, ${w}) > 0`))));
}
