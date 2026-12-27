-- The spec decided in #320, as #431 is to implement it (README.md, design.md
-- D6). Every property holds: every check is expect 0.
open lib/groupdata

---------------------------------------------------------------------------
-- AcceptInvitation: BEGIN; read the invitation's group_id; SELECT ... FROM
-- groups ... FOR KEY SHARE; SELECT ... FROM invitations ... FOR UPDATE;
-- SELECT the user's group_members row: already a member, COMMIT with
-- success and change nothing (whether or not the link is still valid);
-- otherwise expiry, revoked and limit checks; INSERT INTO group_members ...
-- ON CONFLICT DO NOTHING; count the use only when a row was inserted;
-- COMMIT. Taking the group row before the invitation row keeps the lock
-- order of DeleteGroup (group row, then the cascade to invitations).
---------------------------------------------------------------------------

-- S0: the group row, KEY SHARE. No invitation: 404. DeleteGroup holding the
-- group row makes this wait; after its COMMIT the row is gone: 404.
pred acceptLockGroup[r: AcceptReq] {
  r.pc = S0
  let g = r.acc.invGroup {
    no exclOthers[r, g]
    (r.acc not in LiveInv or g not in LiveGroup) implies fail[r, E404]
    else {
      advance[r, S1]
      gShare' = gShare + g->r
      gExcl' = gExcl and invLock' = invLock
      keepData and keepOthers[r]
    }
  }
}

-- S1: SELECT ... FOR UPDATE on the invitation, then the checks under that
-- lock. The membership check reads committed rows and comes first: a user
-- who is already a member gets success and nothing changes, even when the
-- link has expired, was revoked or is full. Otherwise expired or revoked
-- 410, limit reached 409 (ROLLBACK).
pred acceptLockInv[r: AcceptReq] {
  r.pc = S1
  let i = r.acc {
    no invLockOthers[r, i]
    i not in LiveInv implies fail[r, E404]
    else r.by in i.invGroup.members implies (finish[r, OK] and keepData and keepOthers[r])
    else i in Expired + Revoked implies fail[r, E410]
    else i.uses >= i.limit implies fail[r, E409]
    else {
      advance[r, S2]
      invLock' = invLock + i->r
      gExcl' = gExcl and gShare' = gShare
      keepData and keepOthers[r]
    }
  }
}

-- S2: INSERT INTO group_members ... ON CONFLICT DO NOTHING. The request
-- already holds KEY SHARE on the group row. The user was not a member at S1,
-- but the same user's accept of another invitation of the group may have
-- inserted the row since: the INSERT waits for that transaction
-- (samePkOthers), and once the row is committed it inserts nothing, so S3
-- commits with success and counts no use, as for a user who was already a
-- member at S1. (An accept of the same invitation cannot get here: it waits
-- at S1 for the invitation row, and then is a member.)
pred acceptInsert[r: AcceptReq] {
  r.pc = S2
  let g = r.acc.invGroup {
    no exclOthers[r, g] and no samePkOthers[r]
    g not in LiveGroup implies fail[r, E500]
    else {
      r.pc' = S3 and no r.resp'
      (r.by in g.members) implies r not in PendingMember' else r in PendingMember'
      keepLocks and keepData and keepOthers[r]
    }
  }
}

-- S3: when a row was inserted, UPDATE use_count = use_count + 1; COMMIT.
pred acceptCommit[r: AcceptReq] {
  r.pc = S3
  let i = r.acc, g = i.invGroup {
    r in PendingMember implies {
      uses' = uses ++ i->plus[i.uses, 1]
      members' = members + g->r.by
      joined' = joined + i->r.by
    } else {
      uses' = uses and members' = members and joined' = joined
    }
    LiveGroup' = LiveGroup and owners' = owners
    LiveInv' = LiveInv and Revoked' = Revoked
    keepItems and Expired' = Expired
    finish[r, OK] and keepOthers[r]
  }
}

---------------------------------------------------------------------------
-- RevokeInvitation (#431): the invitation's group must be the active group
-- (inv.group_id == authInfo.GroupID) and pass RequireGroup, then the creator
-- or an owner; UPDATE invitations SET revoked ... (autocommit).
---------------------------------------------------------------------------

pred revokeAuth[r: RevokeReq] {
  r.pc = S0
  (requireGroup[r.by, r.rev.invGroup] and r.by in r.rev.creator + r.rev.invGroup.owners)
    implies (advance[r, S1] and keepData and keepLocks and keepOthers[r])
  else fail[r, E403]
}

-- The UPDATE takes the invitation row lock, so it waits for an accept that
-- holds FOR UPDATE and an accept that comes after it sees the revoke.
pred revokeUpdate[r: RevokeReq] {
  r.pc = S1
  let i = r.rev {
    no invLockOthers[r, i]
    i not in LiveInv implies fail[r, E404]
    else {
      Revoked' = Revoked + i
      LiveInv' = LiveInv and uses' = uses and joined' = joined
      keepGroups and keepItems and Expired' = Expired
      finish[r, OK] and keepOthers[r]
    }
  }
}

---------------------------------------------------------------------------
-- DeleteGroup: owner check; BEGIN; SELECT id FROM groups WHERE id = $1 FOR
-- UPDATE (no row: 404); DELETE FROM stock_items WHERE group_id = $1;
-- DELETE FROM groups WHERE id = $1; COMMIT. With the group row taken first,
-- no stock_items or invitations row can be inserted for the group until
-- COMMIT (their FK checks wait), so the NO ACTION check always passes.
---------------------------------------------------------------------------

pred deleteLock[r: DeleteReq] {
  r.pc = S0
  let g = r.del {
    not (requireGroup[r.by, g] and r.by in g.owners) implies fail[r, E403]
    else {
      no exclOthers[r, g] and no shareOthers[r, g]
      g not in LiveGroup implies fail[r, E404]
      else {
        advance[r, S1]
        gExcl' = gExcl + g->r
        gShare' = gShare and invLock' = invLock
        keepData and keepOthers[r]
      }
    }
  }
}

pred deleteItems[r: DeleteReq] { r.pc = S1 and deleteItemsStage[r, S2] }
pred deleteFinish[r: DeleteReq] { r.pc = S2 and deleteGroupCommit[r] }

---------------------------------------------------------------------------
-- The other requests: handlers answer 23503 (the group was deleted after
-- RequireGroup) with 404.
---------------------------------------------------------------------------

pred createInvRequire[r: CreateInvReq] { requireGroupStage[r, S1] }
pred createInvInsert[r: CreateInvReq] { insertInvitation[r, E404] }
pred createItemRequire[r: CreateItemReq] { requireGroupStage[r, S1] }
pred createItemInsert[r: CreateItemReq] { insertItem[r, E404] }

---------------------------------------------------------------------------
-- Lock waits and deadlocks
---------------------------------------------------------------------------

fun blockers[r: Req]: set Req {
  r in AcceptReq and r.pc = S0 => exclOthers[r, groupOf[r]] else
  r in AcceptReq and r.pc = S1 => invLockOthers[r, r.acc] else
  r in AcceptReq and r.pc = S2 => exclOthers[r, groupOf[r]] + samePkOthers[r] else
  r in RevokeReq and r.pc = S1 => invLockOthers[r, r.rev] else
  r in DeleteReq and r.pc = S0 and requireGroup[r.by, r.del] and r.by in r.del.owners
    => exclOthers[r, r.del] + shareOthers[r, r.del] else
  r in DeleteReq and r.pc = S1 => { d: DeleteReq - r | some d.doomed & itemGroup.(r.del) } else
  r in DeleteReq and r.pc = S2 => invLockOthers[r, LiveInv & invGroup.(r.del)] else
  r in CreateInvReq and r.pc = S1 => exclOthers[r, groupOf[r]] else
  r in CreateItemReq and r.pc = S1 => exclOthers[r, groupOf[r]] + sameNameDoomers[r] else
  none
}
fun waitsFor: Req -> Req { { r, s: Req | s in blockers[r] } }

pred deadlocked[r: Req] { r in r.^waitsFor }
pred deadlockAbort[r: Req] { deadlocked[r] and fail[r, E500] }
pred NoDeadlock { always no r: Req | deadlocked[r] }

---------------------------------------------------------------------------
-- Traces
---------------------------------------------------------------------------

pred step[r: Req] {
  r in CreateGroupReq and createGroup[r]
  or r in CreateInvReq and (createInvRequire[r] or createInvInsert[r])
  or r in AcceptReq and (acceptLockGroup[r] or acceptLockInv[r] or acceptInsert[r] or acceptCommit[r])
  or r in RevokeReq and (revokeAuth[r] or revokeUpdate[r])
  or r in DeleteReq and (deleteLock[r] or deleteItems[r] or deleteFinish[r])
  or r in CreateItemReq and (createItemRequire[r] or createItemInsert[r])
}

fact Traces {
  init
  always (stutter or (some r: Req | step[r] or deadlockAbort[r]) or (some i: Inv | expire[i]))
}

---------------------------------------------------------------------------
-- Commands. As in Current.als, each names its requests and a step bound that
-- lets all of them finish (Target stages: CreateGroup 1, CreateInv 2,
-- Accept 4, Revoke 2, Delete 3, CreateItem 2; each invitation expires at
-- most once; k transitions need k + 1 states).
---------------------------------------------------------------------------

-- Integrity on the general mix without CreateGroup: 2 + 4 + 2 + 3 + 2
-- stages + 2 expiries = 15. CreateGroup takes no lock and commits at once, so
-- it is checked with the requests that use the new group: 1 + 2 + 4 + 2 + 2.
check Integrity_tgt { Integrity } for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name,
  exactly 1 CreateInvReq, exactly 1 AcceptReq, exactly 1 RevokeReq, exactly 1 DeleteReq, exactly 1 CreateItemReq,
  1..16 steps expect 0
check IntegrityCreateGroup_tgt { Integrity } for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name,
  exactly 1 CreateGroupReq, exactly 1 CreateInvReq, exactly 1 AcceptReq, exactly 1 CreateItemReq,
  1..12 steps expect 0
-- The access control properties depend only on the committed rows, and the
-- initial state can be any rows that satisfy Integrity, which every reachable
-- state does (the checks above). So the initial states cover them.
check AccessControl_tgt { AccessControl } for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name, 1 steps expect 0
-- The initial states include a user in one of two groups that both have
-- stock items and invitations, so AccessControl is not checked on empty tables.
run TwoGroupsOneMember_tgt {
  some disj g, h: LiveGroup, u: User {
    u in g.members and u not in h.members
    some LiveItem & itemGroup.g and some LiveItem & itemGroup.h
    some LiveInv & invGroup.g and some LiveInv & invGroup.h
  }
} for 0 but 4 Int, 3 User, 2 Group, 2 Inv, 2 Item, 2 Name, 1 steps expect 1
-- 3 + 2 + 2 + 2.
check UniqueItemNames_tgt { UniqueItemNames } for 0 but 3 User, 1 Group, 3 Item, 1 Name,
  exactly 1 DeleteReq, exactly 2 CreateItemReq, 1..10 steps expect 0

-- Invitations. The initial state may have an invitation one join short of
-- its limit (1 or 2), so two accepts race at the boundary of either limit;
-- four users leave room for the owner, an earlier joiner and two new ones.
-- 4 + 4 + 2.
check LimitRespected_tgt { LimitRespected } for 0 but 4 Int, 4 User, 1 Group, 2 Inv,
  exactly 2 AcceptReq, 1..11 steps expect 0
check UsesCountNewMembers_tgt { UsesCountNewMembers } for 0 but 4 Int, 4 User, 1 Group, 2 Inv,
  exactly 2 AcceptReq, 1..11 steps expect 0
-- A member's accept races a revoke and another accept; the initial state may
-- have the invitation expired or full. 2 + 4 + 4 + 2.
check MemberAcceptNoop_tgt { MemberAcceptNoop } for 0 but 4 Int, 4 User, 1 Group, 2 Inv,
  exactly 1 RevokeReq, exactly 2 AcceptReq, 1..13 steps expect 0
-- 2 + 4 + 4 + 2.
check RevokeStopsJoins_tgt { RevokeStopsJoins } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 1 RevokeReq, exactly 2 AcceptReq, 1..13 steps expect 0
check RevokeByCreatorOrOwner_tgt { RevokeByCreatorOrOwner } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 1 RevokeReq, exactly 2 AcceptReq, 1..13 steps expect 0

-- Lock order and server errors, on the mixes that take conflicting locks. A
-- deadlock would show as a 500: deadlockAbort ends a request of the cycle with
-- E500 in place of a stage it had left, so it fits in the bound.
-- 4 + 4 + 3 + 2 (stock items play no part here).
check NoServerErrorAccept_tgt { NoServerError[Req] } for 0 but 4 Int, 3 User, 1 Group, 2 Inv,
  exactly 2 AcceptReq, exactly 1 DeleteReq, 1..14 steps expect 0
-- 4 + 2 + 3 + 2.
check NoServerErrorRevoke_tgt { NoServerError[Req] } for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 1 Item, 1 Name,
  exactly 1 AcceptReq, exactly 1 RevokeReq, exactly 1 DeleteReq, 1..12 steps expect 0
-- 3 + 3 + 2 + 2 + 2.
check NoServerErrorInsert_tgt { NoServerError[Req] } for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 2 Item, 1 Name,
  exactly 2 DeleteReq, exactly 1 CreateItemReq, exactly 1 CreateInvReq, 1..13 steps expect 0

-- Reachability (each expect 1): the scenarios the checks above are about do
-- happen in the model. A guard that ruled one out would let a check pass
-- without saying anything.
-- Two non-members accept a limit-1 invitation at once: the second waits for
-- the first's lock, then gets 409.
run TwoAcceptsOneJoins_tgt {
  some disj a, b: AcceptReq {
    a.acc = b.acc and a.acc.limit = 1 and no a.acc.joined
    no (a.by + b.by) & a.acc.invGroup.members
    eventually a in blockers[b]
    eventually (a.resp = OK and b.resp = E409)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 2 AcceptReq, 1..11 steps expect 1
-- A member's accept leaves the limit-1 invitation for a new member.
run MemberAcceptKeepsSlot_tgt {
  some disj a, b: AcceptReq {
    a.acc = b.acc and a.acc.limit = 1 and no a.acc.joined
    a.by in a.acc.invGroup.members and b.by not in a.acc.invGroup.members
    eventually (a.resp = OK and eventually (b.resp = OK and b.by in b.acc.joined))
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 2 AcceptReq, 1..11 steps expect 1
-- A member who did not join with it accepts a full invitation: success, and
-- the invitation stays full. 4 + 2.
run MemberAcceptsFullLink_tgt {
  some a: AcceptReq {
    a.acc in LiveInv and a.acc.uses = a.acc.limit
    a.by in a.acc.invGroup.members - a.acc.joined
    eventually (a.resp = OK and a.acc.uses = a.acc.limit)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 AcceptReq, 1..7 steps expect 1
-- A member accepts an unexpired invitation after its revoke commits: success.
-- 2 + 4 + 2.
run MemberAcceptsRevokedLink_tgt {
  some r: RevokeReq, a: AcceptReq {
    r.rev = a.acc and always a.acc not in Expired
    a.by in a.acc.invGroup.members
    eventually (r.resp = OK and eventually a.resp = OK)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 RevokeReq, exactly 1 AcceptReq, 1..9 steps expect 1
-- A limit-2 invitation admits two new members.
run LimitTwoAdmitsTwo_tgt {
  some disj a, b: AcceptReq {
    a.acc = b.acc and a.acc.limit = 2 and no a.acc.joined
    eventually (a.resp = OK and b.resp = OK and #a.acc.joined = 2)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 2 AcceptReq, 1..11 steps expect 1
-- A revoke waits for an accept that holds the invitation; the accept joins.
run RevokeWaitsForAccept_tgt {
  some r: RevokeReq, a: AcceptReq {
    r.rev = a.acc
    eventually a in blockers[r]
    eventually (a.resp = OK and r.resp = OK)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 RevokeReq, exactly 1 AcceptReq, 1..9 steps expect 1
-- After the revoke commits, an accept of the unexpired invitation gets 410.
run RevokedLinkRefused_tgt {
  some r: RevokeReq, a: AcceptReq {
    r.rev = a.acc and always a.acc not in Expired
    eventually (r.resp = OK and eventually a.resp = E410)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 RevokeReq, exactly 1 AcceptReq, 1..9 steps expect 1
-- A member who neither created the invitation nor owns the group gets 403.
run OthersRevokeRefused_tgt {
  some r: RevokeReq {
    r.by in r.rev.invGroup.members - r.rev.invGroup.owners - r.rev.creator
    eventually r.resp = E403
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, exactly 1 RevokeReq, 1..4 steps expect 1
-- DeleteGroup waits for an accept that holds KEY SHARE on the group row;
-- both succeed and the new member goes with the group.
run DeleteWaitsForAccept_tgt {
  some d: DeleteReq, a: AcceptReq {
    a.acc.invGroup = d.del and a.by not in d.del.members
    eventually a in blockers[d]
    eventually (a.resp = OK and d.resp = OK)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 1 Item, 1 Name, exactly 1 AcceptReq, exactly 1 DeleteReq, 1..10 steps expect 1
-- An accept waits for DeleteGroup, then finds no group row: 404.
run AcceptAfterDelete404_tgt {
  some d: DeleteReq, a: AcceptReq {
    a.acc.invGroup = d.del
    eventually d in blockers[a]
    eventually (d.resp = OK and a.resp = E404)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 1 Item, 1 Name, exactly 1 AcceptReq, exactly 1 DeleteReq, 1..10 steps expect 1
-- A stock item insert that passed RequireGroup before the delete committed
-- gets 404, and DeleteGroup succeeds.
run CreateItemAfterDelete404_tgt {
  some d: DeleteReq, c: CreateItemReq {
    c.newItem.itemGroup = d.del
    eventually (c.pc = S1 and d.pc != Done)
    eventually (d.resp = OK and c.resp = E404)
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 2 Item, 1 Name, exactly 1 CreateItemReq, exactly 1 DeleteReq, 1..8 steps expect 1
-- DeleteGroup removes a group with a second member, an invitation and a stock item.
run DeleteRemovesAll_tgt {
  some d: DeleteReq {
    some d.del.members - d.del.owners and some LiveInv & invGroup.(d.del) and some LiveItem & itemGroup.(d.del)
    eventually d.resp = OK
  }
} for 0 but 4 Int, 3 User, 1 Group, 2 Inv, 2 Item, 1 Name, exactly 1 DeleteReq, 1..6 steps expect 1
