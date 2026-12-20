## Context

動機は proposal.md の Why、ユーザーの判断と試作の結果は `docs/superpowers/specs/2026-12-20-stock-items-swr-design.md` にある。ここではそれを前提に作り方を決める。

今の構造で関係する点:

- `frontend/src/sw.ts` は Serwist。ドキュメントは全部 1 つの NetworkFirst 規則（`pantry-document-pages`、3 秒タイムアウト、`navigationPreload: true`）。全チャンクは precache 済み
- `page.tsx` は Suspense 境界なしで `getInitialStockItems()` を await し、`StockItemsClient` に `initialItems`（`StockItem[] | null`）を渡す。`null` はトークンが読めない等で SSR が在庫を取れなかったとき
- `useStockItems` は `initialItems` が非 null なら最初の取得を飛ばす（`consumedInitialItemsRef`）。最新への差し替えは `useStockItemsRealtime` の SUBSCRIBED 時の `handleRealtimeChange` に頼っている。この再取得はメインの取得と取り消しガードを共有していない（Issue #338 の原因の一つ）
- API の失敗は `HttpError`（`status` 付き）。ネットワーク失敗は `TypeError` などそれ以外の例外
- 本番の page の `redirect()` は 200 + 本文の `NEXT_REDIRECT` で返る
- E2E の `sw` project は SW を有効にするが、認証の storageState を持たない
- `/stock-items` は middleware を通らない（#362、sliding-refresh-skip-middleware）。セッション cookie が無いときは `next.config.ts` の redirects が 307 で `/login` へ送る。cookie はあるがアクセストークンが期限切れなら、SSR は Go API を呼ばずに初期在庫なし（200）で描画し、クライアントがトークンを更新して取得する。クライアントはトークンが寿命の半分を過ぎると裏で更新する（スライディング更新）
- `/stock-items` の初回描画時間を実ユーザーから集めている（#365、render-timing-rum）。終点は first-contentful-paint

## Goals / Non-Goals

**Goals:**
- 保存済み HTML がある 2 回目以降の表示で、最初の在庫カードまでデスクトップ中央値 約 22ms
- 古さの判定は描画時刻の比較だけで行い、SW に HTML の書き換えを入れない
- 画面側の取得の順序ガードを 1 か所にまとめ、マウント時の取得と SUBSCRIBED の再取得が重なっても古い応答で上書きしない

**Non-Goals:**
- `/stock-items` 以外のドキュメントの戦略変更
- 操作後の全件再取得の削減、HTML の軽量化（別 Issue）。middleware の除外は #362 で済んでいる
- JS 無効時の古さの印（印は hydration 後に出す。JS 無効でも在庫一覧そのものは出る）

## Decisions

### D1. `/stock-items` 専用の StaleWhileRevalidate 規則を既存のドキュメント規則の前に置く

`sw.ts` の runtimeCaching に、`request.destination === "document"` かつ `url.pathname === "/stock-items"` に一致する規則を追加し、既存の NetworkFirst 規則より前に置く。キャッシュ名は `pantry-stock-items-page`（既存の `pantry-document-pages` と分け、破棄を 1 つの `caches.delete` で済ませるため）。キャッシュキーは `cacheKeyWillBeUsed` で検索文字列を落とした `/stock-items` に揃え、エントリを常に 1 件にする。

Serwist 標準の `StaleWhileRevalidate` を使う。navigation preload の応答は Serwist の strategy handler が消費する（試作で確認済み）。

代替案: SW の fetch ハンドラを自前で書く。キャッシュ・preload・waitUntil の扱いを自前で持つことになり、得るものがないので採らない。

### D2. 保存してよい応答は HTML 中の目印で判定する

`StockItemsClient` は `initialItems` が非 null のときだけ、描画時刻を持つ要素（`data-stock-snapshot-at="<epoch ms>"`）を出す。SW の `cacheWillUpdate` プラグインは、ステータス 200 かつ本文にこの目印があるときだけ保存を許す。`NEXT_REDIRECT` の応答、エラー、`initialItems` が null の描画には目印がないので保存されず、既存のエントリも上書きされない（Serwist の `cacheWillUpdate` が null を返すと書き込まれない）。

本文の判定は純粋関数（例: `isCacheableStockItemsHtml(text)`）にして単体テストする。本文の読み取り（約 260KB）は裏の取り直しの中で行うので、表示までの時間には乗らない。

代替案: 応答ヘッダーで印を付ける。App Router の page からはヘッダーを付けられず、`/stock-items` は middleware も通らない（#362）ので採らない。

### D3. 裏の取り直しが拒否による転送なら、保存済みエントリを消す

同じ `cacheWillUpdate` で、次のどれかなら保存せず、`pantry-stock-items-page` のエントリを削除する。

- 本文が `/auth/clear-session`・`/login`・`/no-group` への `NEXT_REDIRECT`（実際の SSR の転送先は `/auth/clear-session`）
- opaqueredirect（status 0）。セッション cookie が無いときの `next.config.ts` の redirects による `/login` への 307 はこの形で SW に届く（#362 より前は middleware の 307 だった。形は同じ）

アクセストークンの期限切れは転送ではない。SSR は初期在庫なしの 200 を返すので、目印がなく保存されず、保存済みのエントリも残す。画面はそのエントリから表示し、D5 の取得の中でトークンを更新する（`getSession()` が期限切れのトークンを更新し、更新できなければ D5 の 401 の扱いになる）。

自前の `cacheWillUpdate` を付けると Serwist 標準の「200 と status 0 を保存する」プラグインは外れるので、status 0 は明示的に拒否する。画面の移動は D5 の API 拒否で行う（401 のみ。403 は消去だけで、移動は AuthGuard）。SW から画面へのメッセージは使わない（同じ状況で画面側の API 取得も 401/403 になるため、移動の契機は 1 つで足りる）。`/no-group` へはサーバーではなく AuthGuard が画面側で移すので、その経路は D5 の 403 による消去で拾う。

### D4. 描画時刻を SSR で埋め込み、hydration 後に古さを判定する

`page.tsx` は `getInitialStockItems()` の後で `renderedAt = Date.now()` を取り、`StockItemsClient` に渡す（cookies 読み取りの後なので Cache Components の制約に触れない。builder は dev で検証エラーが出ないことを確認する）。RSC ペイロードにも同じ値が載るので、保存済み HTML からの hydration でも値は一致する。

古さの判定は render 中ではなく mount 後の effect で行う（render 中に `Date.now()` を読むと hydration の不一致になる）。`Date.now() - renderedAt >= STALE_THRESHOLD_MS` なら古い。しきい値は 10 秒（ネットワーク経由の新しい HTML は描画から表示まで 1 秒もかからないため、誤判定しない余裕を取る）。

文言: 1 分未満「たった今」、60 分未満「N分前」、24 時間未満「N時間前」、それ以上「N日前」。

代替案: SW が返すときに印を付ける（案 2）、毎回印を出す（案 3）。ユーザーが案 1 を選んだ（設計書）。

### D5. 古いときはマウント直後に取得し、結果で印を消すか画面を移す

`useStockItems` に `isStale`（D4 の判定結果）を入れる。古いときは `initialItems` があっても最初の取得を飛ばさない。結果ごとの扱い:

- 成功: 一覧を置き換え、`isStale` を false にする
- `HttpError` の 401: Supabase のセッションを 1 回更新し、新しいトークンで 1 回だけ取り直す。通れば一覧を置き換えて印を消す。更新を拒否された、または取り直しも 401 なら `pantry-stock-items-page` を消してサインアウト（ログイン画面へ）する。更新が通信エラー（`AuthRetryableFetchError`）で失敗したときは圏外と同じ扱いで、一覧と印を残し、消去もサインアウトもしない（`refreshAccessToken` は `refreshed` / `offline` / `denied` を返して区別する）。別タブなどが先にリフレッシュトークンを回転させて更新が破棄された（`AuthRefreshDiscardedError`）ときは拒否ではない。保存されたセッションを読み直し、トークンがあれば `refreshed`、無ければ `denied` とする
- `HttpError` の 403: `pantry-stock-items-page` を消し、印も消す。画面は移さず、所属を取り直す（`refreshGroup`）。推測 groupId の 403 が `/api/groups/me` の確定より先に届くことがあり、ここで `/no-group` へ移すと所属の残るユーザーを誤って移してしまう。取り直した結果、所属がゼロなら AuthGuard が `/no-group` へ移し、所属が残れば effectiveGroupId が変わって通常の取得になる。保存済みの一覧がない未確定の推測取得の 403 も同じく所属を取り直す（D9）。401 でサインアウトするときも印は消す
- それ以外（ネットワーク失敗など）: 一覧と印をそのまま残し、ページ全体のエラーに切り替えない。印が残ったまま通信が戻ったときのため、古い一覧を表示している間だけ `online` と画面復帰（`visibilitychange` が visible）で最新を取り直す（進行中なら重ねず、結果の扱いはこの D5 と同じ）。印が消えたらリスナーは外す

古い一覧は、最初に受け取ったときの groupId に結びつく。`effectiveGroupId` がそれと変わったら、古い一覧と印を捨てて通常の取得（Loading）にする（推測 groupId が 403 になり別のグループに確定する場合も同じ）。この切り替えは effect の中で行うため、グループが変わった直後の描画で旧グループの一覧が 1 フレーム描かれないよう、hook は描画時に「古い一覧を表示中で `effectiveGroupId` が古い一覧のグループと違う」なら空の一覧・印なし・Loading を返す。`accessToken` だけが変わったときは古い表示を続ける。

古くないとき（新しい HTML）は今までどおり最初の取得を飛ばす。

取得 effect はトークンの値ではなく「トークンがあるか」に依存し、取得は常に最新のトークンを ref から読む（#362 のスライディング更新でトークンだけが変わったときに全件を取り直さないため）。古い表示中にトークンだけが変わっても新しい取得は始めず、進行中の取得の結果で印を消す。D5 の 401 の更新とスライディング更新が重なっても、supabase-js がロックで直列にし、後の更新は回転済みのリフレッシュトークンを使うので、余分な更新が 1 回増えるだけで済む。

### D6. 取得の順序ガードを 1 本の連番にまとめる

メインの取得、Realtime の再取得、D5 の取得のすべてで、開始時に連番を進め、応答時に「すでに反映した番号」より古ければ捨てる（「最後に始めた取得」とは比べない。新しい取得が未着のうちに古い取得が成功すれば反映し、新しい取得が失敗しても空の一覧にしない）。成功・失敗の両経路で同じ判定を使う。あわせて、取得時の groupId が今の `effectiveGroupId` と違う結果は、成功も失敗も捨てる（グループ切り替え前に始まった Realtime の再取得や 401 の取り直しが、切り替え後に届いて前のグループの一覧で上書きするのを防ぐ）。古い在庫の表示中は D5 の取得と SUBSCRIBED の再取得がほぼ同時に走るが、どちらの応答も同じ時点以降のデータなので、後に始めた方を採れば正しい。これで Issue #338 の順不同上書きをこの変更で悪化させない（部分的には直る）。

代替案: SUBSCRIBED の再取得を古い表示の間だけ抑止する。Realtime 側に画面の状態を持ち込むことになり、抑止の解除漏れで取りこぼしが起きうるので採らない。

### D7. 破棄は画面から `caches.delete` を呼ぶ 1 つの関数にまとめ、破棄より前に始まった取り直しは書き戻さない

`clearStockItemsPageCache()`（`caches` がない環境では何もしない）を用意し、次の場所から呼ぶ:

- `AuthContext` の `signOut`（Supabase のサインアウトより前に await する）
- `AuthContext` の `switchGroup`（グループ cookie の更新と同時）
- ログインの開始時（`signInWithGoogle` で OAuth へ移る前）。ログイン成功後では遅い。OAuth 後は `/auth/callback` から `/stock-items` へ直接移り、そのナビゲーションに SW が保存済み HTML で即答するため
- グループへの参加の成功時（`/join` から別のグループに入ると、保存済みの一覧が前のグループのままになるため）
- `/auth/clear-session` へ移る前（画面側で呼べる経路のみ。サーバー側の route だけで終わる経路は D3 と D5 で拾う）
- D3（SW 内）と D5

破棄の直前に始まっていた裏の取り直しが、破棄の後に前のユーザー・前のグループの HTML を書き戻すと、アンチゴール（前のユーザー・グループの在庫が一瞬でも出る）に反する。これを防ぐため、`clearStockItemsPageCache()` は消去の時刻を端末内に記録し（例: 別のキャッシュ `pantry-stock-items-meta` に `clearedAt`）、SW は取り直しの開始時刻（SW の時計、`handlerWillStart` で記録）がそれより前なら保存しない。再確認は 2 回行う。本文の読み取りは約 260KB で数百ms かかりうるので、`cacheWillUpdate` では本文を読んだ後、返す直前に確認する。さらに `cacheDidUpdate`（書き込み後）で確認し、開始が消去より前なら書いたエントリを削除する。どちらも同じ端末の時計なので、ずれの問題はない。記録の方法は builder に任せるが、この不変条件（破棄より前に始まった取り直しは保存しない）をテストで固定する。

代替案: `Clear-Site-Data: "cache"` ヘッダー。precache と静的アセットのキャッシュまで消え、次回の表示が遅くなるので採らない。SW へのメッセージ: SW の制御前や更新中に届かない場合があるので採らない。

### D8. 印の見た目は案 D

ヘッダーのグループ名の近くに小さなバッジ（スピナー + 文言）、ヘッダー直下に高さ 2〜3px の teal の読み込みバー、一覧を `opacity: .55` 前後に落とす。モックは `.superpowers/brainstorm/93325-1797724277/content/stale-indicator.html`。圏外で取得に失敗した後もバッジ・バー・減光は残す（スピナーを止めるかは builder の判断）。`prefers-reduced-motion` ではスピナーとバーのアニメーションを止める。

### D9. 所属グループの取得が通信エラーで失敗したら「未確定」とし、推測グループのまま留まる

`fetchMyGroups` の失敗（圏外などの例外。403/404 は `authApi` が `[]` を返すので別）を、これまでは `[]`（所属なし）と同じに扱っていた。すると保存済み HTML を圏外で開いたとき `group` が null になり、AuthGuard が `/no-group` への遷移を繰り返し、古さの印も出ない。

推測グループ（`initialGroupId`、cookie / localStorage 由来）があるときに限り、失敗を `AuthContext` の `groupsUnconfirmed=true` として持つ。`applyGroups` は呼ばない（`group` は null のまま、`initialGroupId` も保つ）。AuthGuard は `groupsUnconfirmed && initialGroupId` の間は `/no-group` へ移さない。`group` は null のままだが、書き込みは止めない。書き込みは推測グループ（`effectiveGroupId`）へ送られ、可否はバックエンドの所属確認で決まる（#182 以降の既存挙動。圏外の表示中に操作を止めるのは目的に反する）。推測グループが無いとき（空文字を含む。AuthGuard と同じ真偽値判定）は従来どおり所属なしとして扱う（表示する画面が無く空白になるため）。未確定の間は、`online` イベントと画面復帰（`visibilitychange` が visible）で同じトークンのまま所属を取り直し、結果で確定する（所属なしなら `/no-group`）。未確定の間に在庫取得が 403 で拒否されたときも、D5 の経路で所属を取り直す。取得は呼び出しごとの連番で順序を守り、古い応答（古いトークンの失敗など）は捨てる。古い応答では未確定へ戻らない（確定後に新しい所属の取得が失敗すると未確定に戻り、online/visibility で取り直す。group は残るので遷移・書き込みへの影響はない）。サインアウトでも実行中の取得を無効にする。確定した所属に推測グループが含まれないときは、脱退済みのグループの一覧を次回起動で出さないよう保存済みの一覧を消す（D3 の破棄に加える）。本当に所属が無くなっていれば在庫取得が 403 になり、D3 / D5 の仕組みで保存済み一覧が消える。

代替案: 推測グループから合成した `group` を置く。名前・ロールが無く、未確定が「確定済み」に見えて、所属の取り直しが起きなくなるので採らない。

## Risks / Trade-offs

- [端末の時計が大きくずれていると、新しい HTML でも印が出る、または古い HTML で印が出ない] → 前者は最新取得の成功で消える。後者は最新取得で一覧が置き換わるので、古い在庫が残り続けることはない
- [1 回の表示で Go API の在庫取得が 2 回になる] → 家庭用の規模で許容（設計書）。Supabase pooler の接続数は Go 側のプールで上限がかかる
- [デプロイ直後、新しい SW が制御を取った後に古い HTML が古いチャンクを要求する] → 古いチャンクは precache に残る。失敗しても既存の chunkLoadRecovery が全キャッシュを消して 1 回リロードする。試作で 2 回再現して壊れなかった
- [保存済み HTML の破棄漏れで前のユーザー・グループの在庫が出る] → 破棄を 1 関数にまとめ、サインアウト・切り替え・ログイン成功の 3 か所をテストで固定する。漏れても D5 の取得で 403/置き換えになる
- [hydration 不一致] → 判定は effect で行い、render では `renderedAt` の値だけを使う
- [E2E の `sw` project は認証を持たない] → SW の判定ロジックは純粋関数の単体テストで固め、認証付きの SW 挙動は本番での計測（tasks の最後）で確かめる。E2E に認証付き SW を足すかは test-design が判断する

- [初回描画時間（#365）の意味が変わる] → 保存済み HTML から出た表示では、first-contentful-paint は古い一覧が描かれた時刻になる。これはこの変更が縮めたい「最初の在庫が見えるまで」そのものなので、計測は変えない。ただし保存済み HTML から出た回とネットワークから出た回を区別する列は無い。どちらも `swControlled` は true になる。保存済み HTML から出た回は `responseStart` がネットワークの往復を含まず小さくなるので、集計ではそれで見分ける（推測。8.1 の本番計測で確かめる）。列を足すかは計測結果を見て別 Issue で判断する

## Migration Plan

- 追加の設定・依存・バックエンドの変更はない。マージで本番に出る
- 既存端末は新しい SW の install 後、最初の `/stock-items` 表示でエントリができ、次回から即表示になる
- ロールバック: revert して再デプロイ。旧 SW に戻ると `pantry-stock-items-page` は使われなくなるだけで害はない（残っても読まれない）

## Open Questions

- 公開後、スマホ想定（CPU 4 倍遅く）で 22ms を超える場合に HTML を軽くするかは、計測結果を見てから別 Issue で判断する
