# Operations

人が手で行う運用手順。ローカル起動・CI 一覧・ロールバックは `README.md` を参照。

## Frontend (Vercel)


| 項目 | 値 |
|------|----|
| Framework Preset | **Next.js** （"Other" だと 404 になる） |
| Root Directory | `frontend` |
| Production Branch | `main` |
| Build Command | デフォルト (`next build`) |
| Output Directory | デフォルト |
| 環境変数 (Production / Preview / Development) | `NEXT_PUBLIC_API_BASE_URL` = Lambda Function URL, `NEXT_PUBLIC_SUPABASE_URL` = Supabase Project URL, `NEXT_PUBLIC_SUPABASE_ANON_KEY` = Supabase anon key |

main へ push すると Vercel が自動デプロイ（GH Actions 不要）。

## Database (Supabase)

### ローカルから Supabase に接続する手順

1. Supabase Dashboard → Project Settings → Database → **Connection string** をコピー
   - **Direct connection**: `postgresql://postgres:[YOUR-PASSWORD]@db.<project-ref>.supabase.co:5432/postgres`（ローカル可、Lambda 不可）
   - **Session pooler**: `postgresql://postgres.<project-ref>:[YOUR-PASSWORD]@aws-*-<region>.pooler.supabase.com:5432/postgres`（**本番 Lambda 必須**、ローカル可）
2. 必要なら `?sslmode=require` を付与（Supabase は SSL 必須、Pooler は推奨設定済み）
3. `DATABASE_URL` 環境変数として渡して backend を起動

```bash
cd backend
export DATABASE_URL='postgresql://postgres.<ref>:<PASSWORD>@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres'
go run .
```

- パスワードに `#` `?` `&` 等の特殊文字が含まれる場合は URL エンコードする
- パスワードは `.env.local` 等の git 管理外ファイル / パスワードマネージャで保管する。リポジトリにはコミットしない
- マイグレーションは Supabase Dashboard の **SQL Editor** で `backend/db/migrations/*.sql` を順に実行する（Phase 2.5 時点では手動運用、件数が増えたら自動化を検討）

### マイグレーション戦略

- 現状: SQL ファイルを手動で SQL Editor に貼り付けて実行
- 将来検討: `golang-migrate` を CI ジョブで実行 / 起動時に embed.FS で自動適用

#### Supabase 専用マイグレーション（002, 003）の注意点

`002_enable_realtime_stock_items.sql` と `003_stock_items_rls.sql` は Supabase 固有の機能（`supabase_realtime` publication / `anon` ロール）を使用する。local postgres や CI postgres には存在しないため、`DO $$ IF EXISTS ... END $$` ガードで安全に skip されるよう実装済み。Supabase 上では条件が真になり通常通り適用される。

## 実ユーザー計測（render_timings）の運用

`/stock-items` の初回表示時間（`first-contentful-paint` と Navigation Timing）を実ユーザーから集める（Issue #363）。値はすべて `performance.timeOrigin`（アクセス時刻）からの整数ミリ秒。ユーザー・グループ・IP・UA・URL は保存しない。

### マイグレーションの適用

`backend/db/migrations/012_create_render_timings.sql` を Supabase の SQL Editor で実行する。**PR をマージする前に**適用する（未適用のままマージすると insert が失敗して 500 になる。画面には影響しないが、データが貯まらない）。

適用後の確認:

```sql
SELECT relrowsecurity FROM pg_class WHERE relname = 'render_timings'; -- true であること
```

### 集計クエリ

デバイス区分・PWA・Service Worker の有無ごとの p50 / p75 / 件数（期間は `created_at` で絞る）:

```sql
SELECT
  device_class,
  is_standalone,
  sw_controlled,
  count(*)                                                      AS n,
  percentile_cont(0.5)  WITHIN GROUP (ORDER BY fcp_ms)          AS fcp_p50_ms,
  percentile_cont(0.75) WITHIN GROUP (ORDER BY fcp_ms)          AS fcp_p75_ms,
  percentile_cont(0.5)  WITHIN GROUP (ORDER BY response_start_ms) AS ttfb_p50_ms,
  percentile_cont(0.75) WITHIN GROUP (ORDER BY response_start_ms) AS ttfb_p75_ms
FROM render_timings
WHERE created_at >= timestamptz '2026-12-21 00:00:00+09'
  AND created_at <  timestamptz '2027-01-01 00:00:00+09'
GROUP BY device_class, is_standalone, sw_controlled
ORDER BY device_class, is_standalone, sw_controlled;
```

読み方:

- `fcp_*` は「アクセスから最初の描画まで」。在庫は SSR で初期 HTML に入っているので、在庫が見えた瞬間にほぼ一致する。ただしヘッダーなど在庫以外の描画も拾うため、絶対値より **同じ定義での前後比較**に使う
- `ttfb_*`（`response_start_ms`）は、サーバーの応答が届き始めるまで。`fcp - ttfb` が大きければクライアント側（JS・CSS・描画）が遅い
- **CI の E2E（本番の Supabase に向けて `/stock-items` を開くもの）の行が混ざる**（匿名のため列では区別できない）。ヘッドレスの Chromium は速いので、desktop の集計は実態より速く歪む。当面は `device_class = 'mobile'` の行だけで基準値を取る。根本対応は #368
- `response_start_ms` が 0 のロード（Service Worker の応答、bfcache 復元など）は送られず、集計に入らない。そのため `sw_controlled = true` の件数は実際より少なくなりやすい
- 件数が少ないうちは p75 が不安定。目安として 1 グループあたり数十件以上たまってから比べる
- 計測の定義（起点・終点・送信条件）は `openspec/specs/render-timing-rum/spec.md` を参照

## Backend 本番デプロイ（Lambda + LWA）の概要

main への push で **`.github/workflows/deploy-backend.yml`** が自動実行され、ECR build/push → Lambda update-function-code → smoke test まで実施される（Phase 2.5d）。手動操作は通常不要。

要点:

1. **Dockerfile**: `backend/Dockerfile` で multi-stage build。最終ステージに LWA レイヤをコピー (`COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:<version> /lambda-adapter /opt/extensions/lambda-adapter`)。
2. **ビルド**: GH Actions が `docker buildx build --platform linux/amd64 --provenance=false --push ...` を実行（Lambda 互換 manifest のため `--provenance=false` 必須）
3. **ECR push**: `pantry-panel-backend` リポジトリ (`ap-northeast-1`)、タグは `${{ github.sha }}` と `latest`
4. **Lambda Function**: container image source、Memory 512 MB、Timeout 30s、`x86_64`、IAM Role: `pantry-panel-lambda-role`
5. **環境変数 (Lambda)**: `PORT=8080`、`AWS_LWA_PORT=8080`、`AWS_LWA_READINESS_CHECK_PATH=/health`、`CORS_ALLOWED_ORIGINS=...`、`DATABASE_URL=<pooler URL>`、`GOOGLE_CSE_API_KEY`、`GOOGLE_CSE_ID`（いずれも KMS で暗号化保存）。`CORS_ALLOWED_ORIGINS` は **wildcard `*` 対応**（`*` は `.` を跨がない）。Vercel preview URL は `https://pantry-panel-*-rictons-projects.vercel.app` のようにパターンで指定する。`GOOGLE_CSE_*` 未設定時は `/api/image-search` のみ 503 を返し、他の機能は動作する
6. **Function URL**: AuthType=NONE、CORS は **空 `{}`**（Echo の CORS middleware に一本化）
7. **resource policy**: 公開アクセスには **`lambda:InvokeFunctionUrl` と `lambda:InvokeFunction` の両方** (Principal `*`) が **MUST 必要**。**いずれかを削除すると `/health` が 403 になる** (本番 `pantry-panel-backend` と preview `pantry-panel-backend-preview` で実証済み、2026-05-28)。

   一見「Function URL 経由なら `InvokeFunctionUrl` のみで十分」に思えるが、**Lambda Web Adapter (LWA) 経由の起動では `InvokeFunction` も評価される**ため、両方の Allow が無いと 403 になる。AWS マネコンで Function URL を作ると 2 つとも自動付与されるが、CLI で個別作成した場合は明示的に追加する MUST。

   ```bash
   # 公開設定時 (両方必須)
   aws lambda add-permission \
     --function-name pantry-panel-backend \
     --statement-id FunctionURLAllowPublicAccess \
     --action lambda:InvokeFunctionUrl \
     --principal "*" \
     --function-url-auth-type NONE \
     --region ap-northeast-1

   aws lambda add-permission \
     --function-name pantry-panel-backend \
     --statement-id FunctionInvokeAllowPublicAccess \
     --action lambda:InvokeFunction \
     --principal "*" \
     --region ap-northeast-1

   # 現状確認
   aws lambda get-policy \
     --function-name pantry-panel-backend \
     --region ap-northeast-1 \
     --query 'Policy' --output text | jq .
   ```

   preview Lambda (`pantry-panel-backend-preview`) も同じ 2 つを設定する MUST。

   **Do NOT remove `lambda:InvokeFunction`**: 過去に「過剰権限なので削除する」と spec 化したが、削除後 403 となりロールバック (Issue #163)。`InvokeFunctionUrl` のみで動くという通説は LWA Lambda には適用されない。

### 手動デプロイ（trouble shoot 時）

```bash
docker build --platform linux/amd64 --provenance=false -t pantry-panel-backend:local backend/

ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
REGISTRY=$ACCOUNT_ID.dkr.ecr.ap-northeast-1.amazonaws.com
aws ecr get-login-password --region ap-northeast-1 | docker login --username AWS --password-stdin $REGISTRY
docker tag pantry-panel-backend:local $REGISTRY/pantry-panel-backend:manual-$(date +%Y%m%d-%H%M%S)
docker push $REGISTRY/pantry-panel-backend --all-tags

aws lambda update-function-code \
  --function-name pantry-panel-backend \
  --image-uri $REGISTRY/pantry-panel-backend:<tag>
aws lambda wait function-updated --function-name pantry-panel-backend
```

### ロールバック手順

```bash
# 旧 sha タグで上書きデプロイ
aws lambda update-function-code \
  --function-name pantry-panel-backend \
  --image-uri <account>.dkr.ecr.ap-northeast-1.amazonaws.com/pantry-panel-backend:<old-sha>
aws lambda wait function-updated --function-name pantry-panel-backend
```
