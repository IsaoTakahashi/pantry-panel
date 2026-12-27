-- The code today (README.md maps each stage to the code). Properties the code
-- does not meet are checked with expect 1; each counterexample is explained
-- in README.md.
open lib/groupdata

---------------------------------------------------------------------------
-- AcceptInvitation (repository/group_pg.go): BEGIN; SELECT ... FOR UPDATE;
-- expiry check; INSERT INTO group_members ... ON CONFLICT DO NOTHING;
-- UPDATE invitations SET use_count = use_count + 1; COMMIT.
---------------------------------------------------------------------------

-- S0: SELECT group_id, expires_at FROM invitations WHERE token = $1 FOR UPDATE
-- and the expiry check. No row: 404. Expired: 410 (ROLLBACK).
pred acceptLock[r: AcceptReq] {
  r.pc = S0
  no invLockOthers[r, r.acc]
  r.acc not in LiveInv implies fail[r, E404]
  else r.acc in Expired implies fail[r, E410]
  else {
    advance[r, S1]
    invLock' = invLock + r.acc->r
    gExcl' = gExcl and gShare' = gShare
    keepData and keepOthers[r]
  }
}

-- S1: INSERT INTO group_members (group_id, user_id, role) ... ON CONFLICT DO
-- NOTHING. A new row's FK check takes KEY SHARE on the group row and waits
-- while another transaction has the row (DeleteGroup's DELETE). A row that
-- is already there inserts nothing and takes no lock, but if a DeleteGroup
-- holds the group row its cascade has deleted that member row, uncommitted,
-- and the insert waits for it too. So the stage waits whenever another
-- transaction has the group row.
pred acceptInsert[r: AcceptReq] {
  r.pc = S1
  let g = r.acc.invGroup {
    no exclOthers[r, g] and no samePkOthers[r]
    g not in LiveGroup implies fail[r, E500]
    else {
      r.pc' = S2 and no r.resp'
      (r.by in g.members) implies (r not in PendingMember' and gShare' = gShare)
      else (r in PendingMember' and gShare' = gShare + g->r)
      gExcl' = gExcl and invLock' = invLock
      keepData and keepOthers[r]
    }
  }
}

-- S2: UPDATE invitations SET use_count = use_count + 1 (every accept, also by
-- a member) and COMMIT.
pred acceptCommit[r: AcceptReq] {
  r.pc = S2
  let i = r.acc, g = i.invGroup {
    uses' = uses ++ i->plus[i.uses, 1]
    r in PendingMember implies (members' = members + g->r.by and joined' = joined + i->r.by)
    else (members' = members and joined' = joined)
    LiveGroup' = LiveGroup and owners' = owners
    LiveInv' = LiveInv and Revoked' = Revoked
    keepItems and Expired' = Expired
    finish[r, OK] and keepOthers[r]
  }
}

---------------------------------------------------------------------------
-- DeleteGroup (handler/group.go, repository/group_pg.go): owner check from
-- RequireGroup; BEGIN; DELETE FROM stock_items WHERE group_id = $1;
-- DELETE FROM groups WHERE id = $1 (0 rows: 404); COMMIT.
---------------------------------------------------------------------------

-- S0: the owner check, then DELETE FROM stock_items WHERE group_id = $1.
pred deleteItems[r: DeleteReq] {
  r.pc = S0
  (requireGroup[r.by, r.del] and r.by in r.del.owners) implies deleteItemsStage[r, S1]
  else fail[r, E403]
}

-- S1: DELETE FROM groups WHERE id = $1 takes the group row; it waits for KEY
-- SHARE holders (an accept's uncommitted member insert) and FOR UPDATE
-- holders. When the row is gone (another delete committed): 0 rows, 404.
-- Otherwise it deletes the row, and its cascade deletes the group_members rows
-- (none is locked by others: an uncommitted member insert holds KEY SHARE,
-- so the delete would have waited).
pred deleteGroupRow[r: DeleteReq] {
  r.pc = S1
  let g = r.del {
    no exclOthers[r, g] and no shareOthers[r, g]
    g not in LiveGroup implies fail[r, E404]
    else {
      advance[r, S2]
      gExcl' = gExcl + g->r
      gShare' = gShare and invLock' = invLock
      keepData and keepOthers[r]
    }
  }
}

-- S2: the cascade to invitations, the NO ACTION check, COMMIT.
pred deleteFinish[r: DeleteReq] { r.pc = S2 and deleteGroupCommit[r] }

---------------------------------------------------------------------------
-- The other requests
---------------------------------------------------------------------------

-- No endpoint revokes an invitation: the request is answered 404 (no route)
-- and changes nothing.
pred revokeNoRoute[r: RevokeReq] { r.pc = S0 and fail[r, E404] }

-- Handlers answer 23503 with 500 (stock_item.go Create handles only 23505;
-- group.go CreateInvitation answers every error with 500).
pred createInvRequire[r: CreateInvReq] { requireGroupStage[r, S1] }
pred createInvInsert[r: CreateInvReq] { insertInvitation[r, E500] }
pred createItemRequire[r: CreateItemReq] { requireGroupStage[r, S1] }
pred createItemInsert[r: CreateItemReq] { insertItem[r, E500] }

---------------------------------------------------------------------------
-- Lock waits and deadlocks
---------------------------------------------------------------------------

-- The requests r waits for at its current stage.
fun blockers[r: Req]: set Req {
  r in AcceptReq and r.pc = S0 => invLockOthers[r, r.acc] else
  r in AcceptReq and r.pc = S1 => exclOthers[r, groupOf[r]] + samePkOthers[r] else
  r in DeleteReq and r.pc = S0 and requireGroup[r.by, r.del] and r.by in r.del.owners
    => { d: DeleteReq - r | some d.doomed & itemGroup.(r.del) } else
  r in DeleteReq and r.pc = S1 => exclOthers[r, r.del] + shareOthers[r, r.del] else
  r in DeleteReq and r.pc = S2 => invLockOthers[r, LiveInv & invGroup.(r.del)] else
  r in CreateInvReq and r.pc = S1 => exclOthers[r, groupOf[r]] else
  r in CreateItemReq and r.pc = S1 => exclOthers[r, groupOf[r]] + sameNameDoomers[r] else
  none
}
fun waitsFor: Req -> Req { { r, s: Req | s in blockers[r] } }

pred deadlocked[r: Req] { r in r.^waitsFor }

-- Postgres's deadlock detector aborts one transaction of a wait cycle with
-- 40P01; every handler answers it with 500.
pred deadlockAbort[r: Req] { deadlocked[r] and fail[r, E500] }

pred NoDeadlock { always no r: Req | deadlocked[r] }

---------------------------------------------------------------------------
-- Traces
---------------------------------------------------------------------------

pred step[r: Req] {
  r in CreateGroupReq and createGroup[r]
  or r in CreateInvReq and (createInvRequire[r] or createInvInsert[r])
  or r in AcceptReq and (acceptLock[r] or acceptInsert[r] or acceptCommit[r])
  or r in RevokeReq and revokeNoRoute[r]
  or r in DeleteReq and (deleteItems[r] or deleteGroupRow[r] or deleteFinish[r])
  or r in CreateItemReq and (createItemRequire[r] or createItemInsert[r])
}

fact Traces {
  init
  always (stutter or (some r: Req | step[r] or deadlockAbort[r]) or (some i: Inv | expire[i]))
}

---------------------------------------------------------------------------
-- Commands
---------------------------------------------------------------------------

---------------------------------------------------------------------------
-- Commands. Each names the requests it runs (the rest of Req is empty) and
-- a step bound that lets every one of them finish: each request takes each
-- of its stages at most once (Current: CreateGroup 1, CreateInv 2, Accept 3,
-- Revoke 1, Delete 3, CreateItem 2), each invitation expires at most once,
-- and a trace of k transitions needs k + 1 states. So within the scope the
-- check covers every interleaving, not just short ones (README.md).
---------------------------------------------------------------------------

-- State invariants on the general mix: 1 + 2 + 3 + 3 + 2 stages + 2 expiries = 13.
check Integrity_cur { Integrity } for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name,
  exactly 1 CreateGroupReq, exactly 1 CreateInvReq, exactly 1 AcceptReq, exactly 1 DeleteReq, exactly 1 CreateItemReq,
  1..14 steps expect 0
-- Access control depends only on the committed rows; the initial states
-- cover every reachable state (Target.als says why).
check AccessControl_cur { AccessControl } for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name, 1 steps expect 0
-- Two inserts with one name around a delete (unique index waits): 3 + 2 + 2 + 2.
check UniqueItemNames_cur { UniqueItemNames } for 0 but 3 User, 1 Group, 3 Item, 1 Name,
  exactly 1 DeleteReq, exactly 2 CreateItemReq, 1..10 steps expect 0

-- Invitations. 3 + 3 + 2.
check LimitRespected_cur { LimitRespected } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 2 AcceptReq, 1..9 steps expect 1
check UsesCountNewMembers_cur { UsesCountNewMembers } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 2 AcceptReq, 1..9 steps expect 1
-- 1 + 3 + 3 + 2.
check RevokeStopsJoins_cur { RevokeStopsJoins } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 1 RevokeReq, exactly 2 AcceptReq, 1..10 steps expect 1
check RevokeByCreatorOrOwner_cur { RevokeByCreatorOrOwner } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 1 RevokeReq, exactly 2 AcceptReq, 1..10 steps expect 0

-- Group deletion racing the inserts that reference the group. 3 + 3 + 2.
check NoDeadlock_cur { NoDeadlock } for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 1 Item, 1 Name,
  exactly 1 AcceptReq, exactly 1 DeleteReq, 1..9 steps expect 1
check NoServerErrorAccept_cur { NoServerError[AcceptReq] } for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 1 Item, 1 Name,
  exactly 1 AcceptReq, exactly 1 DeleteReq, 1..9 steps expect 1
-- 3 + 2 + 2.
check NoServerErrorCreateItem_cur { NoServerError[CreateItemReq] } for 0 but 3 User, 1 Group, 2 Item, 1 Name,
  exactly 1 CreateItemReq, exactly 1 DeleteReq, 1..8 steps expect 1
check NoServerErrorDelete_cur { NoServerError[DeleteReq] } for 0 but 3 User, 1 Group, 2 Item, 1 Name,
  exactly 1 CreateItemReq, exactly 1 DeleteReq, 1..8 steps expect 1
check NoServerErrorCreateInv_cur { NoServerError[CreateInvReq] } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 1 CreateInvReq, exactly 1 DeleteReq, 1..8 steps expect 1

-- Reachability (each expect 1): the paths the checks above are about happen.
run AcceptJoins_cur {
  some a: AcceptReq | a.by not in a.acc.invGroup.members and eventually (a.resp = OK and a.by in a.acc.joined)
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 AcceptReq, 1..6 steps expect 1
run ExpiredRefused_cur {
  some a: AcceptReq | eventually a.resp = E410
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 AcceptReq, 1..6 steps expect 1
run DeleteRemovesAll_cur {
  some d: DeleteReq {
    some d.del.members - d.del.owners and some LiveInv & invGroup.(d.del) and some LiveItem & itemGroup.(d.del)
    eventually d.resp = OK
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 2 Item, 1 Name, exactly 1 DeleteReq, 1..6 steps expect 1
-- A stock item insert that does not race a delete succeeds.
run CreateItemSucceeds_cur {
  some c: CreateItemReq | eventually c.resp = OK
} for 0 but 3 User, 1 Group, 2 Item, 1 Name, exactly 1 CreateItemReq, 1..3 steps expect 1
