import { expect, test } from "@playwright/test";

// Issue #363: /stock-items の初回表示時間（FCP と Navigation Timing）が、実ブラウザで
// 1 回だけ POST /api/render-timings に送られることを検証する。ユニットテストは
// PerformanceObserver をモックしているので、Paint Timing が実際に取れて、
// 値が筋の通った大小関係になることは、実ブラウザ（Chromium と Safari 相当の WebKit）
// で確認するしかない。
//
// レスポンスのステータスは検証しない。テスト用 DB に render_timings が未作成でも
// （マイグレーション適用前の PR でも）クライアント側の挙動だけを確認できるようにするため。

type Payload = {
  fcpMs: number;
  responseStartMs: number;
  responseEndMs: number;
  deviceClass: string;
  isStandalone: boolean;
  swControlled: boolean;
};

test.describe("初回表示時間の計測", () => {
  test("/stock-items を開くと、計測値が 1 回だけ送られる", async ({ page }) => {
    // 自動操作のブラウザは実ユーザーの分布を汚さないよう計測を送らない（#368）。
    // ここでは計測の挙動そのものを検証するので、通常のブラウザに見せかける。
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
    });
    const bodies: Payload[] = [];
    page.on("request", (req) => {
      if (
        req.method() === "POST" &&
        req.url().endsWith("/api/render-timings")
      ) {
        bodies.push(req.postDataJSON() as Payload);
      }
    });

    await page.goto("/stock-items");
    await expect.poll(() => bodies.length, { timeout: 15_000 }).toBe(1);

    // 追加の送信が無いことを、少し待ってから確認する。
    await page.waitForTimeout(2_000);
    expect(bodies).toHaveLength(1);

    const p = bodies[0];
    expect(p.responseStartMs).toBeGreaterThan(0);
    expect(p.responseEndMs).toBeGreaterThanOrEqual(p.responseStartMs);
    // FCP はレスポンスが届き始めた後にしか起こらない。
    expect(p.fcpMs).toBeGreaterThanOrEqual(p.responseStartMs);
    expect(p.fcpMs).toBeLessThan(120_000);
    // Playwright の既定コンテキストはマウス操作・通常ブラウザタブ・SW ブロック。
    expect(p.deviceClass).toBe("desktop");
    expect(p.isStandalone).toBe(false);
    expect(p.swControlled).toBe(false);
  });
});
