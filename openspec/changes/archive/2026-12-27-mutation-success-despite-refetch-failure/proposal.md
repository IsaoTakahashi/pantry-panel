## Why

`/stock-items` で保存済みの古い一覧を表示している間に変更（買いたいの切り替え・削除・画像の変更・編集・作成）を行うと、変更 API が成功しても、続く全件の取り直しが失敗した場合に、変更の失敗として扱われる（Issue #397）。切り替えは押す前の値に戻され、「買いたいの切り替えに失敗しました」「削除できませんでした」などの帯が出る。編集・作成はモーダルに失敗が出て、作成はやり直すと二重に作られる恐れがある。サーバーでは変更は済んでいる。`applyMutation` が古い表示中に全件の取り直しを await して、その失敗を投げ、各ハンドラが変更 API と同じ try で受けているため。

## What Changes

- 古い一覧の表示中の変更は、変更 API の応答をすぐ一覧に反映する（古さの印は残す）。そのうえで全件を取り直す。ハンドラは今までどおり取り直しの完了を待つ（切り替えの保留も今までどおり取り直しの完了まで続く）
- 取り直しの失敗は変更の失敗にしない。古い表示中の取得の失敗として扱い、圏外なら一覧と印を残し、403・401 は既存の規則どおり一覧を消す
- 変更 API そのものの失敗は、これまでどおり各操作の失敗として扱う

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「古い一覧を表示中の変更は全件を取り直して反映する」に、応答のすぐの反映と、取り直しの失敗を変更の失敗にしないことを加える

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`applyMutation`）とテスト
- TLA+ の `covered.tsv`（`auth-session`、`active-group`）が `useStockItems.ts` を対象にしているので、ずれの警告を確かめて記録し直す。`stock-items-sync` は #435 の対応待ちで記録し直さない
- PR #436（#396）の上に積む。#436 のマージ後に main へ rebase する

## ユーザーシナリオとテスト設計

フロントエンド（`useStockItems`）だけの変更。バックエンドのシナリオはない。シナリオは少ないので `e2e-design.md` には切り出さない。

すべて Hook のテストで、`useStockItems.mutation.test.ts` に書く。古い表示でのマウントと、保留中のマウント時の取得 A は、既存の `renderStaleWithMountPending`（`onAccessDenied` 付き）と `deferred` を使う。403 は既存の `forbidden()` で作る。取り直し R は、変更 API の成功後に始まる全件の取得。「圏外」は `fetchStockItems` を `new Error(...)` で reject すること。

| ID | シナリオ（Given 古い一覧と印が出ていて、A は保留のまま） | 確かめること（Then） | 今のブランチ |
|----|---------|-------------|------|
| S-1 | 切り替え・削除・画像の変更・編集・作成のそれぞれで、変更 API は成功し、R が圏外で失敗する（`it.each`） | 応答が `items` に反映される（切り替えた値は押した後、削除した商品は無い、画像・名前は応答の値、作成した商品が加わる）。`staleAgeMs` は null でない。`mutationError` は null。`handleSave`・`handleCreate` は resolve する | RED |
| S-2 | S-1 の 5 操作で、R を deferred で保留にする | R が届く前に、応答が `items` に反映されている。印は残る | RED |
| S-3 | 変更 API が成功し、その後 R が成功する | `items` が R の一覧に置き換わり、`staleAgeMs` が null になる | 回帰（既存の「印が出ている間に削除すると…」L613 がそのまま確かめる） |
| S-4 | 変更 API が成功し、R が 403 になる | `items` は空、`clearStockItemsPageCache` が 1 回、`onAccessDenied(403)` が 1 回。`mutationError` は null | RED |
| S-5 | 削除が成功し、R は保留のまま A が成功する | A の一覧が反映され、`staleAgeMs` が null になる。その後 R が届けば R の一覧に置き換わる | 回帰（番号を進めない、の守り） |
| S-6 | 削除が成功し、R が成功して反映された後に A が成功で届く | `items` は R の一覧のまま（A は捨てる） | 回帰 |
| S-7 | 画像ありの作成で、作成は成功、画像の更新は失敗、R は圏外で失敗する | `handleCreate` は resolve し、`updateStockItem` は画像の URL で呼ばれる。作成した商品（画像なし）が加わり、`mutationError` は「商品は追加しましたが、画像を設定できませんでした」 | RED（既存 L642 の `rejects.toThrow` を書き換える） |
| S-8 | 古い表示中に変更 API そのものが失敗する（切り替え・削除・画像の変更・編集・作成） | 切り替えは押す前の値に戻り、各操作の文言が `mutationError` に出る。`handleSave`・`handleCreate` は投げる | 回帰 |

古い表示でないときの経路は変えないので、既存のテスト（「変更の成功は全件を取り直さず、API の応答で一覧に反映する」「手元の書き換えと取得の順序」「変更の失敗は mutationError に…」）をそのまま回帰の確認に使い、新しくは書かない。

### D1 次第で扱いが変わる既存のテスト

D1 のとおり古い表示中の切り替えが R を待たずに終わると、次の 3 件と `stock-items-list` の仕様に反する。

- L1021「古い一覧の表示中の成功は、全件の取り直しが終わるまで保留が続く」: R の保留中に `pendingToggleIds` が空になる
- S-7（#413）(a)(b)「全件の取り直しより前に始まった取得が先に届いても押した後の値を保つ」: 切り替えのハンドラは `applyMutation` から戻るとすぐ `optimisticWantToBuyRef` からその商品を消す。そのため、後から届く A（押す前の値）がそのまま反映されて値が戻り、印も消える。さらに R が圏外で失敗すると、印のないまま押す前の値が残る
- `openspec/specs/stock-items-list/spec.md`「PATCH が終わるとトグルボタンが有効に戻る」の「古い一覧の表示中は全件の取り直しが終わるまで保留が続く」

決定: 5 つのハンドラはすべて、今までどおり `applyMutation` を await して取り直しの完了を待つ。古い表示中の `applyMutation` は応答をすぐ反映し、取り直しの失敗は `handleStaleRejection` に渡して投げない（design D1）。上の 3 件はそのまま通る。S-1・S-2 では、どのハンドラの Promise も R の完了まで終わらないので、S-2 は終わるのを待たずに R の保留中に `items` を見る。S-1 は R の失敗の後にハンドラが resolve することを確かめる。

注:

- tasks 3.1 の変異とそれを落とすシナリオ: 応答の反映をやめる → S-2（S-1 の作成・削除も）。取り直しを await して投げる → S-1・S-7。取り直しの失敗を握りつぶす（`handleStaleRejection` に渡さない）→ S-4。番号を進める（古い表示中も `applyLocal`）→ S-5
- テストは `items`・`staleAgeMs`・`mutationError`・`pendingToggleIds`・ハンドラの resolve/reject・`clearStockItemsPageCache`／`onAccessDenied`／`fetchStockItems`／`updateStockItem` の呼び出しだけを見る。ref は見ない
- RED の確認は今のブランチ（`396-drop-late-stale-rejection` の上）の `useStockItems.ts` で行う。S-1・S-2・S-4・S-7 が落ち、S-3・S-5・S-6・S-8 は今も通る
- Integration（`StockItemsClient.test.tsx`）は足さない。ハンドラが resolve すればモーダルが閉じる、`mutationError` が帯に出る、という配線は変えず、既存のテストが確かめている
- e2e は足さない。変更の成功の後に取得だけを圏外で失敗させ、さらにマウント時の取得との応答の順序を作る必要があり、Playwright では安定して作れない。フックのテストで同じ結果（一覧・印・帯・消去・`onAccessDenied`）を確かめられる
