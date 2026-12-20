import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { postRenderTiming } from "@/lib/api";
import {
  resetRenderTimingReportedForTest,
  useRenderTiming,
} from "./useRenderTiming";

vi.mock("@/lib/api");

type PaintCallback = (list: { getEntries(): PerformanceEntry[] }) => void;

let paintCallback: PaintCallback | undefined;
let disconnected = false;
let observeFn: ReturnType<typeof vi.fn> | undefined;

class FakePerformanceObserver {
  constructor(cb: PaintCallback) {
    paintCallback = cb;
    observeFn = this.observe;
  }
  observe = vi.fn();
  disconnect = () => {
    disconnected = true;
  };
}

function stubBrowser(opts: {
  landingUrl: string | null;
  responseStart?: number;
  responseEnd?: number;
  coarse?: boolean;
  standalone?: boolean;
  swController?: boolean;
  noServiceWorker?: boolean;
  navigatorStandalone?: boolean;
  visibility?: DocumentVisibilityState;
}) {
  vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
  vi.spyOn(performance, "getEntriesByType").mockImplementation((type) =>
    type === "navigation" && opts.landingUrl
      ? ([
          {
            name: opts.landingUrl,
            responseStart: opts.responseStart ?? 120,
            responseEnd: opts.responseEnd ?? 300,
          },
        ] as unknown as PerformanceEntryList)
      : [],
  );
  vi.stubGlobal(
    "matchMedia",
    (q: string) =>
      ({
        matches:
          (q === "(pointer: coarse)" && !!opts.coarse) ||
          (q === "(display-mode: standalone)" && !!opts.standalone),
      }) as MediaQueryList,
  );
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: opts.noServiceWorker
      ? undefined
      : { controller: opts.swController ? {} : null },
  });
  Object.defineProperty(navigator, "standalone", {
    configurable: true,
    value: opts.navigatorStandalone,
  });
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(
    opts.visibility ?? "visible",
  );
}

function emitFcp(startTime: number) {
  paintCallback?.({
    getEntries: () =>
      [
        { name: "first-paint", startTime: startTime - 10 },
        { name: "first-contentful-paint", startTime },
      ] as PerformanceEntry[],
  });
}

beforeEach(() => {
  resetRenderTimingReportedForTest();
  paintCallback = undefined;
  observeFn = undefined;
  disconnected = false;
  vi.mocked(postRenderTiming).mockResolvedValue(undefined);
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "webdriver");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useRenderTiming", () => {
  it("/stock-items に直接アクセスし、FCP とトークンが揃ったら 1 回だけ送る", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      coarse: true,
      standalone: true,
      swController: true,
    });
    renderHook(() => useRenderTiming("tok"));
    expect(postRenderTiming).not.toHaveBeenCalled();

    emitFcp(800.5);
    emitFcp(900);

    expect(postRenderTiming).toHaveBeenCalledExactlyOnceWith(
      {
        fcpMs: 800.5,
        responseStartMs: 120,
        responseEndMs: 300,
        deviceClass: "mobile",
        isStandalone: true,
        swControlled: true,
      },
      "tok",
    );
  });

  it("自動操作されたブラウザ（navigator.webdriver）では送らない（CI の E2E が本番に行を入れない）", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    Object.defineProperty(navigator, "webdriver", {
      configurable: true,
      value: true,
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(800);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("トークンが後から届いても、届いた時点で送る", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    const { rerender } = renderHook(
      ({ token }: { token: string | undefined }) => useRenderTiming(token),
      { initialProps: { token: undefined as string | undefined } },
    );
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();

    rerender({ token: "late" });
    expect(postRenderTiming).toHaveBeenCalledTimes(1);
    expect(vi.mocked(postRenderTiming).mock.calls[0][1]).toBe("late");
  });

  it("最初の URL が /login なら（その後 /stock-items に遷移しても）送らない", () => {
    stubBrowser({ landingUrl: "https://app.example.com/login" });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("FCP 前に非表示になったら送らない", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    renderHook(() => useRenderTiming("tok"));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("バックグラウンドで読み込まれた（マウント時点で非表示）なら送らない", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      visibility: "hidden",
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("responseStart が 0（キャッシュ復元など）の値は送らない", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      responseStart: 0,
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("アンマウントで observer を切断する", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    const { unmount } = renderHook(() => useRenderTiming("tok"));
    unmount();
    expect(disconnected).toBe(true);
  });

  it("PerformanceObserver が無い環境でも例外を投げない", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    vi.stubGlobal("PerformanceObserver", undefined);
    expect(() => renderHook(() => useRenderTiming("tok"))).not.toThrow();
  });
  it("paint エントリを buffered で購読する（購読前に起きた FCP も拾う）", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    renderHook(() => useRenderTiming("tok"));
    expect(observeFn).toHaveBeenCalledExactlyOnceWith({
      type: "paint",
      buffered: true,
    });
  });

  it("Navigation Timing のエントリが無ければ送らない", () => {
    stubBrowser({ landingUrl: null });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("エントリの URL が解釈できなければ送らない", () => {
    stubBrowser({ landingUrl: "not a url" });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).not.toHaveBeenCalled();
  });

  it("表示中の visibilitychange では送信を妨げない", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    renderHook(() => useRenderTiming("tok"));
    document.dispatchEvent(new Event("visibilitychange"));
    emitFcp(500);
    expect(postRenderTiming).toHaveBeenCalledTimes(1);
  });

  it("アンマウントで visibilitychange のリスナーを外す", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    const remove = vi.spyOn(document, "removeEventListener");
    const { unmount } = renderHook(() => useRenderTiming("tok"));
    unmount();
    expect(remove).toHaveBeenCalledWith(
      "visibilitychange",
      expect.any(Function),
    );
  });

  it("iOS の navigator.standalone で PWA と判定する", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      navigatorStandalone: true,
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(vi.mocked(postRenderTiming).mock.calls[0][0].isStandalone).toBe(
      true,
    );
  });

  it("navigator.standalone が false/未定義なら PWA ではない", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      navigatorStandalone: false,
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(vi.mocked(postRenderTiming).mock.calls[0][0].isStandalone).toBe(
      false,
    );
  });

  it("Service Worker 非対応の環境でも送れる（swControlled は false）", () => {
    stubBrowser({
      landingUrl: "https://app.example.com/stock-items",
      noServiceWorker: true,
    });
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(vi.mocked(postRenderTiming).mock.calls[0][0].swControlled).toBe(
      false,
    );
  });
  it("画面遷移で戻って再マウントされても、同じページロードでは再送しない", () => {
    stubBrowser({ landingUrl: "https://app.example.com/stock-items" });
    const first = renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).toHaveBeenCalledTimes(1);
    first.unmount();

    // /stock-items → 別画面 → /stock-items（着地 URL と buffered な FCP は同じまま）
    renderHook(() => useRenderTiming("tok"));
    emitFcp(500);
    expect(postRenderTiming).toHaveBeenCalledTimes(1);
  });
});
