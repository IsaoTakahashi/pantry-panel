module lib/groupdata

-- Shared part of the group data model (Issue #320): the tables, their keys and
-- foreign keys, the public API roles' privileges and RLS, Go API RequireGroup,
-- the row locks that operations take, and the properties. Current.als (the
-- code today) and Target.als (the spec decided in #320, implemented by #431)
-- open this module and define the operations' stages and the traces.
-- README.md maps every part to the code.

---------------------------------------------------------------------------
-- Ids. A row's id never changes and is never reused (UUIDs).
---------------------------------------------------------------------------

sig User {}
sig Name {}

-- groups (005). A group exists while it is in LiveGroup.
sig Group {
  -- group_members (005): PK (group_id, user_id), so one row per pair. owners
  -- is the rows whose role is 'owner'.
  var members: set User,
  var owners: set User,
  -- Row locks on the group row. gExcl: FOR UPDATE strength (DELETE, SELECT
  -- ... FOR UPDATE). gShare: FOR KEY SHARE, which a foreign key check of an
  -- INSERT into a referencing table takes, and SELECT ... FOR KEY SHARE.
  -- The two conflict; KEY SHARE does not conflict with KEY SHARE.
  var gExcl: lone Req,
  var gShare: set Req
}
var sig LiveGroup in Group {}

-- invitations (005). invGroup and creator are static columns.
sig Inv {
  invGroup: one Group,
  creator: one User,
  -- The join limit of #431 (1 to 10, default 1). The code today has no limit
  -- column; Current reads this as the limit the spec would give the link.
  limit: one Int,
  var uses: lone Int,      -- use_count
  -- Ghost: users who became members by accepting this invitation (a new
  -- group_members row). Not a column.
  var joined: set User,
  -- Row lock on the invitation row (SELECT ... FOR UPDATE, UPDATE, DELETE).
  var invLock: lone Req
}
var sig LiveInv in Inv {}
var sig Revoked in Inv {}   -- #431's revoked column; always empty in Current
var sig Expired in Inv {}   -- expires_at < now()

-- stock_items (001, 006, 008, 011). group_id is NOT NULL and references
-- groups with NO ACTION (no ON DELETE clause).
sig Item {
  itemGroup: one Group,
  itemName: one Name
}
var sig LiveItem in Item {}

-- The limit abstraction: a violation of the limit needs limit + 1 joins, so
-- limits 1 and 2 with three users show the same races as 1 to 10.
fact Limits { all i: Inv | i.limit in 1 + 2 }

---------------------------------------------------------------------------
-- Requests. Each request runs once, one stage per step, from S0 to Done.
---------------------------------------------------------------------------

abstract sig PC {}
one sig S0, S1, S2, S3, Done extends PC {}

-- HTTP responses. E500 is any error the handler does not map (pgx error).
abstract sig Resp {}
one sig OK, E403, E404, E409, E410, E500 extends Resp {}

abstract sig Req {
  by: one User,
  var pc: one PC,
  var resp: lone Resp
}
-- POST /api/groups
sig CreateGroupReq extends Req { newGroup: one Group }
-- POST /api/invitations (for the active group, newInv.invGroup)
sig CreateInvReq extends Req { newInv: one Inv }
-- POST /api/invitations/:token/accept
sig AcceptReq extends Req { acc: one Inv }
-- Revoking an invitation (#431). Current has no such endpoint.
sig RevokeReq extends Req { rev: one Inv }
-- DELETE /api/groups/:id
sig DeleteReq extends Req {
  del: one Group,
  -- stock_items rows the transaction's DELETE removed, not yet committed
  var doomed: set Item
}
-- POST /api/stock-items (for the active group, newItem.itemGroup)
sig CreateItemReq extends Req { newItem: one Item }

-- AcceptReqs whose INSERT INTO group_members added a row, not yet committed.
var sig PendingMember in AcceptReq {}

fact NewIds {
  -- A create request inserts a row whose id is fresh.
  all disj a, b: CreateGroupReq | a.newGroup != b.newGroup
  all disj a, b: CreateInvReq | a.newInv != b.newInv
  all disj a, b: CreateItemReq | a.newItem != b.newItem
  all r: CreateInvReq | r.newInv.creator = r.by
}

fun groupOf[r: Req]: Group {
  r in CreateGroupReq => r.newGroup else
  r in CreateInvReq => r.newInv.invGroup else
  r in AcceptReq => r.acc.invGroup else
  r in RevokeReq => r.rev.invGroup else
  r in DeleteReq => r.del else
  r.newItem.itemGroup
}

---------------------------------------------------------------------------
-- Initial state: any state the app could have reached (it satisfies every
-- property), with no request started and no lock held.
---------------------------------------------------------------------------

pred init {
  members.User + owners.User in LiveGroup
  owners in members
  all g: LiveGroup | some g.owners
  LiveInv.invGroup in LiveGroup
  all i: Inv | i not in LiveInv implies (no i.uses and no i.joined)
  -- The owner made the group; nobody joins it twice (no role changes).
  all i: LiveInv | i.joined in i.invGroup.(members - owners) and i.uses = #i.joined and #i.joined <= i.limit
  all disj i, j: LiveInv | no i.joined & j.joined
  no Revoked
  Expired in LiveInv
  LiveItem.itemGroup in LiveGroup
  uniqueNames
  no gExcl and no gShare and no invLock
  (all r: Req | r.pc = S0) and no resp
  no PendingMember and no doomed
  -- (no X & Y, not X not in Y: `none not in Y` is false)
  no CreateGroupReq.newGroup & (LiveGroup + members.User)
  no CreateInvReq.newInv & LiveInv
  no CreateItemReq.newItem & LiveItem
}

-- stock_items UNIQUE (name, group_id) (011)
pred uniqueNames {
  all disj a, b: LiveItem | a.itemGroup = b.itemGroup implies a.itemName != b.itemName
}

---------------------------------------------------------------------------
-- Frame conditions
---------------------------------------------------------------------------

pred keepGroups { LiveGroup' = LiveGroup and members' = members and owners' = owners }
pred keepInvs { LiveInv' = LiveInv and uses' = uses and joined' = joined and Revoked' = Revoked }
pred keepItems { LiveItem' = LiveItem }
pred keepLocks { gExcl' = gExcl and gShare' = gShare and invLock' = invLock }
pred keepData { keepGroups and keepInvs and keepItems and Expired' = Expired }

-- Every request other than rs keeps its stage, response and pending rows.
pred keepOthers[rs: set Req] {
  all s: Req - rs | s.pc' = s.pc and s.resp' = s.resp
  PendingMember' - rs = PendingMember - rs
  all d: DeleteReq - rs | d.doomed' = d.doomed
}

-- r moves to stage p and keeps its pending rows.
pred advance[r: Req, p: PC] {
  r.pc' = p and no r.resp'
  r in PendingMember' iff r in PendingMember
  r in DeleteReq implies r.doomed' = r.doomed
}

-- r ends with response x: COMMIT or ROLLBACK releases its locks; pending rows
-- that the caller does not apply are dropped (ROLLBACK).
pred finish[r: Req, x: Resp] {
  r.pc' = Done and r.resp' = x
  r not in PendingMember'
  r in DeleteReq implies no r.doomed'
  gExcl' = gExcl - Group->r
  gShare' = gShare - Group->r
  invLock' = invLock - Inv->r
}

-- A step that ends r with x and changes no table (an error, a ROLLBACK).
pred fail[r: Req, x: Resp] { finish[r, x] and keepData and keepOthers[r] }

-- Locks other requests hold that r must wait for.
fun exclOthers[r: Req, g: Group]: set Req { g.gExcl - r }
fun shareOthers[r: Req, g: Group]: set Req { g.gShare - r }
fun invLockOthers[r: Req, is: set Inv]: set Req { is.invLock - r }
-- INSERT ... ON CONFLICT DO NOTHING waits for another transaction's
-- uncommitted insert of the same (group_id, user_id).
fun samePkOthers[r: AcceptReq]: set Req {
  { s: PendingMember - r | s.acc.invGroup = r.acc.invGroup and s.by = r.by }
}
-- INSERT INTO stock_items waits for a transaction that deleted a row with the
-- same (name, group_id) and has not committed (the unique index check).
fun sameNameDoomers[r: CreateItemReq]: set Req {
  { d: DeleteReq | some i: d.doomed | i.itemGroup = r.newItem.itemGroup and i.itemName = r.newItem.itemName }
}

---------------------------------------------------------------------------
-- Operation parts the two models share
---------------------------------------------------------------------------

-- POST /api/groups: one transaction, INSERT groups then INSERT group_members
-- (role owner), COMMIT. Nothing it touches is visible before COMMIT, so it
-- is one step.
pred createGroup[r: CreateGroupReq] {
  r.pc = S0
  LiveGroup' = LiveGroup + r.newGroup
  members' = members + r.newGroup->r.by
  owners' = owners + r.newGroup->r.by
  keepInvs and keepItems and Expired' = Expired
  finish[r, OK] and keepOthers[r]
}

-- RequireGroup (middleware/auth.go): FindMembershipsByUserID, an autocommit
-- SELECT before the handler. 403 unless the user is a member of the active
-- group (the JOIN on groups drops deleted groups; the FK makes it redundant).
pred requireGroup[u: User, g: Group] { g in LiveGroup and u in g.members }

-- The RequireGroup stage of a request on the active group g: 403 or go on.
pred requireGroupStage[r: Req, next: PC] {
  r.pc = S0
  requireGroup[r.by, groupOf[r]] implies (advance[r, next] and keepData and keepLocks and keepOthers[r])
  else fail[r, E403]
}

-- INSERT INTO stock_items, autocommit. The FK check takes KEY SHARE on the
-- group row until COMMIT, so a DELETE of the group row is either wholly
-- before it (the check then finds no row: 23503) or waits for it.
-- fkError is the response the handler gives 23503.
pred insertItem[r: CreateItemReq, fkError: Resp] {
  r.pc = S1
  no exclOthers[r, groupOf[r]] and no sameNameDoomers[r]
  let i = r.newItem, g = i.itemGroup {
    g not in LiveGroup implies fail[r, fkError]
    else (some j: LiveItem | j.itemGroup = g and j.itemName = i.itemName) implies fail[r, E409]
    else {
      LiveItem' = LiveItem + i
      keepGroups and keepInvs and Expired' = Expired
      finish[r, OK] and keepOthers[r]
    }
  }
}

-- INSERT INTO invitations, autocommit. Same FK reasoning as insertItem.
pred insertInvitation[r: CreateInvReq, fkError: Resp] {
  r.pc = S1
  no exclOthers[r, groupOf[r]]
  let i = r.newInv {
    i.invGroup not in LiveGroup implies fail[r, fkError]
    else {
      LiveInv' = LiveInv + i
      uses' = uses + i->0
      joined' = joined and Revoked' = Revoked
      keepGroups and keepItems and Expired' = Expired
      finish[r, OK] and keepOthers[r]
    }
  }
}

-- DELETE FROM stock_items WHERE group_id = $1 inside DeleteGroup's
-- transaction: locks and removes the committed rows of the group, which stay
-- visible to others until COMMIT.
pred deleteItemsStage[r: DeleteReq, next: PC] {
  no { d: DeleteReq - r | some d.doomed & itemGroup.(r.del) }
  r.pc' = next and no r.resp'
  r.doomed' = LiveItem & itemGroup.(r.del)
  keepData and keepLocks and keepOthers[r]
}

-- The end of DELETE FROM groups WHERE id = $1 and the COMMIT. The statement
-- has the group row (gExcl) and deleted it; at its end the ON DELETE CASCADE
-- triggers delete the group's group_members and invitations rows (each needs
-- the row lock), then the NO ACTION check on stock_items finds every
-- committed row that still references the group. One left (a row inserted
-- after deleteItemsStage) is 23503: the transaction rolls back and the
-- handler answers 500.
pred deleteGroupCommit[r: DeleteReq] {
  let g = r.del {
    no invLockOthers[r, LiveInv & invGroup.g]
    some (LiveItem & itemGroup.g) - r.doomed implies fail[r, E500]
    else {
      LiveGroup' = LiveGroup - g
      members' = members - g->User
      owners' = owners - g->User
      LiveInv' = LiveInv - invGroup.g
      uses' = uses and joined' = joined
      Revoked' = Revoked - invGroup.g
      Expired' = Expired - invGroup.g
      LiveItem' = LiveItem - r.doomed
      finish[r, OK] and keepOthers[r]
    }
  }
}

-- Time passes: an invitation's expires_at goes by.
pred expire[i: Inv] {
  i in LiveInv - Expired
  Expired' = Expired + i
  keepGroups and keepInvs and keepItems and keepLocks and keepOthers[none]
}

pred stutter { keepData and keepLocks and keepOthers[none] }

---------------------------------------------------------------------------
-- Public API roles, privileges and RLS (003, 007, 010, 012, 013)
---------------------------------------------------------------------------

abstract sig Role {}
-- anon and authenticated are Supabase's public API roles (REST, Realtime).
-- Backend is the Go API's connection role: it owns the tables and bypasses RLS.
one sig Anon, Authenticated, Backend extends Role {}

abstract sig Table {}
one sig GroupsT, MembersT, InvitationsT, StockItemsT, RenderTimingsT extends Table {}

abstract sig Op {}
one sig SelectOp, InsertOp, UpdateOp, DeleteOp, TruncateOp extends Op {}

one sig Acl {
  grant: Role -> Table -> Op,
  rls: set Table,                   -- tables with ROW LEVEL SECURITY enabled
  bypassRls: set Role,
  selectPolicy: Role -> Table,      -- a FOR SELECT policy exists
  writePolicy: Role -> Table -> Op  -- an INSERT/UPDATE/DELETE policy exists
}

-- What the migrations leave in place.
fact Migrations {
  -- Supabase grants anon and authenticated ALL on new public tables; 013
  -- revokes INSERT, UPDATE, DELETE, TRUNCATE on the five tables.
  Acl.grant = Backend->Table->Op + (Anon + Authenticated)->Table->SelectOp
  -- RLS: stock_items 003, group_members and invitations 007,
  -- render_timings 012, groups 013.
  Acl.rls = Table
  Acl.bypassRls = Backend
  -- SELECT policies for authenticated: stock_items and invitations 007
  -- (group_id in my groups), group_members 010 (user_id = auth.uid()). 007
  -- dropped 003's anon policy. groups and render_timings have none.
  Acl.selectPolicy = Authenticated->(StockItemsT + MembersT + InvitationsT)
  no Acl.writePolicy
}

-- Without RLS in the way, the role reads every row of t.
pred readsAll[r: Role, t: Table] {
  t->SelectOp in r.(Acl.grant) and (r in Acl.bypassRls or t not in Acl.rls)
}
-- The role reads t through t's SELECT policy.
pred readsByPolicy[r: Role, t: Table] {
  t->SelectOp in r.(Acl.grant) and t in Acl.rls and r not in Acl.bypassRls and r->t in Acl.selectPolicy
}

-- Rows of each table the role sees as user u (auth.uid() = u; anon has no uid,
-- and has no policy, so u does not matter for it).
fun seenGroups[r: Role, u: User]: set Group {
  readsAll[r, GroupsT] => LiveGroup else none
}
fun seenMembers[r: Role, u: User]: Group -> User {
  readsAll[r, MembersT] => members
  else readsByPolicy[r, MembersT] => members & Group->u   -- 010: user_id = auth.uid()
  else none->none
}
-- 007's subquery `SELECT group_id FROM group_members WHERE user_id = auth.uid()`
-- runs as the same role, so group_members' own RLS filters it.
fun policyGroups[r: Role, u: User]: set Group { (seenMembers[r, u] & Group->u).u }
fun seenItems[r: Role, u: User]: set Item {
  readsAll[r, StockItemsT] => LiveItem
  else readsByPolicy[r, StockItemsT] => LiveItem & itemGroup.(policyGroups[r, u])
  else none
}
fun seenInvs[r: Role, u: User]: set Inv {
  readsAll[r, InvitationsT] => LiveInv
  else readsByPolicy[r, InvitationsT] => LiveInv & invGroup.(policyGroups[r, u])
  else none
}

-- The role can change rows of t with op. TRUNCATE ignores RLS.
pred canWrite[r: Role, t: Table, op: Op] {
  op != SelectOp
  t->op in r.(Acl.grant)
  op = TruncateOp or r in Acl.bypassRls or t not in Acl.rls or r->t->op in Acl.writePolicy
}

-- Supabase Realtime sends an INSERT or UPDATE of a stock_items row to a
-- subscriber only when RLS lets the subscriber's role SELECT the row. DELETE
-- events are not modeled: Realtime cannot apply RLS to them, and on an RLS
-- table it sends every subscriber of the table the old primary key only.
pred realtimeDelivers[r: Role, u: User, i: Item] { i in seenItems[r, u] }

---------------------------------------------------------------------------
-- Properties
---------------------------------------------------------------------------

-- Committed rows never reference a group that does not exist.
pred RefIntegrity {
  always {
    members.User + owners.User in LiveGroup
    owners in members
    LiveInv.invGroup in LiveGroup
    LiveItem.itemGroup in LiveGroup
  }
}

pred UniqueItemNames { always uniqueNames }

-- The public API roles cannot change any of the five tables.
pred PublicCannotWrite {
  no r: Anon + Authenticated, t: Table, op: Op | canWrite[r, t, op]
}

-- The public API roles cannot read groups.
pred GroupsHidden { always all u: User | no seenGroups[Anon, u] + seenGroups[Authenticated, u] }

-- authenticated sees exactly the stock_items and invitations of the user's
-- groups and the user's own group_members rows; anon sees none of them.
pred RowsSeenByMembersOnly {
  always all u: User {
    seenItems[Authenticated, u] = LiveItem & itemGroup.(members.u)
    seenInvs[Authenticated, u] = LiveInv & invGroup.(members.u)
    seenMembers[Authenticated, u] = members & Group->u
    no seenItems[Anon, u] and no seenInvs[Anon, u] and no seenMembers[Anon, u]
  }
}

-- Realtime never sends a user a stock_items INSERT or UPDATE of a group the
-- user is not a member of (DELETE is the exception; see realtimeDelivers).
pred RealtimeOwnGroupsOnly {
  always all u: User, i: Item, r: Anon + Authenticated |
    realtimeDelivers[r, u, i] implies i.itemGroup in members.u
}

-- The Go API lets u work on group g's stock_items (RequireGroup) exactly when
-- RLS shows u g's stock_items.
pred RequireGroupMatchesRls {
  always all u: User, g: Group |
    requireGroup[u, g] iff (g in LiveGroup and g in policyGroups[Authenticated, u])
}

-- An invitation never adds more members than its limit.
pred LimitRespected { always all i: LiveInv | #i.joined <= i.limit }

-- use_count counts only the members an invitation added: accepting while
-- already a member does not use the invitation up.
pred UsesCountNewMembers { always all i: LiveInv | i.uses = #i.joined }

-- A user who is already a member of the invitation's group when the accept
-- request ends gets success, and the request changes neither the members nor
-- the invitation's use_count and joins, even when the link has expired, was
-- revoked or is full. (An accept of an invitation that does not exist is
-- 404 for anyone; a deleted group has no members.)
pred MemberAcceptNoop {
  all r: AcceptReq | always (
    (r.pc != Done and after r.pc = Done and r.acc in LiveInv and r.by in r.acc.invGroup.members) implies
      (after r.resp = OK and members' = members and r.acc.uses' = r.acc.uses and r.acc.joined' = r.acc.joined))
}

-- After a revoke request that was not refused (403) has finished, nobody
-- joins with that invitation.
pred RevokeStopsJoins {
  all r: RevokeReq, u: User |
    always ((r.pc = Done and r.resp != E403 and u not in r.rev.joined) implies always u not in r.rev.joined)
}

-- Only the invitation's creator and the group's owners revoke it.
pred RevokeByCreatorOrOwner {
  all r: RevokeReq |
    always ((r.pc != Done and after (r.pc = Done and r.resp = OK)) implies r.by in r.rev.creator + r.rev.invGroup.owners)
}

-- Every group has an owner.
pred OwnerExists { always all g: LiveGroup | some g.owners }

-- No request of the kind ends with a server error.
pred NoServerError[k: set Req] { always no (k & resp.E500) }

-- The state invariants, checked together on the general request mix.
pred Integrity { RefIntegrity and UniqueItemNames and OwnerExists }
pred AccessControl {
  PublicCannotWrite and GroupsHidden and RowsSeenByMembersOnly
  RealtimeOwnGroupsOnly and RequireGroupMatchesRls
}
