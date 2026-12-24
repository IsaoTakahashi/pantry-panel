---- MODULE WantToBuyDelete ----
\* DELETE /api/stock-items/:id racing PATCH wantToBuy on one stock item
\* (design.md D2-D5 of the openspec change wanttobuy-delete-tla, D4 of
\* delete-wanttobuy-race-fix). One SQL statement is one action; README.md maps
\* every action to code.

CONSTANTS
    Deletes,    \* DELETE requests on the item
    Patches,    \* PATCH requests on the item, each setting want_to_buy
    NoLock,     \* lockedBy when no transaction holds the row lock
    Mode        \* "conditional": DELETE ... AND want_to_buy = false, then on
                \*   0 rows SELECT EXISTS (the code today, since #405)
                \* "current": Get, then DELETE ... WHERE id (before #405)
                \* "forUpdate": BEGIN; SELECT ... FOR UPDATE; DELETE; COMMIT

ASSUME Mode \in {"current", "conditional", "forUpdate"}
ASSUME NoLock \notin Deletes

NoResponse     == 0
DeleteStatuses == {204, 404, 409, 500}
PatchStatuses  == {200, 404}
\* start: nothing run yet; got: Get read want_to_buy = false;
\* zero: the conditional DELETE removed 0 rows, the re-read not yet;
\* locked: SELECT ... FOR UPDATE holds the row; checked: it read false;
\* deleted: DELETE ran, COMMIT not yet; done: responded.
Pcs == {"start", "got", "zero", "locked", "checked", "deleted", "done"}

VARIABLES
    exists,         \* the row is in stock_items (committed, or deleted by the lock holder)
    wtb,            \* its want_to_buy
    lockedBy,       \* the DELETE transaction holding the row lock, or NoLock
    pc,             \* per DELETE: where it is
    seen,           \* per DELETE: want_to_buy its SELECT ... FOR UPDATE read
    resp,           \* per DELETE: status, NoResponse until it answers
    patchVal,       \* per PATCH: the wantToBuy it sends
    patchResp,      \* per PATCH: status, NoResponse until it answers
    deletedWanted   \* ghost: some DELETE removed the row while want_to_buy = true

vars == <<exists, wtb, lockedBy, pc, seen, resp, patchVal, patchResp, deletedWanted>>
patches == <<patchVal, patchResp>>

TypeOK ==
    /\ exists \in BOOLEAN
    /\ wtb \in BOOLEAN
    /\ lockedBy \in Deletes \cup {NoLock}
    /\ pc \in [Deletes -> Pcs]
    /\ seen \in [Deletes -> BOOLEAN]
    /\ resp \in [Deletes -> DeleteStatuses \cup {NoResponse}]
    /\ patchVal \in [Patches -> BOOLEAN]
    /\ patchResp \in [Patches -> PatchStatuses \cup {NoResponse}]
    /\ deletedWanted \in BOOLEAN

\* --- helpers -----------------------------------------------------------------

Respond(d, status) ==
    /\ resp' = [resp EXCEPT ![d] = status]
    /\ pc' = [pc EXCEPT ![d] = "done"]

Goto(d, where) == pc' = [pc EXCEPT ![d] = where] /\ UNCHANGED resp

\* Every removal of the row goes through here, so deleting a wanted item is recorded.
RemoveRow ==
    /\ exists' = FALSE
    /\ deletedWanted' = (deletedWanted \/ wtb)
    /\ UNCHANGED wtb

KeepRow == UNCHANGED <<exists, wtb, deletedWanted>>

Release(d) == lockedBy' = IF lockedBy = d THEN NoLock ELSE lockedBy

\* --- DELETE: current (before #405) ---------------------------------------------

\* repo.Get: SELECT ... WHERE id = $1 AND group_id = $2 (autocommit, no lock).
\* 0 rows is 404, want_to_buy is 409.
Get(d) ==
    /\ Mode = "current"
    /\ pc[d] = "start"
    /\ IF ~exists THEN Respond(d, 404)
       ELSE IF wtb THEN Respond(d, 409)
       ELSE Goto(d, "got")
    /\ KeepRow
    /\ UNCHANGED <<lockedBy, seen, patches>>

\* repo.Delete: DELETE ... WHERE id = $1 AND group_id = $2, one autocommit
\* statement. 0 rows (pgx.ErrNoRows) is 500.
Delete(d) ==
    /\ Mode = "current"
    /\ pc[d] = "got"
    /\ IF exists THEN RemoveRow /\ Respond(d, 204)
                  ELSE KeepRow /\ Respond(d, 500)
    /\ UNCHANGED <<lockedBy, seen, patches>>

\* --- DELETE: conditional (the code today) ----------------------------------------

\* repo.DeleteUnlessWantToBuy, first statement: DELETE ... WHERE id = $1 AND
\* group_id = $2 AND want_to_buy = false (autocommit). 1 row is 204; 0 rows
\* goes on to the re-read.
CondDelete(d) ==
    /\ Mode = "conditional"
    /\ pc[d] = "start"
    /\ IF exists /\ ~wtb
       THEN RemoveRow /\ Respond(d, 204)
       ELSE KeepRow /\ Goto(d, "zero")
    /\ UNCHANGED <<lockedBy, seen, patches>>

\* Second statement, after 0 rows: SELECT EXISTS(... WHERE id = $1 AND
\* group_id = $2). Gone is 404 (pgx.ErrNoRows); there is 409 (ErrWantToBuy),
\* whatever want_to_buy is now.
ReRead(d) ==
    /\ Mode = "conditional"
    /\ pc[d] = "zero"
    /\ Respond(d, IF exists THEN 409 ELSE 404)
    /\ KeepRow
    /\ UNCHANGED <<lockedBy, seen, patches>>

\* --- DELETE: forUpdate -----------------------------------------------------------

\* BEGIN; SELECT ... FOR UPDATE. Waits while another transaction holds the
\* row; after that one deleted and committed, it finds 0 rows: 404, and the
\* transaction ends without a lock.
Lock(d) ==
    /\ Mode = "forUpdate"
    /\ pc[d] = "start"
    /\ lockedBy = NoLock
    /\ IF ~exists
       THEN Respond(d, 404) /\ UNCHANGED <<lockedBy, seen>>
       ELSE /\ lockedBy' = d
            /\ seen' = [seen EXCEPT ![d] = wtb]
            /\ Goto(d, "locked")
    /\ KeepRow
    /\ UNCHANGED patches

\* The handler checks what the SELECT read: want_to_buy is 409 and COMMIT
\* (or ROLLBACK) releases the lock.
Check(d) ==
    /\ Mode = "forUpdate"
    /\ pc[d] = "locked"
    /\ IF seen[d]
       THEN Release(d) /\ Respond(d, 409)
       ELSE UNCHANGED lockedBy /\ Goto(d, "checked")
    /\ KeepRow
    /\ UNCHANGED <<seen, patches>>

\* DELETE ... WHERE id inside the transaction. Under the lock the row is
\* still there; 0 rows would be 500 as today (ROLLBACK releases the lock).
LockedDelete(d) ==
    /\ Mode = "forUpdate"
    /\ pc[d] = "checked"
    /\ IF exists
       THEN RemoveRow /\ UNCHANGED lockedBy /\ Goto(d, "deleted")
       ELSE KeepRow /\ Release(d) /\ Respond(d, 500)
    /\ UNCHANGED <<seen, patches>>

\* COMMIT releases the lock; the handler answers 204.
Commit(d) ==
    /\ Mode = "forUpdate"
    /\ pc[d] = "deleted"
    /\ Release(d)
    /\ Respond(d, 204)
    /\ KeepRow
    /\ UNCHANGED <<seen, patches>>

DeleteStep(d) == Get(d) \/ Delete(d) \/ CondDelete(d) \/ ReRead(d) \/ Lock(d) \/ Check(d) \/ LockedDelete(d) \/ Commit(d)

\* --- PATCH -----------------------------------------------------------------------

\* repo.Update: one autocommit UPDATE ... SET want_to_buy = $5 ... RETURNING.
\* It waits while a DELETE transaction holds the row lock, then sees the
\* committed row: 200 if it is there, 404 (pgx.ErrNoRows) if not.
Patch(p) ==
    /\ patchResp[p] = NoResponse
    /\ lockedBy = NoLock
    /\ IF exists
       THEN wtb' = patchVal[p] /\ patchResp' = [patchResp EXCEPT ![p] = 200]
       ELSE UNCHANGED wtb /\ patchResp' = [patchResp EXCEPT ![p] = 404]
    /\ UNCHANGED <<exists, deletedWanted, lockedBy, pc, seen, resp, patchVal>>

\* --- spec ------------------------------------------------------------------------

Init ==
    /\ exists = TRUE
    /\ wtb \in BOOLEAN
    /\ lockedBy = NoLock
    /\ pc = [d \in Deletes |-> "start"]
    /\ seen = [d \in Deletes |-> FALSE]
    /\ resp = [d \in Deletes |-> NoResponse]
    /\ patchVal \in [Patches -> BOOLEAN]
    /\ patchResp = [p \in Patches |-> NoResponse]
    /\ deletedWanted = FALSE

Next == (\E d \in Deletes: DeleteStep(d)) \/ (\E p \in Patches: Patch(p))

\* Every request in flight can run its next statement eventually. Once all
\* have answered nothing is enabled, so the configs turn off deadlock checking;
\* EventuallyResponds catches a request that waits forever instead.
\* Weak fairness is enough for any number of DELETEs: each one takes the row
\* lock at most once and its holder always runs on, so once the others have
\* answered the lock stays free and a waiting Lock(d) stays enabled. (Checked
\* with three DELETEs.) A DELETE that could lock again, e.g. a retry loop,
\* could be starved and would need strong fairness on DeleteStep.
Spec == Init /\ [][Next]_vars
             /\ \A d \in Deletes: WF_vars(DeleteStep(d))
             /\ \A p \in Patches: WF_vars(Patch(p))

\* --- properties -------------------------------------------------------------------

NoWantedDeleted == ~deletedWanted

NoRaceServerError == \A d \in Deletes: resp[d] # 500

\* The row lock is held only between Lock and Commit (or a 409 / 500 release),
\* and the row disappears under it only by its holder's LockedDelete.
LockSound ==
    /\ lockedBy # NoLock => pc[lockedBy] \in {"locked", "checked", "deleted"}
    /\ (lockedBy # NoLock /\ ~exists) => pc[lockedBy] = "deleted"

EventuallyResponds ==
    <>(/\ \A d \in Deletes: resp[d] # NoResponse
       /\ \A p \in Patches: patchResp[p] # NoResponse)
====
