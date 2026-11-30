// Run as a process of its own by tests/integration/quickbooks-call-counts.test.ts (`node --import tsx`), to prove that
// two processes' counts add up: it counts calls through counted(), in saves of one, and ends only once all are saved.
// DATABASE_URL is the test file's own; the calls go nowhere.
import { counted, saveCallCounts } from "@/plugins/quickbooks/connection/call-counts";

const rounds = Number(process.argv[2]);
async function main() {
  for (let i = 0; i < rounds; i++) {
    // Two counts in each save, noted in opposite orders by odd and even rounds. A save that failed is tried again, as in
    // the app; that the order of the rows keeps two saves from deadlocking has its own test.
    const kinds = i % 2 === 0 ? (["query", "record"] as const) : (["record", "query"] as const);
    for (const kind of kinds) await counted({ environment: "production", kind, reason: "money_run" }, async () => new Response("{}"));
    while (!(await saveCallCounts()));
  }
}
main().then(() => process.exit(0), (e: unknown) => { console.error(e); process.exit(1); });
