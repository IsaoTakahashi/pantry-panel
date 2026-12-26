---- MODULE ActiveGroup ----
\* The active group (which group a tab shows) across the browser-wide cookie and
\* localStorage, the per-tab React state of AuthContext and useStockItems, the
\* speculative stock fetch, and the server's memberships (design.md D2-D5 of
\* the openspec change active-group-tla, Issue #319). Tabs are modeled in full;
\* the browser's other tabs are an environment that writes the cookie and signs
\* in and out (Other*). README.md maps every action to code.
EXTENDS Naturals, Sequences, TLC

CONSTANTS
    Tabs,                   \* the tabs modeled in full (model values, symmetric); every
                            \*   other tab is the environment Other* below
    None,                   \* model value: no account / group / request
    SignedInKeepsLoading,   \* SIGNED_IN leaves loading as it is (today); FALSE: sets it to true
                            \*   until loadGroups answers
    NoGuessFailureIsEmpty,  \* a failed /api/groups/me without a guess is applyGroups([]) (today);
                            \*   FALSE: unconfirmed as well, and AuthGuard waits
    UnconfirmedGroups,      \* a failed /api/groups/me with a guess leaves the groups unconfirmed
                            \*   (today, since #367); FALSE: applyGroups([]) as before #367
    KeepSavedWhenNoGroup,   \* applyGroups leaves cookie / localStorage when there is no group (today)
    SpeculativeRetry,       \* the retry effect: refetch once when the failed guess is confirmed (today)
    ConfirmedAtCatch,       \* the catch reads isGroupConfirmedRef when it runs (today);
                            \*   FALSE: the confirmation as of the fetch's start
    SkipIgnoresGroup,       \* the first run with a token skips the fetch whenever SSR gave
                            \*   initialItems (today); FALSE: only if they are effectiveGroupId's
    MaxAuth, MaxMember, MaxReload, MaxSwitch, MaxOther, MaxFail

Accounts == {"a", "b"}
Groups   == {"g1", "g2"}
\* The memberships at the start; Leave / Join / DeleteGroup reach the others.
InitMember == [acc \in Accounts |-> IF acc = "a" THEN {"g1"} ELSE {"g2"}]

TabSym == Permutations(Tabs)

AccOpt == Accounts \cup {None}
GrpOpt == Groups \cup {None}
Pages  == {"stock", "noGroup", "login"}

\* Deterministic gs[0]: the server answers in one fixed order.
First(gs) == CHOOSE g \in gs : TRUE

VARIABLES
    \* server
    member,         \* member[acc]: the groups the account belongs to
    \* browser-wide (shared by every tab)
    browserAccount, \* account of the Supabase session in storage, or None
    saved,          \* cookie pantry-panel-active-group = localStorage pantry-panel:active-group-id
    queue,          \* queue[t]: auth events broadcast to tab t, not yet handled
    \* per tab: AuthContext
    session,        \* account of the tab's session state, or None
    group,          \* confirmed group, or None
    initGid,        \* initialGroupId, or None
    groups,         \* the tab's groups list
    gAcc,           \* account whose real membership answer gave groups, or None
    unconf,         \* groupsUnconfirmed
    loading,
    gReq,           \* live loadGroups: None or [phase, ok, gs] (always for session[t]'s account)
    page,
    \* per tab: useStockItems (reset when StockItemsClient mounts)
    sReq,           \* live main fetch: None or [g, conf, st] (with session[t]'s token)
    shown,          \* group whose list is on screen, or None
    err,            \* the page error
    specFail,       \* speculativeFailureRef
    retry,          \* retryTick (one bit is enough)
    skipFirst,      \* SSR initialItems not consumed yet
    rtPending,      \* the Realtime channel has not reached SUBSCRIBED since the mount
    effKey,         \* deps of the main fetch effect as of its last run
    retryKey,       \* deps of the retry effect as of its last run
    \* ghost
    wrongPush,      \* AuthGuard pushed /no-group without a real empty answer for the session
    authLeft, memLeft, reloadLeft, switchLeft, otherLeft, failLeft

server  == <<member>>
browser == <<browserAccount, saved, queue>>
auth    == <<session, group, initGid, groups, gAcc, unconf, loading, gReq, page>>
stock   == <<sReq, shown, err, specFail, retry, skipFirst, rtPending, effKey, retryKey>>
budget  == <<authLeft, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>
vars    == <<server, browser, auth, stock, wrongPush, budget>>

Events   == [kind : {"in"}, acc : Accounts] \cup [kind : {"out"}, acc : {None}]
GReqs    == [phase : {"sent", "read"}, ok : BOOLEAN, gs : SUBSET Groups]
SReqs    == [g : Groups, conf : BOOLEAN, st : {"sent", "ok", "403", "fail"}]
MainKeys == [m : BOOLEAN, tok : BOOLEAN, g : GrpOpt, r : BOOLEAN]
RetryKeys == [m : BOOLEAN, c : BOOLEAN, g : GrpOpt]

TypeOK ==
    /\ member \in [Accounts -> SUBSET Groups]
    /\ browserAccount \in AccOpt
    /\ saved \in GrpOpt
    /\ \A t \in Tabs : queue[t] \in Seq(Events)
    /\ session \in [Tabs -> AccOpt]
    /\ group \in [Tabs -> GrpOpt]
    /\ initGid \in [Tabs -> GrpOpt]
    /\ groups \in [Tabs -> SUBSET Groups]
    /\ gAcc \in [Tabs -> AccOpt]
    /\ unconf \in [Tabs -> BOOLEAN]
    /\ loading \in [Tabs -> BOOLEAN]
    /\ gReq \in [Tabs -> GReqs \cup {None}]
    /\ page \in [Tabs -> Pages]
    /\ sReq \in [Tabs -> SReqs \cup {None}]
    /\ shown \in [Tabs -> GrpOpt]
    /\ err \in [Tabs -> BOOLEAN]
    /\ specFail \in [Tabs -> GrpOpt]
    /\ retry \in [Tabs -> BOOLEAN]
    /\ skipFirst \in [Tabs -> BOOLEAN]
    /\ rtPending \in [Tabs -> BOOLEAN]
    /\ effKey \in [Tabs -> MainKeys]
    /\ retryKey \in [Tabs -> RetryKeys]
    /\ wrongPush \in BOOLEAN

\* --- derived state --------------------------------------------------------------

\* StockItemsClient: effectiveGroupId = group?.groupId ?? initialGroupId.
EffG(t) == IF group[t] # None THEN group[t] ELSE initGid[t]
Confirmed(t) == group[t] # None
\* Mounted, getSession() not resolved yet (loading only goes back to TRUE on a reload).
Booting(t) == loading[t] /\ session[t] = None

MainDeps(t)  == [m |-> TRUE, tok |-> session[t] # None, g |-> EffG(t), r |-> retry[t]]
RetryDeps(t) == [m |-> TRUE, c |-> Confirmed(t), g |-> EffG(t)]
MountMain    == [m |-> FALSE, tok |-> FALSE, g |-> None, r |-> FALSE]
MountRetry   == [m |-> FALSE, c |-> FALSE, g |-> None]

\* The tab's last real answer says the session's account belongs to no group.
KnownEmpty(t) == gAcc[t] = session[t] /\ session[t] # None /\ groups[t] = {}

\* AuthGuard's effect would push /no-group.
GuardPush(t) ==
    /\ page[t] = "stock"
    /\ ~loading[t]
    /\ ~(unconf[t] /\ (initGid[t] # None \/ ~NoGuessFailureIsEmpty))
    /\ session[t] # None
    /\ group[t] = None

\* login/page.tsx: !loading && session -> router.push("/stock-items").
LoginPush(t) == page[t] = "login" /\ ~loading[t] /\ session[t] # None

\* A render whose effects have not run yet. React commits and runs the effects
\* before the tab handles its next callback (a response, an auth event, a
\* click), so the tab's callbacks below wait for ~Pending(t) and read refs
\* that the last render updated.
Pending(t) ==
    \/ page[t] = "stock" /\ (effKey[t] # MainDeps(t) \/ retryKey[t] # RetryDeps(t) \/ GuardPush(t))
    \/ LoginPush(t)

\* --- helpers ----------------------------------------------------------------------

\* A request always runs with the token of the tab's session: SIGNED_OUT and
\* SIGNED_IN supersede a live loadGroups (loadSeqRef), and they change
\* hasAccessToken, so the commit that follows cancels a live main fetch before
\* the tab can handle its response. A request therefore never outlives a change
\* of session[t], and the model keeps no account in it.
Send == [phase |-> "sent", ok |-> FALSE, gs |-> {}]

\* What the server renders into initialItems for a /stock-items request:
\* getInitialStockItems() fetches the cookie's group with the session cookie;
\* any failure (403, network, no cookie) is null.
SSRShown(acc) ==
    IF acc # None /\ saved # None /\ saved \in member[acc] THEN {saved, None} ELSE {None}

\* StockItemsClient mounts (or unmounts: the values no longer matter).
MountStock(t, s) ==
    /\ sReq' = [sReq EXCEPT ![t] = None]
    /\ shown' = [shown EXCEPT ![t] = s]
    /\ err' = [err EXCEPT ![t] = FALSE]
    /\ specFail' = [specFail EXCEPT ![t] = None]
    /\ retry' = [retry EXCEPT ![t] = FALSE]
    /\ skipFirst' = [skipFirst EXCEPT ![t] = (s # None)]
    /\ rtPending' = [rtPending EXCEPT ![t] = TRUE]
    /\ effKey' = [effKey EXCEPT ![t] = MountMain]
    /\ retryKey' = [retryKey EXCEPT ![t] = MountRetry]

Unmount(t) == MountStock(t, None)

\* A fresh AuthProvider (a page load). initialGroupId = SSR cookie ?? localStorage.
FreshAuth(t, p) ==
    /\ session' = [session EXCEPT ![t] = None]
    /\ group' = [group EXCEPT ![t] = None]
    /\ initGid' = [initGid EXCEPT ![t] = saved]
    /\ groups' = [groups EXCEPT ![t] = {}]
    /\ gAcc' = [gAcc EXCEPT ![t] = None]
    /\ unconf' = [unconf EXCEPT ![t] = FALSE]
    /\ loading' = [loading EXCEPT ![t] = TRUE]
    /\ gReq' = [gReq EXCEPT ![t] = None]
    /\ page' = [page EXCEPT ![t] = p]

Broadcast(e, except) ==
    queue' = [u \in Tabs |-> IF u \in except THEN queue[u] ELSE Append(queue[u], e)]

\* applyGroups(gs). real: gs is the server's answer (not the [] of a failure).
ApplyGroups(t, gs, real) ==
    LET active == IF saved \in gs THEN saved ELSE IF gs # {} THEN First(gs) ELSE None
    IN  /\ groups' = [groups EXCEPT ![t] = gs]
        /\ gAcc' = [gAcc EXCEPT ![t] = IF real THEN session[t] ELSE None]
        /\ group' = [group EXCEPT ![t] = active]
        /\ initGid' = [initGid EXCEPT ![t] = active]
        /\ saved' = IF active # None THEN active
                    ELSE IF KeepSavedWhenNoGroup THEN saved ELSE None

\* SIGNED_OUT in onAuthStateChange (and the same clearing inside signOut()).
SignedOutState(t) ==
    /\ session' = [session EXCEPT ![t] = None]
    /\ gReq' = [gReq EXCEPT ![t] = None]           \* loadSeqRef++
    /\ groups' = [groups EXCEPT ![t] = {}]
    /\ gAcc' = [gAcc EXCEPT ![t] = None]
    /\ group' = [group EXCEPT ![t] = None]
    /\ unconf' = [unconf EXCEPT ![t] = FALSE]
    /\ loading' = [loading EXCEPT ![t] = FALSE]

\* --- environment (bounded) ---------------------------------------------------------

Leave(acc, g) ==
    /\ memLeft > 0 /\ g \in member[acc]
    /\ member' = [member EXCEPT ![acc] = @ \ {g}]
    /\ memLeft' = memLeft - 1
    /\ UNCHANGED <<browser, auth, stock, wrongPush, authLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

DeleteGroup(g) ==
    /\ memLeft > 0 /\ \E acc \in Accounts : g \in member[acc]
    /\ member' = [acc \in Accounts |-> member[acc] \ {g}]
    /\ memLeft' = memLeft - 1
    /\ UNCHANGED <<browser, auth, stock, wrongPush, authLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

Join(acc, g) ==
    /\ memLeft > 0 /\ g \notin member[acc]
    /\ member' = [member EXCEPT ![acc] = @ \cup {g}]
    /\ memLeft' = memLeft - 1
    /\ UNCHANGED <<browser, auth, stock, wrongPush, authLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* A page load of the app. Without a session cookie /stock-items redirects to
\* /login (authRedirects.ts). The new page's subscription starts empty.
Reload(t) ==
    /\ reloadLeft > 0
    /\ reloadLeft' = reloadLeft - 1
    /\ queue' = [queue EXCEPT ![t] = <<>>]
    /\ IF browserAccount = None
       THEN FreshAuth(t, "login") /\ Unmount(t)
       ELSE FreshAuth(t, "stock") /\ \E s \in SSRShown(browserAccount) : MountStock(t, s)
    /\ UNCHANGED <<server, browserAccount, saved, wrongPush, authLeft, memLeft, switchLeft, otherLeft, failLeft>>

\* switchGroup(groupId): a group from the tab's (possibly stale) groups list.
Switch(t, g) ==
    /\ switchLeft > 0
    /\ page[t] = "stock" /\ session[t] # None /\ ~Pending(t)
    /\ g \in groups[t] /\ g # group[t]
    /\ switchLeft' = switchLeft - 1
    /\ group' = [group EXCEPT ![t] = g]
    /\ initGid' = [initGid EXCEPT ![t] = g]
    /\ saved' = g
    /\ UNCHANGED <<server, browserAccount, queue, session, groups, gAcc, unconf, loading, gReq, page,
                   stock, wrongPush, authLeft, memLeft, reloadLeft, otherLeft, failLeft>>

\* signOut() in tab t: auth-js removes the session and broadcasts SIGNED_OUT;
\* the tab clears its state, initialGroupId, cookie and localStorage, then
\* router.replace("/login").
SignOut(t) ==
    /\ authLeft > 0
    /\ page[t] \in {"stock", "noGroup"} /\ session[t] # None /\ ~Pending(t)
    /\ authLeft' = authLeft - 1
    /\ browserAccount' = None
    /\ Broadcast([kind |-> "out", acc |-> None], {t})
    /\ SignedOutState(t)
    /\ initGid' = [initGid EXCEPT ![t] = None]
    /\ saved' = None
    /\ page' = [page EXCEPT ![t] = "login"]
    /\ Unmount(t)
    /\ UNCHANGED <<server, wrongPush, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* Google sign-in from tab t (/login, or the AuthGuard prompt's link to it).
\* /login redirects when a session exists, so only from no session. The OAuth
\* round trip reloads tab t onto /stock-items; its client init recovers the
\* session and broadcasts SIGNED_IN to the other tabs.
SignIn(t, acc) ==
    /\ authLeft > 0
    /\ browserAccount = None /\ session[t] = None /\ ~Booting(t)
    /\ page[t] \in {"stock", "login"}
    /\ authLeft' = authLeft - 1
    /\ browserAccount' = acc
    /\ queue' = [u \in Tabs |-> IF u = t THEN <<>> ELSE Append(queue[u], [kind |-> "in", acc |-> acc])]
    /\ FreshAuth(t, "stock")
    /\ \E s \in SSRShown(acc) : MountStock(t, s)
    /\ UNCHANGED <<server, saved, wrongPush, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* auth-js drops the session on its own (refresh token revoked or expired) and
\* broadcasts SIGNED_OUT. Nobody clears the cookie or localStorage.
SessionLost ==
    /\ authLeft > 0 /\ browserAccount # None
    /\ authLeft' = authLeft - 1
    /\ browserAccount' = None
    /\ Broadcast([kind |-> "out", acc |-> None], {})
    /\ UNCHANGED <<server, saved, auth, stock, wrongPush, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* Other tabs of the browser, which touch the modeled tabs only through the
\* cookie / localStorage, the shared Supabase session and its broadcasts.
\* Their applyGroups / switchGroup write some group (any group: their lists
\* may be stale), or clear the value (applyGroups with an empty list once
\* the no-group fix lands; None covers that too).
OtherWrite(g) ==
    /\ otherLeft > 0
    /\ otherLeft' = otherLeft - 1
    /\ saved' = g
    /\ UNCHANGED <<server, browserAccount, queue, auth, stock, wrongPush,
                   authLeft, memLeft, reloadLeft, switchLeft, failLeft>>

\* signOut() in another tab: clears the cookie and localStorage, broadcasts SIGNED_OUT.
OtherSignOut ==
    /\ authLeft > 0 /\ browserAccount # None
    /\ authLeft' = authLeft - 1
    /\ browserAccount' = None
    /\ saved' = None
    /\ Broadcast([kind |-> "out", acc |-> None], {})
    /\ UNCHANGED <<server, auth, stock, wrongPush, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* Google sign-in in another tab; its page load broadcasts SIGNED_IN.
OtherSignIn(acc) ==
    /\ authLeft > 0 /\ browserAccount = None
    /\ authLeft' = authLeft - 1
    /\ browserAccount' = acc
    /\ Broadcast([kind |-> "in", acc |-> acc], {})
    /\ UNCHANGED <<server, saved, auth, stock, wrongPush, memLeft, reloadLeft, switchLeft, otherLeft, failLeft>>

\* --- AuthContext -------------------------------------------------------------------

\* getSession() resolves (with the duplicate INITIAL_SESSION / SIGNED_IN of the
\* same token deduped by loadedTokenRef): acceptSession -> loadGroups.
Boot(t) ==
    /\ Booting(t) /\ ~Pending(t)
    /\ queue' = [queue EXCEPT ![t] = <<>>]
    /\ IF browserAccount # None
       THEN /\ session' = [session EXCEPT ![t] = browserAccount]
            /\ gReq' = [gReq EXCEPT ![t] = Send]
            /\ UNCHANGED loading
       ELSE /\ loading' = [loading EXCEPT ![t] = FALSE]
            /\ UNCHANGED <<session, gReq>>
    /\ UNCHANGED <<server, browserAccount, saved, group, initGid, groups, gAcc, unconf, page,
                   stock, wrongPush, budget>>

\* onAuthStateChange, one broadcast event in order. SIGNED_IN carries a new
\* token: acceptSession -> loadGroups (a new seq supersedes a live one).
Deliver(t) ==
    /\ ~Booting(t) /\ queue[t] # <<>> /\ ~Pending(t)
    /\ LET e == Head(queue[t]) IN
       /\ queue' = [queue EXCEPT ![t] = Tail(@)]
       /\ IF e.kind = "out"
          THEN SignedOutState(t)
          ELSE /\ session' = [session EXCEPT ![t] = e.acc]
               /\ gReq' = [gReq EXCEPT ![t] = Send]
               /\ loading' = IF SignedInKeepsLoading THEN loading ELSE [loading EXCEPT ![t] = TRUE]
               /\ UNCHANGED <<groups, gAcc, group, unconf>>
    /\ UNCHANGED <<server, browserAccount, saved, initGid, page, stock, wrongPush, budget>>

\* TOKEN_REFRESHED (sliding refresh, or another tab's refresh broadcast):
\* acceptSession with a new token -> loadGroups. Unbounded and fair.
Rotate(t) ==
    /\ session[t] # None /\ session[t] = browserAccount
    /\ queue[t] = <<>> /\ gReq[t] = None /\ ~Booting(t) /\ ~Pending(t)
    /\ gReq' = [gReq EXCEPT ![t] = Send]
    /\ UNCHANGED <<server, browser, session, group, initGid, groups, gAcc, unconf, loading, page,
                   stock, wrongPush, budget>>

\* The unconfirmed-groups effect: online / visible -> loadGroups(force).
Online(t) ==
    /\ unconf[t] /\ session[t] # None /\ gReq[t] = None /\ ~Pending(t)
    /\ gReq' = [gReq EXCEPT ![t] = Send]
    /\ UNCHANGED <<server, browser, session, group, initGid, groups, gAcc, unconf, loading, page,
                   stock, wrongPush, budget>>

\* GET /api/groups/me reads the memberships (403/404 are [] too: no member).
GRead(t) ==
    /\ gReq[t] # None /\ gReq[t].phase = "sent"
    /\ \/ /\ gReq' = [gReq EXCEPT ![t] = [@ EXCEPT !.phase = "read", !.ok = TRUE,
                                                     !.gs = member[session[t]]]]
          /\ UNCHANGED failLeft
       \/ /\ failLeft > 0
          /\ failLeft' = failLeft - 1
          /\ gReq' = [gReq EXCEPT ![t] = [@ EXCEPT !.phase = "read", !.ok = FALSE]]
    /\ UNCHANGED <<server, browser, session, group, initGid, groups, gAcc, unconf, loading, page,
                   stock, wrongPush, authLeft, memLeft, reloadLeft, switchLeft, otherLeft>>

\* loadGroups after the await (seq is current: superseded requests are gone).
GRespond(t) ==
    /\ gReq[t] # None /\ gReq[t].phase = "read" /\ ~Pending(t)
    /\ gReq' = [gReq EXCEPT ![t] = None]
    /\ loading' = [loading EXCEPT ![t] = FALSE]
    /\ IF ~gReq[t].ok /\ (IF initGid[t] # None THEN UnconfirmedGroups ELSE ~NoGuessFailureIsEmpty)
       THEN /\ unconf' = [unconf EXCEPT ![t] = TRUE]
            /\ UNCHANGED <<groups, gAcc, group, initGid, saved>>
       ELSE /\ unconf' = [unconf EXCEPT ![t] = FALSE]
            /\ ApplyGroups(t, gReq[t].gs, gReq[t].ok)
    /\ UNCHANGED <<server, browserAccount, queue, session, page, stock, wrongPush, budget>>

\* --- effects of one commit ---------------------------------------------------------

\* The main fetch effect of useStockItems: its cleanup cancels the live fetch.
MainEffect(t) ==
    LET tok == session[t] # None
        g   == EffG(t)
    IN  IF ~tok \/ g = None
        THEN [req |-> None, skip |-> skipFirst[t], spec |-> specFail[t], err |-> err[t]]
        ELSE IF skipFirst[t] /\ (SkipIgnoresGroup \/ shown[t] = g)
        THEN [req |-> None, skip |-> FALSE, spec |-> specFail[t], err |-> err[t]]
        ELSE [req  |-> [g |-> g, conf |-> ~ConfirmedAtCatch /\ Confirmed(t), st |-> "sent"],
              skip |-> FALSE,
              spec |-> IF specFail[t] # g THEN None ELSE specFail[t],
              err  |-> FALSE]

\* One React commit of tab t: AuthGuard's effect (a child, so first), then
\* useStockItems' main fetch effect and retry effect, each if its deps changed.
\* login/page.tsx's push mounts StockItemsClient (RSC render of /stock-items).
Commit(t) ==
    /\ Pending(t)
    /\ IF page[t] = "login"
       THEN /\ page' = [page EXCEPT ![t] = "stock"]
            /\ \E s \in SSRShown(browserAccount) : MountStock(t, s)
            /\ UNCHANGED wrongPush
       ELSE IF GuardPush(t)
       THEN /\ page' = [page EXCEPT ![t] = "noGroup"]
            /\ wrongPush' = (wrongPush \/ ~KnownEmpty(t))
            /\ Unmount(t)
       ELSE LET runMain == effKey[t] # MainDeps(t)
                m       == IF runMain THEN MainEffect(t)
                           ELSE [req |-> sReq[t], skip |-> skipFirst[t], spec |-> specFail[t], err |-> err[t]]
                g       == EffG(t)
                fire    == /\ SpeculativeRetry
                           /\ retryKey[t] # RetryDeps(t)
                           /\ Confirmed(t) /\ g # None /\ m.spec = g
            IN  /\ sReq' = [sReq EXCEPT ![t] = m.req]
                /\ skipFirst' = [skipFirst EXCEPT ![t] = m.skip]
                /\ err' = [err EXCEPT ![t] = m.err]
                /\ specFail' = [specFail EXCEPT ![t] = IF fire THEN None ELSE m.spec]
                /\ retry' = [retry EXCEPT ![t] = IF fire THEN ~@ ELSE @]
                /\ effKey' = [effKey EXCEPT ![t] = MainDeps(t)]
                /\ retryKey' = [retryKey EXCEPT ![t] = RetryDeps(t)]
                /\ UNCHANGED <<shown, rtPending, page, wrongPush>>
    /\ UNCHANGED <<server, browser, session, group, initGid, groups, gAcc, unconf, loading, gReq, budget>>

\* --- the main fetch -----------------------------------------------------------------

\* GET /api/stock-items: jwtGroupMW lets a member through, else 403.
SRead(t) ==
    /\ sReq[t] # None /\ sReq[t].st = "sent" /\ session[t] # None
    /\ \/ /\ sReq' = [sReq EXCEPT ![t].st = IF sReq[t].g \in member[session[t]] THEN "ok" ELSE "403"]
          /\ UNCHANGED failLeft
       \/ /\ failLeft > 0
          /\ failLeft' = failLeft - 1
          /\ sReq' = [sReq EXCEPT ![t].st = "fail"]
    /\ UNCHANGED <<server, browser, auth, shown, err, specFail, retry, skipFirst, rtPending, effKey, retryKey,
                   wrongPush, authLeft, memLeft, reloadLeft, switchLeft, otherLeft>>

\* The fetch's then / catch (not cancelled: a cancelled one is gone).
\* r.g is the effect's effectiveGroupId; applyFetched compares it with the ref.
SRespond(t) ==
    LET r         == sReq[t]
        confirmed == IF ConfirmedAtCatch THEN Confirmed(t) ELSE r.conf
    IN
    /\ r # None /\ r.st # "sent" /\ ~Pending(t)
    /\ sReq' = [sReq EXCEPT ![t] = None]
    /\ IF r.st = "ok"
       THEN /\ shown' = [shown EXCEPT ![t] = IF r.g = EffG(t) THEN r.g ELSE @]
            /\ specFail' = [specFail EXCEPT ![t] = IF @ = r.g THEN None ELSE @]
            /\ UNCHANGED <<err, gReq>>
       ELSE IF confirmed
       THEN /\ err' = [err EXCEPT ![t] = TRUE]
            /\ UNCHANGED <<shown, specFail, gReq>>
       ELSE /\ specFail' = [specFail EXCEPT ![t] = r.g]
            \* 403: onAccessDenied -> refreshGroup -> loadGroups(force) if a session.
            /\ gReq' = IF r.st = "403" /\ session[t] # None
                       THEN [gReq EXCEPT ![t] = Send]
                       ELSE gReq
            /\ UNCHANGED <<shown, err>>
    /\ UNCHANGED <<server, browser, session, group, initGid, groups, gAcc, unconf, loading, page,
                   retry, skipFirst, rtPending, effKey, retryKey, wrongPush, budget>>

\* useStockItemsRealtime: SUBSCRIBED -> handleRealtimeChange fetches the latest
\* effectiveGroupId with the latest token; applyFetched shows it, a failure is
\* swallowed. One SUBSCRIBED per mount (reconnects are not modeled); the fetch
\* is one atomic step. Applied, its fetchId is newer than a live main fetch, so
\* that fetch's success would be dropped and its failure swallowed: it is gone.
RtSubscribed(t) ==
    LET g  == EffG(t)
        ok == session[t] # None /\ g # None /\ g \in member[session[t]]
    IN
    /\ page[t] = "stock" /\ rtPending[t] /\ ~Pending(t)
    /\ rtPending' = [rtPending EXCEPT ![t] = FALSE]
    /\ IF ok
       THEN \/ /\ shown' = [shown EXCEPT ![t] = g]
               /\ sReq' = [sReq EXCEPT ![t] = None]
               /\ UNCHANGED failLeft
            \/ /\ failLeft > 0
               /\ failLeft' = failLeft - 1
               /\ UNCHANGED <<shown, sReq>>
       ELSE UNCHANGED <<shown, sReq, failLeft>>
    /\ UNCHANGED <<server, browser, auth, err, specFail, retry, skipFirst, effKey, retryKey,
                   wrongPush, authLeft, memLeft, reloadLeft, switchLeft, otherLeft>>

\* --- spec ---------------------------------------------------------------------------

Init ==
    /\ member = InitMember
    /\ browserAccount = "a"
    /\ saved \in GrpOpt
    /\ queue = [t \in Tabs |-> <<>>]
    /\ session = [t \in Tabs |-> None]
    /\ group = [t \in Tabs |-> None]
    /\ initGid = [t \in Tabs |-> saved]
    /\ groups = [t \in Tabs |-> {}]
    /\ gAcc = [t \in Tabs |-> None]
    /\ unconf = [t \in Tabs |-> FALSE]
    /\ loading = [t \in Tabs |-> TRUE]
    /\ gReq = [t \in Tabs |-> None]
    /\ page = [t \in Tabs |-> "stock"]
    /\ sReq = [t \in Tabs |-> None]
    /\ shown \in [Tabs -> SSRShown(browserAccount)]
    /\ err = [t \in Tabs |-> FALSE]
    /\ specFail = [t \in Tabs |-> None]
    /\ retry = [t \in Tabs |-> FALSE]
    /\ skipFirst = [t \in Tabs |-> shown[t] # None]
    /\ rtPending = [t \in Tabs |-> TRUE]
    /\ effKey = [t \in Tabs |-> MountMain]
    /\ retryKey = [t \in Tabs |-> MountRetry]
    /\ wrongPush = FALSE
    /\ authLeft = MaxAuth
    /\ memLeft = MaxMember
    /\ reloadLeft = MaxReload
    /\ switchLeft = MaxSwitch
    /\ otherLeft = MaxOther
    /\ failLeft = MaxFail

Env ==
    \/ \E acc \in Accounts, g \in Groups : Leave(acc, g) \/ Join(acc, g)
    \/ \E g \in Groups : DeleteGroup(g)
    \/ \E t \in Tabs : Reload(t) \/ SignOut(t) \/ (\E g \in Groups : Switch(t, g))
    \/ \E t \in Tabs, acc \in Accounts : SignIn(t, acc)
    \/ SessionLost
    \/ \E g \in GrpOpt : OtherWrite(g)
    \/ OtherSignOut
    \/ \E acc \in Accounts : OtherSignIn(acc)

Tab(t) ==
    \/ Boot(t) \/ Deliver(t) \/ Rotate(t) \/ Online(t) \/ GRead(t) \/ GRespond(t)
    \/ Commit(t) \/ SRead(t) \/ SRespond(t) \/ RtSubscribed(t)

Next == Env \/ \E t \in Tabs : Tab(t)

\* Every in-flight step, effect, event delivery, the online reload and token
\* rotation eventually happen. The environment gets no fairness.
Fairness ==
    \A t \in Tabs :
        /\ WF_vars(Boot(t)) /\ WF_vars(Deliver(t)) /\ WF_vars(Rotate(t)) /\ WF_vars(Online(t))
        /\ WF_vars(GRead(t)) /\ WF_vars(GRespond(t))
        /\ WF_vars(Commit(t)) /\ WF_vars(SRead(t)) /\ WF_vars(SRespond(t))
        /\ WF_vars(RtSubscribed(t))

Spec == Init /\ [][Next]_vars /\ Fairness

\* --- properties ---------------------------------------------------------------------

\* A confirmed group comes from the current account's latest membership answer:
\* another account's group never becomes the confirmed group.
NoStaleConfirmed ==
    \A t \in Tabs : group[t] # None => (gAcc[t] = session[t] /\ group[t] \in groups[t])

\* Nothing in flight or pending for the tab.
Settled(t) ==
    /\ page[t] = "stock" /\ ~Booting(t)
    /\ sReq[t] = None /\ gReq[t] = None /\ queue[t] = <<>> /\ ~rtPending[t]
    /\ ~Pending(t)

\* Settled and confirmed: the confirmed group's list is on screen, or the error is.
ConfirmedFailureShown ==
    \A t \in Tabs : (Settled(t) /\ group[t] # None) => (shown[t] = group[t] \/ err[t])

\* AuthGuard sends the tab to /no-group only on a real, empty answer for its session.
NoWrongNoGroup == ~wrongPush

GroupOK(t) ==
    session[t] # None =>
        \/ group[t] \in member[session[t]]
        \/ member[session[t]] = {} /\ group[t] = None

SavedOK == browserAccount # None => saved \in member[browserAccount] \cup {None}

\* Once the bounded events stop, every tab's group settles on the current
\* memberships, and so does the saved id.
GroupConverges == <>[](\A t \in Tabs : GroupOK(t))
SavedConverges == <>[]SavedOK

====
