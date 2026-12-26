## Context

- SSR：`getServerAuthBootstrap` が cookie を読み、`AuthProvider` の `initialGroupId` にする。cookie が無ければクライアントで localStorage を読む
- `loadGroups`：連番 `loadSeqRef` で古い応答を捨てる。通信失敗（`null`）で推測グループがあれば `groupsUnconfirmed` にして推測のまま続け、online / 画面復帰で取り直す。403/404 は所属なし（`[]`）
- `applyGroups`：`savedId = cookie ?? localStorage`。所属にあればそれ、無ければ先頭、所属なしなら null。`initialGroupId` を確定値に合わせ、cookie と localStorage に書く。推測グループが所属に無ければ保存済み HTML を消す
- `switchGroup`：そのタブの `group`、`initialGroupId`、cookie、localStorage を書く
- `signOut`（そのタブの操作）：`group`、`groups`、`initialGroupId`、cookie、localStorage を消して `/login`
- `SIGNED_OUT`（別タブのサインアウトなど）：`group`、`groups` を消す。`initialGroupId`、cookie、localStorage は消さない
- `StockItemsClient`：`effectiveGroupId = group?.groupId ?? initialGroupId`、`isGroupConfirmed = group != null`。在庫の取得で 403 → `refreshGroup`（`loadGroups` の force）、401 → `signOut`
- `useStockItems`：推測段階の取得の失敗は表示せず `speculativeFailureRef` に記録し、403 なら所属を取り直させる。同じ ID で確定したら 1 回だけ取り直す（`retryTick`）。確定後の失敗は `error` に出す
- `AuthGuard`：セッションありで `group` が無く、未確定でもなければ `/no-group`
- cookie と localStorage は同じブラウザの全タブで共有する。state はタブごと

## Goals / Non-Goals

**Goals:**
- Convergence、古いグループを使い続けない、確定後の失敗が表示される、の 3 性質を確かめる
- 反例が出たら修正用の Issue にする

**Non-Goals:**
- 在庫の取得の応答順序（`tools/stock-items-sync`）
- 認証そのもの（`tools/auth-session`）。セッションは「アカウント A / B / 無し」の値として扱い、トークンの期限切れは扱わない
- 保存済み HTML（Service Worker）と古い一覧の表示
- グループの作成・改名（`refreshGroup` の force の契機としてだけ扱うかは実装で決める）

## Decisions

### D1. 置き場所
`tools/active-group/`（`model/ActiveGroup.tla`、cfg、`expect.tsv`、`covered.tsv`、README）。`formal.yml` に paths と `if: ${{ !cancelled() }}` の step を足す。

### D2. 状態
- サーバー：アカウント（定数 `Accounts`、例 {a, b}）ごとの所属グループの集合 `member[acc]`。グループは定数 `Groups`（例 {g1, g2, g3}）
- ブラウザ共有：`cookie`、`ls`（グループ または `None`）、ログイン中のアカウント `browserAccount`（Supabase のセッションは同じブラウザで共有されるので、アカウントもブラウザ単位）
- タブ（定数 `Tabs`、例 {t1, t2}）ごと：`group`、`initialGroupId`、`groups`（そのタブが知っている所属一覧、または未取得）、`groupsUnconfirmed`、`session`（そのタブが受け取ったアカウント、または無し）、所属取得の進行状況（連番つき）、在庫取得の進行状況（対象グループつき）、`speculativeFailure`、`error`、在庫の表示状態（どのグループの一覧を表示しているか）

### D3. action
- 環境：脱退（`member[acc]` から 1 つ外す）、グループの削除（全アカウントから外す）、別の端末での参加（加える）、各タブの再読み込み（state を捨て、SSR の cookie から `initialGroupId`）、通信の失敗（取得の結果として非決定的に選ぶ）。回数は定数で抑える
- 認証：タブ t の `signOut`、ブラウザでの別アカウントへのサインイン（各タブに `SIGNED_IN` が届く）、`SIGNED_OUT` が各タブに届く
- 所属：`loadGroups` の発行 → サーバーが読む（その時点の `member`）→ 応答（連番が古ければ捨てる。成功なら `applyGroups`、通信失敗なら未確定か `[]` 扱い）。online / 画面復帰による取り直し
- 在庫：`effectiveGroupId` が変わるか `retryTick` が進むと取得を発行 → サーバーが判定（所属なら成功、でなければ 403。通信失敗も選べる）→ 応答（グループが変わっていれば捨てる。成功なら表示、失敗なら確定済みかどうかで `error` か `speculativeFailure`、403 なら `refreshGroup`）
- `switchGroup`：そのタブの `groups` にあるグループへ

### D4. 性質
- `TypeOK`
- `EventuallyConverges`（liveness）：環境の事象が止まったあと、セッションのある各タブで `<>[](group \in member[session] \/ (member[session] = {} /\ group = None))`、かつ `<>[](cookie \in member[browserAccount] \cup {None})`（localStorage も同じ）
- `NoStaleConfirmed`：確定済みのタブが、今のアカウントの所属に無いグループで在庫を取り続けない。liveness `[](staleEffective => <>~staleEffective)` の形、または不変条件で書けるならそちらを選ぶ（実装で決め、README に書く）
- `ConfirmedFailureShown`：落ち着いた状態（取得も所属取得も進行中でない）で、確定済みのグループの最後の在庫取得が失敗していれば `error` が出ている
- 弱公平性：各タブの取得・所属取得の各ステップ、online の取り直し

### D5. 設定
- `Current`：今のコード。期待は検査して決める（pass を期待。反例が出たら、実際の不具合と確かめたうえで fail を期待する既知の発見にして Issue を作る。#412 と同じ扱い）
- 過去の挙動や仕組みの必要性を示す設定を 1〜2 個置く。候補：`NoSpeculativeRetry`（同じ ID で確定しても取り直さない。`ConfirmedFailureShown` が破れるはず）、`NoUnconfirmed`（所属取得の通信失敗で所属なしに倒す。`/no-group` へ誤って移る、または収束の性質が破れるはず）。どれを置くかは、破れる理由を反例で確かめて決める
- 状態数が CI で 1 分以内に収まるよう、タブ 2、アカウント 2、グループ 2〜3、事象の回数を小さくする。状態を減らす VIEW を使うなら、#412 の教訓どおり CI の設定では使わないか、使っても変異を見落とさないことを示す

## Risks / Trade-offs

- [モデルが大きい] 3 つの性質と複数タブ・複数アカウントで状態空間が大きくなる → 上限を絞り、性質ごとに設定を分けてよい
- [liveness の公平性] 環境の事象を有限回にし、取得の失敗を「いずれ成功する」と仮定しないと収束しない → 通信の失敗も回数で抑える。抑え方を README に書く
- [抽象化の誤りで不具合が隠れる] #412 では手元への反映の抽象化が不具合を隠していた → 各性質について「破れるはずの変異」で破れることを確かめる
