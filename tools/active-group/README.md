# active-group: 表示中のグループの決定モデル

表示中のグループ（active group）は、cookie `pantry-panel-active-group`、localStorage `pantry-panel:active-group-id`、タブごとの React の state（`AuthContext` の `group`・`initialGroupId`、`useStockItems` の取得の状態）に重ねて持っている。所属一覧が確定する前に、推測のグループで在庫を取りにいく（先行取得）。脱退、別アカウントでの再ログイン、複数タブ、通信の失敗が重なっても、正しいグループに揃うか、古いグループを確定値にしないか、確定後の失敗が隠れないかを TLA+ で確かめる（Issue #319、openspec change `active-group-tla` の design.md D1〜D5）。

今のコード（`Current`）では反例が出る。既知の発見は 4 つある（下の「反例」）。

1. 再ログインで `/no-group` へ誤って移る（`CurrentReloginPush`）
2. 推測なしで所属の取得が失敗すると `/no-group` へ移る（`CurrentOfflinePush`）
3. 別のグループの SSR の一覧を、取り直さずに出し続ける（`CurrentSkipMismatch`）
4. 所属が無くなっても cookie と localStorage に古い ID が残る（`CurrentNoGroupSaved`）

`Current` はすべての不変条件を検査し、1 と 2 のどちらかで `NoWrongNoGroup` が破れる。1〜4 は、他の発見を直した設定で 1 つずつ破れることを確かめている。4 つとも直した `CurrentFixed` では、ほかの仕組み（先行取得の失敗の抑制と再試行、所属の未確定、連番、`SIGNED_OUT` の消去、トークン更新による取り直し）がすべての性質を満たす。`Current` は最初の破れで止まるので、ほかの性質は別の設定で確かめている。同じ定数の `CurrentHolds` では `NoStaleConfirmed` と `GroupConverges` が成り立つ（CI でも回す）。`ConfirmedFailureShown` は 3 の手順で、`SavedConverges` は 4 の手順で破れる（`CurrentSkipMismatch`、`CurrentNoGroupSaved`。`Current` の定数のまま性質を 1 つだけ検査しても、同じ発見で破れる。下の「今のコードで性質を 1 つずつ検査する」）。4 つの発見のほかに反例は無い。

発見を直したら、モデルの定数を直したあとの値（FALSE）にし、`expect.tsv` の該当する行を pass に変える。1 と 2 を直すと `Current` は 3 の `ConfirmedFailureShown` で破れるようになるので、`Current` の行を fail on `ConfirmedFailureShown` に変え、3 も直したら pass にする。`SavedConverges` は時相の性質で、fail を期待する設定には 1 つしか書けないため、`Current` には入れず `CurrentNoGroupSaved` で見る。4 を直したら、`Current.cfg` に `SavedConverges` を足す。

```sh
tools/tla/check.sh tools/active-group            # 全設定を検査し、expect.tsv と照合する
tools/tla/check.sh --rehash tools/active-group   # 実装と照合し直したあと、covered.tsv のハッシュを更新する
```

今のコードで性質を 1 つずつ検査するときは、`Current.cfg` の `INVARIANTS` を検査したい性質だけに置き換えて回す（時相の性質なら `PROPERTIES` にする）。

```sh
d=$(mktemp -d) && cp tools/active-group/model/ActiveGroup.tla "$d/" &&
  sed '/^INVARIANTS/,/^CHECK_DEADLOCK/c\INVARIANTS\n    ConfirmedFailureShown\nCHECK_DEADLOCK FALSE' \
    tools/active-group/model/Current.cfg >"$d/One.cfg" &&
  mise exec java -- java -XX:+UseParallelGC -cp ~/.cache/pantry-panel-tla/tla2tools-1.7.4.jar tlc2.TLC \
    -workers auto -cleanup -metadir "$d/states" -config "$d/One.cfg" "$d/ActiveGroup.tla"
```

終了コードは 0（期待どおり）、1（判定が期待と違う）、2（判定は期待どおりだが、covered.tsv の実装ファイルが変わった）、3（検査を実行できない）。2 が出たら、変わったファイルを下の対応表と見比べ、モデルを直すか、直す必要がないと確かめてから `--rehash` する。

## 性質

| 性質 | 種類 | 意味 |
|------|------|------|
| `TypeOK` | 不変条件 | 変数の型 |
| `NoStaleConfirmed` | 不変条件 | 確定したグループ（`group`）は、今のセッションのアカウントについての最新の所属一覧にある。別アカウントのグループや、一覧に無いグループは確定値にならない |
| `ConfirmedFailureShown` | 不変条件 | 落ち着いた（取得・所属の取得・Realtime の初回取得・認証イベント・effect がどれも残っていない）`/stock-items` で、グループが確定していれば、そのグループの一覧が出ているか、エラーが出ている |
| `NoWrongNoGroup` | 不変条件 | `AuthGuard` が `/no-group` へ移すのは、今のセッションについてサーバーが「所属なし」と答えたあとだけ |
| `GroupConverges` | liveness | 環境の事象が止まったあと、セッションのあるタブの `group` は、そのアカウントの所属のどれか（所属が無ければ無し）に落ち着く |
| `SavedConverges` | liveness | 環境の事象が止まったあと、ブラウザにセッションがあれば、cookie と localStorage の値はそのアカウントの所属のどれかか未設定に落ち着く |

design.md D4 からの変更:

- `EventuallyConverges` を `GroupConverges` と `SavedConverges` に分けた。check.sh は、時相の性質が破れたとき性質の名前を出せないので、fail を期待する設定には時相の性質を 1 つだけ書く規則がある。4 つ目の発見は `SavedConverges` だけで破れる
- `NoStaleConfirmed` は不変条件にした。「別アカウントのグループが確定値にならない」は、確定値がそのアカウントの最新の所属一覧から来ていれば十分で、これは各状態で判定できる。脱退したグループに確定したまま留まる問題は、サーバー側の所属が変わるだけでタブには知らせが無いので、不変条件にはできない。`GroupConverges` で扱う（下の「トークン更新」）
- `NoWrongNoGroup` を足した。D4 の収束の性質は `group` の値だけを見ていて、`/no-group` へ移ったまま戻れないこと（`no-group/page.tsx` には `/stock-items` へ戻る処理がグループの作成のほかに無い）を捉えられないため

## 設定と期待する判定

`SignedInKeepsLoading`、`NoGuessFailureIsEmpty`、`SkipIgnoresGroup`、`KeepSavedWhenNoGroup` は、4 つの発見の今のコードの挙動（TRUE）と、直したあとの挙動（FALSE）を切り替える。直したあとの挙動は、発見を直す修正が満たすべき目標で、特定の書き方を決めるものではない。

| 設定 | 4 つの発見 | 他の変更 | 期待 |
|------|-----------|---------|------|
| `Current` | 今のコード | なし | fail（`NoWrongNoGroup`、既知の発見 1・2。不変条件はすべて検査する） |
| `CurrentHolds` | 今のコード | なし | pass（`TypeOK`、`NoStaleConfirmed`、`GroupConverges`。`Current` で破れない性質） |
| `CurrentFixed` | 4 つとも直す | なし | pass（全性質） |
| `CurrentReloginPush` | 1 だけ今のコード | なし | fail（`NoWrongNoGroup`、既知の発見 1） |
| `CurrentOfflinePush` | 2 だけ今のコード | なし | fail（`NoWrongNoGroup`、既知の発見 2） |
| `CurrentSkipMismatch` | 3 だけ今のコード | なし | fail（`ConfirmedFailureShown`、既知の発見 3） |
| `CurrentNoGroupSaved` | 4 だけ今のコード | なし | fail（`SavedConverges`、既知の発見 4） |
| `NoSpeculativeRetry` | 4 つとも直す | 同じ ID での確定後の再試行（retry effect）を外す | fail（`ConfirmedFailureShown`） |
| `ConfirmedAtFetchStart` | 4 つとも直す | catch が取得の開始時の確定状態を読む（#239 のレビュー round 1 の `wasConfirmedAtFetchStart`） | fail（`ConfirmedFailureShown`） |
| `NoUnconfirmed` | 4 つとも直す | 推測があるときの所属の未確定（#367）を外し、失敗を `applyGroups([])` にする | fail（`NoWrongNoGroup`） |

上限はどの設定も同じで、認証の事象 2（サインアウト・サインイン・セッション喪失）、所属の変更 1（脱退・参加・削除）、再読み込み 1、グループの切り替え 1、他タブの cookie の書き込み 1、通信の失敗 1。初めの所属は a = {g1}、b = {g2}、ブラウザのセッションは a、cookie は {無し, g1, g2} のどれか。

状態数と時間は、手元の 10 コアで `CurrentFixed` が 316,364 状態、`CurrentHolds` が 320,519 状態（どちらも liveness 込みで 9〜18 秒）。fail の設定は最初の破れで止まり、どれも数千〜十数万状態で 1〜4 秒。

## モデルの形

- **完全にモデル化するタブは 1 つ**（`Tabs = {t1}`）。ブラウザの他のタブは環境で、モデル化したタブには共有の値（cookie と localStorage、Supabase のセッション）とブロードキャストのイベントを通してしか影響しない。他のタブは次のことをする：cookie と localStorage に任意のグループを書くか、消す（`OtherWrite`。他のタブの `applyGroups` や `switchGroup`。一覧が古いこともあるので任意のグループにした。所属が無いときに `applyGroups` が消す場合（発見 4 を直したあと）も含めて、無しも書く）、サインアウトする（`OtherSignOut`。cookie と localStorage を消し、`SIGNED_OUT` を送る）、サインインする（`OtherSignIn`。そのページの読み込みが `SIGNED_IN` を送る）。2 つのタブを完全にモデル化すると、状態数が CI で回せない大きさになる（下の「上限を広げた検査」）
- **React の描画**：1 回の commit を `Commit` の 1 ステップにした。順序は `AuthGuard` の effect（子なので先）→ メインの取得 effect → 再試行の effect。effect は依存配列が前回の実行から変わったときだけ動く（`effKey`、`retryKey` に前回の依存の値を持つ）。タブのコールバック（応答・認証イベント・クリック）は、前の描画の effect が終わってから動くことにした（`~Pending(t)`）。これは React の保証ではない。React が保証するのは、passive effect を次の更新の描画より前に流すことで、ネットワークの応答などのコールバックより前に流すことではない。それでも結果は変わらない。コールバックが読む ref（`effectiveGroupIdRef`、`isGroupConfirmedRef`）は描画中に代入する（`useStockItems.ts` 155、189 行目）ので、effect が流れる前にコールバックが動いても、読む値は直前の描画のものになる。モデルのコピーで `SRespond` と `RtSubscribed` から `~Pending(t)` を外しても、`CurrentFixed` の性質はすべて成り立った（379,491 状態）。`~Pending(t)` は状態数を抑えるための制約として残している
- **cookie と localStorage は 1 つの値**（`saved`）：`applyGroups`、`switchGroup`、`signOut` は両方を一緒に書くか消す。読むときは cookie ?? localStorage

## action と実装の対応

行番号は `covered.tsv` のハッシュの時点のもの。

| action | 実装 | モデルでの扱い |
|--------|------|---------------|
| `Init`、`Reload(t)` | `layout.tsx`（57〜58、75〜78 行目）が `serverAuthBootstrap.ts` の `getServerAuthBootstrap`（33〜40 行目）で cookie を読み、`AuthContext.tsx` の `initialGroupId` の初期値（109〜115 行目、cookie が無ければ localStorage）にする。`/stock-items` は `getInitialStockItems.ts`（31〜34、74 行目）で cookie のグループの一覧を SSR し、失敗はすべて null。セッション cookie が無ければ `authRedirects.ts`（19〜35 行目）が `/login` へ送る | AuthProvider と StockItemsClient を新しくする。`initGid = saved`。SSR の一覧は、cookie のグループがブラウザのアカウントの所属なら「そのグループ」か「null」、そうでなければ null。ブラウザにセッションが無ければ `/login` |
| `Boot(t)` | `getSession` の effect（229〜257 行目）→ `acceptSession`（214〜227 行目）→ `loadGroups`。セッションが無ければ `setLoading(false)`（251 行目）。`INITIAL_SESSION` と復元の `SIGNED_IN` は同じトークンなので `loadedTokenRef`（180 行目）で 1 回になる | セッションがあれば所属の取得を発行。`loading` は所属の応答まで true のまま |
| `Deliver(t)` | `onAuthStateChange`（259〜294 行目）。auth-js 2.120.1 は `SIGNED_IN`、`SIGNED_OUT`、`TOKEN_REFRESHED` を BroadcastChannel で他のタブに送る（`_notifyAllSubscribers`）。ページの読み込みでセッションを復元すると `SIGNED_IN` を送る（`_recoverAndRefresh`） | イベントをタブごとの FIFO で 1 つずつ処理する。`SIGNED_OUT`（276〜286 行目）は `session`・`groups`・`group`・未確定を消し、連番を進め、`loading` を false にする。`initialGroupId`、cookie、localStorage は残す。`SIGNED_IN` は新しいトークンなので `acceptSession` → `loadGroups`（連番で前の取得を捨てる） |
| `Rotate(t)` | `TOKEN_REFRESHED`（スライディング更新 357〜428 行目、または他のタブの更新のブロードキャスト）→ `acceptSession` → `loadGroups` | 回数の上限なしで、弱公平。所属を取り直す |
| `Online(t)` | 所属が未確定のときの effect（341〜355 行目）：online / 画面復帰で `loadGroups(force)` | 弱公平 |
| `GRead(t)` | `authApi.ts` の `fetchMyGroups`（19〜26 行目）。403/404 は `[]`、それ以外の失敗は例外 | その時点の所属を読むか、通信の失敗 |
| `GRespond(t)` | `loadGroups` の await のあと（193〜205 行目）。失敗かつ推測ありなら未確定（195〜198 行目）、それ以外は `applyGroups(gs ?? [])`（199〜202 行目）。`applyGroups`（146〜174 行目）は cookie ?? localStorage が所属にあればそれ、無ければ先頭、所属なしなら null を選び、`initialGroupId` を合わせ、選んだグループがあるときだけ cookie と localStorage に書く（170〜173 行目） | `SIGNED_OUT` と `SIGNED_IN` が連番を進めるので、残っている取得は常に今のセッションのもの（下の「抽象化の前提」）。先頭はサーバーの順序（`CHOOSE`）で決まる |
| `Commit(t)` | `AuthGuard.tsx` の effect（23〜39 行目）：`!loading` で、未確定かつ推測ありでなく、`session && !group` なら `/no-group` へ。`useStockItems.ts` のメインの取得 effect（276〜387 行目）と再試行の effect（440〜448 行目）。`login/page.tsx` の `!loading && session` で `/stock-items` へ（14〜18 行目） | 下の「effect」 |
| `SRead(t)` | `lib/api.ts` の `fetchStockItems`（38〜48 行目）、バックエンドの jwtGroupMW | 所属なら成功、でなければ 403、または通信の失敗 |
| `SRespond(t)` | メインの取得の then / catch（330〜375 行目） | 下の「在庫の取得の応答」 |
| `RtSubscribed(t)` | `useStockItemsRealtime.ts` の SUBSCRIBED（49〜54 行目）→ `handleRealtimeChange`（`useStockItems.ts` 458〜463 行目）。失敗は握りつぶす | マウントごとに 1 回、1 ステップの取得。今の `effectiveGroupId` が所属なら一覧を出す（または通信の失敗で何もしない） |
| `Switch(t, g)` | `switchGroup`（485〜498 行目）。`StockItemsClient.tsx` の `GroupSwitcher`（171〜174 行目） | そのタブの `groups`（古いこともある）にあるグループへ。`group`、`initialGroupId`、cookie、localStorage を書く |
| `SignOut(t)` | `signOut`（447〜477 行目） | `SIGNED_OUT` の消去に加えて `initialGroupId`、cookie、localStorage を消し、`/login` へ。他のタブに `SIGNED_OUT` |
| `SignIn(t, acc)` | `signInWithGoogle`（430〜445 行目）→ `/auth/callback` → `/stock-items` の読み込み。`/login` はセッションがあれば `/stock-items` へ移るので、セッションが無いときだけ | タブを読み込み直し、他のタブに `SIGNED_IN` |
| `SessionLost` | auth-js がリフレッシュトークンの失効などでセッションを消す（`_removeSession` → `SIGNED_OUT`） | cookie と localStorage は残る |
| `Leave` / `Join` / `DeleteGroup` | 別の端末や管理操作での所属の変更 | 上限つき。初めの所属が重ならないので、上限 1 では削除は脱退と同じ状態になる |

### effect

`Commit` は、依存配列が変わった effect だけを順に実行する。

- `AuthGuard`：押し出す条件が成り立てば `/no-group` へ移し、StockItemsClient を外す。今のセッションについて「所属なし」の答えを受け取っていなければ、`wrongPush` を立てる
- メインの取得（依存は `hasAccessToken`、`effectiveGroupId`、`retryTick`）：前の取得を取り消す（cleanup の `cancelled`）。トークンかグループが無ければ何もしない。SSR の一覧があり、まだ使っていなければ、一度だけ取得を飛ばす（298〜305 行目。今のコードは `effectiveGroupId` が SSR のグループと同じかを見ない）。`speculativeFailureRef` が別の ID のものなら消し（317〜319 行目）、エラーを消して取得を発行する
- 再試行（依存は `isGroupConfirmed`、`effectiveGroupId`）：確定していて、`speculativeFailureRef` が今の `effectiveGroupId` なら、記録を消して `retryTick` を進める

### 在庫の取得の応答

- 成功：`speculativeFailureRef` が同じ ID なら消す（333〜335 行目）。`applyFetched`（191〜201 行目）は、取得時のグループが今の `effectiveGroupId` と同じなら一覧を出す
- 失敗：catch のときに確定していれば `error` を出す（357〜358 行目）。未確定なら `speculativeFailureRef` に記録し（364 行目）、403 なら `onAccessDenied` → `refreshGroup` → `loadGroups(force)`（367〜369 行目、`StockItemsClient.tsx` 108〜112 行目）
- `fetchId < lastAppliedRef` の破棄（345 行目）は、メインの取得が 1 本ずつなので起きない。Realtime の取得が反映されたあとの古いメインの取得は、成功も失敗も捨てられるので、`RtSubscribed` が反映したときに取り除く

## 抽象化の前提

- **他のタブは環境**：上の「モデルの形」。他のタブの書き込みは任意のグループか無しにしたので、実際より広い。広めにしても反例が狭まることはない
- **取得は今のセッションのもの**：`loadGroups` は `SIGNED_OUT` と `signOut` で連番を進め（282、453 行目）、`SIGNED_IN` は新しい取得で連番を進める（182 行目）。メインの取得は `hasAccessToken` が変わると cleanup で取り消され、その commit はタブが応答を処理する前に済む。そのため取得がセッションの変化より長く残ることはなく、モデルは取得にアカウントを持たない。逆に言えば、連番による破棄はモデルの前提で、壊れても検査では気づけない
- **トークン更新**：`TOKEN_REFRESHED` は回数の上限なしで、弱公平にした。確定したタブは、サーバー側で所属が変わっても、次にトークンが変わるまで所属を取り直さない。脱退のあとに在庫の取得が起きるとは限らず（取得はグループかトークンが変わったときに動く）、起きても確定後の 403 は `error` を出すだけで `refreshGroup` を呼ばない（357〜358 行目）。`GroupConverges` はトークン更新による取り直しに頼っている。取り直すのは、アクセストークンの寿命（2026-12 時点の設定で 48 時間）の半分を過ぎてから画面が表示に戻ったとき（スライディング更新、`tokenRefresh.ts`）か、期限の直前（auth-js の自動更新）なので、遅れは最大で 1〜2 日になる。`Rotate` を外すと、脱退したグループに確定したまま 403 のエラーを出し続け、`GroupConverges` が破れる（下の「pass が自明でないこと」）
- **`Rotate` は所属の取得が残っていないときだけ**：`Rotate` の条件に `gReq[t] = None` を入れた。この条件が無いと、`Rotate` が所属の取得を取り消して発行し直すことを繰り返し、`GRespond` がいつまでも来ない無限の手順が弱公平のもとでも残る。モデルのコピーで条件を外すと、不変条件は成り立ったまま、`CurrentFixed` の時相の性質が破れた（`GRead` と `Rotate` の繰り返し）。実際のトークン更新は数十時間に 1 回で、所属の取得が答えるより先に何度も来ることはないので、この条件で現実の手順は減らない
- **別のアカウントの `SIGNED_IN` より先に `SIGNED_OUT` が届く**：モデルでは、ブラウザのセッションが別のアカウントに変わるのはサインアウトかセッションの喪失のあとで、どちらも `SIGNED_OUT` を送るので、タブには `SIGNED_OUT` が先に届く。この前提は破れうる。SSR の在庫の取得が期限内のトークンで 401 になると、`getInitialStockItems.ts` は `/auth/clear-session` へ移して（95 行目）認証の cookie を失効させるが、ブロードキャストは送らない。auth-js は、保存領域が空になっていると `_recoverAndRefresh` や自動更新の tick で何も送らずに戻る。そのため他のタブが a のセッションと a のグループを持ったまま、b の `SIGNED_IN` を受けることがある。レビューで、何も送らずにセッションを消す環境の action（`SilentLost`）を足したところ、`CurrentFixed` で `NoStaleConfirmed` が破れた。認証のセッションの扱い（`tools/auth-session` の領域）なので、このモデルの範囲外とし、CI のモデルには入れていない。発見の候補として記録するだけで、Issue にはしていない。コードで直すなら、ユーザー ID が変わったときに `acceptSession` が `group`・`groups` を消す案がある
- **ブロードキャストの `SIGNED_IN` で同じトークンのもの**：他のタブの読み込みは同じトークンの `SIGNED_IN` を送るが、`loadedTokenRef` で重複を捨てる。所属が未確定のときは `loadedTokenRef` が null なので取り直すが、online の取り直しと同じ働きなので入れていない
- **通信の失敗は 1 回**：所属の取得、在庫の取得、Realtime の初回取得のどれか 1 回。liveness が意味を持つよう、失敗は有限回にした
- **Realtime**：マウントごとの最初の SUBSCRIBED だけを入れた。再接続と postgres_changes の通知は `tools/stock-items-sync` が扱う。どちらも失敗を握りつぶし、エラーを出さないので、入れても `ConfirmedFailureShown` を破る手順は増えない（直す手順が増えるだけ）
- **入れていないもの**（design.md の Non-Goals）：在庫の取得の応答順序（`tools/stock-items-sync`）、トークンの期限切れと `sessionUnconfirmed`（`tools/auth-session`）、保存済み HTML（Service Worker、`staleActiveRef` の経路）、グループの作成・改名、変更（作成・保存・切り替えなど）の 403、cookie の移行 effect（128〜133 行目）
- **`/no-group` から戻らない、招待の承認は入れていない**：`/no-group` に移ったあと所属ができても、グループの作成（`no-group/page.tsx` 15〜28 行目）のほかに `/stock-items` へ戻る処理は無い。収束の性質は `group` の値だけを見て、ページは見ない。誤って移ることは `NoWrongNoGroup` で見る。招待の承認（`join/page.tsx`）はモデルに入れていない。33〜38 行目は `acceptInvitation` のあと `refreshGroup` を呼ばずに `/stock-items` へ移るので、所属の無かったユーザーは `AuthGuard` に `/no-group` へ移され、所属のあったユーザーにはトークン更新まで新しいグループが出ないおそれがある。確かめていない（発見の候補として記録するだけで、Issue にはしていない）

## 反例

`check.sh` は TLC のログを一時ディレクトリに残し、最後の行に場所を出す。`<設定>.log` の `State N:` が反例の各手順。TLC は worker を複数使うと、実行ごとに違う反例を出すことがある（`check.sh` は `-workers auto`）。下の手順は反例の一例で、`-workers 1` で出したもの（不変条件の反例は幅優先の最短の手順になる）。TLC の出力から `effKey` などの記録用の値を省いた。1 と 2 は、所属のあるアカウントで破れることを示すため、一時的な不変条件（押し出したタブのアカウントに所属がある）で出し直した。

### 1. 再ログインで `/no-group` へ移る（`CurrentReloginPush`、既知の発見 #422）

```
初め: ブラウザのセッション a、タブは読み込み中、cookie も localStorage も無し、所属 a = {g1}, b = {g2}
  SessionLost    セッションが消え、SIGNED_OUT がタブに届く予定
  Commit         マウント時の effect。トークンが無いので取得しない
  Boot           getSession() はセッションなし。loading = false（AuthContext.tsx 251 行目）。届く予定だった SIGNED_OUT は起動前のものなので捨てる
  OtherSignIn    別のタブで a がサインインし直す。SIGNED_IN(a) がタブに届く予定
  Deliver        acceptSession: session = a、loadGroups を発行。loading は false のまま（216〜220 行目）
  Commit         AuthGuard: !loading、未確定でない、session && !group → /no-group（AuthGuard.tsx 27〜30 行目）
```

`SIGNED_IN` が、`loading` がすでに false のタブ（起動時にセッションが無かったタブ、または `SIGNED_OUT`（286 行目）を受けたタブ）に届くと、`acceptSession` は `loading` を戻さない（戻すのは `sessionUnconfirmed` のときだけ）。所属の応答の前の描画で `session && !group` になり、`AuthGuard` が `/no-group` へ移す。a には g1 があるのに「グループに所属していません」が出て、戻る処理が無い。よくある手順は、2 つのタブを開いたまま一方でサインアウトし、同じかまたは別のアカウントでサインインし直すこと。もう一方のタブが `/no-group` へ移る。ログイン画面（`login/page.tsx`）のタブでは、`!loading && session` で先に `/stock-items` へ移り、同じことが起きる。

### 2. 推測なしで所属の取得が失敗すると `/no-group` へ移る（`CurrentOfflinePush`、既知の発見 #422）

```
初め: ブラウザのセッション a、cookie も localStorage も無し、所属 a = {g1}
  Commit         マウント時の effect。トークンが無いので取得しない
  Boot           session = a、loadGroups を発行
  GRead          /api/groups/me が通信の失敗（5xx・圏外）
  Commit         session が入った描画。推測のグループが無いので在庫は取りにいかない
  GRespond       推測が無いので未確定にせず applyGroups([])（AuthContext.tsx 195〜202 行目）。loading = false
  Commit         AuthGuard: session && !group → /no-group
```

推測のグループ（cookie / localStorage）が無いと、所属の取得の失敗を「所属なし」として扱う。cookie と localStorage が無いのは、初めての端末、または `signOut`（462〜465 行目）のあと。サインアウトしてサインインし直した直後に API が一時的に失敗するだけで `/no-group` に移り、そこからグループを作ると、所属のあるユーザーが余分なグループを作ってしまう。トークン更新で `group` はあとで正しい値に戻るが、ページは戻らない。

### 3. 別のグループの SSR の一覧を出し続ける（`CurrentSkipMismatch`、既知の発見 #423）

```
初め: ブラウザのセッション a、cookie 無し、所属 a = {g1}, b = {g2}
  Join           b が g1 にも入る               所属 b = {g1, g2}
  SessionLost    セッションが消える
  Reload         ブラウザにセッションが無いので /login
  OtherSignIn    別のタブで b がサインイン
  Boot           session = b、loadGroups
  GRead, GRespond  所属 {g1, g2}。cookie 無しなので先頭の g1。group = g1、cookie = g1
  OtherWrite     別のタブが cookie を g2 にする（そのタブの applyGroups か switchGroup）
  Commit         login/page.tsx が /stock-items へ。RSC の描画は cookie の g2 の一覧を initialItems にする
  Commit         メインの取得 effect: SSR の一覧があるので取得を飛ばす（useStockItems.ts 298〜305 行目）
  RtSubscribed   SUBSCRIBED の取り直しが通信の失敗。握りつぶす（458〜463 行目）
落ち着いた状態: group = g1 なのに g2 の一覧が出ていて、エラーも無い
```

StockItemsClient がマウントされたときの SSR の一覧は、その時点の cookie のグループのもの。ページの読み込みでは cookie と `initialGroupId` は同じだが、クライアントの画面遷移（ログイン画面から、`/no-group` でグループを作ったあと、など）では、他のタブが cookie を変えていると、タブの `group` と違うグループの一覧になる。最初の取得を飛ばす判定は SSR の一覧があるかだけを見て、グループが同じかを見ない。ふつうは Realtime の SUBSCRIBED の取り直しがすぐ直すので、残るのはその取り直しも失敗したとき。

### 4. 所属が無くなっても古い ID が残る（`CurrentNoGroupSaved`、既知の発見 #423）

```
初め: ブラウザのセッション a、cookie 無し、所属 a = {g1}, b = {g2}
  SessionLost    セッションが消える（cookie と localStorage は残る）
  OtherWrite     別のタブが cookie を g2 にする
  Leave          a が g1 から抜ける            所属 a = {}
  OtherSignIn    別のタブで a がサインインし直す
  Reload         再読み込み。SSR は cookie の g2 を initialGroupId にする
  Commit         マウント時の effect。トークンが無いので取得しない
  Boot           session = a、loadGroups を発行
  Commit         推測の g2 で先行取得
  SRead          在庫の取得が通信の失敗（この手順には関係しない）
  GRead, GRespond  所属 {}。applyGroups([]) は group = null で、cookie と localStorage に触らない
  Commit         /no-group へ（正しい）
  （以後、トークン更新で取り直しても同じ）  a のセッションで cookie = g2 のまま
```

`applyGroups` は、選んだグループがあるときだけ cookie と localStorage に書く（170〜173 行目）。所属が無いと、前のアカウントのグループや抜けたグループの ID が残り、次の読み込みで推測に使われる（SSR の取得と先行取得が 403 になり、所属を取り直す）。影響は小さいが、spec の「所属グループのどれかか未設定になる」に反する。TLC の反例は他のタブの書き込みを使うが、a で g1 に確定したあと `SessionLost` で cookie が残り、所属の無い b でサインインする手順でも同じになる。

### NoSpeculativeRetry

```
初め: ブラウザのセッション a、cookie = g1（SSR の一覧は無し）
  Commit         マウント時の effect。トークンが無いので取得しない
  RtSubscribed   SUBSCRIBED の取り直し。トークンがまだ無く 401 で、握りつぶす
  Boot           session = a、loadGroups を発行
  GRead          所属 {g1} を読む
  Commit         推測の g1 で先行取得
  SRead          通信の失敗
  SRespond       未確定なので見せず、speculativeFailureRef = g1
  GRespond       group = g1（effectiveGroupId は g1 のまま）
  Commit         effectiveGroupId が変わらないのでメインの取得は動かない。再試行の effect が無い
落ち着いた状態: group = g1、一覧なし、エラーなし
```

先行取得の失敗を見せない仕組みと、ID が変わらなければ取り直さない仕組みが重なると、失敗がずっと隠れる。今のコードは再試行の effect（440〜448 行目）が 1 回だけ取り直す。TLC の反例では SUBSCRIBED がセッションより先に来て空振りしている。SUBSCRIBED がセッションのあとに来るふつうの順序では、Realtime の取り直しも失敗したときに同じになる（下の `ConfirmedAtFetchStart` も同じ）。

### ConfirmedAtFetchStart

```
初め: ブラウザのセッション a、cookie = g1（SSR の一覧は無し）
  Commit         マウント時の effect。トークンが無いので取得しない
  RtSubscribed   SUBSCRIBED の取り直し。トークンがまだ無く 401 で、握りつぶす
  Boot           session = a、loadGroups を発行
  GRead          所属 {g1} を読む
  Commit         推測の g1 で先行取得（開始時は未確定）
  GRespond       group = g1
  Commit         再試行の effect: speculativeFailureRef はまだ空なので何もしない
  SRead          在庫の取得が通信の失敗
  SRespond       開始時の「未確定」を読み、見せずに記録だけする
落ち着いた状態: group = g1、一覧なし、エラーなし
```

確定が先に来て、そのあとに取得が失敗する順序。今のコードは catch のときの `isGroupConfirmedRef` を読み（154〜155、357 行目）、エラーを出す。

### NoUnconfirmed

```
初め: ブラウザのセッション a、cookie = g1（推測あり）、所属 a = {g1}
  Commit         マウント時の effect。トークンが無いので取得しない
  Boot           session = a、loadGroups を発行
  GRead          /api/groups/me が通信の失敗
  Commit         推測の g1 で先行取得
  GRespond       失敗を applyGroups([]) にする（#367 より前）
  Commit         AuthGuard: /no-group
```

圏外で開いただけで `/no-group` に移る。今のコードは推測があれば未確定にして推測のまま留まり（195〜198 行目、`AuthGuard.tsx` 27 行目）、online で取り直す。

## pass が自明でないこと

`CurrentFixed` について、モデルのコピーを一時ディレクトリで変えて確かめた（リポジトリには残していない）。

到達すること（一時的な不変条件が破れる）:

- 別アカウントでの再ログイン：a で cookie = g1 のままセッションが消え、b でサインインし、推測の g1 での先行取得が 403 になる
- 脱退後の推測：どのアカウントの所属でもなくなったグループで、先行取得が 403 になる
- 先行取得の失敗と確定後の取り直し：再試行の effect が `retryTick` を進め、その取り直しも失敗してエラーが出て落ち着く
- 所属の未確定：未確定のまま取り直しが発行され、推測のグループで確定する
- 所属なしでの正しい `/no-group`、ログイン画面からの `/stock-items` への遷移、SSR の一覧で最初の取得を飛ばすこと
- 確定したタブが、脱退したグループのまま落ち着く（トークン更新が来るまで）
- トークン更新の取り直しで、他のタブが cookie に書いたグループへ切り替わる（`applyGroups` が cookie を優先するため。下の「性質の範囲外の挙動」）

モデルを壊すと破れること:

| 変更 | 破れる性質 |
|------|-----------|
| `applyGroups` が cookie と localStorage に書かない | `SavedConverges` |
| `SIGNED_OUT` が `group`・`groups` を消さない | `NoStaleConfirmed` |
| `switchGroup` がタブの一覧に無いグループも選べる | `NoStaleConfirmed` |
| 確定後の失敗も見せない | `ConfirmedFailureShown` |
| 再試行の effect を外す / catch が開始時の確定状態を読む | `ConfirmedFailureShown`（`NoSpeculativeRetry`、`ConfirmedAtFetchStart`） |
| `AuthGuard` が所属の未確定を待たない | `NoWrongNoGroup` |
| 推測があるときの未確定を外す | `NoWrongNoGroup`（`NoUnconfirmed`） |
| トークン更新を外す | `GroupConverges`、`SavedConverges` |
| online の取り直しとトークン更新を外す | `GroupConverges`、`SavedConverges` |
| 先行取得の 403 で所属を取り直さず、トークン更新も外す | `GroupConverges`、`SavedConverges` |

モデルを壊しても破れないこと（性質が守っていないもの、または他の仕組みが補うもの）:

- online の取り直しだけを外す、または先行取得の 403 で所属を取り直さない：トークン更新がいずれ取り直すので収束する。これらの仕組みが縮めているのは待ち時間で、性質の範囲外
- `applyFetched` のグループの比較を外す：グループが変わると、次の commit が取得を取り消すので、古いグループの応答は届かない
- `SIGNED_OUT` で `initialGroupId` も消す：どの性質も破れない
- メインの取得 effect が別の ID の失敗の記録を消さない、`applyGroups` が `initialGroupId` を合わせない：どの性質も破れない。後者は `group` が null のときの `effectiveGroupId` に効くが、`group` が null になるのは所属なし（`/no-group` へ移る）か `SIGNED_OUT`（トークンが無く取得しない）なので、この範囲では表に出ない

## 上限を広げた検査

完全にモデル化するタブを 2 つにした `CurrentFixed`（`Tabs = {t1, t2}` に他タブの環境も残す）を、タブの対称性（`SYMMETRY TabSym`）を付けて不変条件だけ手元で回し、pass した（他のタブの書き込みに無しを足したあとで 166,560,584 状態、手元の 10 コアで 20 分）。2 つのタブが互いの cookie の書き込みと認証イベントを通して影響し合っても、1 つのタブと他タブの環境では見えない反例は無い。対称性は不変条件だけに使える（liveness では使えない）。時間がかかるので CI では回さない。

```sh
d=$(mktemp -d) && cp tools/active-group/model/ActiveGroup.tla "$d/" &&
  sed -e 's/Tabs = {t1}/Tabs = {t1, t2}/' -e '/^PROPERTIES/,/^CHECK_DEADLOCK/{/^PROPERTIES/d;/^    /d}' \
    -e 's/^CHECK_DEADLOCK/SYMMETRY TabSym\nCHECK_DEADLOCK/' tools/active-group/model/CurrentFixed.cfg >"$d/Wide.cfg" &&
  mise exec java -- java -XX:+UseParallelGC -cp ~/.cache/pantry-panel-tla/tla2tools-1.7.4.jar tlc2.TLC \
    -workers auto -cleanup -metadir "$d/states" -config "$d/Wide.cfg" "$d/ActiveGroup.tla"
```

## 性質の範囲外の挙動

- **トークン更新でタブのグループが切り替わる**：`applyGroups` は cookie ?? localStorage を優先して選ぶ（159〜163 行目）。別のタブで切り替えたあと、このタブで `TOKEN_REFRESHED` が来て所属を取り直すと、このタブも cookie のグループに移る。タブごとに違うグループを見ている場合、トークンの更新のたびに揃う
- **確定したタブは脱退したグループに残る**：脱退したグループに確定しているタブは、トークンが変わるか再読み込みするまで同じグループのまま（上の「トークン更新」）。確定後の在庫の取得の 403 で `refreshGroup` を呼ぶようにしても、`GroupConverges` は破れたままになる。脱退のあとに在庫の取得が起きるとは限らないため。実際の見え方は、古い一覧が何の印もなく残り、Realtime は RLS で通知が届かなくなり、変更（作成・保存など）の 403 は `mutationError` を出すだけになる（`onAccessDenied` を呼ぶのは `useStockItems.ts` 261 行目と 368 行目だけ）。直す案は、変更の 403 でも `refreshGroup` を呼ぶこと。発見の候補として記録するだけで、Issue にはしていない
