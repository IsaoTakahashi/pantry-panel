## Context

- middleware の `getClaims()` は、期限内のトークンを更新しない。署名した鍵が JWKS に無いと `getUser()` に回って `AuthApiError` になり、`classifySessionResult` が未認証と判定して cookie を消す
- `/stock-items` は middleware を通らない。Go API は鍵を解決できないと 503（`ErrSigningKeyUnavailable`）を返し、一覧はエラー表示のまま止まる。スライディング更新（期限の半分を過ぎたら更新）で新しい鍵のトークンに替わるまで続く
- TLA+ モデルの `CurrentKeyRevoked`（`StrictValidity = TRUE`）がこの手順を反例として出す。`Current` は、鍵の失効でのログインし直しを許容する前提（`StrictValidity = FALSE`）で pass している

## Goals / Non-Goals

**Goals:**
- 鍵の失効でログアウトや一覧のエラーが起きない運用の手順を、仕様として残す
- モデルの既知の穴 B を、運用で防ぐと決めた穴として位置づけ直す

**Non-Goals:**
- コードの変更（middleware で更新を 1 回試す、`/stock-items` の 503 で更新して取り直す）
- 鍵の切り替えの自動化

## Decisions

### D1: コードで回避せず、運用の手順で防ぐ（案 A、ユーザー承認済み）

ほかの案:
- B: middleware で、期限内のトークンが鍵の失効で拒否されたら、未認証と判定する前に更新を 1 回試す。保護ページのログアウトは防げるが、`/stock-items` の 503 は残る
- C: B に加えて、`/stock-items` で Go API の 503 を受けたら更新して取り直す。503 は鍵の取得の一時障害でも返るので、扱いを分ける必要があり、変更が大きい

鍵の失効はまれで、運用者が自分で行う。Supabase が勧める手順（切り替え → 待つ → 失効）を守れば、どちらの症状も起きない。緊急時のログインし直しは受け入れる。

### D2: 待つ時間は設定値で書く

手順の待ち時間は「アクセストークンの有効期限以上」と書き、具体的な秒数は書かない。有効期限の設定（Authentication → Sessions）を変えても、仕様を直さずに済むようにする。

### D3: モデルの設定は変えない

`CurrentKeyRevoked` は fail を期待したまま残す。`expect.tsv`・cfg・`covered.tsv` は変えない。README の既知の穴の節に、手順で防ぐと決めたことと手順を書く。

## Risks / Trade-offs

- [手順を忘れてすぐ失効させる] → 仕様と README に残す。起きても影響はログインし直しと一時的な一覧のエラーで、データは漏れない
- [README は #393（PR #432）でも直している] → 既知の穴の表の行は変えず、手順の節を末尾に足すだけにして、衝突を避ける
