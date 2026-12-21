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

**Non-Goals:**
- JWKS のキャッシュ、未知の kid による再取得の 5 分制限、Lambda のコールドスタートの具体的なモデル化（2 段目の change）。「JWKS が復旧すればいずれ成功する」も 2 段目で検査する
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
  expect.tsv      # 設定名<TAB>pass|fail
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

### D4: CI

`.github/workflows/formal.yml` を新しく作る（`ci.yml` には混ぜない。Java と TLC は ci.yml のどの job とも共有しないため）。

- トリガー: `pull_request`。対象は `tools/tla/**`、`tools/auth-session/**`、`formal.yml` 自身、`covered.tsv` に載せた実装ファイル。paths は `covered.tsv` と手で揃える。揃っていないと、実装の変更で CI が走らずにずれを見逃す。そこで、`formal.yml` の paths が `covered.tsv` を含むことを `test.sh` で確かめる
- `permissions: contents: read`、`concurrency` で同じ PR の古い run をキャンセルする（ci-hygiene の要件に合わせる）
- Java は `jdx/mise-action` で `.mise.toml` の版を入れる。jar は `actions/cache` で `~/.cache/pantry-panel-tla` を保存する
- 手順: `tools/tla/test.sh` → `tools/tla/check.sh tools/auth-session`。終了コード 2 は `::warning::` を出して成功にする。1 と 3 は失敗
- `tools/stock-items-sync` はこの workflow では検査しない（移行していないため）

### D5: モデルの抽象化

1 つのブラウザ（タブは 1 つ）と、Next.js のサーバー、抽象化した Go API の 3 者。

**状態**
- `cookie`: 認証 cookie の中身。`"none"`、`"fresh"`（期限内で署名も正しい）、`"expired"`（期限切れ、署名は正しい）、`"badSig"`（期限内だが、サーバーが署名を受け付けない。鍵のローテーションで旧い鍵が失効した場合）
- `refreshable`: リフレッシュトークンがまだ使えるか（BOOLEAN）
- `authUp`: Supabase Auth に届くか（BOOLEAN）
- `loc`: ブラウザが表示中のページ（`"login"`、`"stock"`、`"protected"`、`"other"`）
- `req`: 処理中のリクエスト（なし、または行き先）。ブラウザは 1 度に 1 つだけ遷移する
- 環境の事象の残り回数: `expiries`、`rotations`、`outages`、`revocations`（各定数で上限を置く）
- 記録用: `wrongLogout`（有効なセッションの cookie をサーバーが消した）、`leaked`（有効でないトークンで在庫が SSR に入った）

「有効なセッション」は `cookie = "fresh" ∨ (cookie = "expired" ∧ refreshable)` とする。`badSig` はサーバーが受け付けないので有効でない。

**action**
- ブラウザ: `/login` 表示中に、ブラウザ側のセッションがあれば `/stock-items` へ遷移する。ブラウザ側のセッションは `cookie ∈ {"fresh", "badSig"}`、または `cookie = "expired"` で更新に成功した場合（`authUp ∧ refreshable` なら cookie を `fresh` にする）。署名は見ないので `badSig` もセッションありになる（#260 の根）
- ブラウザ: ユーザーが保護ページや `/stock-items` を開く（有限回）
- サーバー: middleware。`getClaims()` の結果を、cookie、`refreshable`、`authUp` から決める。期限切れで更新できれば cookie を `fresh` にして通す。`authUp` が偽なら判定不能で通す。`badSig`、または更新の拒否なら未認証。未認証なら、定数 `ClearCookieOnRedirect` が真のときだけ cookie を消して `/login` へ
- サーバー: `/stock-items`。定数 `StockItemsRoute` が `"cookieOnly"`（現行）なら、cookie が無いときだけ `/login` へ。`"middleware"`（#260 当時）なら middleware と同じ判定をする
- サーバー: SSR。`cookie = "expired"` なら API を呼ばずに null。ほかは抽象化した Go API を呼ぶ
- Go API（抽象）: `fresh` なら 200、または「鍵を解決できない」。`badSig` なら 401。「鍵を解決できない」ときの応答は定数 `KeyUnavailableStatus`（現行 503、#309 当時 401）。401 なら SSR は `/auth/clear-session` へ（cookie を消して `/login`）。503 なら null
- 環境: 期限切れ（`fresh` → `expired`）、鍵のローテーション（`fresh` → `badSig`）、Supabase Auth の障害と復旧、リフレッシュトークンの失効。どれも有限回

「鍵を解決できない」は、1 段目では Go API が非決定的に選ぶ。2 段目で、JWKS のキャッシュと再取得の制限から決まるように差し替える。そのため #309 は、1 段目では「鍵を解決できないことがある」という前提のもとで再現される。2 段目で、その前提がどういう順序で起きるかまで再現する。

**性質**
- `NoWrongLogout == ~wrongLogout`（不変条件）
- `NoLeak == ~leaked`（不変条件）
- `EventuallySettles == <>[](req = "none")`。ブラウザ・サーバーの action に弱公平性を置く。ユーザーの遷移と環境の事象は有限回なので、遷移が止まるかは、ブラウザの自動遷移とサーバーのリダイレクトだけで決まる

**設定**

| 設定 | `StockItemsRoute` | `ClearCookieOnRedirect` | `KeyUnavailableStatus` | 期待 |
|------|------|------|------|------|
| `Current` | cookieOnly | TRUE | 503 | pass |
| `Incident260` | middleware | FALSE | 503 | fail（`EventuallySettles`） |
| `Incident309` | cookieOnly | TRUE | 401 | fail（`NoWrongLogout`） |
| `NoClearCurrentRoute` | cookieOnly | FALSE | 503 | 検査で決める（下記） |

`NoClearCurrentRoute` は、現行の経路で middleware の cookie の削除を外した設定。いまの `/stock-items` は SSR の 401 で cookie を消すので、ループしない見込み。ループしなければ、#266 の削除が今は二重の守りになっていると分かる。結果を README に記録し、期待もその結果に合わせる。

### D6: 状態数

上限を各 1〜2 回にする。変数は 10 個程度で、値域も小さい。`stock-items-sync` の `Fixed`（約 43 万状態、数秒）より小さい見込み。CI で 1 分を超えたら上限を下げる。

## Risks / Trade-offs

- [モデルが実装と違う] 抽象化を誤れば、pass に意味がなくなる → 過去の事故の設定で反例が出ることで、少なくとも事故の経路は表せていると確かめる。README の対応表で、action ごとに実装の行を示す
- [ブラウザ側の判定の単純化] `getSession()` と `onAuthStateChange`、スライディング更新を「`/login` で更新を試す」1 つの action にまとめた → 2 段目または #319 で、必要になれば分ける
- [ハッシュによるずれの誤検出] コメントの変更でも警告になる → 警告で止めないので、手間は `--rehash` だけ
- [paths の手動同期] `formal.yml` の paths と `covered.tsv` がずれる → `test.sh` で照合する

## Migration Plan

新規追加だけで、ロールバックはファイルの削除で済む。`tools/stock-items-sync/` は #338 のマージ後に、別の Issue で `tools/tla/check.sh` に移す。

## Open Questions

- `NoClearCurrentRoute` の結果（D5）。検査して README に記録する
