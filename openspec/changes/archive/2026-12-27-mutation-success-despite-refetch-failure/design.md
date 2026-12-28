## Context

- `applyMutation(update)` は、古い表示中（`staleActiveRef.current`）なら全件を取り直して `applyFetched` し、取り直しの失敗をそのまま投げる。古い表示でなければ `applyLocal` で応答を手元に反映する
- 古い表示中に `applyLocal` を使わないのは、`applyLocal` が通し番号を進めるため。進めると、保留中の古い表示用の取得（マウント時の取得）の応答が `applyFetched` で捨てられ、印が消えなくなる（#367 の D3）
- 各ハンドラ（`handleToggleWantToBuy`、`handleConfirmDelete`、`handleImageSelect`、`handleSave`、`handleCreate`）は、変更 API と `await applyMutation(...)` を同じ try に入れている
- 古い表示中の取得の失敗は `handleStaleRejection(err, groupId, fetchId)` が扱う（#396 で番号の判定を足した）

## Goals / Non-Goals

**Goals:**
- 古い表示中でも、変更 API の成功は成功として扱う
- 変更の結果をすぐ画面に出す（取り直しの結果を待たずに一覧へ反映する）

**Non-Goals:**
- 古い表示でないときの `applyLocal` の扱い（#415）
- 変更 API そのものの失敗の扱い

## Decisions

### D1: 古い表示中は、通し番号を進めずに応答を反映し、取り直しの失敗を投げない

`applyMutation` の古い表示中の分岐を次のようにする。

1. `groupId`（`effectiveGroupId`）が無ければ何もしない（`applyLocal` と同じ）
2. `setItems((prev) => withOptimisticWantToBuy(update(prev)))` で応答を反映する。`lastAppliedRef` は進めず、`staleActiveRef` と印もそのまま
3. 新しい番号 `fetchId = ++latestFetchRef.current` で全件を取り直して await する。成功は `applyFetched(fetchId, groupId, data)`、失敗は `handleStaleRejection(err, groupId, fetchId)`。`applyMutation` は投げない

各ハンドラは今までどおり `await applyMutation(...)` する。取り直しの完了まで待つのは今と同じなので、切り替えの保留と押した後の値は取り直しが終わるまで保たれる（#413、`stock-items-list` の「古い一覧の表示中は全件の取り直しが終わるまで保留が続く」）。作成・編集のモーダルが取り直しの完了で閉じるのも今と同じ。変わるのは、応答がすぐ一覧に出ることと、取り直しの失敗で投げないことだけ。

番号を進めないので、保留中のマウント時の取得の応答は今までどおり反映され、印が消える。取り直しはそれより新しい番号なので、後から届けば上書きする。

**ほかの案:**
- 取り直しを待たずにハンドラを終える: 切り替えのハンドラが取り直しの前に楽観的な値を外すので、後から届くマウント時の取得（押す前の値）で値が戻る。#413 の保証と `stock-items-list` の要件に反する
- 切り替えだけ取り直しを待ち、ほかは待たない: モーダルが早く閉じるが、ハンドラごとに扱いが分かれる。今と比べて悪くならない上の案を選ぶ
- 各ハンドラで `applyMutation` を try の外に出す（Issue の案）: 失敗の扱いを 5 か所に書くことになる
- 古い表示中も `applyLocal` を使う: 保留中の古い表示用の取得が捨てられ、印が消えなくなる

### D2: 取り直しの失敗は古い表示中の取得の失敗として扱う

`handleStaleRejection` に任せる。圏外は一覧と印を残し、403・続く 401 は保存済みの一覧を消して `onAccessDenied` を呼ぶ。新しい取得がすでに反映済みなら捨てる（#396）。変更の失敗のメッセージ（`mutationError`）は出さない。

R より前に始めたマウント時の取得が R の保留中に反映されて古い表示が終わっていても（`staleActiveRef` が false でも）、R の失敗は `handleStaleRejection` に渡す。そのとき R が最新の取得なので、R の 403 で一覧を消すのは意図どおり。

## Risks / Trade-offs

- [保留中のマウント時の取得が、変更より前の状態を読んでいた] → その応答が届くと、変更が画面から消えて印も消える。続く取り直し（新しい番号）が届けば直る。取り直しも圏外で失敗すると、次の取得（Realtime、画面復帰）まで変更が見えない。サーバーの状態は正しい。#415 と同じ種類の、画面だけの一時的なずれとして受け入れる。消えて見えた商品をユーザーが作り直そうとしても、`(name, group_id)` の一意制約で作成は拒否されるので、二重には作られない
- [取り直しの 403 で一覧が消える] → 変更は成功しているが、所属を外されたことが分かったので消すのが正しい（既存の規則）
- [モーダルは取り直しの完了まで閉じない] → 今と同じ。取り直しの失敗は投げないので、モーダルに失敗は出ずに閉じる
