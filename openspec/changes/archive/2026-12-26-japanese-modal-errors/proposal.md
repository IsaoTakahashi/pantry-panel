## Why

編集モーダル（`EditItemModal`）と作成モーダル（`CreateItemModal`）は、409（登録済み）以外の失敗のとき `error.message` をそのまま表示する（#420）。

- API のエラー: `HTTP 500` など
- 通信の失敗: Chrome `Failed to fetch`、Safari `Load failed`
- PATCH の打ち切り（#414 で追加）: Chrome `signal timed out`、Safari `The operation timed out.`

利用者には意味が伝わらず、一覧の上の帯（「削除できませんでした」など）と書き方もそろっていない。

また、画像付きの作成で、商品の作成は成功し続く画像の更新だけが失敗すると、`handleCreate` が例外を投げ、作成モーダルにエラーが出て開いたままになる。商品は一覧に加わっているのに、送り直すと 409「その商品は登録済みです」になる。

## What Changes

- 編集モーダル: 409 以外の失敗は「保存できませんでした」と表示する
- 作成モーダル: 409 以外の失敗は「追加できませんでした」と表示する
- 409 の「その商品は登録済みです」はそのまま
- 画像付きの作成で画像の更新だけが失敗したとき: `handleCreate` は例外を投げずに終わり（モーダルが閉じる）、一覧の上の帯（`mutationError`）に「商品は追加しましたが、画像を設定できませんでした」を出す

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-item-edit`: 「商品情報編集の送信」の「その他のエラー」で表示する文言を「保存できませんでした」に決める
- `stock-items-list`: 「API error on mutation shows user-facing message」の「Create item fails」で、モーダルを閉じず「追加できませんでした」を出すことを決め、画像の更新だけが失敗した場合のシナリオを足す
- `stock-items-client-hook`: `handleCreate` の画像の更新だけが失敗した場合は、投げずに `mutationError` に出す

## Impact

- `frontend/src/components/EditItemModal.tsx`、`frontend/src/components/CreateItemModal.tsx`
- `frontend/src/app/stock-items/useStockItems.ts`（`handleCreate`）
- API・backend への影響なし

## ユーザーシナリオとテスト設計

本変更はフロントエンドの `EditItemModal`・`CreateItemModal`・`useStockItems` の `handleCreate` だけを変え、API 契約も backend も変えない。

- **フロントエンドシナリオ**: S-1〜S-6。delta spec `stock-item-edit` の「その他のエラー」は S-1、`stock-items-list` の「Create item fails」は S-2、「Creating an item succeeds but setting its image fails」は S-3・S-6、`stock-items-client-hook` の `handleCreate` のただし書きと「画像付きの作成で画像の更新だけが失敗しても作成した商品は加わる」は S-3 で確かめる。S-4・S-5 は今の振る舞いが変わらないこと（design.md Decisions 3・4）を固定する
- **バックエンドシナリオ**: なし。backend のコードにも、409 を返す規則にも触れない

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）モーダル | `EditItemModal.test.tsx`・`CreateItemModal.test.tsx` に、409 以外の失敗の `it.each` を足す（S-1・S-2）。既存の「重複エラーでエラーメッセージが表示される」は残し、固定の文言が出ないことを足す | 走る |
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts` の「handleCreate（画像あり）: 画像の更新だけが失敗しても、作成した商品（画像なし）は加わり、失敗は呼び出し元に伝わる」を新しい振る舞いに書き換える（S-3）。Decisions 4 のテストを足す（S-5） | 走る |
| Frontend Unit（既存、回帰防止） | `useStockItems.test.ts`「handleCreate が API エラーを caller に re-throw する」、`useStockItems.mutation.test.ts`「handleCreate（画像あり）: 取り直しが失敗しても、画像の更新は実行される」（S-4）。変えずに通る | 走る |
| Frontend Integration（vitest）`StockItemsClient` | `StockItemsClient.test.tsx` に、URL 登録の流れで画像付きの作成をし、画像の更新だけが失敗するテストを足す（S-6） | 走る |
| E2E（Playwright、既存） | 変えない。`frontend/e2e/` にモーダルのエラー文言（「その商品は登録済みです」「エラーが発生しました」など）を見ているものはない（`url-registration.spec.ts` の「商品情報を取得できませんでした…」は URL 抽出の文言で、本変更と関係しない） | 走る（`mock` / `preview`） |

#### jsdom の DOMException について

vitest（jsdom 環境）で確かめたところ、`new DOMException("signal timed out", "TimeoutError")` は `instanceof Error` が **false** で、`String(d)` は `"TimeoutError: signal timed out"` だった。今のモーダルはこれを `new Error(String(err))` に包むので、jsdom では「TimeoutError: signal timed out」と出る（実ブラウザでは `DOMException` は `Error` を継承しており「signal timed out」）。そのため、元の文言が出ないことは完全一致ではなく部分一致（`queryByText(/signal timed out/)`）で見る。実装で `instanceof Error` による分岐を足すと jsdom と実ブラウザで別の経路を通るので、409 の判定以外は例外の型を見ない（design.md Decisions 1・2）。

#### 実装との約束（テストが前提にする名前）

- 編集モーダルの固定の文言は「保存できませんでした」、作成モーダルは「追加できませんでした」。表示する場所は今のエラーの `<p>` のまま（テストは `getByText` で見る。`role` は問わない）
- 409 の判定は今のまま（`String(err)` か `message` に "409" を含む）。409 以外はすべて固定の文言で、例外の `message` を表示に使わない
- `handleCreate` の帯の文言は「商品は追加しましたが、画像を設定できませんでした」。`setMutationError` は作成した商品を `items` に反映した（`applyMutation` が終わった）あとに呼ぶ
- `handleCreate` は成功の経路（画像なし・画像の更新の成功）で `setMutationError` を呼ばない

#### E2E を足すか

足さない（推奨）。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「reject のときにモーダルに何が出るか」と「画像の更新だけの失敗でモーダルが閉じて帯が出るか」で、どちらも `onSave` / `onCreate` / `@/lib/api` のモックで決まる。例外の種類（通信の失敗・打ち切り）ごとの違いは、モーダルが例外の型で分岐しないので Unit の `it.each` で足りる。

足す案（参考）: `mock` で `page.route` を使い `PATCH` を 500 にして、URL 登録から画像付きで作成し、帯が出ることを見る。実ブラウザの `DOMException` まで含めて通しで見られるが、S-6 と内容が重なり、URL 抽出の SSE のスタブも要る。

### フロントエンドシナリオ

#### サマリ

| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | 編集モーダル: 409 以外の失敗は「保存できませんでした」と出し、閉じない。409 は今のまま | - | Unit |
| S-2 | 作成モーダル: 409 以外の失敗は「追加できませんでした」と出し、閉じない。409 は今のまま | - | Unit |
| S-3 | handleCreate: 画像の更新だけが失敗しても投げず、商品は加わり、帯の文言が入る | - | Unit |
| S-4 | handleCreate: 作成の失敗・作成後の取り直しの失敗は今までどおり投げる | - | Unit（既存） |
| S-5 | handleCreate: 画像なし・画像の更新の成功では、出ている帯を消さない | - | Unit |
| S-6 | 一覧: 画像付きの作成で画像の更新だけが失敗すると、モーダルが閉じて帯が出る | - | Integration |

---

#### S-1: 編集モーダル: 409 以外の失敗は「保存できませんでした」と出し、閉じない。409 は今のまま
**Given:** `EditItemModal` を `originalItem` で開く。`onSave` は下のどれかで reject する（`it.each`）
- `new Error("HTTP 500")`
- `new TypeError("Failed to fetch")`
- `new DOMException("signal timed out", "TimeoutError")`
- `new Error("")`（message が空）
- `undefined`（Error でない値）

**When:** 「保存」を押す
**Then:** 「保存できませんでした」が出る。元の文言（`/HTTP 500/`・`/Failed to fetch/`・`/signal timed out/`）も「エラーが発生しました」も出ない。`onClose` は呼ばれず、名前の入力欄は残る。409（`new Error("HTTP 409")`）では「その商品は登録済みです」が出て、「保存できませんでした」は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `findByText("保存できませんでした")`、元の文言の `queryByText(<正規表現>)` が null、`queryByText("エラーが発生しました")` が null、`onClose` の呼び出しが 0 回 | `error.message` に戻す実装は `HTTP 500` などで落ちる（tasks.md 2.1）。`message \|\| "エラーが発生しました"` の既定値だけを直す、または既定値だけ残す実装は、空の message と `undefined` の行で落ちる。409 の既存テストに「保存できませんでした」が出ないことを足し、409 まで固定の文言にする実装を落とす |

**E2E判定:** No
**理由:** `onSave` の reject と DOM だけで決まる。

#### S-2: 作成モーダル: 409 以外の失敗は「追加できませんでした」と出し、閉じない。409 は今のまま
**Given:** `CreateItemModal` を開き、名前に「醤油」を入れる。`onCreate` は S-1 と同じ 5 つの値で reject する（`it.each`）
**When:** 「追加」を押す
**Then:** 「追加できませんでした」が出る。元の文言も「エラーが発生しました」も出ない。`onClose` は呼ばれない。409 では「その商品は登録済みです」が出て、「追加できませんでした」は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | S-1 と同じ | 編集と作成は別のコードなので両方に書く。片方だけ直した実装を落とす |

**E2E判定:** No
**理由:** S-1 と同じ。

#### S-3: handleCreate: 画像の更新だけが失敗しても投げず、商品は加わり、帯の文言が入る
**Given:** 一覧を読み込み済み（`renderLoaded`）。`createStockItem` はみりん（画像なし）を返し、`updateStockItem` は `new Error("HTTP 500")` で reject する
**When:** `handleCreate("みりん", "調味料", false, "https://example.com/m.jpg", null)` を呼ぶ
**Then:** Promise は resolve する。`items` は `[みりん（画像なし）, 醤油, 味噌, 砂糖]`、`mutationError` は「商品は追加しましたが、画像を設定できませんでした」、`error` は null、`fetchStockItems` は 1 回のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `await expect(...).resolves.toBeUndefined()`、`items`、`mutationError`、`error`、`fetchStockItems` の呼び出し回数 | 既存の「…失敗は呼び出し元に伝わる」（`rejects.toThrow`）をこの形に書き換える。画像の失敗を投げ直す実装は resolve の行で、`setMutationError` を忘れた実装は `mutationError` の行で落ちる |

**E2E判定:** No
**理由:** フックの戻り値だけで決まる。画面は S-6 で見る。

#### S-4: handleCreate: 作成の失敗・作成後の取り直しの失敗は今までどおり投げる
**Given / When / Then:** 既存のテストのとおり
- (a) `createStockItem` が reject すると、`handleCreate` は同じ例外で reject し、`items` も `error` も変わらない（`useStockItems.test.ts`「handleCreate が API エラーを caller に re-throw する」）
- (b) 古い一覧の表示中に画像付きで作成し、画像の更新は成功、`applyMutation` の全件の取り直しが reject すると、`handleCreate` はその例外で reject し、画像の更新は呼ばれている（`useStockItems.mutation.test.ts`「handleCreate（画像あり）: 取り直しが失敗しても、画像の更新は実行される」）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（既存） | `rejects.toThrow(...)` | 新しいテストは足さない。`try` を `createStockItem` や `applyMutation` まで広げて飲み込む実装を (a)・(b) が落とす |

**E2E判定:** No
**理由:** フックの戻り値だけで決まる。

足す案（参考）: (c) 古い一覧の表示中に画像付きで作成し、画像の更新も取り直しも失敗したとき、`handleCreate` が取り直しの例外で reject することを足す。今のコードもこの順で投げる。`mutationError` を入れるかは design.md で決まっていないので、足すならその点を決めてから（下の「design.md への指摘」2.）。

#### S-5: handleCreate: 画像なし・画像の更新の成功では、出ている帯を消さない
**Given:** 一覧を読み込み済み。`mutationCases` の `handleConfirmDelete` の `fail()` と `run()` で `mutationError` を「削除できませんでした」にしておく
**When:** 次のどちらかで `handleCreate` を呼ぶ（`it.each`）
- (a) 画像なし（`imageUrl` は null）。`createStockItem` が成功する
- (b) 画像あり。`createStockItem` も `updateStockItem` も成功する

**Then:** `mutationError` は「削除できませんでした」のまま。作成した商品は `items` に加わる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `mutationError` の値 | 他の 5 つのハンドラにならって成功時に `setMutationError(null)` を足す実装を落とす（design.md Decisions 4）。帯を先に出すのに買いたいの切り替えの失敗を使うと #338 の取り直しで `fetchStockItems` の回数がずれるので、削除の失敗を使う |

**E2E判定:** No
**理由:** フックの戻り値だけで決まる。

#### S-6: 一覧: 画像付きの作成で画像の更新だけが失敗すると、モーダルが閉じて帯が出る
**Given:** `StockItemsClient` で醤油と味噌を表示している。`extractFromUrlStream` は `onDone({ name: "みりん", imageUrl: "https://example.com/m.jpg" })` を呼ぶ。`createStockItem` はみりん（画像なし）を返し、`updateStockItem` は `new Error("HTTP 500")` で reject する。「買いたいものだけ」を ON にしておく
**When:** 「URLから追加」から URL を入れて「抽出」し、作成モーダルで「追加」を押す
**Then:** 作成モーダル（`role="dialog"`）が閉じ、`role="alert"` の帯に「商品は追加しましたが、画像を設定できませんでした」が出る。みりんのカード（`article`）が一覧に出る。「追加できませんでした」と「HTTP 500」は画面のどこにも出ない。「買いたいものだけ」は OFF に戻る（作成の成功と同じ）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Integration | `updateStockItem` がみりんの id と `{ imageUrl: "https://example.com/m.jpg" }` で呼ばれたことを待ってから、dialog の有無、`findByRole("alert")` の文言、みりんの `article`、`queryByText` | 作成モーダルに画像を渡す入口は URL 登録の `prefill` だけなので、既存の「URL登録フロー経由で商品作成に成功した場合もフィルターがリセットされる」と同じ手順で組む。画像の失敗を投げ直す実装では、モーダルが開いたまま「追加できませんでした」が出て落ちる。帯を出さない実装は `alert` の行で落ちる |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

---

### tasks.md 2.1 の壊し方と落ちるテスト

| 壊し方 | 落ちるテスト |
|-------|-------------|
| 編集モーダルの文言を `error.message \|\| "エラーが発生しました"` に戻す | S-1 の 409 以外の全行 |
| 作成モーダルの文言を同じく戻す | S-2 の 409 以外の全行 |
| 409 まで固定の文言にする | S-1・S-2 の 409 の行、`StockItemsClient.test.tsx`「商品作成が失敗した場合はフィルターが維持されモーダルが開いたままになる」 |
| `handleCreate` で画像の失敗を投げ直す | S-3、S-6 |
| `handleCreate` で `setMutationError` を呼び忘れる | S-3 の `mutationError`、S-6 の帯 |
| `handleCreate` の成功の経路で `setMutationError(null)` を呼ぶ | S-5 |
| `try` を広げて作成・取り直しの失敗も飲み込む | S-4 (a)・(b) |

---

### バックエンドシナリオ

なし。backend の振る舞い（作成の 409 を含む）は変えない。
