"use client";

import { useEffect, useRef } from "react";
import { postRenderTiming } from "@/lib/api";
import {
  buildRenderTimingPayload,
  classifyEnvironment,
  createRenderTimingCollector,
  type RenderTimingCollector,
} from "@/lib/renderTiming";

const TARGET_PATH = "/stock-items";

// 送信済みかどうかはコンポーネントの寿命ではなく、ドキュメント（ページロード）の寿命で持つ。
// /stock-items → 別画面 → /stock-items とクライアント遷移で戻ると、コンポーネントは
// 再マウントされ、着地 URL・buffered な FCP・トークンが全部そろって 2 回目が送られてしまう。
// モジュールの変数はフルリロードで作り直されるので、ちょうど 1 ページロードに対応する。
let reportedInThisDocument = false;

/** テスト専用。モジュール状態をテスト間で持ち越さないために使う。 */
export function resetRenderTimingReportedForTest() {
  reportedInThisDocument = false;
}

function navigationEntry(): PerformanceNavigationTiming | undefined {
  return performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
}

/** ドキュメントの最初の URL が /stock-items か。クライアント遷移で来た場合の FCP は別ページのものになる。 */
function landedOnTargetPath(): boolean {
  const name = navigationEntry()?.name;
  if (!name) return false;
  try {
    return new URL(name).pathname === TARGET_PATH;
  } catch {
    return false;
  }
}

/**
 * 自動操作されたブラウザ（Playwright など）か。CI の E2E は本番の API に向けて
 * /stock-items を開くため、送ると実ユーザーの分布に混ざる（Issue #368）。
 * 計測そのものを検証する E2E は、この値を上書きして送らせる。
 */
function isAutomated(): boolean {
  return navigator.webdriver === true;
}

function readEnvironment() {
  return classifyEnvironment({
    coarsePointer: window.matchMedia("(pointer: coarse)").matches,
    displayModeStandalone: window.matchMedia("(display-mode: standalone)")
      .matches,
    navigatorStandalone:
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
    swControlled: !!navigator.serviceWorker?.controller,
  });
}

function sendTiming(accessToken: string, fcpMs: number) {
  if (reportedInThisDocument) return;
  reportedInThisDocument = true;
  const nav = navigationEntry();
  const payload = buildRenderTimingPayload(
    {
      fcpMs,
      responseStartMs: nav?.responseStart ?? 0,
      responseEndMs: nav?.responseEnd ?? 0,
    },
    readEnvironment(),
  );
  if (payload) void postRenderTiming(payload, accessToken);
}

/**
 * /stock-items の「アクセスから最初の描画まで」を実ユーザーから集める（Issue #363）。
 * 送信は 1 ページロードにつき高々 1 回。計測の失敗で画面は壊さない。
 */
export function useRenderTiming(accessToken: string | undefined) {
  const collectorRef = useRef<RenderTimingCollector | null>(null);

  useEffect(() => {
    const collector = createRenderTimingCollector({
      eligible: landedOnTargetPath() && !isAutomated(),
      send: sendTiming,
    });
    collectorRef.current = collector;

    if (document.visibilityState === "hidden") collector.recordHidden();
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") collector.recordHidden();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    let observer: PerformanceObserver | undefined;
    if (typeof PerformanceObserver !== "undefined") {
      try {
        observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (entry.name === "first-contentful-paint") {
              collector.recordFcp(entry.startTime);
            }
          }
        });
        observer.observe({ type: "paint", buffered: true });
      } catch {
        // paint エントリ非対応のブラウザでは計測しない。
      }
    }

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      observer?.disconnect();
      collectorRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (accessToken) collectorRef.current?.setToken(accessToken);
  }, [accessToken]);
}
