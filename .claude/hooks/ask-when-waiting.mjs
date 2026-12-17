// Stop hook: a chat that ends its turn with "WAITING ON YOU" looks finished in Orca, which lists a chat as needing
// Brian only while a question is open. So the turn doesn't end until the agent has asked with AskUserQuestion.
// It holds a turn back once (stop_hook_active), so it can't loop.
import { pathToFileURL } from "node:url";

export function stopAnswer(input) {
  if (input.stop_hook_active || !/^[\s*_#>]*WAITING ON YOU\b/i.test(input.last_assistant_message ?? "")) return null;
  return {
    decision: "block",
    reason: "Brian can't see that this chat needs him: Orca shows it as finished. Ask the question now with the AskUserQuestion tool (load it with ToolSearch if it is deferred), with the choices as options, each saying in one plain sentence what happens. If he closes it without answering, end your turn.",
  };
}

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const answer = stopAnswer(JSON.parse(input));
  if (answer) console.log(JSON.stringify(answer));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
