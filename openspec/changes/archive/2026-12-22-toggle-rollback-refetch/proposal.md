## Why

買いたいの切り替え（`handleToggleWantToBuy`）が失敗すると、対象の商品の `wantToBuy` を押す前の値に書き戻す。この書き戻しは取得の通し番号に乗っていないため、押した後に届いたサーバーの値を上書きする。そのあと取り直しも起きないので、一覧はサーバーと違う値のまま落ち着く（Issue #338 の残り）。PATCH がサーバーでは成功したのに、クライアントではタイムアウトなどで失敗した場合も同じことが起きる。

Issue #338 の本体（3 経路の通し番号の共有、逆順に届くケースのテスト）は #367 と #378 で済んでいる。TLA+ モデルを今のコードに合わせる作業は #319 に回す。

## What Changes

- `handleToggleWantToBuy` が失敗したら、今までどおり対象の商品の `wantToBuy` だけを書き戻す。そのあと、取得と同じ通し番号に乗せて一覧を 1 回取り直し、サーバーの値で落ち着かせる
- 取り直しの失敗は表示しない（`error` にも `mutationError` にも入れない）。圏外などで取り直せなければ、書き戻した値のまま残る
- グループが切り替わっていたり、より新しい取得・書き換えが反映済みだったりすれば、取り直しの応答は捨てる

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-list`: 「買いたいリストへのトグル」に、失敗したら書き戻したうえで一覧を取り直し、サーバーの値で落ち着くシナリオを足す

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`handleToggleWantToBuy` の catch）
- `frontend/src/app/stock-items/useStockItems.mutation.test.ts`（失敗時の取り直しのテスト。既存の「失敗したら取得しない」前提のテストがあれば合わせる）
- API 契約・バックエンドは変えない。切り替えが失敗したときだけ GET `/api/stock-items` が 1 回増える
- 設計書: `docs/superpowers/specs/2026-12-22-toggle-rollback-refetch-design.md`

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems` の `handleToggleWantToBuy`）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: delta spec「買いたいリストへのトグル」の 10 Scenario を S-1〜S-10 に対応づける。S-1〜S-8 は変えない振る舞いで既存のテストがある。新しい S-9・S-10 に単体テストを足す
- **バックエンドシナリオ**: なし

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts` の「買いたい切り替えの失敗のあと、一覧を取り直してサーバーの値で落ち着く」（新規 4 本）。`fetchStockItems` と `updateStockItem` をモックし、`deferred` で応答の順序を決め、`triggerRealtime` で Realtime の再取得を起こす。書き戻しの直後の値、取り直しの回数（`fetchStockItems` の呼び出し回数）、取り直しの応答で落ち着く値、取り直しの失敗で `error` が null のままであることを見る | 走る |
| Frontend Unit（vitest）既存 | 失敗時に対象だけ戻る（`useStockItems.mutation.test.ts`「買いたい切り替えの失敗は、対象の商品だけをもとに戻す」）、帯の表示（`StockItemsClient.test.tsx`「買いたいの切り替えが失敗すると、一覧の上に帯が出て一覧は残る」）、成功時の反映とカードの表示。いずれも取り直しが返す一覧はモックの既定値（押す前の一覧）なので、取り直しが増えても期待値は変わらない | 走る |
| E2E（Playwright、既存） | `filter.spec.ts` の F-3 などで切り替えが実ブラウザで動くこと。新しい spec は足さない | 走る（`mock` / `preview`） |

既存テストの書き換えは 1 か所: `useStockItems.mutation.test.ts`「Realtime の通知で一覧を取り直して成功しても、mutationError は消えない」の `fetchStockItems` の呼び出し回数を 2 から 3 にする（読み込み・切り替えの失敗のあとの取り直し・Realtime の再取得）。見ている振る舞い（取得の成功で帯が消えない）は変わらない。

#### 実装との約束（テストが前提にする名前）

- 切り替えの失敗のあとの取り直しは `@/lib/api` の `fetchStockItems` を呼ぶ（モックを差し替えられること）。失敗 1 回につき 1 回
- `handleToggleWantToBuy` の Promise は、書き戻しと `setMutationError` のあと、取り直しの応答を待たずに解決する（テストは解決直後に書き戻した値と呼び出し回数 3 を見る）。取り直しの開始（`fetchStockItems` の呼び出し）は解決までに済んでいる
- 取り直しの成功では `mutationError` を消さない。取り直しの失敗は `error` にも `mutationError` にも入れず、`loading` も変えない
- 取り直しの応答は、それより後に始めた取得がすでに反映されていれば捨てる（通し番号は発行時に取る）
- 内部の名前（`latestFetchRef` / `lastAppliedRef` / `applyFetched`）はテストから見ない

#### E2E を足すか

足さない。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「PATCH の失敗・Realtime の再取得・取り直しの応答がどの順で届いたら、一覧がどの値で落ち着くか」で、届く順序を決めて再現できるのは hook の単体テストだけ。E2E で同じ競合を作るには、PATCH の保留中に別の端末（別のブラウザコンテキスト）から同じ商品を切り替え、Realtime の通知を待ってから PATCH を `page.route` で失敗させる必要があり、Realtime を使うので `preview` でしか走らず、タイミングが不安定になる。画面上の帯と `aria-pressed` の戻りは既存の `StockItemsClient.test.tsx` で見ている。

### フロントエンドシナリオ

#### サマリ

| # | Scenario | スコープ | 検証 |
|---|---------|---------|------|
| S-1 | トグルボタンが常に表示される | Unit | `ItemCard.test.tsx`「wantToBuy=falseのときトグルボタンがaria-pressed=falseで表示される」ほか（既存） |
| S-2 | wantToBuy=false のときの視覚状態 | Unit | `ItemCard.test.tsx`「wantToBuy=falseのときトグルボタンがaria-pressed=falseで表示される」（既存） |
| S-3 | wantToBuy=true のときの視覚状態 | Unit | `ItemCard.test.tsx`「wantToBuy=trueのときトグルボタンがaria-pressed=trueで表示され、削除ボタンはdisabledになる」「wantToBuy=true のとき、カートアイコンボタンに text-blue-500 クラスが付く」（既存） |
| S-4 | wantToBuy を true にすると先頭に移動する | Unit + E2E | `useStockItems.mutation.test.ts`「handleToggleWantToBuy（true にする）: 応答の sortedAt で先頭に移り、一覧は取り直さない」、E2E `filter.spec.ts` F-3（既存） |
| S-5 | wantToBuy を false にしても順序は変わらない | Unit | `useStockItems.mutation.test.ts`「handleToggleWantToBuy（false にする）: 位置は変わらず応答の商品に置き換わり、一覧は取り直さない」（既存） |
| S-6 | トグルは編集モーダルを開かない | Unit | `ItemCard.test.tsx`「トグルボタンをクリックすると onToggleWantToBuy が呼ばれ、onEdit は呼ばれない」、`ItemCardSimple.test.tsx`「🛒 ボタンをクリックすると onToggleWantToBuy が呼ばれ、onEdit は呼ばれない」（既存） |
| S-7 | トグル成功で削除ボタンの有効/無効が切り替わる | Unit | `ItemCard.test.tsx`「wantToBuy=false のとき削除ボタンが表示される」「wantToBuy=true のとき削除ボタンが disabled になる」（既存） |
| S-8 | トグルの失敗は対象の商品だけをもとに戻す | Unit | `useStockItems.mutation.test.ts`「失敗までの間に Realtime の再取得で他の商品が変わっていても、その変更は残り、対象の wantToBuy だけが戻る」（既存。取り直しの応答も同じ一覧なので期待値は変わらない） |
| S-9 | トグルの失敗のあと、一覧を取り直してサーバーの値で落ち着く | Unit | `useStockItems.mutation.test.ts`「PATCH の保留中に別の端末が同じ商品を true にしていたら、失敗のあとの取り直しで true に落ち着く」「他の端末の変更がなくても、PATCH がサーバーでは成功していたら、失敗のあとの取り直しで true に落ち着く」「取り直しより後に始めた Realtime の再取得が先に反映されたら、遅れて届いた取り直しの応答は捨てる」（新規） |
| S-10 | トグルの失敗のあとの取り直しが失敗しても、書き戻した一覧が残る | Unit | `useStockItems.mutation.test.ts`「取り直しも失敗したら、書き戻した一覧と切り替えの失敗の帯が残り、error は null のまま」（新規）。帯の文言の表示は `StockItemsClient.test.tsx`「買いたいの切り替えが失敗すると、一覧の上に帯が出て一覧は残る」（既存） |

---

#### S-9: トグルの失敗のあと、一覧を取り直してサーバーの値で落ち着く

**Given:** 一覧（醤油・味噌・砂糖、いずれも wantToBuy=false）を表示している
**When:** 砂糖の切り替えを押す。PATCH の保留中に別の端末が砂糖を true にし、Realtime の再取得でそれが反映される。そのあと PATCH が失敗する
**Then:** 砂糖はいったん false に戻り、`fetchStockItems` が 1 回増える（計 3 回）。取り直しの応答（砂糖が true の一覧）で一覧が置き換わり、帯（`mutationError`）は残り、`error` は null

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取り直しの応答を `deferred` で止め、書き戻し直後の値（false）と呼び出し回数 3 を見てから応答を返し、一覧がサーバーの値になること | 今の実装は取り直さないので、呼び出し回数 2 で失敗する |
| Frontend Unit | 他の端末の変更なし。PATCH は失敗を返すが、取り直しの一覧では砂糖が true（サーバーでは成功していた） | 今の実装は砂糖が false のまま落ち着くので失敗する |
| Frontend Unit | 取り直しの応答が届く前に Realtime の再取得が始まって先に届いたら、遅れて届いた取り直しの応答（古い一覧）は捨て、Realtime の一覧が残る | 通し番号に乗っていることを見る。今の実装は取り直さないので、呼び出し回数 2 の確認で失敗する |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。応答の順序を決めて再現できるのは hook の単体テストだけ。

#### S-10: トグルの失敗のあとの取り直しが失敗しても、書き戻した一覧が残る

**Given:** 一覧を表示している
**When:** 砂糖の切り替えを押し、PATCH が失敗し、続く取り直しも失敗する
**Then:** 一覧は押す前の一覧のまま、`mutationError` は「買いたいの切り替えに失敗しました」、`error` は null、`loading` は false

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `fetchStockItems` が 2 回呼ばれたのを待ってから（取り直しが実際に失敗したあとで）見る | 取り直しが走らずに通ることはない。今の実装は呼び出し回数 1 で失敗する |

**E2E判定:** No
**理由:** 取り直しの失敗を表示しないことは hook の戻り値で決まる。帯の表示は既存の `StockItemsClient.test.tsx` で見ている。
