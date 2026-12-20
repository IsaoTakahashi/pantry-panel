## Context

auth-js 2.120.0 の `getSession()` は、保存したセッションの期限が切れていると更新を試みる。更新が `AuthRetryableFetchError`（ネットワークの失敗）で失敗すると、保存したセッションは消さずに残すが、期限切れなので `{ session: null, error }` を返す。`onAuthStateChange` の `INITIAL_SESSION` も `null` で届く。`AuthContext` はどちらも「セッションなし」と扱い、`AuthGuard` が「ログインが必要です」を出して中身を描かない。

#360 では、所属の取得が圏外で失敗したときに `groupsUnconfirmed` を立て、推測グループ（`initialGroupId`）のまま待つ形にした。今回はセッションについて同じ形をとる。

承認済みの設計書: `docs/superpowers/specs/2026-12-21-offline-expired-session-design.md`

## Goals / Non-Goals

**Goals:**
- 期限切れのトークンで圏外から開いても、保存済みの一覧と印を出す
- 通信が戻ったら更新をやり直し、普段どおりに戻す（拒否ならログインが必要な表示）

**Non-Goals:**
- 未確認の間の書き込みと失敗表示（#379）
- 保存済みの HTML がない初回訪問の圏外表示

## Decisions

### D1. `sessionUnconfirmed` を AuthContext に持つ
起動時の `getSession()` が `session: null` で `isAuthRetryableFetchError(error)` のとき true にし、`loading` を false にする。context から公開する。セッションが入ったら（`TOKEN_REFRESHED` / `SIGNED_IN`）false にする。

代替案: `onAuthStateChange` の event だけで判定する。`INITIAL_SESSION` の null はエラーを運ばないので、圏外かどうかが分からない。

### D2. 未確認の間は `INITIAL_SESSION` の null で状態を消さない
`onAuthStateChange` の null 分岐で、event が `INITIAL_SESSION` なら（未確認かどうかに関わらず）何もしない。auth-js 2.120.0 では `INITIAL_SESSION` が起動時の `getSession()` の結果より先に届くことを確かめた。null の扱い（セッションなし / 未確認）は `getSession()` が決める（`setSession(null)`・`setLoading(false)`、再試行可能なエラーなら未確認）。ここで消すと、両者の間に描画が入ったとき「ログインが必要です」が一瞬出る。`SIGNED_OUT` は今までどおり全部消し、未確認も解く。

### D3. AuthGuard は未確認かつ推測グループがあれば中身を出す
`(session || (initialAuthenticated && loading) || sessionUnconfirmed) && (group || initialGroupId)` で中身を出す。`/no-group` への移動は `session && !group` のときだけなので、未確認（session なし）では起きない。「ログインが必要です」は `!loading && !session` で、かつ「未確認で推測グループがある」ではないときに出す（未確認でも推測グループがなければ、何も描かない画面にせずログインが必要な表示にする。保存済みの一覧も推測グループがなければ出せないため）。

### D4. 更新のやり直し
未確認の間だけ `online` と `visibilitychange`（visible）を購読し、`refreshAccessToken()` を呼ぶ。同時に 2 本走らせない（進行中フラグ）。
- `refreshed`: 通常は auth-js が `TOKEN_REFRESHED` を出し、既存の分岐で `setSession` と `loadGroups` が走る。別のタブが先に更新していた場合など、このタブで `TOKEN_REFRESHED` が来ないこともあるので、`refreshed` のあとにセッションがまだ入っていなければ `getSession()` を読み直して反映する
- 未確認からセッションが入るとき（`TOKEN_REFRESHED` / `SIGNED_IN` / 読み直し）は、`loading` を true に戻してから未確認を解き、`loadGroups` が所属を反映したところで `loading` を解く。未確認の間は `loading=false` なので、そのままだと所属の取得が終わる前に `session && !group` になり、AuthGuard が `/no-group` へ移してしまう（テスト設計で、最小実装を当てて確かめた）
- `denied`: 未確認を解く（session は null のまま）。AuthGuard がログインが必要な表示を出す
- `offline`: そのまま待つ

### D5. 在庫一覧は変えない
`useStockItems` はトークンがない間は取得しない。保存済みの HTML の `initialItems` と、`renderedAt` による古さの印がそのまま出る。トークンが入ると取得の effect が走り、最新に差し替わって印が消える。

## Risks / Trade-offs

- [未確認の間に書き込むと、圏外なら失敗、電波が弱いだけなら 401 になる] → 今回は扱わない（#379）。ページの error になる点も #379 の対象
- [保存したセッションが実は失効していても、圏外の間は一覧を出す] → 保存済みの一覧は同じ端末・同じユーザーが前に見たもので、サインアウトやユーザー交代では消している（#360）。通信が戻れば拒否されてログインが必要な表示になる
- [`online` 直後は auth-js の更新失敗後の 60 秒のクールダウンで、やり直しが offline を返すことがある] → 自動更新のタイマーが約 60 秒以内に成功し、`TOKEN_REFRESHED` で通常の状態に戻る
