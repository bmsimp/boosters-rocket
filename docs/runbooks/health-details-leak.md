# If students' health details leak

For a club that keeps students' health details (Settings, **Student health details**). A leak is any of these: a
printed trip sheet is lost, someone read details they had no reason to, a reader's phone, computer or account is in
someone else's hands, or the server or a backup was copied.

**Call the club's lawyer first.** The law may say who must be told and by when, and may say that something must be kept.
Use the answers the lawyer gave to [question 2](../student-health-lawyer-questions.md) before the club turned this on.
**Delete nothing until the lawyer says you may.**

## 1. Stop it going further

1. Write down what happened, when it was found and by whom.
2. **A person or their account:** on Settings, **Student health details**, press **Change who can read them** and clear
   them. If someone else may be using their account, turn it off on Settings, **Staff**, too.
3. **A lost sheet:** ask everyone on the trip for it, and collect the other copies.
4. **The server or a backup:** follow the club's plan for the whole portal, as everything in it may be affected. Change
   the server's passwords and keys with whoever looks after it.

## 2. Find out what was seen

On Settings, **Audit log**, look for these since the day it may have started:

- **Student's health details read**: who opened which student's, and when. Opening a trip sheet writes one for each
  student on it.
- **Trip sheet printed**: who, for which trip, and which students are on it.
- **Staff member named to read students' health details**, and **Staff member taken off the readers of students' health
  details**: who could read, and who let them.

Export what you find and give it to the lawyer. The log never holds the details themselves.

What the encryption covers: a stolen database or backup can't be read without the key in `deploy/.env`. It doesn't
help when the server itself was copied, when someone used a reader's account, or when paper was lost.

## 3. Tell families

Tell them by when, and in the words, the lawyer gives. Say what happened, which student it concerns, what was in the
details in general (allergies, medicines, contacts), what the club has done and who to call. Call or write to each
family alone. Don't put any student's details in the message.

## 4. Delete them, once the lawyer agrees

On Settings, **Student health details**, press **Turn off student health details**. Every student's are deleted at once.
Copies stay, encrypted, in backups made before: the portal's own go as newer ones replace them ([backups](backups.md)),
and off-site copies when the storage's own rule deletes them.

Turn it on again only when the lawyer and the board agree.
