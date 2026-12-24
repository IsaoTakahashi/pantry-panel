## Why

「買いたい」のトグルは楽観的更新で、`PATCH /api/stock-items/:id` を送る前に画面上の `wantToBuy` を切り替える。削除ボタンの有効・無効はこの画面上の値で決まるため、「買いたい」を OFF にした直後は、サーバーにまだ `wantToBuy = true` が残っているのに削除ボタンを押せる。DELETE が PATCH より先にサーバーで処理されると、`want to buy` の商品は消せない規則によって 409 が返り、「削除できませんでした」と表示されて商品が残る。同じ商品のトグルを続けて押した場合も、2 つの PATCH の応答が逆順に届くと、画面が古い方の値で上書きされる。

e2e の `filter.spec.ts` F-3 がときどき失敗していたのはこのためだった（Issue #408）。片付けの手順で「買いたい」を OFF にしてすぐ削除しており、CI のサーバーの応答が遅いときに DELETE が先に届いて 409 になっていた。テストだけでなく、すばやく操作した利用者にも同じことが起きる。

## What Changes

- ある商品の「買いたい」の PATCH が終わるまで（成功・失敗のどちらでも）、その商品の「買いたい」トグルと削除ボタンを無効にする
  - トグルの表示（`aria-pressed`）は、これまでどおり押した直後に切り替える（楽観的更新はそのまま）
  - PATCH が終わったら、トグルは有効に戻り、削除ボタンは確定した `wantToBuy` に従う
  - 無効にするのは対象の商品だけで、他の商品の操作は妨げない
- 通常表示（`ItemCard`）とシンプル表示（`ItemCardSimple`）の両方に適用する
- e2e の F-3 は、ボタンが有効になるまで Playwright の click が待つので、テストを変えずに安定する見込み。安定しない場合のみテストを直す

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-items-list`: Requirement「買いたいリストへのトグル」に、PATCH の保留中はその商品のトグルと削除ボタンを無効にするシナリオを追加し、「トグル成功で削除ボタンの有効/無効が切り替わる」を、PATCH の完了後に切り替わる形に直す

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（保留中の商品の集合を持ち、返す）
- `frontend/src/components/ItemCard.tsx`、`frontend/src/components/ItemCardSimple.tsx`（保留中ならボタンを無効にする）
- `frontend/src/app/stock-items/StockItemsClient.tsx`（集合をカードに渡す）
- API・backend への影響なし

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems`、`ItemCard`、`ItemCardSimple`、`StockItemsClient`）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: S-1〜S-10。delta spec `stock-items-list` で足した・直した 4 つの Scenario（「トグル成功で削除ボタンの有効/無効が切り替わる」「PATCH の保留中は…無効にする」「PATCH が終わるとトグルボタンが有効に戻る」「「買いたい」を外した直後に削除しても 409 にならない」）は、どれも S-7〜S-10 の少なくとも 1 つで確かめる。S-1〜S-6 はそれを支えるフックの振る舞い（保留の始まりと終わり、重なり、二重呼び出し）
- **バックエンドシナリオ**: なし。DELETE が `want_to_buy = true` で 409 を返す規則は変えず、backend のコードにも触れない

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts` に describe「買いたいの切り替えの保留中は、その商品を pendingToggleIds に入れる」を足す。PATCH は既存の `deferred()` で保留させ、resolve / reject の時点を外から決める（`specs/testing-decision-log.md` 2026-09-01） | 走る |
| Frontend Unit（vitest）カード | `ItemCard.test.tsx` / `ItemCardSimple.test.tsx` に `isTogglingWantToBuy` の有無ごとのボタンの状態を足す | 走る |
| Frontend Integration（vitest）`StockItemsClient` | `StockItemsClient.test.tsx` に describe「StockItemsClient: 買いたいの切り替えの保留中は、その商品のボタンを無効にする」を足す。`updateStockItem` を `deferred()` で保留させ、カードを `userEvent` で操作する | 走る |
| Frontend Unit / Integration（既存） | トグルの成功・失敗・#338 の取り直し・帯（`useStockItems.mutation.test.ts`、`StockItemsClient.test.tsx`）は、PATCH が解決してから見るので変えずに通る。回帰防止 | 走る |
| E2E（Playwright、既存） | `filter.spec.ts` F-3 の片付け（「買いたい」を外してすぐ削除）が、ボタンが有効になるまで click が待つことで安定する。`realtime-sync.spec.ts` の「買いたい」の 2 回連続クリック（preview）は、2 回目の click が 1 回目の PATCH の完了を待つようになる（通りやすくなる方向の変化）。spec は変えない | 走る（`mock` / `preview`） |
| E2E（一時的、コミットしない） | design.md 6.。F-3 と同じ手順で PATCH を `page.route` で数秒遅らせ、修正前のコードで 409（「削除できませんでした」と商品が残る）で落ち、修正後に通ること | 走らない（ローカル） |

#### 実装との約束（テストが前提にする名前）

- `useStockItems` の戻り値に `pendingToggleIds: ReadonlySet<string>` を足す。読み込み直後は空
- カードの props に `isTogglingWantToBuy?: boolean`（既定 false）を足す。省略したときは今までどおり（トグルは有効、削除は `item.wantToBuy` で無効）
- 削除ボタンの無効は HTML の `disabled` で表す（テストは `toBeDisabled()` で見る）。トグルは `aria-disabled="true"` で表し、フォーカスを保つ（`disabled` にしない）。`aria-pressed` は `item.wantToBuy` のまま
- 保留の終わりは、PATCH の応答を画面に反映し終えた（成功）か、押す前の値に書き戻した（失敗）時点。失敗のあとの #338 の取り直しは待たない（取り直しの完了まで保留を延ばさない）。古い一覧の表示中の成功は `applyMutation` が全件の取り直しを待つので、その取り直しが終わるまで保留が続く

#### E2E を足すか

足さない（推奨）。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「保留中にどのボタンが無効（トグルは `aria-disabled`、削除は `disabled`）か」と「保留中に削除を押しても DELETE が飛ばないこと」で、`StockItemsClient` を `deferred()` の PATCH で描けば、E2E では作りにくい「PATCH が終わらない状態」を任意の長さで固定して RTL で確かめられる（S-9、S-10）。無効にしたトグルは編集の入口（商品名のボタン）の中にないので、クリックがカードの編集に抜ける経路もない。F-3 の安定化は、上の一時的な E2E で修正前に落ち・修正後に通ることを示し、PR の CI の e2e（`mock`）が通ることで確かめる。修正前の確認は、修正を足す前のコード（`main` と同じ `useStockItems.ts` とカード）で行う。修正の一部だけを外した状態で落ちても、修正前の競合を再現した証拠にはならない（`specs/testing-decision-log.md` 2026-09-10）。CI の 1 回の成功は、もともと「ときどき落ちる」テストの安定化の証拠としては弱いので、主な証拠はローカルの一時的な E2E とする。

足す案（参考）: 一時的な E2E を `filter.spec.ts` などに残し、PATCH を `page.route` で遅らせた状態で「買いたい」を外すと削除ボタンが無効になり、PATCH の完了後に削除できることを `mock` で毎回確かめる。実ブラウザと実バックエンドで 409 にならないことを回帰として持てるが、遅延の分だけ実行時間が延び、内容は S-10 と重なる。必要ならレビューで判断する。

### フロントエンドシナリオ

#### サマリ

| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | 保留中は pendingToggleIds に入り、成功すると外れる | - | Unit |
| S-2 | 失敗すると外れる（#338 の取り直しは待たない） | - | Unit |
| S-3 | 古い一覧の表示中の成功は、全件の取り直しが終わるまで保留が続く | - | Unit |
| S-4 | 保留中の 2 回目の呼び出しは PATCH しない（同じ描画内の二重呼び出しを含む）。完了後は再び PATCH する | - | Unit |
| S-5 | 2 つの商品の保留が重なっても、片方の完了でもう片方は外れない（両方の完了順） | - | Unit |
| S-6 | 保留中にアンマウントしても、完了で例外もエラー出力も出ない | - | Unit |
| S-7 | ItemCard: 保留中はトグルと削除が無効、`aria-pressed` は変わらない | - | Unit |
| S-8 | ItemCardSimple: 保留中はトグルが無効、`aria-pressed` は変わらない | - | Unit |
| S-9 | 一覧: 保留中はその商品のボタンだけ無効になり、完了後に確定した値に従って戻る | Mock（既存 E2E） | Integration |
| S-10 | 一覧: 「買いたい」を外した直後に削除しても 409 にならない | Mock（既存 E2E F-3 ＋一時的 E2E） | Integration |

---

#### S-1: 保留中は pendingToggleIds に入り、成功すると外れる
**Given:** 一覧を読み込み済み。`updateStockItem` は `deferred()` で保留する
**When:** 砂糖（wantToBuy=false）で `handleToggleWantToBuy` を呼び、そのあと PATCH を `{ ...sato, wantToBuy: true }` で resolve する
**Then:** 保留中は `pendingToggleIds` が `{"3"}` で、砂糖の `wantToBuy` は true（楽観的な値）。resolve のあと `pendingToggleIds` は空で、砂糖は応答の商品に置き換わる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 呼び出し直後（`act` の同期部分）に `has("3")` が true、`items` の砂糖が true。resolve を `await act` で流したあと `size` が 0 | 保留中に入っていることを先に確かめるので、集合を持たない実装（常に空）では落ちる |

**E2E判定:** No
**理由:** フックの戻り値だけで決まる。画面上の振る舞いは S-9 で見る。

#### S-2: 失敗すると外れる（#338 の取り直しは待たない）
**Given:** S-1 と同じ。失敗のあとの一覧の取り直し（`fetchStockItems` の 2 回目）も `deferred()` で保留する
**When:** 砂糖で `handleToggleWantToBuy` を呼び、PATCH を reject する
**Then:** `handleToggleWantToBuy` の Promise が解決した時点で、砂糖の `wantToBuy` は false に戻り、`mutationError` は「買いたいの切り替えに失敗しました」、`pendingToggleIds` は空。取り直しはまだ保留中（`fetchStockItems` は 2 回呼ばれている）。そのあと取り直しを resolve しても `pendingToggleIds` は空のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取り直しを保留させたまま `pendingToggleIds.size === 0` を見る。取り直しを resolve したあとも空 | 取り直しの完了まで保留を延ばす実装では落ちる。`finally` を付け忘れ、成功の経路でだけ外す実装も落ちる |

**E2E判定:** No
**理由:** 失敗と取り直しの順序は `deferred()` でしか固定できない。

#### S-3: 古い一覧の表示中の成功は、全件の取り直しが終わるまで保留が続く
**Given:** 古い一覧を表示中（既存 describe「古い一覧を表示中の変更は、全件を取り直して反映する」と同じ作り方。マウント時の取得は届かない）。PATCH は即座に成功し、`applyMutation` の全件の取り直しは `deferred()` で保留する
**When:** 砂糖で `handleToggleWantToBuy` を呼ぶ
**Then:** 全件の取り直しが保留中の間、`pendingToggleIds` に "3" が残る。取り直しを resolve すると外れる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 上のとおり | 保留の終わりを「PATCH の応答」ではなく「反映し終えた時点」に置くことを固定する。必要性はレビューで判断してよい（落としても S-1・S-2 は成り立つ） |

**E2E判定:** No
**理由:** 古い一覧の表示はブラウザで作りにくく、フックの単体テストで固定できる。

#### S-4: 保留中の 2 回目の呼び出しは PATCH しない。完了後は再び PATCH する
**Given:** 一覧を読み込み済み。`updateStockItem` は `deferred()` で保留する
**When:**
- (a) 砂糖で `handleToggleWantToBuy` を呼び、保留中に（再描画のあとの）`result.current.handleToggleWantToBuy` をもう一度呼ぶ
- (b) 同じ `act` の中で、同じ `result.current.handleToggleWantToBuy(sato)` を続けて 2 回呼ぶ（間に再描画を挟まない）
- (c) (a) のあと PATCH を resolve し、もう一度呼ぶ
**Then:**
- (a)(b) `updateStockItem` は 1 回だけ呼ばれ、砂糖の `wantToBuy` は true のまま（2 回目で false に戻らない）。2 回目の呼び出しの Promise は PATCH を待たずに解決する
- (c) 2 回目の `updateStockItem` が `{ wantToBuy: false }` で呼ばれる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `updateStockItem` の呼び出し回数と引数、`items` の砂糖の値 | (b) は state だけで判定する実装（同じ描画の中では集合がまだ空）を落とすための discriminator。(c) は ref を `finally` で消し忘れる実装を落とす |

**E2E判定:** No
**理由:** ボタンが無効になったあとは画面から 2 回目を押せない。二重呼び出しはキーボードやテストからの備えで、フックで固定する。

#### S-5: 2 つの商品の保留が重なっても、片方の完了でもう片方は外れない
**Given:** 一覧を読み込み済み。`updateStockItem` は呼ばれるたびに別の `deferred()` を返す
**When:** 醤油、砂糖の順に `handleToggleWantToBuy` を呼び、2 つの PATCH を保留させたあと、次の順で完了させる（`it.each`）
- (a) 醤油を resolve → 砂糖を reject
- (b) 砂糖を reject → 醤油を resolve
**Then:** 両方の保留中は `pendingToggleIds` が `{"1","3"}`。先に完了した方だけが外れ、残る方は入ったまま。両方の完了後は空。最終的に醤油は応答の値、砂糖は押す前の値

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 各完了のあとの集合の中身 | 関数形式でない更新（描画時点の集合から作り直す）や、完了で集合ごと空にする実装を落とす。完了順の両方を書く（`specs/testing-decision-log.md` 2026-09-01） |

**E2E判定:** No
**理由:** 2 つの PATCH の完了順はブラウザでは制御できない。

#### S-6: 保留中にアンマウントしても、完了で例外もエラー出力も出ない
**Given:** `updateStockItem` は `deferred()` で保留する
**When:** 砂糖で `handleToggleWantToBuy` を呼び、`unmount()` してから PATCH を resolve する（reject でも同じ）
**Then:** `handleToggleWantToBuy` の Promise は reject されず、`console.error` は呼ばれない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `console.error` を spy して呼ばれないこと、Promise が解決すること | React 18 以降はアンマウント後の state 更新で警告を出さないので、主に `finally` の中で例外が出ないことの確認。価値が薄いと判断すれば省いてよい |

**E2E判定:** No
**理由:** ページの移動中の完了はブラウザで狙って起こせない。

#### S-7: ItemCard: 保留中はトグルと削除が無効、`aria-pressed` は変わらない
**Given:** `ItemCard` を描画する
**When:** `isTogglingWantToBuy` と `item.wantToBuy` を組み合わせて描画する（`it.each`: `wantToBuy` true / false × 保留中）。保留中のトグルを `userEvent` でクリックする
**Then:**
- 保留中: トグルは `aria-disabled="true"` でフォーカスを保ち、削除は `disabled`。`aria-pressed` は `item.wantToBuy` のまま（true なら "true"、false なら "false"）。クリックしても `onEdit` は呼ばれない
- `isTogglingWantToBuy` を省略: トグルは有効、削除は `wantToBuy` が true のときだけ無効（既存のテストがそのまま通る）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `toBeDisabled()`（削除）、`aria-disabled`、フォーカス、`toHaveAttribute("aria-pressed", ...)`、`onEdit` の呼び出し回数 | `wantToBuy=false` ＋保留中で削除が無効になることが、`disabled={item.wantToBuy}` のままの実装を落とす discriminator |

**E2E判定:** No
**理由:** props と DOM の属性だけで決まる。

#### S-8: ItemCardSimple: 保留中はトグルが無効、`aria-pressed` は変わらない
**Given:** `ItemCardSimple` を描画する
**When:** S-7 と同じ組み合わせで描画し、保留中のトグルをクリックする
**Then:** 保留中はトグルが `aria-disabled="true"` でフォーカスを保ち、`aria-pressed` は `item.wantToBuy` のまま、クリックしても `onEdit` は呼ばれない。省略時はトグルが有効。削除ボタンは描画されないまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 上のとおり | — |

**E2E判定:** No
**理由:** S-7 と同じ。

#### S-9: 一覧: 保留中はその商品のボタンだけ無効になり、完了後に確定した値に従って戻る
**Given:** `StockItemsClient` で醤油（wantToBuy=false）と味噌（wantToBuy=true）を表示している。`updateStockItem` は `deferred()` で保留する
**When:** 味噌の「want to buy」を押す。そのあと (a) PATCH を `{ ...味噌, wantToBuy: false }` で resolve する / (b) PATCH を reject する（`it.each`）。シンプル表示でも、味噌の 🛒 を押して同じことを確かめる
**Then:**
- 保留中: 味噌のトグルは `aria-pressed="false"`（押した後の値）で、味噌のトグルは `aria-disabled="true"`、削除は `disabled`。醤油のトグルは有効、醤油の削除は有効（醤油自身の wantToBuy に従う）
- (a) 味噌のトグルは有効、`aria-pressed="false"`、削除は有効になる
- (b) 味噌のトグルは有効、`aria-pressed="true"` に戻り、削除は無効のまま。帯「買いたいの切り替えに失敗しました」が出る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Integration | `updateStockItem` が呼ばれたことを確かめてから保留中の状態を見る。完了は `await act` で流してから見る | フックからカードへ集合を渡し忘れる実装（`StockItemsClient` の変更漏れ）を落とす |
| E2E Mock（既存） | F-3 で「買いたい」を外した後に削除が押せること | 保留中の状態そのものは見ない |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

#### S-10: 一覧: 「買いたい」を外した直後に削除しても 409 にならない
**Given:** S-9 と同じ。`deleteStockItem` は成功する
**When:** 味噌の「want to buy」を押して false にし、PATCH の保留中に味噌の「削除」を `userEvent` で押す。そのあと PATCH を resolve し、もう一度「削除」を押して確認ダイアログで「確認」を押す
**Then:** 保留中の「削除」のクリックでは確認ダイアログが開かず、`deleteStockItem` は呼ばれない。PATCH の完了後の削除で `deleteStockItem` が味噌の id で 1 回呼ばれ、味噌のカードが消える

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Integration | 確認ダイアログ（`role="dialog"`）の有無、`deleteStockItem` の呼び出し回数 | 修正前の実装では、保留中に削除ボタンが有効なので確認ダイアログが開き、落ちる |
| E2E Mock（既存） | F-3 の片付けが落ちないこと（PR の CI） | 1 回の成功は安定化の弱い証拠 |
| E2E Mock（一時的） | PATCH を `page.route` で数秒遅らせた F-3 相当の手順が、修正前のコードでは「削除できませんでした」で商品が残って落ち、修正後は通る | コミットしない。修正前の確認は修正を足す前のコードで行う |

**E2E判定:** No（新しい spec はコミットしない。既存の F-3 と一時的な E2E で確かめる）
**理由:** 保留中に削除できないことは S-10 の Integration で決定的に確かめられる。実ブラウザと実バックエンドで 409 が起きなくなることは一時的な E2E で一度示せば足り、遅延を入れた spec を常に回すと実行時間が延びる。

---

### バックエンドシナリオ

なし。backend の振る舞い（DELETE の 409 を含む）は変えない。
