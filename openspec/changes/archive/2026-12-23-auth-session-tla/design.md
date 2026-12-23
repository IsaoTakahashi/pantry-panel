## Context

Epic #315 の 1 本目。認証まわりで、事象の順序が入れ替わったときだけ起きた事故が 2 つある。

- #260: middleware が「未認証」と判定して `/login` へ送るとき、cookie を残していた。ブラウザ側の `getSession()` は cookie の `expires_at` だけを見るので、セッションありと判定して保護ページへ戻す。結果として往復ループになった（#266 で修正）
- #309: Go API が起動時に JWKS を取れず、未知の kid を 401 にしていた。page は「401 かつ exp が期限内」で `/auth/clear-session` へ送るので、正規のユーザーが追い出された（#312 で 503 に修正）

現行のコードで、関係する経路は次のとおり（Issue #317 の記述は #308 と sliding-refresh-skip-middleware 以前のもので、一部古い）。

| 経路 | 実装 | 振る舞い |
|------|------|---------|
| 保護ページ `/`、`/invite`、`/no-group` | `frontend/src/middleware.ts` | `getClaims()`（必要なら更新）→ `classifySessionResult` で 3 判定。未認証なら認証 cookie を消して `/login` へ。判定不能なら通す |
| `/stock-items` | `frontend/src/lib/authRedirects.ts`（`next.config.ts` の redirects） | middleware を通らない。認証 cookie が無いときだけ `/login` へ |
| `/stock-items` の SSR | `frontend/src/app/stock-items/getInitialStockItems.ts` | exp が切れていれば API を呼ばず null。Go API が 401 で、exp が期限内か読めないなら `/auth/clear-session` へ。ほかの失敗は null |
| `/auth/clear-session` | `frontend/src/app/auth/clear-session/route.ts` | 認証 cookie を消して `/login` へ |
| `/login` | `frontend/src/app/login/page.tsx` | ブラウザ側のセッションがあれば `/stock-items` へ push |
| ブラウザ側のセッション | `frontend/src/contexts/AuthContext.tsx` | `getSession()` は期限切れなら更新を試す。更新が通信エラーなら「未確認」（セッションは null）。拒否されたらセッションなし |
| Go API の認証 | `backend/middleware/auth.go`、`keyfunc.go` | 鍵を解決できなければ 503、ほかの検証失敗は 401 |

`tools/stock-items-sync/` に既存の TLA+ モデルと `check.sh` がある。#350 で skill の説明文は消したが、スクリプトは残した。ただし、ずれの検出が git の commit（`SYNC_COMMIT`）に頼っていて、その commit が無い tree（ablation の run）では検査そのものが失敗した。

## Goals / Non-Goals

**Goals:**
- 形式手法の共通の実行基盤を作り、CI で回す
- 認証・ログアウトの状態遷移モデルで、Issue #317 の性質のうち frontend 側を検査する
- 過去の挙動の設定で #260 と #309 の手順が反例として出ることを確かめ、モデルの妥当性を示す
- auth-js が cookie を消す既知の穴（429、鍵の失効）を、反例を期待する設定として固定する

**Non-Goals:**
- JWKS のキャッシュ、未知の kid による再取得の 5 分制限、Lambda のコールドスタートの具体的なモデル化（2 段目の change、#400）。「JWKS が復旧すればいずれ成功する」と「未認証のユーザーにデータを返さない」も 2 段目で検査する
- 既知の穴 A・B の修正（Issue にする）
- 複数タブ、別タブでの同時サインアウト（`AuthRefreshDiscardedError`）
- active group（#319）、在庫の同期（`tools/stock-items-sync`、#338）
- プロダクトコードの修正。反例が出たら Issue にする
- `tools/stock-items-sync/` の新しい基盤への移行（#338 のあと）

**Anti-goals:**
- 説明文だけの手順（SKILL.md など）を足すこと。#350 で、使われずに古くなった
- 実装とずれたまま pass を出し続けるモデル

## Decisions

### D1: 置き場所と構成

```
tools/tla/
  check.sh        # 共通の検査スクリプト。引数はモデルのディレクトリ
  test.sh         # 基盤の自己テスト
  testdata/       # 自己テスト用の小さなモデル（pass / fail / 構文エラー）
tools/auth-session/
  model/AuthSession.tla
  model/<設定>.cfg
  expect.tsv      # 設定名<TAB>pass|fail<TAB>性質（D3）
  covered.tsv     # 実装ファイルのパス<TAB>git hash-object の値
  README.md       # 対応表（action ↔ ファイル・関数）と、反例の読み方
```

- 代替案: `specs/formal/`（Issue の例）。`specs/` は人が読む記録の置き場で、実行するものと分かれるので採らない
- README.md は人が読む対応表で、エージェントへの手順ではない。完了条件の「モデルと実装の対応表」をここに置く

### D2: 実装とのずれは内容のハッシュで検出する

`covered.tsv` に、各実装ファイルの `git hash-object` の値を記録する。検査は、いまのファイルの `git hash-object` と比べる。

- 理由: `stock-items-sync` の `SYNC_COMMIT` 方式は git の履歴が要り、浅い checkout や別の tree で壊れた（#350 の ablation の A1）。ハッシュは作業ツリーだけで判定できる
- 代償: 無関係な行（コメントなど）の変更でもずれになる。ずれは警告なので、CI は止めない。照合し直したら `tools/tla/check.sh --rehash <dir>` でハッシュを更新する

### D3: 終了コード

| 状況 | 終了コード |
|------|----------|
| 判定がすべて期待どおり、ずれなし | 0 |
| 判定が期待と違う設定がある（error を含む） | 1 |
| 判定はすべて期待どおり、実装とのずれあり | 2 |
| jar のハッシュ不一致などの基盤のエラー | 3 |

`stock-items-sync/check.sh` と同じく、判定は TLC の出力から読む。`No error has been found` なら pass、`is violated` または `Temporal properties were violated` なら fail、どちらも無ければ error。

`expect.tsv` の 1 行は `設定名<TAB>pass|fail<TAB>性質`。判定だけでなく、どの性質で決まったかも照合する（fail を期待する設定が、別の性質の破れで「期待どおり」にならないように）。

- pass: 3 列目はカンマ区切りの性質の一覧。cfg の `INVARIANT(S)` と `PROPERTY/PROPERTIES` に全部あることを確かめる
- fail: 3 列目は破れるはずの性質 1 つ。不変条件なら、TLC の `Invariant <名前> is violated` の名前と照合する。時相の性質は、TLC が名前を出さないので、その性質が cfg のただ 1 つの `PROPERTY` であることを求める。2 つ以上あれば食い違い（1）にする
- 3 列目が無い、または fail に 2 つ以上書いた行は、基盤のエラー（3）。mise で java を起動できないときも、TLC を走らせる前に 3 で止める

### D4: CI

`.github/workflows/formal.yml` を新しく作る（`ci.yml` には混ぜない。Java と TLC は ci.yml のどの job とも共有しないため）。

- トリガー: `pull_request`。対象は `tools/tla/**`、`tools/auth-session/**`、`formal.yml` 自身、`covered.tsv` に載せた実装ファイル。paths は `covered.tsv` と手で揃える。揃っていないと、実装の変更で CI が走らずにずれを見逃す。そこで、`formal.yml` の paths が `covered.tsv` を含むことを `test.sh` で確かめる
- `permissions: contents: read`、`concurrency` で同じ PR の古い run をキャンセルする（ci-hygiene の要件に合わせる）
- Java は `jdx/mise-action` で `.mise.toml` の版を入れる。jar は `actions/cache` で `~/.cache/pantry-panel-tla` を保存する
- 手順: `tools/tla/test.sh` → `tools/tla/check.sh tools/auth-session`。終了コード 2 は `::warning::` を出して成功にする。1 と 3 は失敗
- `tools/stock-items-sync` はこの workflow では検査しない（移行していないため）

### D5: モデルの抽象化

1 つのブラウザ（タブは 1 つ）と、Next.js のサーバー、Supabase Auth、抽象化した Go API の 4 者。auth-js の挙動は 2.120.0 のソースで確かめた（下の「auth-js の挙動」）。

**状態**
- `cookie`: 認証 cookie の中身
  - `"none"`
  - `"fresh"`: 期限内で、署名も鍵も正しい
  - `"expired"`: 期限切れ。署名と鍵は正しい
  - `"keyRevoked"`: 期限内だが、署名した鍵が失効して JWKS に無い
  - `"forged"`: 期限内で、kid は JWKS にあるが署名が合わない
- `refreshable`: リフレッシュトークンがまだ使えるか（BOOLEAN）
- `auth`: Supabase Auth の状態。`"up"`、`"down"`（通信エラー、または 500・502〜504。auth-js は一時障害として扱う）、`"rateLimited"`（429。auth-js は拒否として扱う）
- `loc`: ブラウザが表示中のページ（`"login"`、`"stock"`、`"protected"`）
- `req`: 処理中の遷移（なし、または行き先）。ブラウザは 1 度に 1 つだけ遷移する
- `clientChecked`: 表示中のページで、ブラウザ側のセッション判定が済んだか
- `clientSession`: その判定でセッション（API を呼ぶアクセストークン）が得られたか
- `clientFetched`: `/stock-items` で、クライアントの取得が済んだか
- 環境の事象の残り回数: 期限切れ、鍵の失効、Auth の状態の変化、リフレッシュトークンの失効。それぞれに上限の定数を置く
- 記録用: `wrongLogout`（有効なセッションの cookie が消えた）

**有効なセッション**

`ValidSession == cookie = "fresh" ∨ (cookie = "expired" ∧ refreshable) ∨ (StrictValidity ∧ cookie = "keyRevoked" ∧ refreshable)`

`StrictValidity` が偽（`Current`）なら、鍵の失効に遭ったトークンは、リフレッシュトークンが有効でも有効なセッションに数えない。鍵の失効は運用者がトークンを無効にする操作だからである。真にすると、「更新すれば続けられたユーザーをログアウトさせた」も破れとして数える（既知の穴 B）。

**auth-js の挙動（モデルの前提）**

| 呼び出し | cookie | `auth` | 結果 |
|---------|--------|--------|------|
| middleware の `getClaims()` | none | 問わない | 未認証 |
| 同上 | fresh | 問わない（JWKS をキャッシュ済み） | 認証済み（手元の JWKS で検証） |
| 同上 | fresh | JWKS が未取得かキャッシュ切れ（`fetchJwk` が `/.well-known/jwks.json` を取りに行く） | up なら認証済み、down なら判定不能、rateLimited なら未認証（429 は `AuthApiError`） |
| 同上 | forged | JWKS をキャッシュ済み、または取得が up | 未認証（`AuthInvalidJwtError`） |
| 同上 | forged | JWKS の取得が down / rateLimited | down なら判定不能、rateLimited なら未認証 |
| 同上 | keyRevoked | up / rateLimited | 未認証（kid はキャッシュに無いので取りに行く。up なら鍵が見つからず `getUser()` に回り、その応答が `AuthApiError`。rateLimited なら JWKS の取得が `AuthApiError`） |
| 同上 | keyRevoked | down | 判定不能 |
| 同上 | expired | up かつ `refreshable` | 更新して cookie を fresh にし、認証済み |
| 同上 | expired | up かつ ¬`refreshable`、または rateLimited | auth-js が cookie を消し、未認証 |
| 同上 | expired | down | 判定不能（cookie は残る） |
| ブラウザの `getSession()` | fresh / keyRevoked / forged | 問わない | セッションあり（`expires_at` だけを見て、署名は見ない） |
| 同上 | expired | middleware と同じ | 更新できれば fresh。拒否（¬`refreshable`、rateLimited）なら auth-js が cookie を消してセッションなし。down なら未確認（cookie は残り、セッションは null） |
| `refreshSession()`（`refreshAccessToken`） | 問わない | up かつ `refreshable` / down / それ以外 | refreshed（fresh）/ offline / denied。拒否でセッションを消すのは、アクセストークンが期限切れのときだけ |
| `signOut()`（scope global） | 問わない | up / それ以外 | セッションを消す / 消さない（ログアウトの要求が 401・403・404 以外で失敗すると、エラーを返して終わる） |

middleware の JWKS をキャッシュ済みかは、呼び出しごとに非決定的に選ぶ。

**action**
- ブラウザ: ユーザーが `/stock-items` か保護ページを開く（有限回）
- ブラウザ: ページの表示後に一度、`getSession()` を走らせる（`clientChecked` を立てる）。`/login` でセッションありなら `/stock-items` へ遷移する（`LoginContent` の push）。保護ページでは、表示を続けるか `/stock-items` へ移るかを非決定的に選ぶ（`/invite` は owner でなければ、セッションが無くても push する）。`/stock-items` では自動の遷移をしない（`AuthGuard` の `/no-group` への push はグループの扱いなので扱わない）
- ブラウザ: `/stock-items` の表示後、セッションがあれば一度、Go API から取得する（`useStockItems`）。401 なら `refreshSession()` を 1 回試す。offline なら何もしない。refreshed なら取り直し（再び Go API）、それも 401 なら signOut。denied でも signOut。signOut は上の表のとおり cookie を消し（Supabase Auth が up のときだけ）、`/login` へ replace する。実装では、この経路は保存済みの古い一覧を表示しているとき（`handleStaleRejection`）だけ通るが、モデルはどの取得でも通りうるとする
- サーバー: 保護ページ。middleware の `getClaims()` を上の表で決める。未認証なら `/login` へ送り、定数 `ClearCookieOnRedirect` が真なら cookie を消す。通したら、ページを表示するか、`/` なら `/stock-items` へ送る（`app/page.tsx` のサーバー側の redirect）
- サーバー: `/stock-items`。定数 `StockItemsRoute` が `"cookieOnly"`（現行）なら、cookie が無いときだけ `/login` へ。`"middleware"`（#260 当時）なら保護ページと同じ判定をする。通ったら SSR へ
- サーバー: SSR。expired なら Go API を呼ばずに null。ほかは Go API の応答で決める。401 なら `/auth/clear-session`（cookie を消して `/login`）。200 と 503 ならページを表示する
- Go API（抽象）: fresh なら 200、または「鍵を解決できない」。keyRevoked も「鍵を解決できない」（Go の鍵ストアが失効前の鍵を持っていれば 200 もありうるが、cookie を消す経路が増えないので入れない）。forged なら 401（kid が既知）か「鍵を解決できない」（kid が未知）。expired なら 401（クライアントの取得だけが送りうる）。「鍵を解決できない」ときの応答は定数 `KeyUnavailableStatus`（現行 503、#309 当時 401）
- 環境: 期限切れ（fresh → expired）、鍵の失効（fresh → keyRevoked）、Auth の状態の変化（`"rateLimited"` に入れるのは定数 `AllowRateLimit` が真のときだけ）、リフレッシュトークンの失効。どれも有限回

`wrongLogout` は、どの action であれ（middleware、`/auth/clear-session`、auth-js、クライアントの signOut）、`ValidSession` が成り立つ状態で cookie を消したら立てる。同じ action の中で更新して有効になったセッションを消した場合も数える。

「鍵を解決できない」は、1 段目では Go API が非決定的に選ぶ。2 段目で、JWKS のキャッシュと再取得の制限から決まるように差し替える。そのため #309 は、1 段目では「鍵を解決できないことがある」という前提のもとで再現する。2 段目で、その前提がどういう順序で起きるかまで再現する。「未認証のユーザーにデータを返さない」も 2 段目で検査する。1 段目の抽象では Go API が「fresh のときだけ 200」と決めているので、破れる経路が無く、検査にならない。

**性質**
- `NoWrongLogout == ~wrongLogout`（不変条件）
- `EventuallySettles == <>[](req = "none" ∧ clientChecked)`。ブラウザ（判定とクライアントの取得）とサーバーの action に弱公平性を置く。ユーザーの遷移と環境の事象は有限回なので、遷移が止まるかは、ブラウザの自動遷移とサーバーのリダイレクトだけで決まる

**設定**

| 設定 | 経路 | cookie を消す | 鍵なし | 429 | 厳密 | 期待 |
|------|------|------|------|------|------|------|
| `Current` | cookieOnly | TRUE | 503 | FALSE | FALSE | pass |
| `Incident260` | middleware | FALSE | 503 | FALSE | FALSE | fail（`EventuallySettles`） |
| `Incident309` | cookieOnly | TRUE | 401 | FALSE | FALSE | fail（`NoWrongLogout`） |
| `CurrentRateLimit` | cookieOnly | TRUE | 503 | TRUE | FALSE | fail（`NoWrongLogout`。既知の穴 A） |
| `CurrentKeyRevoked` | cookieOnly | TRUE | 503 | FALSE | TRUE | fail（`NoWrongLogout`。既知の穴 B） |
| `NoClearCurrentRoute` | cookieOnly | FALSE | 503 | FALSE | FALSE | 検査で決める（下記） |

列は順に `StockItemsRoute`、`ClearCookieOnRedirect`、`KeyUnavailableStatus`、`AllowRateLimit`、`StrictValidity`。

- 既知の穴 A: トークンの更新に Supabase Auth が 429 を返すと、auth-js が拒否として扱って cookie を消す。期限切れでも更新できたはずのユーザーが、どのページでもログアウトされる。JWKS の取得が 429 になった場合も、`getClaims()` が未認証を返し、middleware が期限内のトークンの cookie を消す（TLC の最短の反例はこちら）
- 既知の穴 B: 鍵の失効に遭った期限内のトークンは、middleware が更新を試さずに未認証と判定する。リフレッシュトークンが有効でもログインし直しになる
- A と B はそれぞれ Issue にし、`expect.tsv` と README からリンクする。穴を塞いだら、その設定の期待を pass に変える
- `NoClearCurrentRoute` は、現行の経路で middleware の cookie の削除を外した設定。いまの `/stock-items` は middleware を通らないので、keyRevoked のまま `/login` に戻っても、`/stock-items` の SSR は 503 で表示して止まる見込み。そうなれば、#266 の削除は今は二重の守りだと分かる。結果を README に記録し、期待もその結果に合わせる

### D6: 状態数

上限を各 1〜2 回にする。変数は 10 個程度で、値域も小さい。`stock-items-sync` の `Fixed`（約 43 万状態、数秒）より小さい見込み。CI で 1 分を超えたら上限を下げる。

## Risks / Trade-offs

- [モデルが実装と違う] 抽象化を誤れば、pass に意味がなくなる → 過去の事故の設定で反例が出ることで、少なくとも事故の経路は表せていると確かめる。README の対応表で、action ごとに実装の行を示す
- [ブラウザ側の判定の単純化] `getSession()`、`onAuthStateChange`、スライディング更新を「ページの表示後に一度 `getSession()` を走らせる」1 つの action にまとめた → 2 段目または #319 で、必要になれば分ける
- [auth-js の版への依存] 「auth-js の挙動」の表は 2.120.0 のもの → README に版を書く。`frontend/package.json` を `covered.tsv` に入れると、依存の更新のたびに警告と CI の実行が増えるので入れない。auth-js の版を上げる PR では、README の表を見直す
- [ハッシュによるずれの誤検出] コメントの変更でも警告になる → 警告で止めないので、手間は `--rehash` だけ
- [paths の手動同期] `formal.yml` の paths と `covered.tsv` がずれる → `test.sh` で照合する

## Migration Plan

新規追加だけで、ロールバックはファイルの削除で済む。`tools/stock-items-sync/` は #338 のマージ後に、別の Issue で `tools/tla/check.sh` に移す。

## Open Questions

- `NoClearCurrentRoute` の結果（D5）。検査して README に記録する
