---- MODULE StockItemsSync ----
\* How the /stock-items list (useStockItems.ts) keeps `items` in step with the
\* DB (design.md D1-D4 of the openspec change stock-items-sync-tla). The list
\* is the set of committed writes it reflects; a write is never looked at by
\* value. README.md maps every action to code.

EXTENDS Naturals, FiniteSets

CONSTANTS
    MaxRemote,      \* writes by other devices in one behavior
    MaxMutations,   \* own create / save / delete / image changes
    MaxToggles,     \* own want-to-buy toggles
    Guard,          \* which fetch responses applyFetched drops:
                    \*   "shared"  one sequence for every fetch and applyLocal;
                    \*             drop a response older than the last applied
                    \*             (the code today, since #367)
                    \*   "none"    drop nothing (before #367, Issue #338)
                    \*   "perPath" every fetch kind compares with its own
                    \*             last applied (the option not taken)
    RefetchAfterToggleFailure,  \* TRUE since #389: refetch after the revert
    OverwriteNewer, \* TRUE as the code is (#415): applyLocal puts the item's
                    \* row as of the write on screen, undoing later writes to
                    \* the item already shown. FALSE: it never undoes them
    OptimisticOverride, \* TRUE since #419 / #428: while a toggle is pending,
                    \* applyFetched and applyLocal replace the item's
                    \* wantToBuy with the clicked value (withOptimisticWantToBuy)
    MaskNewer,      \* with OptimisticOverride, TRUE as the code is (#435):
                    \* the replaced value can hide a write to the item that
                    \* committed after the toggle's own write. FALSE: it never does
    RefetchIfFetchApplied  \* TRUE since #415: applyLocal also refetches when a
                           \* fetch was applied while the response was awaited

ASSUME Guard \in {"shared", "none", "perPath"}
ASSUME RefetchAfterToggleFailure \in BOOLEAN
ASSUME OverwriteNewer \in BOOLEAN
ASSUME OptimisticOverride \in BOOLEAN
ASSUME MaskNewer \in BOOLEAN
ASSUME RefetchIfFetchApplied \in BOOLEAN

\* realtime: handleRealtimeChange (postgres_changes, SUBSCRIBED)
\* local:    the refetch in applyLocal (a fetch was pending, or since #415
\*           one was applied while the response was awaited)
\* toggle:   the refetch after a failed toggle
FetchKinds == {"realtime", "local", "toggle"}
WriteKinds == {"remote", "mut", "toggle"}
MaxIds     == MaxRemote + MaxMutations + MaxToggles
\* tgt: the own toggles (by id) whose item this write sets to the value
\* other than the clicked one. Only another device's write carries it, and
\* only when the override can hide a write (OptimisticOverride /\ MaskNewer);
\* everywhere else it is {}, so the other configs keep their state space.
Writes     == [id : 1..MaxIds, kind : WriteKinds, tgt : SUBSET (1..MaxToggles)]

VARIABLES
    db,           \* committed writes (Postgres)
    nextId,       \* commit order of the next write
    shown,        \* writes the React state `items` reflects
    optimistic,   \* toggles whose flipped value was put on screen before the PATCH
    notes,        \* Realtime callbacks not yet run
    fetches,      \* in-flight fetches: [seq, kind, read, snap]
    latest,       \* latestFetchRef
    lastApplied,  \* lastAppliedRef
    appliedBy,    \* perPath only (stays 0 otherwise): per fetch kind, the seq
                  \* it last applied
    mutPending,   \* own mutations committed, response not yet back: [w, fa]
    toggles,      \* own toggles not yet resolved: [id, st, base, w, fa]
                  \* fa (both): a fetch was applied since the record was made,
                  \* i.e. appliedFetchCountRef > since in the code
    remoteUsed, mutsUsed, togglesUsed

vars == <<db, nextId, shown, optimistic, notes, fetches, latest, lastApplied,
          appliedBy, mutPending, toggles, remoteUsed, mutsUsed, togglesUsed>>

NoWrite == [id |-> 0, kind |-> "toggle", tgt |-> {}]

TypeOK ==
    /\ db \subseteq Writes
    /\ shown \subseteq Writes
    /\ optimistic \subseteq 1..MaxToggles
    /\ notes \in Nat
    /\ \A f \in fetches : f.kind \in FetchKinds /\ f.read \in BOOLEAN /\ f.snap \subseteq db
    /\ latest \in Nat /\ lastApplied \in Nat /\ lastApplied <= latest
    /\ appliedBy \in [FetchKinds -> Nat]
    /\ \A m \in mutPending : m.w \in db /\ m.fa \in BOOLEAN
    /\ \A t \in toggles : t.st \in {"sent", "committed"} /\ t.base \subseteq Writes
                         /\ t.fa \in BOOLEAN
    /\ remoteUsed <= MaxRemote /\ mutsUsed <= MaxMutations /\ togglesUsed <= MaxToggles

\* Mount: `items` is the SSR initialItems, which is the DB at mount, and the
\* first main-effect run is skipped (consumedInitialItemsRef). The channel's
\* first SUBSCRIBED status calls onChange once. The access token is a ref
\* (#362), so a token refresh fetches nothing and is not modeled.
Init ==
    /\ db = {}
    /\ nextId = 1
    /\ shown = {}
    /\ optimistic = {}
    /\ notes = 1
    /\ fetches = {}
    /\ latest = 0
    /\ lastApplied = 0
    /\ appliedBy = [k \in FetchKinds |-> 0]
    /\ mutPending = {}
    /\ toggles = {}
    /\ remoteUsed = 0 /\ mutsUsed = 0 /\ togglesUsed = 0

NewFetch(seq, kind) == [seq |-> seq, kind |-> kind, read |-> FALSE, snap |-> {}]

\* Commit write w; Supabase Realtime will notify this tab (of its own writes too).
Commit(w) ==
    /\ db' = db \cup {w}
    /\ nextId' = nextId + 1
    /\ notes' = notes + 1

\* --- writes ------------------------------------------------------------------

\* tgt is chosen among the toggles pending and committed now: Masked needs
\* x.id > t.w.id, so a write that commits before t.w (or after t leaves
\* toggles) is never hidden, and naming t in it would only split states.
RemoteWrite ==
    /\ remoteUsed < MaxRemote
    /\ remoteUsed' = remoteUsed + 1
    /\ \E g \in IF OptimisticOverride /\ MaskNewer
                    THEN SUBSET {t.id : t \in {u \in toggles : u.st = "committed"}}
                    ELSE {{}} :
           Commit([id |-> nextId, kind |-> "remote", tgt |-> g])
    /\ UNCHANGED <<shown, optimistic, fetches, latest, lastApplied, appliedBy,
                   mutPending, toggles, mutsUsed, togglesUsed>>

\* createStockItem / updateStockItem / deleteStockItem commits. Nothing
\* changes on screen before the response, so sending and committing are one step.
\* The code takes since = appliedFetchCountRef before sending, so it also counts
\* fetches applied between sending and committing, which fa here does not; it
\* refetches at least whenever the model does (README).
MutationCommit ==
    /\ mutsUsed < MaxMutations
    /\ mutsUsed' = mutsUsed + 1
    /\ Commit([id |-> nextId, kind |-> "mut", tgt |-> {}])
    /\ mutPending' = mutPending \cup {[w |-> [id |-> nextId, kind |-> "mut", tgt |-> {}],
                                       fa |-> FALSE]}
    /\ UNCHANGED <<shown, optimistic, fetches, latest, lastApplied, appliedBy,
                   toggles, remoteUsed, togglesUsed>>

\* withOptimisticWantToBuy(list): optimisticWantToBuyRef holds the clicked
\* value of every pending toggle, so the item's wantToBuy in list is replaced
\* by it. The PATCH sends that value as is (not a flip), so its commit t.w
\* supersedes every earlier want_to_buy write to the item. Replacing hides
\* the writes after t.w that set the item to the other value (another
\* device's toggle, tgt). While the PATCH has not committed, what it hides
\* is earlier than t.w if it commits, and the refetch after a failure brings
\* it back otherwise, so it is not modeled. Two own toggles of one item never
\* overlap (#411), so no own write is hidden. With MaskNewer = FALSE nothing
\* is hidden, and the replacing is the same as none on the set of writes.
Masked(list) ==
    IF OptimisticOverride /\ MaskNewer
       THEN {x \in list : \E t \in toggles :
                t.st = "committed" /\ t.id \in x.tgt /\ x.id > t.w.id}
       ELSE {}

\* Own toggles whose committed write the override keeps on screen (#424).
Kept ==
    IF OptimisticOverride
       THEN {t.w : t \in {u \in toggles : u.st = "committed"}}
       ELSE {}

\* applyLocal(groupId, update, since) for the committed write w, in one step
\* (it is synchronous). The update is addStockItem / replaceStockItem /
\* removeStockItem with the API response, which is the item's whole row as
\* of w's commit. So it can undo a later write to the same item already on
\* screen (X), and brings in earlier writes to that item (Y). Which writes
\* share w's item is not modeled, so any subset may. Then
\* withOptimisticWantToBuy (since #428): an update that would undo a pending
\* toggle's committed write keeps its value (Kept), and a newer write to that
\* item is hidden (Masked). During ToggleOk(t), t is still in toggles: the
\* map entry is deleted after applyMutation. fa is the record's
\* appliedFetchCountRef > since; it refetches once, as when pending (#415).
ApplyLocal(w, fa) ==
    LET pending == latest > lastApplied
        refetch == pending \/ (RefetchIfFetchApplied /\ fa)
        seq     == latest + 1
    IN /\ lastApplied' = seq
       /\ latest' = IF refetch THEN seq + 1 ELSE seq
       /\ fetches' = IF refetch THEN fetches \cup {NewFetch(seq + 1, "local")}
                                ELSE fetches
       /\ appliedBy' = IF Guard = "perPath" THEN [appliedBy EXCEPT !["local"] = seq]
                                          ELSE appliedBy
       /\ \E X \in IF OverwriteNewer THEN SUBSET {x \in shown \ Kept : x.id > w.id}
                                     ELSE {{}},
             Y \in SUBSET {x \in db \ shown : x.id < w.id} :
              LET list == ((shown \ X) \cup Y) \cup {w}
              IN shown' = list \ Masked(list)

\* The response of an own mutation reaches applyMutation -> applyLocal.
MutationResponse(m) ==
    /\ m \in mutPending
    /\ mutPending' = mutPending \ {m}
    /\ ApplyLocal(m.w, m.fa)
    /\ UNCHANGED <<db, nextId, optimistic, notes, toggles, remoteUsed, mutsUsed,
                   togglesUsed>>

\* --- want-to-buy toggle ------------------------------------------------------

\* handleToggleWantToBuy: setItems flips the item before the PATCH is sent.
\* The flipped value is no write; `base` is the list at the click, whose
\* want_to_buy for the item the revert writes back. since is taken here, before
\* the PATCH, so fa counts from the click.
ToggleStart ==
    /\ togglesUsed < MaxToggles
    /\ togglesUsed' = togglesUsed + 1
    /\ toggles' = toggles \cup {[id |-> togglesUsed + 1, st |-> "sent",
                                 base |-> shown, w |-> NoWrite, fa |-> FALSE]}
    /\ optimistic' = optimistic \cup {togglesUsed + 1}
    /\ UNCHANGED <<db, nextId, shown, notes, fetches, latest, lastApplied,
                   appliedBy, mutPending, remoteUsed, mutsUsed>>

ToggleCommit(t) ==
    /\ t.st = "sent"
    /\ Commit([id |-> nextId, kind |-> "toggle", tgt |-> {}])
    /\ toggles' = (toggles \ {t}) \cup
                  {[t EXCEPT !.st = "committed", !.w = [id |-> nextId, kind |-> "toggle", tgt |-> {}]]}
    /\ UNCHANGED <<shown, optimistic, fetches, latest, lastApplied, appliedBy,
                   mutPending, remoteUsed, mutsUsed, togglesUsed>>

\* The PATCH succeeded and its response came back: applyMutation -> applyLocal.
ToggleOk(t) ==
    /\ t.st = "committed"
    /\ toggles' = toggles \ {t}
    /\ optimistic' = optimistic \ {t.id}
    /\ ApplyLocal(t.w, t.fa)
    /\ UNCHANGED <<db, nextId, notes, mutPending, remoteUsed, mutsUsed, togglesUsed>>

\* The catch block, in one step: delete the map entry (no override), write back item.wantToBuy as seen at the
\* click, then (since #389) refetch on the shared sequence. The write-back
\* undoes on screen the want_to_buy writes to the item that arrived after the
\* click (X: own toggles, or another device's, possibly this toggle's own
\* committed write) and restores ones the click saw (Y). Own create / save /
\* image / delete do not change an existing item's want_to_buy.
ToggleFail(t) ==
    /\ toggles' = toggles \ {t}
    /\ optimistic' = optimistic \ {t.id}
    /\ \E X \in SUBSET {x \in shown \ t.base : x.kind # "mut"},
          Y \in SUBSET {x \in t.base \ shown : x.kind # "mut"} :
           shown' = (shown \ X) \cup Y
    /\ IF RefetchAfterToggleFailure
          THEN /\ latest' = latest + 1
               /\ fetches' = fetches \cup {NewFetch(latest + 1, "toggle")}
          ELSE UNCHANGED <<latest, fetches>>
    /\ UNCHANGED <<db, nextId, notes, lastApplied, appliedBy, mutPending,
                   remoteUsed, mutsUsed, togglesUsed>>

\* PATCH rejected before commit (network, 4xx/5xx).
ToggleFailUncommitted(t) == t.st = "sent" /\ ToggleFail(t)

\* PATCH committed, but its response was lost.
ToggleFailCommitted(t) == t.st = "committed" /\ ToggleFail(t)

\* --- fetches -----------------------------------------------------------------

\* A Realtime callback runs onChangeRef.current() = handleRealtimeChange.
Deliver ==
    /\ notes > 0
    /\ notes' = notes - 1
    /\ latest' = latest + 1
    /\ fetches' = fetches \cup {NewFetch(latest + 1, "realtime")}
    /\ UNCHANGED <<db, nextId, shown, optimistic, lastApplied, appliedBy,
                   mutPending, toggles, remoteUsed, mutsUsed, togglesUsed>>

\* The Go API runs GET /api/stock-items, one SELECT: one atomic read of db.
Read(f) ==
    /\ ~f.read
    /\ fetches' = (fetches \ {f}) \cup {[f EXCEPT !.read = TRUE, !.snap = db]}
    /\ UNCHANGED <<db, nextId, shown, optimistic, notes, latest, lastApplied,
                   appliedBy, mutPending, toggles, remoteUsed, mutsUsed, togglesUsed>>

Dropped(f) ==
    \/ Guard = "shared" /\ f.seq < lastApplied
    \/ Guard = "perPath" /\ f.seq < appliedBy[f.kind]

\* The response reaches applyFetched(fetchId, groupId, data), which applies
\* withOptimisticWantToBuy with the toggles pending now (since #419). Applying
\* it bumps appliedFetchCountRef, so every awaited mutation and toggle (sent or
\* committed) now has a fetch applied since its since. A dropped one does not.
Respond(f) ==
    /\ f.read
    /\ fetches' = fetches \ {f}
    /\ IF Dropped(f)
          THEN UNCHANGED <<shown, lastApplied, appliedBy, mutPending, toggles>>
          ELSE /\ shown' = f.snap \ Masked(f.snap)
               /\ lastApplied' = f.seq
               /\ appliedBy' = IF Guard = "perPath" THEN [appliedBy EXCEPT ![f.kind] = f.seq]
                                                  ELSE appliedBy
               /\ mutPending' = {[m EXCEPT !.fa = TRUE] : m \in mutPending}
               /\ toggles' = {[t EXCEPT !.fa = TRUE] : t \in toggles}
    /\ UNCHANGED <<db, nextId, optimistic, notes, latest,
                   remoteUsed, mutsUsed, togglesUsed>>

Next ==
    \/ RemoteWrite
    \/ MutationCommit
    \/ \E m \in mutPending : MutationResponse(m)
    \/ ToggleStart
    \/ \E t \in toggles : ToggleCommit(t) \/ ToggleOk(t)
                          \/ ToggleFailUncommitted(t) \/ ToggleFailCommitted(t)
    \/ Deliver
    \/ \E f \in fetches : Read(f) \/ Respond(f)

Spec == Init /\ [][Next]_vars

\* Nothing is pending: no Realtime callback waiting, no fetch in flight, no own
\* mutation or toggle awaiting its response.
Settled == notes = 0 /\ fetches = {} /\ mutPending = {} /\ toggles = {}

SettledShowsLatest == Settled => shown = db /\ optimistic = {}

\* --- state-space reduction (VIEW) ----------------------------------------------
\* For local runs with wider bounds only; the CI configs do not use it,
\* because it assumes the drop rule and so hides a broken Dropped.
\* Under "shared", a fetch older than lastApplied will be dropped whatever it
\* reads, and fetch numbers are only ever compared with each other. So TLC
\* treats as one state those that differ only in what doomed fetches read and
\* in the numbers themselves, keeping the order of the live fetches and how
\* many doomed ones are in flight, read and not yet read (so that reading a
\* doomed fetch is still a step and its drop is still explored). pending (latest > lastApplied) holds
\* exactly when a live fetch is in flight, so the view keeps it too. The fa
\* flags are inside mutPending and toggles, which the view keeps whole.
Live == {f \in fetches : f.seq > lastApplied}
Rank(f) == Cardinality({g \in Live : g.seq <= f.seq})
View ==
    IF Guard = "shared"
       THEN <<db, shown, optimistic, notes, mutPending, toggles,
              remoteUsed, mutsUsed, togglesUsed,
              {[f EXCEPT !.seq = Rank(f)] : f \in Live},
              Cardinality({f \in fetches \ Live : f.read}),
              Cardinality({f \in fetches \ Live : ~f.read})>>
       ELSE vars
====
