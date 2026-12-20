import { describe, expect, it, vi } from "vitest";
import {
  buildRenderTimingPayload,
  classifyEnvironment,
  createRenderTimingCollector,
} from "./renderTiming";

describe("classifyEnvironment", () => {
  const base = {
    coarsePointer: false,
    displayModeStandalone: false,
    navigatorStandalone: false,
    swControlled: false,
  };

  it("pointer: coarse なら mobile、そうでなければ desktop", () => {
    expect(
      classifyEnvironment({ ...base, coarsePointer: true }).deviceClass,
    ).toBe("mobile");
    expect(classifyEnvironment(base).deviceClass).toBe("desktop");
  });

  it("display-mode: standalone か iOS の navigator.standalone で PWA と判定する", () => {
    expect(classifyEnvironment(base).isStandalone).toBe(false);
    expect(
      classifyEnvironment({ ...base, displayModeStandalone: true })
        .isStandalone,
    ).toBe(true);
    expect(
      classifyEnvironment({ ...base, navigatorStandalone: true }).isStandalone,
    ).toBe(true);
  });

  it("Service Worker が制御しているかをそのまま返す", () => {
    expect(
      classifyEnvironment({ ...base, swControlled: true }).swControlled,
    ).toBe(true);
    expect(classifyEnvironment(base).swControlled).toBe(false);
  });
});

describe("buildRenderTimingPayload", () => {
  const env = {
    deviceClass: "mobile",
    isStandalone: true,
    swControlled: false,
  } as const;

  it("3 値と環境をそのまま詰める", () => {
    expect(
      buildRenderTimingPayload(
        { fcpMs: 800.5, responseStartMs: 100, responseEndMs: 300 },
        env,
      ),
    ).toEqual({
      fcpMs: 800.5,
      responseStartMs: 100,
      responseEndMs: 300,
      deviceClass: "mobile",
      isStandalone: true,
      swControlled: false,
    });
  });

  it("上限ちょうど（120000）は受け付け、超えたら null", () => {
    const at = { fcpMs: 120_000, responseStartMs: 1, responseEndMs: 1 };
    expect(buildRenderTimingPayload(at, env)).not.toBeNull();
    expect(
      buildRenderTimingPayload({ ...at, responseEndMs: 120_000.5 }, env),
    ).toBeNull();
  });

  it.each([
    ["fcpMs が 0", { fcpMs: 0, responseStartMs: 1, responseEndMs: 1 }],
    [
      "responseStart が 0（キャッシュ復元など）",
      { fcpMs: 1, responseStartMs: 0, responseEndMs: 1 },
    ],
    ["responseEnd が負", { fcpMs: 1, responseStartMs: 1, responseEndMs: -1 }],
    ["NaN", { fcpMs: Number.NaN, responseStartMs: 1, responseEndMs: 1 }],
    ["上限超え", { fcpMs: 120_001, responseStartMs: 1, responseEndMs: 1 }],
  ])("%s なら null（送らない）", (_name, timings) => {
    expect(buildRenderTimingPayload(timings, env)).toBeNull();
  });
});

describe("createRenderTimingCollector", () => {
  function setup(eligible = true) {
    const send = vi.fn();
    return { send, collector: createRenderTimingCollector({ eligible, send }) };
  }

  it("FCP とトークンが揃った時点で 1 回だけ送る（順序は問わない）", () => {
    const a = setup();
    a.collector.recordFcp(500);
    expect(a.send).not.toHaveBeenCalled();
    a.collector.setToken("t");
    expect(a.send).toHaveBeenCalledExactlyOnceWith("t", 500);

    const b = setup();
    b.collector.setToken("t");
    b.collector.recordFcp(500);
    expect(b.send).toHaveBeenCalledExactlyOnceWith("t", 500);
  });

  it("2 回目以降のイベントでは再送しない", () => {
    const { send, collector } = setup();
    collector.setToken("t");
    collector.recordFcp(500);
    collector.recordFcp(900);
    collector.setToken("t2");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("最初の URL が /stock-items でなければ送らない", () => {
    const { send, collector } = setup(false);
    collector.setToken("t");
    collector.recordFcp(500);
    expect(send).not.toHaveBeenCalled();
  });

  it("FCP 前に非表示になったら、その後 FCP が来ても送らない", () => {
    const { send, collector } = setup();
    collector.recordHidden();
    collector.recordFcp(500);
    collector.setToken("t");
    expect(send).not.toHaveBeenCalled();
  });

  it("FCP 後に非表示になっても、送信は妨げない", () => {
    const { send, collector } = setup();
    collector.recordFcp(500);
    collector.recordHidden();
    collector.setToken("t");
    expect(send).toHaveBeenCalledExactlyOnceWith("t", 500);
  });

  it("send が例外を投げても握りつぶし、再送もしない", () => {
    const send = vi.fn(() => {
      throw new Error("boom");
    });
    const collector = createRenderTimingCollector({ eligible: true, send });
    expect(() => {
      collector.recordFcp(500);
      collector.setToken("t");
      collector.recordFcp(600);
    }).not.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});
