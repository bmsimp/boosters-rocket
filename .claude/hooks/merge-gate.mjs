// PreToolUse hook: lets an agent's `gh pr merge` through when docs/agents/merge-policy.md allows it, and asks Brian
// otherwise. Any other command passes untouched. It fails towards asking: an error, or an answer it can't read, asks.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const REPO = "bmsimp/boosters-rocket";
const POLICY = "docs/agents/merge-policy.md";
const CHECKS = ["test", "image", "commits"];
const FIELDS = "state,isDraft,baseRefName,headRefOid,isCrossRepository,author,labels,body,changedFiles,files,statusCheckRollup";

/** Whether a command merges a pull request, by `gh pr merge` or through the API. */
export function isMerge(command) {
  return /\bgh(\.exe)?\b[^\n;|&]*\bpr\b[^\n;|&]*\bmerge\b/.test(command)
    || /\bgh(\.exe)?\b[^\n]*\bapi\b[^\n]*(\/pulls\/\d+\/merge\b|mergePullRequest|enablePullRequestAutoMerge)/.test(command);
}

/** The pull request and commit of the one form the policy allows, alone on its line; null for any other. */
export function parseMerge(command) {
  const m = /^gh pr merge (\d+) (?:-R|--repo) bmsimp\/boosters-rocket --merge --match-head-commit ([0-9a-f]{40})$/.exec(command.trim());
  return m ? { number: m[1], sha: m[2] } : null;
}

/** The rules in the policy's reserved-paths block. */
export function reservedRules(policy) {
  const block = /```reserved-paths\r?\n([\s\S]*?)```/.exec(policy);
  const rules = block ? block[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  if (rules.length === 0) throw new Error(`${POLICY} on main has no reserved paths`);
  return rules;
}

const matches = (rule, file) =>
  rule.endsWith("/") ? file.startsWith(rule)
  : rule.startsWith("**/") ? file === rule.slice(3) || file.endsWith(rule.slice(2))
  : file === rule;

export function isReserved(rules, file) {
  if (rules.some((r) => r.startsWith("!") && matches(r.slice(1), file))) return false;
  return rules.some((r) => !r.startsWith("!") && matches(r, file));
}

/** Why the policy leaves this pull request to Brian; empty when a builder may merge it. */
export function reasonsToAsk({ sha, pr, behindBy, rules }) {
  const why = [];
  if (pr.state !== "OPEN" || pr.isDraft) why.push("it isn't open and ready");
  if (pr.baseRefName !== "main") why.push("it doesn't target main");
  if (pr.headRefOid !== sha) why.push("its head isn't the commit named");
  if (pr.isCrossRepository || pr.author?.login !== "bmsimp") why.push("someone else opened it");
  if (pr.labels.some((l) => l.name === "needs-owner")) why.push("it is labelled needs-owner");
  if (!/two-way door/i.test(pr.body)) why.push("its body doesn't say two-way door");
  for (const name of CHECKS) {
    const runs = pr.statusCheckRollup.filter((c) => c.name === name);
    if (runs.length === 0 || runs.some((c) => c.conclusion !== "SUCCESS")) why.push(`${name} isn't green`);
  }
  if (behindBy !== 0) why.push("its branch doesn't contain the current main");
  if (pr.files.length !== pr.changedFiles) why.push("it changes too many files to check");
  const reserved = pr.files.map((f) => f.path).filter((f) => isReserved(rules, f));
  if (reserved.length > 0) why.push(`it changes ${reserved.slice(0, 5).join(", ")}${reserved.length > 5 ? ` and ${reserved.length - 5} more` : ""}`);
  return why;
}

const gh = (...args) => execFileSync("gh", args, { encoding: "utf8", timeout: 25_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

function decide(command) {
  const merge = parseMerge(command);
  if (!merge) return ["ask", `Merge a pull request? This isn't the one command ${POLICY} allows an agent to run by itself.`];
  const pr = JSON.parse(gh("pr", "view", merge.number, "-R", REPO, "--json", FIELDS));
  const behindBy = JSON.parse(gh("api", `repos/${REPO}/compare/main...${merge.sha}`, "--jq", "{behind: .behind_by}")).behind;
  const rules = reservedRules(gh("api", `repos/${REPO}/contents/${POLICY}?ref=main`, "-H", "Accept: application/vnd.github.raw"));
  const why = reasonsToAsk({ sha: merge.sha, pr, behindBy, rules });
  return why.length === 0
    ? ["allow", `#${merge.number} meets what the merge gate can check in ${POLICY}.`]
    : ["ask", `Merge #${merge.number}? The merge policy leaves it to you: ${why.join("; ")}.`];
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  let decision;
  try {
    const command = JSON.parse(input).tool_input?.command ?? "";
    if (!isMerge(command)) return;
    decision = decide(command);
  } catch (e) {
    if (!isMerge(input)) return;
    decision = ["ask", `Merge a pull request? The merge gate couldn't check it: ${String(e.message).split("\n")[0]}`];
  }
  const [permissionDecision, permissionDecisionReason] = decision;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, permissionDecisionReason } }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
