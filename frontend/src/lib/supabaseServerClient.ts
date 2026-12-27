import { type CookieMethodsServer, createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseFetch } from "./supabaseFetch";

// このファイルは意図的にモジュールレベルキャッシュを持たない
// （frontend/src/lib/supabaseClient.ts のブラウザ用クライアントとは逆の設計）。
//
// サーバー側クライアントはリクエストの cookie（セッション情報）に紐づくインスタンス
// であり、あるリクエストのために生成したクライアントを別のリクエストで使い回すと、
// 異なるユーザー・異なるセッションの cookie が混ざる恐れがある。そのため
// createSupabaseServerClient() は呼び出しごとに必ず新規のクライアントを生成する
// 関数として実装し、singleton や Promise キャッシュは一切持たない。
//
// cookie の読み書き方法は呼び出し側（middleware は NextRequest/NextResponse の
// cookie API、Route Handler は next/headers の cookies()）によって異なるため、
// このファイルは next/headers・next/server のどちらにも依存しない
// （CookieMethodsServer を引数として受け取るだけの薄いラッパーに留める）。

/**
 * サーバー側（middleware・Route Handler）用の Supabase クライアントを生成する。
 *
 * 呼び出しのたびに新規のクライアントを生成する。cookie はリクエストごとに異なるため、
 * このクライアントをモジュールスコープにキャッシュして使い回してはならない。
 *
 * @param cookies 呼び出し側が用意する cookie アクセサ。`getAll` は必須。
 *
 *   **`setAll` を省略・誤実装すると認証が壊れる。** `@supabase/ssr` 自身のドキュメント
 *   （`createServerClient.d.ts`）によれば、`getAll`/`setAll` の実装を誤ると
 *   「random logouts, early session termination, JSON parsing errors, increased
 *   refresh token requests, or relying on garbage state」といった、原因を追いにくい
 *   認証バグを引き起こす。特に middleware（Task 3 で実装）はトークンリフレッシュ結果を
 *   レスポンスに書き戻せる唯一の場所であり、`setAll` の実装は必須（型上は optional
 *   だが、tsc は検出できない）。
 *
 *   **`setAll` が呼ばれたとき、渡される `headers` 引数を必ずレスポンスにも適用すること。**
 *   `setAll(cookiesToSet, headers)` の `headers`（例:
 *   `Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0`）を
 *   cookie の書き込みだけに使い、レスポンス側の header に反映し忘れると、認証 cookie を
 *   含むレスポンスが CDN・リバースプロキシにキャッシュされ、あるユーザーのセッション
 *   token が別のユーザーに漏洩する恐れがある。
 * @param signal 省略可。中断した後は、このクライアントから Supabase Auth に要求を
 *   出さない（送信中の要求も中断する）。middleware がセッション判定を打ち切る
 *   ときに使う（Issue #393 design D5、supabaseFetch.ts）。
 * @returns Supabase env vars が未設定の場合は null（frontend/src/lib/supabaseClient.ts
 *   のブラウザ用クライアントと同じ convention）
 */
export function createSupabaseServerClient(
  cookies: CookieMethodsServer,
  signal?: AbortSignal,
): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    console.warn("Supabase env vars not set, server auth disabled");
    return null;
  }
  // Supabase Auth の 429 でセッションを消さないよう、fetch を包んで渡す
  // （Issue #393、supabaseFetch.ts）。
  return createServerClient(url, key, {
    cookies,
    global: { fetch: createSupabaseFetch(url, signal) },
  });
}
