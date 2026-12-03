# Merging duplicate contacts, and bulk actions

## Merging duplicates (owner/admin only)
**Where:** Customers → *Possible duplicates*. **Nothing is merged automatically.** Relay suggests pairs that share a phone number, an email, or an exact full name; pairs sharing *only* a number are flagged because that is often two people (a couple, a family). “Not the same person” hides a pair.

**The review** shows: which record is kept (you choose), every detail that disagrees (you choose each one), blanks that will be filled in, what moves (numbers, messages, threads, notes, tasks, boats), warnings (different phone numbers, same number but different names, one record restricted), and the texting permission afterwards. You type **MERGE**. If either record changed since you reviewed it, the merge is refused and you review again.

**What happens:** the survivor keeps its identity; the other record’s numbers, messages, notes, tasks, boats, payments, consent history and timeline move to it. Two threads on the same channel are joined into one (messages stay in time order, “needs a reply” and human control win, queued automation is stopped). The duplicate record is kept, hidden and marked merged, so the merge can be **undone**. Summaries are rebuilt from the merged record. Texts from either old number now land in the one thread.

**Safety rule: a merge never makes anyone easier to text.** If either record had opted out, was do-not-text, or was blocked, the merged person is too (queued non-compliance texts are stopped). Marketing consent is never carried over from one side alone; if either side opted out of marketing, the result is opted out.

**Undo** (Customers → Possible duplicates → Recent merges, type **UNDO MERGE**): the duplicate becomes its own record again with the numbers, threads, notes, tasks and boats it had; the survivor’s details and tags return unless someone edited them since (those are kept and reported). Messages that arrived *after* the merge stay with the survivor, because they cannot be told apart by person. Opt-out status stays with the record that received the STOP. Undo is refused if the survivor was itself merged into another record (undo that one first). A merge and its undo are audited.

**Not covered:** deleted data is not resurrected beyond what the merge recorded; derived data (match scores, summaries) is rebuilt, not restored; no “merge three at once” (do pairs in turn).

## Bulk actions (conversations)
**Where:** Inbox → *Select several…*. Pick conversations (up to 200), choose an action, press **Review changes** to see per conversation what will change, what is already fine, and what is skipped and why, then **Apply**.
**Actions:** assign / unassign, close, reopen, set department, add or remove a tag, mark read, set handling mode (human / paused / draft only).
**Rules:** bulk actions **never send or schedule a message** (use Broadcasts) and **never hand a conversation to Sandra**. Each conversation is checked and changed through the same code as a single action, so you can only touch what you could touch one by one: hidden conversations are skipped without revealing their names. Applying needs the preview’s token; if anything changed in between, you preview again. Each item succeeds or fails on its own and the result lists every one. One audit entry records the action and counts, with no customer details. Closing stops queued automation sends, exactly as closing one conversation does.
