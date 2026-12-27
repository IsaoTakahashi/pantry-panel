## 1. フック

- [ ] 1.1 proposal の「ユーザーシナリオとテスト設計」のシナリオを `useStockItems` のテストに書き、今の実装で落ちることを確かめる
- [ ] 1.2 「書き換えが要る既存のテスト」（#413 の S-1 (a)(b)(c)）の取り直しの mock を、コミット後のサーバーの値に書き換える
- [ ] 1.3 design D1 のとおり `applyFetched`・`applyLocal`・`applyMutation`・5 つのハンドラを直し、1.1 と既存のテストが通ることを確かめる

## 2. 形式手法

- [ ] 2.1 design D3 のとおり `tools/stock-items-sync` のモデルに `RefetchIfFetchApplied` を加え、`Current` を pass、`Incident415` を fail で置き、`CurrentNoOverwrite` は `RefetchIfFetchApplied = FALSE` で残す。expect.tsv・README・`stock-items-sync-model` の仕様を合わせ、`tools/tla/check.sh tools/stock-items-sync` と `tools/tla/test.sh` が通ることを確かめる
- [ ] 2.2 `Current` を、上限を広げて VIEW 付きで手元で回し、pass することを確かめる（README に結果を書く）
- [ ] 2.3 `tools/tla/check.sh` を `auth-session`・`active-group` に流し、`useStockItems.ts` のずれがモデルに影響しないことを確かめてから `--rehash` する。`active-group` の README の行番号も合わせる。`stock-items-sync` の covered.tsv は #435 の対応待ちで記録し直さない

## 3. 検証

- [ ] 3.1 取り直しの条件から「取得が反映された」を外す・数を自分の変更の反映でも増やす・数を捨てた取得でも増やす・`since` をハンドラの await の後で取る、をそれぞれ一時的に入れてテストが落ちることを確かめる（戻す）。モデルでは `Respond` で記録を TRUE にするのをやめると `Current` が fail することを確かめる。結果をこのファイルに表で残す
- [ ] 3.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI が通ることを確認する
