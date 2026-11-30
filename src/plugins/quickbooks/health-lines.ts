// QuickBooks' lines on the Health page (the manifest's `health`, stage 5's slice P3): the connection, Boosters Rocket
// Connect, the worker's read of every family's invoices, the daily check of the buy-out invoices and the estimate of
// the calls Intuit meters, in that order, after the core's clean-up line (src/lib/health/report.ts). Shown, and read,
// only while QuickBooks is on. Like the rest of the page it reads what the portal already records and calls nothing outside it.
import { desc, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { MONEY_OLD_MS, type HealthLine } from "@/lib/health/report";
import { buyoutCheckLine } from "./buyouts/check-line";
import { callsLine } from "./calls-line";
import { takeInWaitingFor, takeInWaitWords } from "@/plugins/quickbooks/books/contact-take-in";
import { moneyRunView } from "@/plugins/quickbooks/money/sweep";
import { loadRosterPage } from "@/plugins/quickbooks/books/queries";
import { queueCounts } from "@/plugins/quickbooks/writes/queue";
import { connectionView, type QboConnectionView } from "./connection/connection";
import { quickbooksProblems } from "./health";
import { readRelayMark, type RelayFailWord, type RelayMark } from "./connection/relay";
import { connectRelayUrl } from "@/lib/connect/address";
import { lastCheck, lastCheckWords } from "./sandbox-check/view";
import { QUICKBOOKS_USE_TEXT, QUICKBOOKS_WRITE_ACTION } from "./connection/what-it-does";

/** What the Boosters Rocket line says when the relay's last answer was a failure, by the mark's fixed word. */
const RELAY_FAILURE_WORDS: Record<RelayFailWord, { says: string; note: string }> = {
  unauthorized: { says: "Boosters Rocket didn't accept the portal's last request, so the connection can't be renewed or changed through it.",
    note: "Check that the server's clock is right, then email support@boostersrocket.com." },
  busy: { says: "Boosters Rocket was busy at the portal's last request. The worker tries again at its next renewal.",
    note: "If this stays for more than a day, email support@boostersrocket.com." },
  unreachable: { says: "Boosters Rocket couldn't be reached at the portal's last request, so the connection can't be renewed until it can.",
    note: "The portal's server must be able to reach Boosters Rocket on the internet. The worker tries again at its next renewal." },
  relay_error: { says: "Boosters Rocket's answer to the portal's last request couldn't be read.",
    note: "The worker tries again at its next renewal. If this stays, email support@boostersrocket.com." },
};

/**
 * The line for Boosters Rocket Connect (spec §6, Health), shown only in relay mode: chosen for the next Connect with the
 * portal registered, or tokens held that were issued through it. From what the portal marked at each signed call
 * (RELAY_MARK, src/plugins/quickbooks/connection/relay.ts): this page never calls the relay. Attention when the last call failed with
 * no answer since.
 */
export function quickbooksRelayLine(conn: Pick<QboConnectionView, "connectMode" | "tokenMode" | "relayStage" | "lastTokenRefreshAt">, mark: RelayMark | null, relayUrl: string): HealthLine | null {
  const inUse = conn.tokenMode === "relay";
  if (!inUse && (conn.connectMode !== "relay" || conn.relayStage === "not_registered")) return null;
  const fix = { href: "/staff/settings/quickbooks", label: "Open QuickBooks settings" };
  const mode = inUse ? `The portal connects to QuickBooks through Boosters Rocket, at ${relayUrl}.`
    : conn.tokenMode === "own_app" ? `Chosen for the next Connect, at ${relayUrl}. Until then the portal connects with the club's own Intuit app.`
      : `Chosen for connecting to QuickBooks, at ${relayUrl}.`;
  const base = { key: "quickbooks_relay" as const, title: "Boosters Rocket Connect",
    times: [{ label: "Last renewed through it", at: inUse ? conn.lastTokenRefreshAt : null }, { label: "Last answered", at: mark?.lastOkAt ?? null }, { label: "Last failed", at: mark?.lastFailAt ?? null }] };
  const failing = Boolean(mark?.lastFailAt && (!mark.lastOkAt || mark.lastFailAt >= mark.lastOkAt));
  if (failing && mark?.lastFailWord) {
    const w = RELAY_FAILURE_WORDS[mark.lastFailWord];
    return { ...base, state: "attention", word: "Needs attention", says: `${w.says} ${mode}`, notes: [w.note], fix };
  }
  if (conn.relayStage === "waiting" && !inUse) {
    return { ...base, state: "off", word: "Waiting for the id", notes: [], fix,
      says: `${mode} The portal's key is made, and it waits for the id Boosters Rocket emails back, to save in step 1 of the QuickBooks steps.` };
  }
  if (!mark?.lastOkAt) return { ...base, state: "off", word: "Not used yet", notes: [], fix: null, says: `${mode} The portal hasn't asked it anything yet.` };
  return { ...base, state: "ok", word: "Answering", notes: [], fix: null, says: `${mode} It answered the portal's last request.` };
}

/** QuickBooks' lines, in the page's order. */
export async function quickbooksHealthLines(now: Date): Promise<HealthLine[]> {
  const [[lastWrite], conn, problems, roster, moneyRun, writes, checked] = await Promise.all([
    // Each change the portal makes in QuickBooks leaves an audit row: the newest is when one last worked.
    db.select({ at: auditLog.at }).from(auditLog).where(inArray(auditLog.action, [...QUICKBOOKS_WRITE_ACTION])).orderBy(desc(auditLog.id)).limit(1),
    connectionView(), quickbooksProblems(now), loadRosterPage(), moneyRunView(), queueCounts(), lastCheck(),
  ]);
  const lines: HealthLine[] = [];
  type Verdict = Pick<HealthLine, "state" | "word" | "says">;

  const rosterTimes = [{ label: "Last token refresh", at: conn.lastTokenRefreshAt }, { label: "Last roster read", at: roster.lastOkAt },
    { label: "Last change made in QuickBooks", at: lastWrite?.at.toISOString() ?? null }];
  // What the portal reads and what it changes, in the words the QuickBooks settings page uses.
  const use = QUICKBOOKS_USE_TEXT;
  const qboFix = { href: "/staff/settings/quickbooks", label: "Open QuickBooks settings" };
  // Changes QuickBooks hasn't taken yet (src/plugins/quickbooks/writes/queue.ts), staff's and parents': a stuck one waits for a person.
  const queueNote: string[] = writes.waiting + writes.stuck === 0 ? [] : [`Changes waiting for QuickBooks (staff roster changes, parents' phones and mailing addresses, and volunteer buy-out invoices): ${writes.waiting} waiting to reach QuickBooks, ${writes.stuck} stuck${writes.stuck ? " and waiting for someone to try them again or give them up on the Reconciliation page" : ""}.`];
  // Changes saved in the portal first that didn't go through (stage 3's slice 9e: QuickBooks refused them, the portal held
  // them back, or they couldn't be sent): the portal keeps its value, and a person decides. The staff home's Today box says the same.
  if (writes.refused) queueNote.push(`${writes.refused === 1 ? "1 change is" : `${writes.refused} changes are`} kept in the portal that QuickBooks didn't take: the portal keeps its own value until someone sends it again or gives it up on the Reconciliation page.`);
  const queueFix = { href: "/staff/reconciliation", label: "Open Reconciliation" };
  // While the one-time take-in of guardians' phones and addresses (src/plugins/quickbooks/books/contact-take-in.ts) has not run: what it
  // waits for, on this line, where each of its causes lives. Nothing once it has run.
  const takeInWait = await takeInWaitingFor(conn);
  const takeInNote = takeInWait === null ? [] : [takeInWaitWords(takeInWait)];
  if (!conn.configured) {
    lines.push({ key: "quickbooks", title: "QuickBooks", state: "off", word: "Not set up", says: "Not set up. Families, students and what they owe come from QuickBooks, so parents see none of it yet.", times: [], notes: takeInNote, fix: qboFix });
  } else if (!conn.connected) {
    const ready = conn.connectMode === "relay" ? "The portal is registered with Boosters Rocket" : "The Intuit app's keys are saved";
    lines.push({ key: "quickbooks", title: "QuickBooks", state: "attention", word: "Not connected", says: `Not connected. ${ready}, but the portal can't read the roster or what families owe until an Admin connects.`,
      times: rosterTimes, notes: [...queueNote, ...takeInNote, use], fix: qboFix });
  } else {
    // The check of the portal's own requests (src/plugins/quickbooks/sandbox-check/): when it last ran, and whether every request answered as expected.
    const checkFailed = checked?.outcome === "not_as_expected";
    const checkFix = { href: "/staff/settings/quickbooks/check", label: "Check the portal's requests" };
    const attention = problems.length > 0 || writes.stuck > 0 || writes.refused > 0 || checkFailed;
    lines.push({
      key: "quickbooks", title: "QuickBooks", state: attention ? "attention" : "ok", word: attention ? "Needs attention" : "Connected",
      times: [...rosterTimes, { label: "Requests last checked", at: checked?.at ?? null }],
      notes: [...problems.map((p) => p.text), ...queueNote, ...takeInNote, lastCheckWords(checked), use], fix: problems.length ? (problems.find((p) => p.fix)?.fix ?? qboFix) : writes.stuck || writes.refused ? queueFix : checkFix,
      says: `Connected to ${conn.companyName ?? "a QuickBooks company"}${conn.environment === "sandbox" ? " (an Intuit sandbox, not the club's real books)" : ""}, ${conn.tokenMode === "relay" ? "through Boosters Rocket" : "with the club's own Intuit app"}.`,
    });
  }
  // Boosters Rocket Connect, in relay mode only, from the mark its calls leave.
  const relayLine = quickbooksRelayLine(conn, await readRelayMark(), connectRelayUrl());
  if (relayLine) lines.push(relayLine);

  // The worker's daily read of every family's invoices (src/plugins/quickbooks/money/sweep.ts), which the Balances page shows.
  const moneyTimes = [{ label: "Last finished", at: moneyRun.last?.ok ? moneyRun.last.finishedAt : null },
    { label: "Last stopped", at: moneyRun.last && !moneyRun.last.ok ? moneyRun.last.finishedAt : null }];
  const moneyFix = { href: "/staff/balances", label: "Open Balances" };
  const moneyAge = moneyRun.last ? now.getTime() - Date.parse(moneyRun.last.finishedAt) : null;
  const money: Verdict = !conn.connected || conn.needsAdmin ? { state: "off", word: "Not running", says: "Reads every family's invoices once a day while QuickBooks is connected. It waits until QuickBooks is connected again." }
    : moneyRun.running ? { state: "ok", word: "Reading", says: `Reading every family's invoices now: ${moneyRun.running.read} read so far.` }
      : !moneyRun.last ? { state: "off", word: "Not yet run", says: "Hasn't run yet. The worker reads every family's invoices once a day, one family at a time, so Balances shows what each family owes." }
        : !moneyRun.last.ok ? { state: "attention", word: "Needs attention", says: "The last read of every family's invoices stopped part way. The worker carries on from there 15 minutes later." }
          : moneyAge !== null && moneyAge > MONEY_OLD_MS ? { state: "attention", word: "Needs attention", says: "The last read of every family's invoices finished more than 2 days ago. It should run once a day." }
            : { state: "ok", word: "Working", says: "Once a day, reads every family's invoices from QuickBooks, one family at a time, for the Balances page and the parents' pages." };
  lines.push({ key: "money", title: "Every family's invoices", ...money, times: moneyTimes, fix: money.state === "attention" ? moneyFix : null,
    notes: [...(moneyRun.last && !moneyRun.last.ok && moneyRun.last.detail ? [moneyRun.last.detail] : []), ...(moneyRun.asked ? ["A staff member asked for a read; the worker starts it within a minute."] : [])] });

  // The daily check of the buy-out invoices, which follows that read (./buyouts/check-line.ts).
  lines.push(await buyoutCheckLine(conn, now));
  // The calls to QuickBooks that Intuit meters, as the portal counts them (./calls-line.ts): never a warning.
  lines.push(await callsLine(now));
  return lines;
}
