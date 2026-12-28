## 1. フック

- [x] 1.1 proposal の「ユーザーシナリオとテスト設計」のシナリオを `useStockItems` のテストに書き、今の実装で落ちることを確かめる
- [x] 1.2 「書き換えが要る既存のテスト」（#413 の S-1 (a)(b)(c)）の取り直しの mock を、コミット後のサーバーの値に書き換える
- [x] 1.3 design D1 のとおり `applyFetched`・`applyLocal`・`applyMutation`・5 つのハンドラを直し、1.1 と既存のテストが通ることを確かめる
- [x] 1.4 #441 の順序のテスト（proposal の I-1）を足し、#415 の前の `useStockItems.ts` で落ち、今のコードで通ることを確かめる（design D4）

## 2. 形式手法

- [x] 2.1 design D3 のとおり `tools/stock-items-sync` のモデルに `RefetchIfFetchApplied` を加え、`Current` を pass、`Incident415` を fail で置き、`CurrentNoOverwrite` は `RefetchIfFetchApplied = FALSE` で残す。expect.tsv・README・`stock-items-sync-model` の仕様を合わせ、`tools/tla/check.sh tools/stock-items-sync` と `tools/tla/test.sh` が通ることを確かめる
- [x] 2.2 `Current` を、上限を広げて VIEW 付きで手元で回し、pass することを確かめる（README に結果を書く）
- [x] 2.3 `tools/tla/check.sh` を `auth-session`・`active-group` に流し、`useStockItems.ts` のずれがモデルに影響しないことを確かめてから `--rehash` する。`active-group` の README の行番号も合わせる
- [x] 2.4 main（#442）に rebase し、モデルの楽観的な上書き（`OptimisticOverride`・`MaskNewer`）の上に `RefetchIfFetchApplied` を載せる。`OptimisticOverride`・`MaskNewer`・`OverwriteNewer`・`RefetchIfFetchApplied` がすべて TRUE の `Current` が pass し、#441 も直ることを確かめる。`CurrentNoOverwrite`・`CurrentNoOverwriteNoMask` は `RefetchIfFetchApplied = FALSE` で #442 の期待のまま残す。`stock-items-sync` の covered.tsv を記録し直し、README の行番号を今のコードに合わせる

## 3. 検証

- [x] 3.1 取り直しの条件から「取得が反映された」を外す・数を自分の変更の反映でも増やす・数を捨てた取得でも増やす・`since` をハンドラの await の後で取る、をそれぞれ一時的に入れてテストが落ちることを確かめる（戻す）。モデルでは `Respond` で記録を TRUE にするのをやめると `Current` が fail することを確かめる。結果をこのファイルに表で残す
- [ ] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する

## 3.1 の結果

フック（`useStockItems.ts`）の変異。`npx vitest run src/app/stock-items` で確かめ、すべて戻した。

| 変異 | 落ちたテスト |
|------|------|
| 取り直しの条件から「取得が反映された」（`appliedFetchCountRef.current > since`）を外す | A-1（5 ハンドラ）・A-2・A-3・B-1・F-1・F-3・H-1（2）・H-2（2）、#413 の S-1 (a)(b)(c)（17 件） |
| 数を自分の変更の反映（`applyLocal`、古い表示中の `setItems`）でも増やす | D-1 (a)(b)、#424 の S-1 (a)(b)、#424 の「保留中に味噌の編集を保存しても…」（5 件） |
| 数を捨てた取得（グループが違う・番号が古い）でも増やす | E-1（1 件） |
| `since` をハンドラの await の後（`applyMutation` を呼ぶ時点）で取る | 1 つ目の変異と同じ 17 件 |
| 画像ありの作成で `since` を 2 つ目の await の前（作成の応答のあと）で取る | A-1 作成・A-1 画像ありの作成・B-1（3 件）。F-3 は落ちない（F が反映されるのは画像の更新を待つ間で、2 つ目の await の前に取っても数えられるため）。proposal の注で F-3 としていたこの変異は、A-1 の画像ありの作成が落とす |

モデル（`tools/stock-items-sync` の `Current`、1 / 1 / 1、VIEW なし）の変異。モデルの写しを一時ディレクトリで変えて TLC で確かめ、リポジトリには残していない。#442（楽観的な上書き）に rebase したあとのモデルで回し直した。

| 変異 | `Current` の判定 |
|------|------|
| `Respond` で記録の `fa` を TRUE にしない | fail（`SettledShowsLatest`。`RefetchIfFetchApplied = FALSE` の `Incident415` と同じ意味になる） |
| `Respond` で `mutPending` の `fa` だけ TRUE にしない | fail（`SettledShowsLatest`） |
| `Respond` で `toggles` の `fa` だけ TRUE にしない | fail（`SettledShowsLatest`） |
| 取り直しの条件から `pending` を外す（`RefetchIfFetchApplied /\ fa` だけ） | fail（`SettledShowsLatest`。#378 の取り直しは今も要る） |
| 切り替えを `ToggleCommit` から数える（`ToggleCommit` で `fa` を FALSE に戻す） | pass（3,199,708 状態）。コミットより前に反映された取得はコミットより前に読んでいるので、切り替えの書き込みより後の書き込みを運ばない。コードはコミットの時刻を知れないので、送る前（`ToggleStart`）から数えている |
| 捨てた取得でも `fa` を TRUE にする | pass（3,177,470 状態）。取り直しが増えるだけ |
| `applyLocal` で任意に取り直す（`\/ r`、`r` は任意の真偽） | pass（3,724,145 状態）。取り直しを増やしても崩れない（README の「送信とコミットが 1 ステップ」の論証） |
| #424 の `Kept` を外す | pass（3,192,156 状態）。消える場面では取り直しが直す |

#441（design D4）の確かめ:
- フック：I-1 は #415 の前の `useStockItems.ts` で落ち（砂糖の `wantToBuy` が押した値の true のまま）、今のコードで通る。取り直し R をすでに解決した Promise にすると今のコードでも落ちる（Map から消す前に反映される）ので、R は deferred にした
- モデル：`CurrentNoOverwrite` に `RefetchIfFetchApplied = TRUE` だけを入れた写しは pass（2,888,065 状態）
