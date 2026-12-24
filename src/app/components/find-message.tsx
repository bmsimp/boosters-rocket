import { SEARCH_MAX } from "@/lib/messages/search";
import { Button, LinkButton, Notice, TextInput, Toolbar } from "./ui";

/**
 * Find a message, over the parents' list and the staff list alike: a form that loads its page again with `?q=`, so what
 * was found is an address and works without a script. `typed` is what the page looked for (typedSearch()), drawn as text;
 * `found` whether there was any. `here` is the list's own address, where Show all messages leads.
 */
export function FindMessage({ here, typed, found }: { here: string; typed: string; found: boolean }) {
  const all = <LinkButton variant="text" href={here}>Show all messages</LinkButton>;
  return (
    <>
      <form method="get" action={here} role="search">
        <Toolbar label="Find a message">
          <TextInput id="messages-q" label="Find a message" name="q" type="search" defaultValue={typed} maxLength={SEARCH_MAX} autoComplete="off" />
          <Button type="submit" variant="outlined">Find</Button>
          {typed && found && all}
        </Toolbar>
      </form>
      {typed && !found && <><Notice tone="info">No messages with &quot;{typed}&quot;.</Notice><div className="row-actions">{all}</div></>}
    </>
  );
}
