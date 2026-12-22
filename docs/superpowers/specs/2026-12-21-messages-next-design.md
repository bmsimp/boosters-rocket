# Messages, what comes next — design

**Status:** a draft for the owner's review. The features and the answers in section 13 are his, of 2026-12-21; details marked *(proposed)* are the drafter's, for him to change. Nothing here is built.
**Builds on:** `main` at `f5b0b655`: club messages (`2026-11-23-club-messages-design.md`), the calendar's groups (`2026-11-29-calendar-design.md`) and Web Push (`2026-11-29-native-apps-design.md`).
**Changes:** the club messages spec's section 2, decision 1 (every family) and section 15 (not in scope). Its decision 2 stands: staff post, parents read, and there are no replies, comments or reactions in the portal.
**Issues:** #252, with #277 to #282 under it. The research is #251.

In one line: staff choose who a message is for and when it posts, keep one on top, and see who has opened it; parents can search their messages and stop the emails.

## 1. What changes

| | Today | After |
| --- | --- | --- |
| Who it's for | Every family | Every family, chosen groups, or one family |
| When it posts | At once | At once, or at a day and time staff pick |
| Order | Newest first | One pinned message first, then newest first |
| Finding one | Scroll | Scroll, or search |
| Email | Every guardian who can sign in, no choice | A parent can stop club message emails |
| Read state | Kept, seen by no one | Staff see a count and names, and parents are told so |
| Reply on the email | Goes to the sending mailbox | Goes to the poster's contact email |

All of it is core. It works the same with QuickBooks on or with no books.

## 2. Who a message is for

A message has an **audience**: `everyone`, `groups` or `family`.

- **Everyone:** every family whose record is active.
- **Groups:** a family with an active student in one of the message's groups, read now, as the calendar reads it. A student who joins a group later brings its earlier messages with them, as a family that joins the club sees every message today. A student who leaves takes them away.
- **One family:** that family alone, while its record is active.

**It can't change after posting.** The email and the push have gone, so changing it would only seem to take the message back. A message sent to the wrong families is deleted by an Admin, as today. An edit keeps the audience.

**An inactive group** can't be chosen for a new message. A message already posted to it keeps its families *(proposed)*: it is old news, not a date to come, which is where this differs from the calendar.

**One module decides.** `src/lib/messages/audience.ts` (parent code) holds the one condition, `messageSeenBy(familyId)`. Every reader uses it:

| Reader | Today | After |
| --- | --- | --- |
| `myMessages()`, `myMessagesSummary()`, `openMyMessage()` | takes the parent | takes the session's family and parent |
| `staffProfile()` | any message by the poster | only messages this family sees; with none, "not found" |
| `parentFile()` | any posted file | only a file of a message this family sees |
| `recipients()` (mail) | every guardian | guardians of the families it is for |
| `queueMessagePush()` | every device | devices of those guardians |
| The mail and push workers, before each send | guardian still counts | and is still in a family it is for |

"New" stays the person's own (`message_read`). The family is always `ctx.familyId`.

**A parent with two families** may open an email's link while the other family is chosen. The message's page then says "This message is for your other family." with **Switch family**, which goes to `/choose-family` and comes back. It says so only when one of the signed-in person's own open guardian rows, in a family that sees the message, allows it. Anything else is "not found", in the same words as for a message that doesn't exist.

## 3. A message to one family

- **Permission:** `Messages.Family.ReadWrite`, "Send messages to one family, and read them". Not Admin-only: an Admin holds it and may give it to a role. It brings `Roster.Read` with it, since the way in is the family's page.
- **The way in** is **Message this family**, a button on the family's staff page, with or without QuickBooks. It opens New message with "For the Rivera family" in place of the choice of who it's for. The new-message form itself doesn't offer one family, so nobody picks the wrong one from a list.
- **Who sees it:** staff without the permission never see it: not in the list, not by its address, not its files, not in a count. It is "not found" for them, its poster included if they lose the permission.
- **Audit:** opening its staff page writes `message.family.read`, naming the family, before anything is shown. The staff list names the family but shows no content beyond the title, and isn't audited, like the roster *(proposed)*. Posting, editing and deleting are audited as today, with the family.
- **Admin's delete** works as today. Its row then says "Deleted", with no family named.
- **It can't be pinned.** Its push says what every message's push says: "There's a new message from the club."

## 4. Scheduled messages

**Kept apart until it posts.** A scheduled message is a row of its own table, `message_scheduled`, never a `message` with a future date. No parent query reads that table, so nothing can show it early.

- **The form** gains **When to post**: **Now** (the default) or **At a day and time**, which shows a day and a time in the club's zone (`src/lib/volunteer/clock.ts`). The button then reads **Schedule message**. A time that has passed is refused; the furthest is a year away.
- **On the staff Messages page** a **Scheduled** card lists them above the posted ones: title, who it's for, who wrote it and when it posts. It is left out when there are none.
- **Its page** has **Edit** for its writer alone, and **Delete this scheduled message** for its writer and for an Admin, behind a `ConfirmDialog`.
- **Its files** are held for it and are not cleared by the 24-hour clean-up. They don't count toward the ten a new message may hold, but do count toward the writer's 100 MB.
- **Posting** is the worker's, at its next wake after the time, through the same function a press uses, so the message, its email and its push are written in one transaction. The poster is the writer. A row is locked while it posts, so it posts once.
- **Read again at that moment:**

| If, when it is time | Then |
| --- | --- |
| The writer can no longer sign in or no longer holds the permission | It doesn't post |
| None of its groups is active, or its family isn't | It doesn't post |
| Some of its groups are inactive | It posts to the others |
| The club's email switch is off | It posts, without email |
| The portal was off and it is over 24 hours late | It doesn't post |

- **One that didn't post** stays in the Scheduled card as **Didn't post**, with why in one sentence, and is a line on the staff home for anyone who may see it. Its writer edits it with a new time, or it is deleted.
- An edit of a posted message is never scheduled.

## 5. A pinned message

- One message in the club is pinned at a time. **Pin to the top** and **Take down from the top** are buttons on a message's staff page, for anyone who may post. When another is pinned, a `ConfirmDialog` names it first: "This replaces \"Camp week\" at the top."
- Parents see it first on Messages, with the label **Pinned** and its icon, then the rest newest first. It isn't listed twice. A pinned group message is on top only for that group's families.
- Home doesn't change, and pinning sends nothing and makes nothing new again.
- A delete takes the pin with it.

## 6. Search

- A search box on the parent's Messages page and the staff's: a GET form, `?q=`, with **Find**. The box appears once there are more than ten messages *(proposed)*, so a new club's page stays bare.
- It looks for the words in the current version's title and text, any case or accent. It doesn't look inside files or earlier versions.
- It searches only what the reader may already see: the audience's condition first, then the words. An empty result says "No messages with \"camp\"." with **Show all messages**.
- The text is kept beside each version when it is saved (`message_version.search_text`, made from the checked body), and filled for existing versions by the migration.
- What a parent types is never logged or audited.

## 7. Stopping the emails

- **The choice is the person's**, not the family's or the device's: `parent.message_emails`, on by default. It covers every club message's email, one to a single family included. Sign-in codes, due dates, shifts, forms and calendar changes keep coming, and so do pushes, which have their own choice.
- **In the portal:** an **Emails** card on the Display page, above Notifications, with one tick box, "Email me club messages", and **Save**. It is left out while the club doesn't allow message emails. The action takes no id: the person is `ctx.parentId`. Audited `parent.message_emails.change`.
- **In the email:** a fixed last line, **Stop these emails**, which staff can't remove in Settings, Emails. It opens `/sign-in/stop-emails/<token>`, needs no sign-in, and has one button, **Stop these emails**.
- **The page follows the rules for pages before sign-in** (`AGENTS.md`). Opening it changes nothing, because mail scanners open links. It names no person, family or address. A bad token gets one answer, whatever the reason. It is limited per IP address, then per token under its keyed hash, sent `no-store` and `no-referrer`, and audited when it acts.
- **The token** names the person, signed with the server's secret for this one use *(proposed)*. It can only stop these emails. It can't turn them on, sign in or show anything, and it doesn't expire, so an old email's link still works. Turning them on again is in the portal.
- **The queue** leaves out people who stopped, and the worker reads the choice again before each send. "Goes to 138 addresses." counts only those it will go to. For one family with nobody left: "No one in this family gets message emails. They'll see it in the portal."

## 8. Who has opened it

- **On a message's staff page**, a card: "Opened in the portal by 41 of 142 parents.", then "A parent who read only the email isn't counted."
- **See who has opened it** goes to `/staff/messages/[id]/readers`: a table of names and families, with **Not opened** (first) and **Opened**, and when. It needs `Roster.Read` as well as `Messages.Post.ReadWrite`, since it lists families *(proposed)*; without it the card shows the count alone. It isn't audited, like the roster, but for a message to one family it writes that message's audit row.
- **Opened** means the parent has no "New" on it: an emailed edit counts them as not opened again. The total is the guardians who can sign in now, in the families it is for.
- **Parents are told:** each message's page ends with "The club can see that you've opened this message." A parent never sees anyone else's.
- It covers messages posted before the update too, as the reads are already kept *(proposed)*.
- There is no button to chase those who haven't. Something a family must confirm belongs in a season step or a form.

## 9. Replies to the email

A club message's email carries a reply-to address: the poster's contact email, or their sign-in address, the one families already see on the poster's profile. `MailMessage` gains `replyTo`, which both senders pass on (`src/lib/mail/smtp.ts`, `graph.ts`). No other mail sets it. If the poster can no longer sign in, it is left out. The portal keeps no replies.

## 10. The words

New or changed, for the owner to approve.

| Where | Words |
| --- | --- |
| Staff Messages, lede | "News for your families. To message one family, open the family's page." (the second sentence only for staff who may) |
| Form, who | "Who it's for": "Everyone", or "Chosen groups" with "Families with a student in a group you tick." |
| Form, reach | "This goes to 48 families." |
| Form, when | "When to post": "Now", "At a day and time" |
| Form, after posting | "You can't change who it's for after it posts." |
| Button | "Post", or "Schedule message" |
| One family | "Message this family"; "For the Rivera family" |
| Didn't post | "Didn't post: Dana Reyes can no longer post messages." "Didn't post: its groups are no longer active." "Didn't post: the portal was off at that time." |
| Pin | "Pin to the top", "Take down from the top", "Pinned" |
| Parent's Messages, lede | "News from the club." (was "News from the club, for every family.") |
| Parent's message | "Posted by Dana Reyes · Dec 21 · For Drumline", or "For your family"; nothing for everyone |
| Other family | "This message is for your other family." with "Switch family" |
| Search | "Find a message", "Find", "Show all messages" |
| Display, Emails card | "Email me club messages". "You can always read them here." |
| Email, first line | "Dana Reyes posted a message for Drumline." or "… for your family." (everyone: unchanged) |
| Email, last line | "Stop these emails" |
| Stop page | "Club message emails", "You'll still find every message in the portal.", button "Stop these emails", then "Done. We won't email you club messages anymore." |
| Stop page, bad link | "This link doesn't work. You can turn these emails off in the portal, under Display." |

Pages and mail name a message's groups, never who is in them, as the calendar does.

A mock of the form, the staff list, a message's staff page and the parent's page, with these words, goes to the owner before slice 1's screens are built (`docs/agents/owner-taste.md`, rule 10).

## 11. Data, permissions and audit

**Tables.** None is keyed by a QuickBooks id, so a change of company clears nothing here.

- `message`: `audience` (existing rows `everyone`), `family_id` (set exactly when the audience is `family`, `restrict`), `pinned_at` and `pinned_by` (together; one row at most, by a partial unique index; never with `family`).
- `message_group`: `message_id`, `group_id` (`restrict`), unique together. An Admin's delete clears them, and `family_id` with them; the check allows that on a deleted row.
- `message_scheduled`: writer, title, body (checked), `audience`, `family_id`, `email`, `post_at`, `state` (`waiting`, `stopped`), `reason`; and `message_scheduled_group`. The row goes when it posts or is deleted.
- `message_file.scheduled_id`: the scheduled message a held file is for.
- `message_version.search_text`; `parent.message_emails`.

**Permissions.** One is new: `Messages.Family.ReadWrite` (section 3). Everything else is `Messages.Post.ReadWrite`.

**Audit.** `message.post` gains the audience, its groups' ids or its family. New: `message.family.read`, `message.schedule`, `message.schedule.edit`, `message.schedule.delete`, `message.schedule.stopped`, `message.pin`, `message.unpin`, `parent.message_emails.change`. No row holds a title, a body or a file's name, as today.

## 12. Tests and slices

**Tests that hold it**
- `seedTwoFamilies()` gives each family a group message and a message of its own, each with a file. `parent-isolation.test.ts` proves family A sees none of B's on Home, Messages, a search, a message's page, a poster's profile or the file route.
- The queue and the workers: B's guardian is never mailed or pushed A's message, nor one whose student left the group before the send.
- Staff without `Messages.Family.ReadWrite` get "not found" for one family's message, its files and its readers.
- A scheduled message is in no parent read, posts once with two wakes at once, and each row of section 4's table does what it says.
- The stop page: a GET changes nothing; a bad token's answer is the same byte for byte; a live one names no one.
- The usual gates: `page-guards`, `PARAMS`, `doors`, `invariants`, `audit-actions`, `permission-words`, `cleanup`.

**Slices, in order**
1. **Groups:** the audience in the tables, in every parent read, file, mail and push, then the form, the list and "Switch family". Privacy lands whole, in one slice.
2. **One family:** the permission, the button on the family's page, the audit row.
3. **Scheduling:** the table, the form's When to post, the worker, the Scheduled card, the staff home line.
4. **Pin and search:** one slice, since both change the two lists.
5. **Stopping the emails:** the choice and its card, the link and its page, and the reply-to address.
6. **Who has opened it:** the count, the names, the line for parents.

Slices 1 and 2 go as one pull request, 3 alone, and 4 to 6 as one. None of it holds up the pilot (#204). Slices 4 to 6 don't need 2 or 3, so the order can change.

**Documents that change with the code:** `AGENTS.md` (the privacy list), `docs/agents/messages.md`, `push.md`, `email-templates.md`, and `PRODUCT.md`, which still lists messaging as "Not v1".

**Risks**
- Slice 1 turns a message from the club's into something only some families may see. A reader that is missed shows it to everyone, which is why one module decides and the isolation test covers each reader.
- Staff may read "Not opened" as "didn't read". The sentence beside the count is there for that.
- A parent who stops the emails and has no notifications on learns of a message only by opening the portal. #244 (offer notifications on Home) helps.

## 13. The owner's answers (2026-12-21)

1. **Groups, one family, scheduling, pinning, search, stopping the emails, and read state by name:** include them all now, in one spec.
2. **Tell parents that staff can see who opened a message:** yes, one line on each message's page.
3. **Who may send and read messages to one family:** a permission of its own, which Admins hold and can give to a role.
4. **Replies to a message's email:** they go to the poster's contact email. The portal stays one-way.

Not included: a message to a season (a season has no list of families, so it means everyone).

## 14. Not in scope

Replies, comments and reactions in the portal; unfinished drafts with no time to post; a message to one parent; text messages; a daily digest; reminding those who haven't opened a message.
