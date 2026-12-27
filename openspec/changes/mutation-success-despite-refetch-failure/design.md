## Context

- `applyMutation(update)` は、古い表示中（`staleActiveRef.current`）なら全件を取り直して `applyFetched` し、取り直しの失敗をそのまま投げる。古い表示でなければ `applyLocal` で応答を手元に反映する
- 古い表示中に `applyLocal` を使わないのは、`applyLocal` が通し番号を進めるため。進めると、保留中の古い表示用の取得（マウント時の取得）の応答が `applyFetched` で捨てられ、印が消えなくなる（#367 の D3）
- 各ハンドラ（`handleToggleWantToBuy`、`handleConfirmDelete`、`handleImageSelect`、`handleSave`、`handleCreate`）は、変更 API と `await applyMutation(...)` を同じ try に入れている
- 古い表示中の取得の失敗は `handleStaleRejection(err, groupId, fetchId)` が扱う（#396 で番号の判定を足した）

## Goals / Non-Goals

**Goals:**
- 古い表示中でも、変更 API の成功は成功として扱う
- 変更の結果をすぐ画面に出す（取り直しを待たない）

**Non-Goals:**
- 古い表示でないときの `applyLocal` の扱い（#415）
- 変更 API そのものの失敗の扱い

## Decisions

### D1: 古い表示中は、通し番号を進めずに応答を反映し、取り直しは待たない

`applyMutation` の古い表示中の分岐を次のようにする。

1. `setItems((prev) => withOptimisticWantToBuy(update(prev)))` で応答を反映する。`lastAppliedRef` は進めず、`staleActiveRef` と印もそのまま
2. 新しい番号 `fetchId = ++latestFetchRef.current` で全件を取り直す。成功は `applyFetched(fetchId, groupId, data)`、失敗は `handleStaleRejection(err, groupId, fetchId)`
3. 取り直しは await しない。`applyMutation` は古い表示中でも投げない

番号を進めないので、保留中のマウント時の取得の応答は今までどおり反映され、印が消える。取り直しはそれより新しい番号なので、後から届けば上書きする。

**ほかの案:**
- 各ハンドラで `applyMutation` を try の外に出す（Issue の案）: 取り直しを待つ間、作成・編集のモーダルが閉じず、失敗の扱いを 5 か所に書くことになる
- 古い表示中も `applyLocal` を使う: 保留中の古い表示用の取得が捨てられ、印が消えなくなる

### D2: 取り直しの失敗は古い表示中の取得の失敗として扱う

`handleStaleRejection` に任せる。圏外は一覧と印を残し、403・続く 401 は保存済みの一覧を消して `onAccessDenied` を呼ぶ。新しい取得がすでに反映済みなら捨てる（#396）。変更の失敗のメッセージ（`mutationError`）は出さない。

## Risks / Trade-offs

- [保留中のマウント時の取得が、変更より前の状態を読んでいた] → その応答が届くと、変更が画面から消えて印も消える。続く取り直し（新しい番号）が届けば直る。取り直しも圏外で失敗すると、次の取得（Realtime、画面復帰）まで変更が見えない。サーバーの状態は正しい。#415 と同じ種類の、画面だけの一時的なずれとして受け入れる
- [取り直しの 403 で一覧が消える] → 変更は成功しているが、所属を外されたことが分かったので消すのが正しい（既存の規則）
- [ハンドラは取り直しを待たずに終わる] → 作成・編集のモーダルは変更 API の成功で閉じる。取り直しの結果は後から反映される
