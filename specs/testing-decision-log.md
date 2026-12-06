# Testing Decision Log

`specs/testing-strategy.md` の「判断基準の更新ログ」本体。テスト設計時に過去の判断根拠を確認する場合はここを参照する。新しいエントリの追記フォーマットは `specs/testing-strategy.md` の「判断基準の更新ログ」セクションのテンプレートに従う。

<!-- ログはここから下に追記する -->

### 2026-05-26: モーダルexit animationとE2Eテストの干渉

- **対象シナリオ:** filter.spec.ts F-4/F-5、stock-items.spec.ts D-1/D-2、url-registration.spec.ts フルフロー
- **変更前:** `createItem()` ヘルパーが article 表示確認後すぐ次の操作へ移る
- **変更後:** `await expect(page.getByRole("dialog")).not.toBeAttached()` を追加して exit animation 完了を待つ
- **理由:** `AnimatePresence` の exit animation（200-300ms）中は dialog の DOM 要素が残存し、Playwright strict mode のロケータが複数要素を解決してエラーになる
- **一般化した基準:**
  1. モーダルを閉じた直後に `page.getBy系` でページ要素を操作する E2E テストは `await expect(page.getByRole("dialog")).not.toBeAttached()` を挟む
  2. 2つのモーダルが一時的に共存するシナリオ（例: URL登録モーダル→作成モーダルの遷移）では `getByRole("dialog")` ではなく内部要素（`getByLabel("名前")` 等）で待機する
  3. `AnimatePresence` を追加・変更したコンポーネントがある場合、関連 E2E テストのモーダル close 後の操作に上記 wait が必要かを確認する
- **tasks.md チェックリスト追加基準:** モーダルやアニメーションを含む変更の tasks.md には以下のタスクを加える
  - `- [ ] 既存E2Eテストのモーダル操作後のlocatorに not.toBeAttached() 待機が必要かを確認する`
  - `- [ ] ローカルで E2E テストを実行してpassすることを確認する（dev server 起動後に npx playwright test）`

### 2026-06-17: SW ランタイム戦略変更は既存 sw project E2E を更新する（新規 spec を足さない）

- **対象シナリオ:** service-worker.spec.ts S-8（shell HTML のキャッシュ戦略）
- **変更前:** S-8 は StaleWhileRevalidate 挙動（合成 v1 HTML を植え、再訪で植えた v1 が即描画される）をアサート
- **変更後:** NetworkFirst 挙動（オンライン再訪で植えた stale ではなくネットワークの実 HTML が描画され、キャッシュも実 HTML で上書きされる）をアサートするよう**既存テストを更新**。新規 spec ファイルは追加しない
- **理由:** SW のランタイムキャッシュ戦略はブラウザ実 SW を介さないと検証できず（判断ツリー Q1=Yes / 外部API不要なので Mock=`sw` project, `serviceWorkers: "allow"`）、かつ既存 S-8 を放置すると旧 SWR 挙動を緑のままアサートし続けてしまう。戦略を変える PR では該当 E2E の**更新が必須**
- **一般化した基準:**
  1. `sw.ts` のランタイムキャッシュ戦略（document/static/api の handler）や `next.config.ts` の pre-cache 内容を変更したら、`service-worker.spec.ts` の該当シナリオを**新仕様に書き換える**（net-new spec は足さない）
  2. SW E2E は `npm run test:e2e:sw`（`sw` project, 本番ビルド, port 3001）で opt-in 実行し pass を確認する。`mock`/`preview` project は SW を block するため SW 挙動の検証には使えない
  3. E2E アサートは「新戦略でしか通らない」discriminator になっているか（旧戦略では落ちるか）を確認する
  4. ChunkLoadError 自己回復のような副作用ロジックは実ブラウザ再現が高コスト/flaky なため、mock したグローバル（`caches`/`serviceWorker`/`sessionStorage`/`location.reload`）への unit で担保し E2E を増やさない

### 2026-06-18: AnimatePresence 由来の E2E flaky はテスト環境で reducedMotion により無効化する（アサート whack-a-mole より優先）

- **対象シナリオ:** filter.spec.ts F-3（買いたいものだけフィルター）ほか filter/modal の AnimatePresence 干渉クラス全般
- **変更前:** flaky が出るたびに該当アサートへ `not.toBeAttached()` 待機を個別追加（whack-a-mole）
- **変更後:** アプリを `<MotionConfig reducedMotion="user">` で包み、Playwright の `mock`/`preview` project に `contextOptions: { reducedMotion: "reduce" }` を設定して、テスト環境で framer-motion の transform/layout アニメをまとめて無効化する
- **理由:** flaky の真因は exit fade のレースではなく、`layout`/`popLayout` の **transform/layout churn でカード位置が動き locator/click が moving target になる**こと（`toBeVisible` は opacity を見ず、解消は AnimatePresence の unmount で起きる）。reducedMotion="user" は本番では prefers-reduced-motion を尊重する a11y 改善になり、テスト専用フラグを増やさない
- **一般化した基準:**
  1. framer-motion の `layout`/`AnimatePresence`/transform アニメ起因の E2E flaky は、まず**テスト環境での reducedMotion 無効化**で対処する（個別アサート待機の追加は補助）
  2. `reducedMotion` は @playwright/test では top-level `use` ではなく **`contextOptions: { reducedMotion: "reduce" }`** に置く。`sw` project には付けない
  3. reducedMotion は transform/layout を無効化するが **opacity exit は残る**ため、unmount を待つ既存の `not.toBeAttached()` 待機は引き続き load-bearing。除去しない
  4. flaky fix は「1回 green」では不十分。ローカル `--repeat-each` が不可なら CI の該当ジョブを複数回再実行して連続 green を確認する

### 2026-09-01: 非同期イベントの競合（race）を扱うロジックは、両方の到着順序を個別にテストする

- **対象シナリオ:** `useStockItems.test.ts`（parallelize-auth-init, Issue #236）の推測フェッチ失敗時の再試行ロジック
- **変更前:** 「フェッチ失敗 → 確定が後から届く」という1方向の順序のみをテストし、review clean と判断していた
- **変更後:** 「確定が先に届く → フェッチ失敗が後から処理される」という逆順序のテストも追加。両方が揃って初めて「先行フェッチ失敗時に確定groupIdと一致すれば一度だけ再試行する」ロジックが正しいと言える
- **理由:** 2つの非同期イベント（推測フェッチの reject と groups 確定の resolve）の到着順序は保証されない。片方の順序だけを discriminator にしたテストは、そのテスト自体は正しく red/green するにもかかわらず、逆順序では同じ silent-empty-state バグを再現してしまう実装を green のまま通してしまった（task review では検出されず、最終ブランチ全体レビューで発覚）
- **一般化した基準:**
  1. 2つ以上の非同期イベント（Promise の resolve/reject、React state 更新）の相対タイミングに依存するロジック（cancel フラグ、dedup、リトライ判定など）を追加・変更したら、**あり得る到着順序をすべて列挙し、それぞれに対応するテストケースを書く**。「代表的な1パターンで通った」は不十分
  2. 到着順序を制御するテストは `deferred()` 相当のヘルパー（resolve/reject を外部から任意タイミングで発火できる Promise）で書く。`waitFor` だけに頼ると、たまたま実装がフラッシュされるタイミングに救われて偽陽性の green になりうる
  3. task レビュー（変更差分のみを見る）はこの種のクロスタイミングの見落としを検出しにくい。race/timing ロジックを含む変更は、task レビューで Approved でも最終ブランチ全体レビューで再度トレースする価値がある

### 2026-09-04: E2E の同期待ちは「実際のシグナル」を待つ。副産物として機能していた proxy は前提が変わると壊れる

- **対象シナリオ:** realtime-sync.spec.ts（Supabase Realtime 購読の E2E、Issue #238 / PR #245）
- **変更前:** Realtime 購読完了の待機に `page.waitForLoadState("networkidle")` を使用（購読完了そのものを待っているわけではなく、購読が HTTP トラフィックの沈静化と同じタイミングで起きることを期待した代理シグナル）
- **変更後:** `window.__supabaseRealtimeSubscribed` フラグ（channel の `.subscribe()` コールバックが `SUBSCRIBED` を報告した時点で立てる、フラグ自体は読み取り専用で副作用を持たない）を `page.waitForFunction` で直接待つ。**追記（同日）**: 当初はこの `SUBSCRIBED` コールバックが本番挙動に関与しない前提だったが、その後同じコールバックに再フェッチ（lost-event window を閉じる修正、後述）が追加されたため「本番挙動には関与しない」は現在は成立しない。フラグ自体は今もテスト専用・読み取り専用のままで無害
- **理由:** `networkidle` は HTTP リクエストの活動量だけを見る。Realtime の `phx_join` ハンドシェイクは既に開いている WebSocket 上を流れるため、`networkidle` は本来これを観測できない。それでも動いていたのは、購読処理がマウント時に同期的に呼ばれていたため、HTTP がまだ沈静化していないタイミングに偶然乗っていただけ。Supabase SDK を動的 import 化した変更（本 PR の主目的）で `.subscribe()` 呼び出しが非同期フックの後ろに移動し、この偶然の一致が崩れて初めて顕在化した（CI で同一アサートが複数回連続失敗するまで誰も気づかなかった）
- **一般化した基準:**
  1. 「本来観測したいイベントを直接見ていない wait」は、たとえ現状動いていても **副作用に依存した proxy** であることを疑う。特に `networkidle` / 固定 `sleep` / 無関係な要素の出現待ちなどで非同期処理の完了を代用している箇所は、その処理のタイミングを変える変更（同期→非同期化、fetch のバンドル分割・遅延読み込みなど）が入るたびに再検証する
  2. E2E からしか観測できない非同期完了（WebSocket 購読確立など）は、本番コードに最小限のテスト専用シグナル（グローバルフラグ等）を用意し、`waitForFunction` 等で直接待つ。本番挙動を変えない（データ取得や副作用を伴わない）ことをレビューで確認する

### 2026-09-04: `.serial` スイートの後片付けが最後のテストにしかない場合、retry がその後片付けごと汚染される

- **対象シナリオ:** realtime-sync.spec.ts の `test.describe.serial`（INSERT → wantToBuy トグル → DELETE の3テスト、DELETE が最後に作成物を片付ける設計）
- **変更前:** 後片付け（DELETE）は3番目のテストの中でのみ行われていた。`.serial` は途中のテストが失敗すると残りをスキップするため、2番目のテストが失敗すると DELETE は実行されず、1番目のテストが実際に作成した行が DB に残る
- **変更後:** `test.beforeAll`（`.serial` グループの retry 単位＝「1回の試行」ごとに再実行される。`test.beforeEach` は個々のテストの間でも発火するため、直前のテストが作った物を消してしまい別の問題を起こす）で、その回の試行を始める前に同名の残留データを必ず削除する
- **理由:** `.serial` は失敗すると **グループ全体を先頭からやり直す**。後片付けが最後のテストの中だけにあると、直前の失敗の残留データが retry に持ち越され、2回目以降のテストが「本来検証したい非同期の伝播」を経由せず、ただの REST 初期フェッチだけで assertion を満たしてしまう（偽陽性の pass）。今回は Realtime 配信の疑わしい遅延を調査する過程で、retry が不自然に速く（1〜2秒で）pass するログから発覚した
- **一般化した基準:**
  1. `.serial` スイートで作成した行・状態を最後のテストでのみ片付ける設計は、**途中のテストが落ちると後片付けごと skip される**ことを前提に見直す。retry 前提の CI（`playwright.config.ts` の `retries`）を使うなら、グループ単位の `beforeAll` で「その試行を必ずクリーンな状態から始める」保証を持たせる
  2. 挙動が怪しく速い pass（本来ネットワーク往復や非同期処理を要するはずのアサートが数百ms〜1秒台で通る）は、その pass が本当に検証したい経路を通っているか疑うシグナル。実測時間を pass/fail の判定だけでなく **タイミングの妥当性**込みで読む
  3. 外部インフラ（Supabase Realtime 等）由来の断続的な遅延・欠落が原因と判明し、かつ根本原因の追跡がコストに見合わないとユーザーが判断した場合は、（a）retry を汚染しないようテストの後片付けを堅牢化した上で、（b）該当 describe ブロックの `retries` を `test.describe.configure({ retries: N })` で個別に引き上げて許容する。プロジェクト全体の `playwright.config.ts` の retries は変更しない
  4. **追記（同日、訂正あり）**: 一時、E2E テストユーザーの `group_members` 蓄積（263件、`global-setup.ts` が CI 実行毎に新規 group を作成する一方 `DELETE /api/groups/:id` 未実装で片付けられていなかった）を根本原因と誤認した（263→1 に削除した直後にたまたま green になったことに引きずられた n=1 の相関）。直後に group_members=4 の状態でも同じ 4/4 失敗が再現し、さらに同一 Vercel Preview deployment・同一コードの rerun で fail→pass が再現したため、コード・行数・deployment のいずれにも相関しない**純粋な間欠的インフラ不安定性**と判明（根本原因は未特定のまま、詳細は Issue #247）。retry 許容（上記1-3）は変更なしで妥当。教訓: **1回の「対策後に green になった」だけで因果を確定しない**。同一条件での再現・反証（今回で言えば行数を変えて再度落ちるか、同一 deployment を rerun して安定するか）を試すまでは "相関" と "確定した原因" を区別して報告する。`group_members` の無制限蓄積自体は別の実際の問題として残り（衛生上クリーンアップ済み）、`DELETE /api/groups/:id` の実装は引き続き追跡する

### 2026-09-04: 同じ不変条件が複数の独立した経路で冗長に保証されている場合、1箇所だけを崩す discriminator では検出できない

- **対象シナリオ:** startupFetch.integration.test.tsx（Issue #236 の並行フェッチ保証、`useStockItemsRealtime` の Supabase クライアント非同期化に伴う健全性確認、PR #245 Task 6）
- **変更前:** discriminator（意図的に実装を直列化して該当テストが red になることを確認する手法）を1回試して red にならなかった時点で「テストは discriminator として機能していない」と誤判定しそうになった
- **変更後:** `AuthContext.tsx` の `getSession` 効果と `onAuthStateChange` 効果、それぞれを個別に直列化する2回の試行では red にならず、両方を1つの pending Promise で同時に直列化する3回目でようやく red になった。つまり Issue #236 の保証（groups 確定を待たずに items フェッチを開始する）は、2つの独立したコードパス（`onAuthStateChange` 効果自体と `loadGroups` の dedup ガード）によって **冗長に** 満たされていた
- **理由:** discriminator が一度で red にならないことは、必ずしも「テストが無意味」を意味しない。むしろ「保証がどこで作られているか」を1回の試行だけで決めつけず、疑わしい経路を1つずつ、最終的には組み合わせで潰していく必要がある。今回は3パターン目でようやく本当の直列化ポイントが判明した
- **一般化した基準:**
  1. discriminator が red にならない場合、直ちに「テストが弱い」と結論せず、**保証を作っている可能性のある経路を複数列挙**し、それぞれを（必要なら組み合わせて）直列化・無効化してから再判定する
  2. 冗長な二重保証が見つかった場合は bug ではなく発見（informational）として記録する。ただし「片方の経路だけが壊れても、もう片方が偶然カバーしてテストは green のまま」というリグレッション検出の穴が残ることは明示しておく（今回は非アクショナブルとして許容したが、該当コードを次に触るときの注意点として引き継ぐ）

### 2026-09-10: `browser.newContext()` は Playwright project の `storageState` を暗黙に引き継ぎうる。未認証コンテキストが必要なテストは明示的に空の `storageState` を渡す

- **対象シナリオ:** auth.spec.ts S-4（middleware による未ログインリダイレクトの `javaScriptEnabled: false` discriminator、ssr-cookie-auth-phase-a Task 10）
- **変更前:** `browser.newContext({ javaScriptEnabled: false })`（`storageState` を明示的に渡さない）で「project の `storageState`（`.auth/user.json`、認証済み）を引き継がない、まっさらな未認証コンテキストが作れる」という前提でテストを書いた
- **変更後:** 実際に `page.goto("/stock-items")` すると `/login` ではなく `/stock-items` に到達し、cookie を確認したところ認証済み cookie が存在していた——`browser` fixture 経由の `newContext()` は project の `storageState` を暗黙に引き継いでいた。`storageState: { cookies: [], origins: [] }` を明示的に渡すことで解消した
- **理由:** 「未認証コンテキストが必要」という前提を、`newContext()` に何も渡さないことのみで満たそうとすると、project 設定次第で静かに満たされないことがある。1回目の RED→GREEN 試行はこの前提の誤りに気づかずに実施され、無効な結果（両方の状態で red になり、何も判別していない）を「discriminator が機能している」と誤認しかけた
- **一般化した基準:**
  1. project レベルで `storageState` を設定している repo では、未認証コンテキストが必要なテストは `browser.newContext()` に **必ず明示的に空の `storageState`（`{ cookies: [], origins: [] }`）を渡す**。「何も渡さなければ独立したコンテキストになるはず」という仮定に頼らず、cookie の有無を実際に確認してから前提として採用する
  2. 認証状態を discriminator の前提にするテスト（未認証 vs 認証済みの挙動差を検証するテスト）を書いたら、まず「実際に意図した認証状態になっているか」を（cookie 確認や実際のページ到達先で）検証してから、本来検証したいロジックの RED→GREEN に進む

### 2026-09-10: サーバー側 discriminator の RED は「pre-change のコード」を忠実に再現しないと、何も判別しない

- **対象シナリオ:** auth.spec.ts S-4（同上）。middleware 導入前は `AuthGuard`（クライアント側）が未ログインリダイレクトを担っていた
- **変更前:** RED を確認する際、単に `middleware.ts` を一時的に退避しただけで JS 無効コンテキストのテストを実行し、red になったことを「discriminator が機能している証拠」として採用しかけた
- **理由:** この時点での `AuthGuard.tsx` は既に本 change（Task 6）でクライアント側リダイレクトを削除済みだったため、「middleware を退避した状態」は pre-change の実装ではなく「redirect ロジックがどこにも存在しない状態」だった。この状態では JS 有効・無効のどちらでも red になり（何もリダイレクトしないため）、「JS 無効時特有に server-side redirect が効かなくなる」ことを何も証明していなかった
- **変更後:** `AuthGuard.tsx` に pre-change の client-side redirect（`if (!session) { router.push("/login"); return; }`）を一時的に再導入した状態で middleware を退避し、JS 無効テストが red・JS 有効テストが green という非対称な結果になることを確認してから、両ファイルを完全に復元した（`git diff` が空であることを確認）
- **一般化した基準:**
  1. 「本 change 適用前のコードに red になることを確認する」という要求は、**該当ロジックを削除しただけの状態（何も存在しない）ではなく、削除前に存在していた実際のメカニズムを一時的に再現した状態**で検証する。前者は「何かが起きるはずなのに起きない」ことしか証明せず、後者だけが「新しい経路（server-side）と旧い経路（client-side）の違い」という本来証明したい主張を証明する
  2. RED 確認のために一時的にコードを変更した場合は、変更前後で対象ファイルの `git diff` が空になることを commit 前に必ず確認する

### 2026-09-10: e2e-preview の flaky率は「最新 attempt だけを見る集計」では過小評価される。rerun は「1回で必ず直る」わけではない

- **対象シナリオ:** realtime-sync.spec.ts（Issue #247、Issue #258/PR #259 の作業中に CI 実行履歴を根拠にした傾向分析を実施）
- **変更前:** 「Issue #247 は間欠的な軽微な不調で、rerun すれば通る」という経験則的な理解のみで、実数による裏付けはなかった
- **変更後:**
  1. `gh run list` はワークフロー run ID ごとに**最新 attempt の結論しか表示しない**。途中の attempt（rerun 前）が失敗していても、後の attempt が成功していればその run は単に "success" として見え、失敗が発生した事実そのものが集計から消える。flaky率を測るには `gh api repos/.../actions/runs/{id}/attempts/{n}` で attempt 単位の履歴を全数取得する必要がある
  2. 2026-06-22〜08-02 の約6週間、e2e-preview の失敗率が 94%（61失敗/65完了）という極端な期間があったが、これは Issue #247 とは別原因（`@playwright/test` の npm バージョンと CI Docker イメージ `v1.60.0-noble` の不一致により、全テストが起動2msで `browserType.launch: Executable doesn't exist` により即死）だった。renovate の依存更新 PR #220（2026-08-03マージ、Docker イメージを `v1.62.1-noble` に追従）で解消済み。この期間を Issue #247 の flaky率計算に含めると数値が大きく歪む
  3. 2026-08-03 以降（原因別の期間を除いたクリーンな母集団）の全78 run について attempt 単位で全数調査した結果、attempt 1 が失敗した run は25件（32.1%）。「19.7%」という中間報告（最終結論だけを見た集計）は rerun で救われたケースを見落として過小評価していた
  4. 実際に rerun された11件のうち、1回の rerun で直ったのは7件（64%）のみ。**2件は複数回の rerun が必要**（うち1件は6回 rerun して7回目でようやく成功）、**2件は最終的に rerun でも解決していない**（うち1件は4回 rerun して計5回連続失敗のまま放置）。「rerun すれば1回で必ず直る」という前回の中間報告は、少数サンプルからの誤った一般化だった
- **理由:** CI のフレーキーさを「大体rerunすれば直る」という感覚だけで運用し続けると、rerun しても直らないケースを見落とし続けるリスクがある。実際に25件中2件（8%）は複数回の rerun を要し、2件（8%）は放置されたまま解決していない——これは「間欠的な軽微な不調」より重い、未解決の根本原因の存在を示す直接証拠
- **一般化した基準:**
  1. CI ワークフローの flaky率を報告・議論する際は、`gh run list` のような**最新 attempt のみの集計**を鵜呑みにしない。rerun で救われた失敗を含めた真の flaky率を知るには attempt 履歴の全数調査が必要
  2. 「rerun すれば直る」という経験則は、実際に何回の rerun で何割が解決するか、解決しないケースがどれだけあるかを実数で検証してから採用する。小さいサンプル（当日遭遇した1〜2件）からの一般化は、ユーザーからの指摘どおり偏りうる
  3. 高失敗率の期間を発見したら、それが調査対象の問題（今回は Issue #247）と同一原因か、別の独立した原因（今回は Docker イメージのバージョン不一致）かを切り分ける。同一原因と決めつけて合算すると、傾向分析そのものが誤った結論に導かれる

### 2026-09-11: 設計時の「どちらの分岐が red になるか」の予想は、モック構成次第で外れる。実測してから実装範囲を決める

- **対象シナリオ:** middleware.test.ts S-9（Issue #260、`isDefinitelyUnauthenticated` による redirect 時の cookie クリア）
- **変更前:** design.md の想定では、`isDefinitelyUnauthenticated` に至る2経路のうち「data===null && error===null」（本当に未ログイン）は `@supabase/ssr` が内部 `setAll()` で既に cookie をクリアしている可能性があり、「確定的無効エラー」経路のみ cookie が残ると予想していた
- **変更後:** 実装前に両経路の RED を実測したところ、**両方とも red**（cookie が残る）だった。理由は、`middleware.test.ts` が `createServerClient` 自体を丸ごとモックしているため、`@supabase/ssr` の実装が内部で `setAll()` を呼ぶかどうかはこのテストの守備範囲外（`getClaimsMock` は `setAll` を呼ばない）——つまり `middleware.ts` 自身は元々どちらの経路でも cookie を明示的にクリアしていなかった。修正は経路を問わず redirect 分岐全体に対して行う形になった
- **理由:** 「片方の分岐は外部ライブラリが既にカバーしているはず」という設計時の推測は、テストのモック境界（ここでは `createServerClient` を丸ごと差し替えている）次第で成立しなくなる。モックが外部ライブラリの内部動作まで再現していない場合、そのライブラリに依存した「既にクリアされているはず」という前提は自コードのテストからは検証できない
- **一般化した基準:**
  1. 設計時に「この分岐は既存の別コンポーネント（ライブラリ・別モジュール）が処理しているはず」という前提でスコープを絞る場合、実装前に实際のテスト環境（モック境界）でその前提が観測可能かを確認する。観測できない場合は「未検証の前提」として扱い、両方の分岐にテストケースを用意してから実装範囲を決める
  2. 設計ドキュメント（design.md）の予想が実測と異なった場合は、実装を予想に合わせて絞るのではなく実測に合わせて修正し、設計ドキュメント側もその場で更新する

### 2026-09-11: レイアウト単位で `cookies()`/`headers()` を無条件に読むと、対象外のルートの E2E まで dev-overlay 経由で巻き添えになりうる

- **対象シナリオ:** health.spec.ts（Issue #182, stock-items-server-component design の Task 10 全体検証で発覚。`RootLayout` を async化し `getServerAuthBootstrap()` で cookie/header を読む変更、`frontend/src/app/layout.tsx`）
- **変更前:** design.md は「`/stock-items` の SSR 化」にのみ着目し、既存 E2E への影響は「基本的に無し」と見立てていた
- **変更後:** `npx playwright test --project=mock` のフル実行で `health.spec.ts`（`getByText("ok")`、非exact）が稀に strict mode violation で flaky になることを確認した。原因は `RootLayout` が `/health` `/login` `/invite` を含む**全ルート**をラップしており、`cookies()`/`headers()` の無条件読み取りにより全ルートが prerendering 対象外の完全動的ルートになったこと。Next.js dev server がこれを `Route "...": Next.js encountered runtime data during prerendering.` という issue として検知し、Dev Tools オーバーレイに code frame（`cookieStore = ` 等のソース断片）を描画する。このオーバーレイが DOM に同時存在すると、非exactな `getByText("ok")` がソース断片中の "ok" を含む語（"c**ok**ieStore" 等）にも一致し、strict mode violation になる
- **理由:** 認証ブートストラップのような「特定ページのために追加したはずの `cookies()`/`headers()` 読み取り」を、そのページ専用のコンポーネントではなく共通レイアウト（`RootLayout` 等、全ルート共通の祖先）に置くと、対象外のルートまで副作用（prerendering 不可・dev-overlay issue 表示）を受ける。その副作用は機能的には無害でも、**非exactな E2E ロケータ（`getByText` の部分一致等）がオーバーレイの描画内容と偶然衝突し、無関係な既存specを flaky にする**という間接的な形で顕在化しうる
- **一般化した基準:**
  1. `cookies()`/`headers()`/`params`/`searchParams` を共通レイアウト（複数ルートの祖先）で無条件に読む変更を加える場合、影響範囲は「その値を使う特定ルート」だけでなく**そのレイアウトの子孫である全ルート**であると認識し、design.md の既存E2Eへの影響セクションではその全ルートを対象に確認する
  2. Next.js dev server のログ（`Route "...": Next.js encountered runtime data during prerendering.` 等の警告）は、ローカル E2E フル実行時に一度は目を通す。警告が出ているルートと、flaky/failing な E2E spec のルートが一致していないか照合する
  3. `getByText(...)`（非exact）を使う既存 E2E は、ページに Next.js Dev Tools のオーバーレイ（issue バッジ・code frame）が重なりうる場合、意図しない部分一致の温床になる。dev-only の挙動に依存した flaky の疑いがあれば、`{ exact: true }` またはより具体的なロケータへの置き換えを検討する。**追記**: CI の e2e.yml も `--project=mock`（`npm run dev` の dev server）で実行するため preview 限定の問題ではなくCI再現性があると判明し、`health.spec.ts` は `{ exact: true }` へその場で修正した（`--repeat-each=5` で5/5 green、フルスイート再実行でも flaky 消失を確認）

### 2026-10-19: middleware から下流（Server Component）へ cookie が届くことは、`req.cookies` ではなく Next が転送するヘッダーで assert する

- **対象シナリオ:** middleware.test.ts S-2（Issue #306 / openspec change `stock-items-single-fetch`。`/stock-items` で期限切れトークンを middleware が更新し、page がその新しいトークンで Go API を 1 回だけ呼ぶ）
- **変更前:** S-2 は `res.cookies`（ブラウザに返す Set-Cookie）だけを確認していた。削除された旧テストは `req.cookies.get(...)` で下流に届く値を確認していた
- **変更後:** `res.headers` の `x-middleware-override-headers` に `cookie` が含まれ、`x-middleware-request-cookie` に更新後のトークンが含まれることを assert する。middleware.ts の `setAll` から `request.cookies.set` を外すと red になることを確認した（PR #308 の全体レビューで指摘、ユーザー承認）
- **理由:** `setAll` は `request.cookies` に直接書き込むため、`req.cookies` を見る assert はほぼトートロジーで、`NextResponse.next({ request })` の作り直しが退行して下流に届かなくなっても green のままになる。しかもこの退行は、古いトークンで Go が 401 → 期限切れなので `null` → クライアントが取り直す、という形で黙って二重取得に戻るだけで、E2E でも検出されない
- **一般化した基準:**
  1. middleware が request を書き換えて下流に渡す処理は、Next.js が下流への転送のためにレスポンスへ載せるヘッダー（`x-middleware-override-headers` / `x-middleware-request-*`）で assert する。これは Unit のモック境界の内側で観測できる、最も下流の地点
  2. 退行が「エラーにならず、性能だけが元に戻る」形で現れる箇所は、E2E では検出されないため、Unit でつなぎ目を直接押さえる

### 2026-10-19: 外部ライブラリの鍵解決・キャッシュ・レートリミッターが絡むエラー判別は、本物のライブラリと httptest で組み、障害中の 2 回目以降まで検証する

- **対象シナリオ:** backend/middleware/auth_test.go B-1〜B-3（Issue #309 / openspec change `jwks-unavailable-no-logout`。JWKS を取れないときは 503、トークン自体の不備は 401）
- **変更前:** 当初の設計（D1）は「keyfunc のエラーに `jwkset.ErrKeyNotFound` が含まれれば 503」だった。この前提は、keyfunc のソースを読んだだけで立てていた
- **変更後:** テスト設計の段階で、本物の keyfunc v3.8.2 / jwkset v0.11.3 と、500 を返し続ける httptest の JWKS サーバーで再現した。`ErrKeyNotFound` が含まれるのは取り直しを実際に行った 1 回目のリクエストだけで、2 回目以降は取り直しのレートリミッター（5 分に 1 回、待ちの上限 1 分）の待ちで即失敗し、判別の目印が無かった。当初の D1 のままでは、障害中のほとんどのリクエストが 401（強制ログアウト）になっていた。実装前に、鍵ストアを先に引くラッパー方式へ設計を改めた
- **理由:** 外部ライブラリのエラーの形は、キャッシュやレートリミッターといった内部状態によって、1 回目と 2 回目以降で変わりうる。sentinel を直接返すスタブの keyfunc や静的な鍵ストアでは、その経路を通らないので、不備を見落とす（2026-09-10「サーバー側 discriminator の RED は pre-change のコードを忠実に再現しないと何も判別しない」と同じ構造）
- **一般化した基準:**
  1. 外部ライブラリの鍵解決・キャッシュ・レートリミッターが絡むエラー判別のテストは、本物のライブラリと httptest のサーバーで組む
  2. 障害時の挙動は 1 回だけでなく、連続したリクエスト（2 回目以降）まで検証する。状態を持つ仕組みは、2 回目以降で別の経路を通りうる
  3. 設計時にライブラリのエラーの形を前提にする場合は、テスト設計の段階で実物を使って再現し、前提が成り立つかを確かめてから実装に入る

### 2026-11-11: PBT の分布確認は、狙った分岐に固有の条件で判定する（結果が似ている別の分岐では合格しない条件にする）

- **対象シナリオ:** sessionCookie.property.test.ts S-2「旧形式・分割あり」（Issue #321 / openspec change `session-cookie-pbt`。生 JSON の cookie を `createChunks` で分割しても `access_token` を読み戻せる）
- **変更前:** 生成器は cookie 値の長さを `k*3180` に合わせていた。分布確認は「chunk が短くなったものが 1 件以上ある」で、Unicode 境界での切り直しの分岐を通ったことの確認としていた
- **変更後:** `createChunks` の chunkSize を小さく（24〜120）して、多バイト文字を必ず含む部分で分割させる。分布確認では、最後以外の chunk の URI エンコード後の長さ L が `L <= chunkSize - 3` のもの（多バイト文字の UTF-8 途中で URIError → 3 文字ずつ削り直し）を数える。`L` が `chunkSize-1` / `chunkSize-2` の ASCII `%XX` 途中の詰めとは区別する。新しい判定を旧生成器に当てると 0 件で落ちることを確認した（PR #326 の全体レビューで指摘、ユーザー承認）
- **理由:** 長さを `k*3180` に合わせると分割位置が ASCII の padding や末尾の `"}}` にしか落ちず、Unicode の切り直しは一度も起きていなかった。それでも分布確認は、ASCII の `%7D` / `%22` のエスケープ途中で切れて短くなった chunk で合格していた。テスト名・設計上は「Unicode 境界の分岐を通る」ことになっていたため、抜けが確認済みに見えていた。あわせて、fast-check v4 の既定 size では `maxLength` を大きくしても実際の長さは `2*minLength+10` 程度で頭打ちになり、「Unicode を多く含む」生成器が実際には短かった
- **一般化した基準:**
  1. PBT の分布確認は、狙った分岐を通ったことを、その分岐に固有の条件で判定する。結果が似ている別の分岐（今回は ASCII エスケープの詰め）でも合格する条件にしない
  2. 新しい判定は、直す前の生成器に当てて落ちることを確かめてから生成器を直す（判定そのものの Red）
  3. fast-check の `maxLength` は上限であって実際の長さではない。長さに依存するプロパティは、長さを明示的に作る（padding の長さを `fc.integer` で指定する、`size` を指定する）か、実測した範囲をコメントに書く
