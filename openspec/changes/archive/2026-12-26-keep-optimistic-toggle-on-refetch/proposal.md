## Why

「買いたい」のトグルは楽観的更新で、押した直後に画面上の `wantToBuy` を切り替え、`PATCH /api/stock-items/:id` を送る。PATCH の保留中に一覧の取り直し（Realtime の通知、古い一覧の表示中の取り直しなど）が届くと、サーバーが PATCH のコミットより前に読んだ一覧で一覧全体が置き換わり、押した商品の `wantToBuy`（`aria-pressed`）が押す前の値に戻る。PATCH が終わると API の値で正しく置き換わるので戻りは一時的だが、利用者にはトグルが一瞬もとに戻って見える（#413）。

spec（`stock-items-list`「PATCH の保留中は、その商品のトグルと削除ボタンを無効にする」）は「トグルボタンの `aria-pressed` は押した後の値を示す」としており、今の実装はこれを守れていない。e2e では、同じグループで並行する他のテストの変更がきっかけで頻繁に起き、F-3 が落ちる原因になっていた（#408 / PR #411 の調査、run 51607393650 の trace）。

## What Changes

- PATCH の保留中の商品について、押した後の `wantToBuy` を覚えておく。保留中に一覧を取り直した結果を反映するときは、その商品の `wantToBuy` だけを押した後の値で上書きする
  - 他の商品の変更、同じ商品の他のフィールド（名前・カテゴリ・画像など）の変更は、取り直した値のまま反映する
  - 取り直した一覧にその商品がない（他の端末で削除された）ときは、一覧から消えたままにする
- PATCH が終わったら（成功・失敗のどちらでも）、結果を反映する前に覚えた値を捨てる。成功なら API の値、失敗なら押す前の値と #338 の取り直しで、今までどおりサーバーの値に落ち着く
- 並びは変えない。保留中に取り直した一覧は、サーバーの並び（押す前の `wantToBuy` による `sorted_at`）のまま。PATCH の成功で API の値に置き換わると、今までどおり先頭に来る

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-items-list`: Requirement「買いたいリストへのトグル」に、保留中に一覧の取り直しが届いても押した後の `wantToBuy` を保ち、他の変更は反映するシナリオを加える

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（保留中の商品と押した後の値を ref で持ち、取り直しの反映で上書きする）
- 画面・API・backend への影響なし

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems`）だけの変更で、画面のコンポーネントと API 契約は変えない。

- **フロントエンドシナリオ**: S-1〜S-7。delta spec `stock-items-list` で足した 2 つの Scenario のうち、「保留中に一覧の取り直しが届いても、押した後の値を保つ」は S-1〜S-3・S-5〜S-7 で、「PATCH の結果を反映したあとの取り直しは、そのまま反映する」は S-2〜S-4・S-7 で確かめる。S-6 は画面、ほかはフック
- **バックエンドシナリオ**: なし。backend のコードにも API の振る舞いにも触れない
- シナリオは 7 件だが、前例（#408）にならい `e2e-design.md` に切り出さず、ここに書く。`it.each` でまとめられるものはまとめる

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts` に describe「買いたいの切り替えの保留中に取り直した一覧は、その商品の wantToBuy だけを押した後の値にする」を足す。PATCH と取り直しは既存の `deferred()` で保留させ、Realtime は既存の `triggerRealtime()` で起こす。古い一覧の表示は既存 describe「古い一覧を表示中の変更は、全件を取り直して反映する」と同じ作り方 | 走る |
| Frontend Integration（vitest）`StockItemsClient` | `StockItemsClient.test.tsx` の describe「StockItemsClient: 買いたいの切り替えの保留中は、その商品のボタンを無効にする」に 1 件足す。Realtime のコールバックは既存の「Realtime 通知で fetchStockItems が再取得される」と同じく、描画前に `mockImplementation` で捕まえる | 走る |
| Frontend Unit / Integration（既存） | #338・#371・#408 のテスト（`useStockItems.mutation.test.ts`、`StockItemsClient.test.tsx`）は変えずに通る。「失敗までの間に Realtime の再取得で他の商品が変わっていても…」は保留中に砂糖が false の一覧を受け取るが、見ているのは醤油の名前と失敗後の一覧なので、保留中に砂糖が true のまま残っても通る。#338 の「PATCH の保留中に別の端末が同じ商品を true にしていたら…」は取り直しの値と押した後の値がどちらも true なので通る | 走る |
| E2E（Playwright、既存） | 変えない。F-3 は PR #411 で PATCH の完了を待つ形になり、保留中の表示を読まない | 走る（`mock` / `preview`） |

#### 実装との約束（テストが前提にする名前）

- テストは `items`（フック）と `aria-pressed`・`aria-disabled`（画面）だけを見る。`optimisticWantToBuyRef` などの ref は見ない
- 上書きするのは `wantToBuy` だけ。商品のほかのフィールド（`sortedAt` を含む）と一覧の並びは、取り直した一覧のまま
- RED の確認は今の `main` と同じ `useStockItems.ts` で行う。本変更は既存の処理を消さずに足すだけなので、今のコードがそのまま変更前のコードになる（`specs/testing-decision-log.md` 2026-09-10）

#### 保留中に届く取り直しの経路と、どれをテストするか

一覧を置き換える経路はすべて `applyFetched` を通る。テストで見分けたいのは「上書きが `applyFetched` の中にあるか、特定の呼び出し元だけにあるか」なので、経路を全部は並べず、Realtime と、Realtime 以外の経路を 2 つ選ぶ。

| 経路 | テスト | 理由 |
|------|--------|------|
| Realtime の通知（`handleRealtimeChange`） | S-1・S-2・S-6 | #413 で実際に起きた経路 |
| 別の商品のトグルの失敗による #338 の取り直し | S-3 | 2 商品の保留の重なりと同時に確かめられる。`handleRealtimeChange` だけで上書きする実装を落とす |
| 古い一覧の表示中のマウント時の取得（取得 effect） | S-5 | 古い一覧の表示中は、マウント時の取得が保留中に届くことが多い。上と別の呼び出し元 |
| 古い一覧の表示中の online / 画面復帰での取り直し | なし | S-5 と同じ `applyFetched` に入り、イベントを起こす準備が増えるだけ |
| `applyLocal` のあとの取り直し（他の商品の編集などが、進行中の取得と重なったとき） | なし | 同じ `applyFetched` に入る。保留中に別の変更を成功させ、さらに取得を進行中にしておく準備が要る |
| 成功時の `applyMutation` の全件の取り直し（古い一覧の表示中） | S-7 | 上書きは `applyMutation` の後で消える（Decision 3）。全件の取り直しはコミット後の一覧なので、上書きが効いても同じ値になる。S-7 で見るのは、その取り直しより前に始まった取得が先に届いたときに上書きが効くことと、取り直しの反映後に上書きが消えていること |

#### 上書きの消し方を壊したときに落ちるか（tasks 3.1）

| 壊し方 | 落ちるテスト |
|--------|-------------|
| 上書きしない（今のコード） | S-1、S-3、S-5、S-6、S-7 |
| 上書きを `handleRealtimeChange` だけで行う | S-3、S-5、S-7 (a) |
| 押した後の値をそのまま書かず、取り直した値を反転する | S-1 (c) |
| 上書きのとき、手元の商品をまるごと残す（他のフィールドや `sortedAt` を捨てる） | S-1（商品の全フィールドと並びを `toEqual` で見る） |
| 一覧にない id の商品を足し直す | S-2 |
| 成功しても Map から消さない | S-4 (a)、S-7（最後の Realtime） |
| 成功時に `applyMutation` の前で消す（古い Decision 3） | S-7 (a)(b)（一時的に実装して確かめた） |
| 失敗しても Map から消さない | S-4 (b)（`catch` の先頭でなく `finally` で消す実装は落ちない。次の段落） |
| 完了で Map をまるごと空にする | S-3 |

「成功時に `applyMutation` の前で消す」壊し方は、Decision 3 を (c) に決める前の実装に当たる。一時的に Decision 1〜3 どおりの実装とこの壊し方を用意して S-7 (a)(b) を流し、壊した方では両方とも落ちること（全件の取り直しの前に届いた取得で砂糖が false になる）、正しい方では S-7 と既存の `useStockItems.mutation.test.ts` が通ることを確かめた（実装もテストも消した）。

落とせない壊し方もある。失敗時に Map から消す時点を `catch` の先頭から `finally` にずらしても、見た目は変わらない。書き戻しから `finally` までの間に応答が届く取得がなく、#338 の取り直しの応答も `finally` より後に届くため。成功時に消す時点を `applyMutation` の後から `finally` にずらしても同じで、間に `await` がない。古い一覧を表示していないときは、成功時に `applyMutation` の前で消しても見た目は変わらない。`applyLocal` が通し番号を進めるので、保留中に始まった取得は捨てられる（この壊し方を落とすのは古い一覧の表示中の S-7 だけ）。3.1 では、これらを「落ちないのが正しい（同値な変更）」と記録する。

#### E2E を足すか

足さない（推奨）。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「PATCH の保留中に、押す前の値を運ぶ一覧が届いたときの表示」で、`deferred()` を使えば、PATCH と取得の応答の順序を決めたとおりに起こせる。E2E では順序を選べない。Realtime の通知は E2E では `preview` でしか起きず、`preview` はもともと不安定（#247）。#408 の F-3 の調査で、e2e では並行テストの変更がきっかけで頻繁に起きたのは事実だが、F-3 は PR #411 で PATCH の完了を待つ形にしたので、今はこの時間帯の表示を読まない。E2E で起こすには「PATCH を `page.route` で遅らせ、同じグループで別の変更を起こして Realtime を届かせる」必要があり、`preview` でしか組めないうえ、届く時点を固定できない。

足す案（参考）: `realtime-sync.spec.ts`（`preview`）で、PATCH を遅らせている間に別のコンテキストから商品を変更し、`aria-pressed` が押した後の値のままであることを見る。実ブラウザと実 Realtime で確かめられるが、Realtime が保留中に届く保証がなく、届かなくても通ってしまう（何も確かめずに green になりうる）。

### フロントエンドシナリオ

#### サマリ

| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | 保留中の Realtime の取り直しでは、その商品の wantToBuy だけを押した後の値にし、他の変更と並びは取り直した一覧のまま | - | Unit |
| S-2 | 保留中に商品が削除されたら一覧から消え、PATCH が終わっても戻らない | - | Unit |
| S-3 | 2 つの商品の保留が重なり、片方が失敗しても、#338 の取り直しで残る方は押した後の値を保つ（両方の完了順） | - | Unit |
| S-4 | PATCH の結果を反映したあとに届いた取り直しは、そのまま反映する | - | Unit |
| S-5 | 古い一覧の表示中、マウント時の取得が保留中に届いても押した後の値を保つ | - | Unit |
| S-6 | 一覧: 保留中に Realtime の取り直しが届いても、`aria-pressed` は押した後の値のまま | - | Integration |
| S-7 | 古い一覧の表示中に PATCH が成功し、全件の取り直しより前に始まった取得が先に届いても、押した後の値を保つ。取り直しの反映後はそのまま反映する | - | Unit |

---

#### S-1: 保留中の Realtime の取り直しでは、その商品の wantToBuy だけを押した後の値にし、他の変更と並びは取り直した一覧のまま
**Given:** 一覧（醤油・味噌（wantToBuy=true）・砂糖）を読み込み済み。`updateStockItem` は `deferred()` で保留する
**When:** 次の `it.each` で、対象の商品の `handleToggleWantToBuy` を呼び、保留中に `triggerRealtime()` で一覧を取り直す
- (a) 砂糖（false → true）。取り直した一覧: 砂糖は `wantToBuy: false` のまま名前が「上白糖」に、醤油の名前が「濃口醤油」に変わっている
- (b) 味噌（true → false）。取り直した一覧: 味噌は `wantToBuy: true` のままカテゴリが変わっている。醤油の名前も変わっている
- (c) 砂糖（false → true）。取り直した一覧: 砂糖はすでに `wantToBuy: true`（コミット後に読まれた一覧）で、`sortedAt` は新しい値
**Then:** 取り直しの反映後、保留中のまま、一覧は「取り直した一覧の対象の商品を `{ ...取り直した商品, wantToBuy: 押した後の値 }` に替えたもの」と `toEqual` で一致する。並びは取り直した一覧のまま。そのあと PATCH を resolve すると、応答の商品に置き換わる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取り直しが反映されたこと（醤油の名前）を `waitFor` で待ってから、一覧全体を `toEqual` で見る。`pendingToggleIds` に対象の id が残っていることも見る（保留中に見ていることの確認） | 今のコードでは (a)(b) で押す前の値に戻って落ちる。(c) は取り直した値を反転する実装を落とす。全体の `toEqual` は、手元の商品をまるごと残す実装（名前・`sortedAt` を捨てる）を落とす |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

#### S-2: 保留中に商品が削除されたら一覧から消え、PATCH が終わっても戻らない
**Given:** S-1 と同じ
**When:** 砂糖の `handleToggleWantToBuy` を呼び、保留中に `triggerRealtime()` で砂糖を含まない一覧（醤油・味噌）を取り直す。そのあと (a) PATCH を `{ ...sato, wantToBuy: true }` で resolve する / (b) PATCH を reject する（`it.each`。(b) の #338 の取り直しも砂糖を含まない一覧を返す）
**Then:** 取り直しの反映後、保留中のまま、一覧は醤油・味噌だけ。(a)(b) の完了後も砂糖は一覧に戻らない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 各時点の `items` を `toEqual` で見る | 一覧にない id を足し直す上書きを落とす。(a) は `replaceStockItem` が一覧にない商品を足さないこと、(b) は書き戻しが一覧にない商品を足さないことを固定する。今のコードでも通る（回帰防止） |

**E2E判定:** No
**理由:** 他の端末の削除と保留の重なりは、ブラウザでは時点を選べない。

#### S-3: 2 つの商品の保留が重なり、片方が失敗しても、#338 の取り直しで残る方は押した後の値を保つ
**Given:** 一覧を読み込み済み。`updateStockItem` は呼ばれるたびに別の `deferred()` を返す。砂糖の失敗のあとの #338 の取り直しも `deferred()` で保留し、両方の押す前の値の一覧（醤油・砂糖とも `wantToBuy: false`。醤油の PATCH のコミット前に読まれた一覧）で resolve する
**When:** 醤油、砂糖の順に `handleToggleWantToBuy` を呼び、次の順で完了させる（`it.each`）
- (a) 砂糖を reject → 取り直しを resolve → 醤油を resolve
- (b) 砂糖を reject → 醤油を resolve → 取り直しを resolve
**Then:**
- (a) 取り直しの反映後、醤油は `wantToBuy: true`（保留中なので押した後の値）、砂糖は `wantToBuy: false`（取り直した値）。醤油の resolve のあとは応答の商品
- (b) 醤油の resolve のあと、遅れて届いた取り直しは捨てられ（#371 の通し番号）、醤油は応答の商品のまま。砂糖は false。醤油の成功は取得の進行中に起きるので、`applyLocal` がもう 1 回取り直す。この取り直しは確定した一覧（醤油が応答の商品、砂糖が false）を返すようにしておく
- どちらも最後は `pendingToggleIds` が空

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 各完了のあとの醤油と砂糖の値 | (a) は、今のコード・`handleRealtimeChange` だけで上書きする実装・砂糖の完了で Map をまるごと空にする実装を落とす。(b) は到着順のもう片方（`specs/testing-decision-log.md` 2026-09-01）で、今のコードでも通る |

**E2E判定:** No
**理由:** 2 つの PATCH と取り直しの順序はブラウザでは決められない。

#### S-4: PATCH の結果を反映したあとに届いた取り直しは、そのまま反映する
**Given:** 一覧を読み込み済み。`updateStockItem` は `deferred()` で保留する
**When:**
- (a) 砂糖の `handleToggleWantToBuy` を呼び、PATCH を `{ ...sato, wantToBuy: true }` で resolve する。そのあと `triggerRealtime()` で、別の端末が砂糖を false に戻した一覧を取り直す
- (b) 砂糖の `handleToggleWantToBuy` を呼び、PATCH を reject する。#338 の取り直しは `deferred()` で保留し、`handleToggleWantToBuy` の Promise が解決したあとで、砂糖が `wantToBuy: false` の一覧で resolve する。続けて `triggerRealtime()` で、別の端末が砂糖を true にした一覧も取り直す
**Then:**
- (a) 取り直しのあと砂糖は false
- (b) #338 の取り直しのあと砂糖は false、Realtime の取り直しのあと砂糖は true（取り直した値どおり）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取り直しのたびの砂糖の値 | (a) は成功しても Map から消さない実装を、(b) は失敗しても消さない実装を落とす。既存の #338 のテストは取り直しが押した後の値（true）を返すので、Map が残っても落ちない。(b) で押す前の値（false）を返すのはそのため。Realtime の取り直しで true も見るのは、Map の値を反転する実装でもなく、取り直した値が出ていることを確かめるため。今のコードでも通る |

**E2E判定:** No
**理由:** 完了の前後のどちらで取り直しが届くかは、`deferred()` でしか決められない。

#### S-5: 古い一覧の表示中、マウント時の取得が保留中に届いても押した後の値を保つ
**Given:** 古い一覧を表示中（マウント時の取得は `deferred()` で保留し、印が出ている）。`updateStockItem` は `deferred()` で保留する
**When:** 砂糖の `handleToggleWantToBuy` を呼び、保留中にマウント時の取得を、砂糖が `wantToBuy: false` で醤油の名前が変わった一覧で resolve する
**Then:** 印が消え（`staleAgeMs` が null）、醤油の名前の変更は反映され、砂糖は `wantToBuy: true` のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `staleAgeMs`、醤油の名前、砂糖の値 | 取得 effect の経路。`handleRealtimeChange` だけで上書きする実装を落とす。S-3 と重なるので、レビューで省いてもよい |

**E2E判定:** No
**理由:** 古い一覧の表示はブラウザで作りにくく、フックで固定できる。

#### S-6: 一覧: 保留中に Realtime の取り直しが届いても、`aria-pressed` は押した後の値のまま
**Given:** `StockItemsClient` で醤油（wantToBuy=false）と味噌（wantToBuy=true）を表示している。Realtime のコールバックを捕まえておく。`updateStockItem` は `deferred()` で保留する
**When:** 味噌の「want to buy」を押し、保留中に、味噌が `wantToBuy: true` のままで醤油の名前が「濃口醤油」に変わった一覧を返すようにして Realtime のコールバックを呼ぶ。そのあと PATCH を `{ ...味噌, wantToBuy: false }` で resolve する
**Then:** 「濃口醤油」が表示されたあとも、味噌のトグルは `aria-pressed="false"` で `aria-disabled="true"`、削除は `disabled`。resolve のあと、味噌のトグルは有効で `aria-pressed="false"`、削除は有効

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Integration | 「濃口醤油」の表示を待ってから、味噌のボタンの属性を見る | spec の文言（`aria-pressed`）を画面で確かめるためのもの。不具合を見分けるのは S-1〜S-5・S-7 で、このテストはフックの値がそのまま描かれることの確認。今のコードでは `aria-pressed="true"` に戻って落ちる |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

#### S-7: 古い一覧の表示中に PATCH が成功し、全件の取り直しより前に始まった取得が先に届いても、押した後の値を保つ。取り直しの反映後はそのまま反映する
**Given:** 古い一覧（醤油・砂糖）を表示中で、マウント時の取得は `deferred()` で保留している。`updateStockItem` と、`applyMutation` の全件の取り直しも `deferred()` で保留する
**When:** 砂糖の `handleToggleWantToBuy` を呼ぶ。次の `it.each` で「先に届く取得」を決める
- (a) マウント時の取得
- (b) 保留中に `triggerRealtime()` で始めた Realtime の取り直し

PATCH を `{ ...sato, wantToBuy: true, sortedAt: 新しい値 }` で resolve し、全件の取り直しが始まった（`fetchStockItems` の呼び出し回数が増えた）ことを確かめてから、先に届く取得を、押す前の一覧（砂糖は `wantToBuy: false`、醤油の名前は「濃口醤油」）で resolve する。続けて全件の取り直しを、確定した一覧（砂糖が応答の商品で先頭、醤油は「濃口醤油」）で resolve する。最後に `triggerRealtime()` で、別の端末が砂糖を false に戻した一覧を取り直す
**Then:**
- 先に届いた取得の反映後: 醤油の名前は「濃口醤油」、砂糖は `wantToBuy: true` のまま、`pendingToggleIds` に "3" が残っている
- 全件の取り直しの反映後: 一覧は確定した一覧と `toEqual` で一致し、`pendingToggleIds` は空
- 最後の Realtime の取り直しのあと: 砂糖は false（上書きが消えている）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 各時点の砂糖の値・醤油の名前・`pendingToggleIds`・一覧全体 | 成功時に `applyMutation` の前で Map から消す実装を落とす（一時的な実装で確かめた）。今のコード、`handleRealtimeChange` だけで上書きする実装（(a)）、成功後に Map から消さない実装（最後の Realtime）も落とす |

**E2E判定:** No
**理由:** 古い一覧の表示と、3 つの応答（PATCH・先に届く取得・全件の取り直し）の順序は、ブラウザでは作れない。

---

### バックエンドシナリオ

なし。backend のコードにも API の振る舞いにも触れない。
