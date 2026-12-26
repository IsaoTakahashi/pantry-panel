## Why

`updateStockItem`（`PATCH /api/stock-items/:id`、`frontend/src/lib/api.ts`）の fetch にはタイムアウトがない。一覧の取得（`fetchStockItems`）には 10 秒の `AbortSignal.timeout` がある（#277）。

#408（PR #411）で、「買いたい」の PATCH の保留中はその商品のトグルと削除ボタンを無効にした。そのため通信が止まると（圏外になりかけ、モバイル回線の詰まりなど）、ブラウザが諦めるまでの数分間、その商品を操作できないままになる。backend の 25 秒のタイムアウト（`backend-timeout-middleware`）は、応答がクライアントに届かない場合は役に立たない。編集モーダルの保存・画像の設定も、同じ PATCH を待つ間は終わらない（#414）。

## What Changes

- `updateStockItem` に、`fetchStockItems` と同じ 10 秒のタイムアウトを付ける。10 秒以内に応答がなければ fetch を打ち切り、失敗（例外）として扱う
- 呼び出し元の扱いは今の失敗時と同じ。新しい分岐は足さない
  - 「買いたい」のトグル: 押す前の値に戻し、帯「買いたいの切り替えに失敗しました」を出し、一覧を取り直す（#338）。保留が外れ、トグルと削除ボタンが操作できるようになる
  - 編集モーダルの保存・画像の設定・作成時の画像の更新: 今の失敗時の表示のまま
- 打ち切った PATCH がサーバーではコミットされていることがある。トグルは取り直しでサーバーの値に落ち着く。編集・画像は、次の取り直し（Realtime など）で落ち着く。今の「応答の前に通信が切れた」場合と同じで、新しい問題ではない

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-items-list`: Requirement「API error on mutation shows user-facing message」に、PATCH が 10 秒以内に応答しない場合は失敗として扱うことを加える

## Impact

- `frontend/src/lib/api.ts`（`updateStockItem`）
- 呼び出し元（`useStockItems.ts`）は変えない想定
- backend への影響なし

## Non-Goals

- `createStockItem`（POST）・`deleteStockItem`（DELETE）など、他の変更の API のタイムアウト。削除は確認ダイアログが開いたまま待つなど、待っている間の見え方が PATCH と違うため、必要なら別に扱う
- タイムアウト時の専用のメッセージ（「通信がタイムアウトしました」など）。今の失敗時のメッセージを使う

## ユーザーシナリオとテスト設計

本変更はフロントエンドの `frontend/src/lib/api.ts`（`updateStockItem` と定数の名前）だけを変え、API 契約も呼び出し元（`useStockItems.ts`）も変えない。

- **フロントエンドシナリオ**: S-1〜S-3。delta spec `stock-items-list` で足した Scenario「An update request that does not respond in 10 seconds fails」のうち、「10 秒で打ち切り、失敗として扱う」は S-1・S-2 で確かめる。トグルの「値を戻す・帯を出す・取り直す・保留が外れる」は、呼び出し元が例外の種類で分岐していないので、既存のテスト（S-3 で挙げる）で確かめられている
- **バックエンドシナリオ**: なし。backend のコードにも、25 秒のタイムアウト（`backend-timeout-middleware`）にも触れない

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）api | `api.test.ts` の describe「updateStockItem」に S-1・S-2 を足す。`AbortSignal.timeout` を `vi.spyOn` で差し替え、テストが持つ `AbortController` の signal を返させる | 走る |
| Frontend Unit / Integration（既存） | トグルの失敗（値の書き戻し・帯・#338 の取り直し・保留の解除）は `useStockItems.mutation.test.ts`、`StockItemsClient.test.tsx` の既存のテストが、例外の種類を問わない形で確かめている。変えずに通ることを回帰防止とする | 走る |
| Frontend Unit / Integration（既存、他の呼び出し元） | 編集・画像の設定・作成時の画像も、例外の種類で分岐しない。reject の経路は既存のテストが確かめている: `useStockItems.test.ts`「handleSave が API エラーを呼び出し元に投げ、ページの error はセットせず編集中の商品を保つ」「handleImageSelect が API エラーで mutationError をセットし、error は変えない」、`useStockItems.mutation.test.ts`「handleCreate（画像あり）: 画像の更新だけが失敗しても、作成した商品（画像なし）は加わり、失敗は呼び出し元に伝わる」、`StockItemsClient.test.tsx`「画像の変更が失敗すると、帯が出て一覧は残る」。新しいテストは足さない | 走る |
| E2E（Playwright、既存） | 変えない。正常な応答は 10 秒より十分早く返るので、既存の spec の振る舞いは変わらない | 走る（`mock` / `preview`） |

#### 偽のタイマーを使わない理由

vitest（jsdom 環境、Node 26）で確かめたところ、`vi.useFakeTimers()` のあとに `AbortSignal.timeout(10_000)` を作り `vi.advanceTimersByTime(10_001)` で進めても、signal は `aborted === false` のままだった（既定の設定の `vi.useFakeTimers()` で試した結果）。実時間で 10 秒待つのは遅すぎ、定数を引数で差し込めるようにするのは本番のコードをテストのために変えることになる。

そこで、`AbortSignal.timeout` を spy して「10_000 で呼ばれること」「返した signal がそのまま fetch に渡ること」「その signal が `TimeoutError` で abort されたら reject すること」に分けて確かめる（S-1・S-2）。10 秒が経てば signal が abort されること自体はブラウザの責任で、ここでは確かめない。`restoreMocks: true`（`vitest.config.ts`）なので spy はテストごとに戻る。この組み方が jsdom で通ることは、`fetchStockItems` を相手に試して確かめた。

既存の `fetchStockItems` のテスト「タイムアウト用の AbortSignal を fetch に渡す」は `expect.objectContaining({ signal: expect.any(AbortSignal) })` だけを見ていて、秒数は見ていない。定数を改名するので、このテストを S-1 と同じ形（`AbortSignal.timeout` が 10_000 で呼ばれる）に強めてよい。必要かどうかは実装時に判断する（強めなくても本変更の受け入れには足りる）。

#### 実装との約束（テストが前提にする名前）

- `updateStockItem` は `fetch` の第 2 引数に `signal: AbortSignal.timeout(<10_000 の定数>)` を渡す。`AbortSignal.timeout` を `fetch` の呼び出しのたびに作る（モジュールの読み込み時に 1 つ作って使い回さない）
- `AbortSignal.timeout` は `updateStockItem` を呼んだ同期部分（最初の `await` より前）で呼ぶ。テストは `updateStockItem(...)` の呼び出し直後に `fetch` の引数を見る
- 打ち切られた fetch の例外は包まずにそのまま投げる（design.md Decisions 2）

#### E2E を足すか

足さない（推奨）。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「PATCH の fetch に 10 秒の signal が付くこと」と「打ち切りが失敗として呼び出し元に伝わること」で、どちらも api の単体テストで決まる。打ち切りのあとの画面の振る舞いは、ふつうの PATCH の失敗と同じ経路で、既存の Unit / Integration が確かめている。E2E で 10 秒の打ち切りを起こすには `page.route` で応答を 10 秒以上止める必要があり、実行時間が延びるわりに新しく確かめることがない。

足す案（参考）: `page.route` で PATCH を止めたまま「買いたい」を押し、10 秒後にトグルが元に戻って帯が出ることを `mock` で確かめる。実ブラウザの `AbortSignal.timeout` まで含めて通しで見られるが、1 本で 10 秒以上かかる。

### フロントエンドシナリオ

#### サマリ

| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | updateStockItem は 10 秒の打ち切り用の signal を fetch に渡す | - | Unit |
| S-2 | signal が打ち切られると、updateStockItem は TimeoutError のまま reject する | - | Unit |
| S-3 | トグルの PATCH の失敗（打ち切りを含む）で値が戻り、保留が外れる | - | Unit / Integration（既存） |

---

#### S-1: updateStockItem は 10 秒の打ち切り用の signal を fetch に渡す
**Given:** `AbortSignal.timeout` を spy し、テストで作った `AbortController` の signal を返させる。`fetch` は 200 と商品を返す
**When:** `updateStockItem("1", { wantToBuy: true })` を呼ぶ
**Then:** `AbortSignal.timeout` が `10_000` で 1 回呼ばれ、`fetch` の第 2 引数の `signal` がそのテストの signal と同じもの（`toBe`）。`method` は `"PATCH"` のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000)`、`vi.mocked(fetch).mock.calls[0][1]?.signal` が同じ signal | `expect.any(AbortSignal)` では、別の signal（例: 使い回しや別の秒数）を渡す実装を落とせないので、同一性と秒数を見る。signal を付け忘れた実装では spy が呼ばれず落ちる（tasks.md 2.1） |

**E2E判定:** No
**理由:** fetch に渡す引数だけで決まる。

#### S-2: signal が打ち切られると、updateStockItem は TimeoutError のまま reject する
**Given:** S-1 と同じ spy。`fetch` は、渡された signal の `abort` イベントで `signal.reason` を reject する Promise を返す（それまでは解決しない）
**When:** `updateStockItem(...)` を呼び、`fetch` がその signal 付きで呼ばれたことを確かめてから、`controller.abort(new DOMException("signal timed out", "TimeoutError"))` を呼ぶ
**Then:** `updateStockItem` の Promise が `name === "TimeoutError"` の例外で reject する（`rejects.toMatchObject({ name: "TimeoutError" })`）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | reject すること、例外が別の型・文言に包まれていないこと | abort の前に fetch の引数を確かめるので、signal を付け忘れた実装はテストのタイムアウト（5 秒）を待たずに落ちる。本物の `fetch` は abort で `signal.reason` を reject するので、モックもそれに合わせる |

**E2E判定:** No
**理由:** S-1 と同じ。

#### S-3: トグルの PATCH の失敗（打ち切りを含む）で値が戻り、保留が外れる
**Given:** 一覧を読み込み済み。`updateStockItem` が reject する
**When:** 砂糖で `handleToggleWantToBuy` を呼ぶ（画面では「want to buy」を押す）
**Then:** 砂糖の `wantToBuy` は押す前の値に戻り、帯「買いたいの切り替えに失敗しました」が出て、一覧を取り直し、`pendingToggleIds` から外れる（トグルと削除ボタンが操作できる）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（既存） | `useStockItems.mutation.test.ts` の「失敗すると、取り直しの完了を待たずに外れる」（#408 の S-2）、describe「買いたい切り替えの失敗のあと、一覧を取り直してサーバーの値で落ち着く」（#338） | 新しいテストは足さない（推奨）。`handleToggleWantToBuy` の `catch` は例外の種類を見ないので、`TimeoutError` で reject させても同じ経路を通り、落とせる実装がない |
| Frontend Integration（既存） | `StockItemsClient.test.tsx` の #408 S-9 (b)（reject のあと、トグルが有効に戻り帯が出る） | 同上 |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

足す案（参考）: 既存の「失敗すると、取り直しの完了を待たずに外れる」を `it.each` にし、`new Error("更新に失敗")` と `new DOMException("signal timed out", "TimeoutError")` の両方で reject させる。Issue #414 の「タイムアウト時に保留が外れることをテストで確かめる」を文字どおり満たし、将来 `catch` が例外の種類で分岐したら気づける。費用は数行。落とせる実装が今はないので、入れるかはレビューで判断する。

---

### バックエンドシナリオ

なし。backend の振る舞いもタイムアウトも変えない。
