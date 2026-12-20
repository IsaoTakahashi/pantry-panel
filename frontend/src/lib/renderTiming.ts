// /stock-items の初回表示時間（実ユーザー計測、Issue #363）。
// 終点は first-contentful-paint。Safari（iPhone PWA）には LCP も Element Timing も
// 無いが、Paint Timing と Navigation Timing は使える。在庫は SSR で初期 HTML に
// 入っているため、FCP が「在庫が見えた瞬間」に最も近い。

/** サーバー（Go API / DB の CHECK 制約）と揃えた上限。 */
const MAX_TIMING_MS = 120_000;

export type DeviceClass = "mobile" | "desktop";

export type EnvironmentSignals = {
  coarsePointer: boolean;
  displayModeStandalone: boolean;
  navigatorStandalone: boolean;
  swControlled: boolean;
};

export type RenderEnvironment = {
  deviceClass: DeviceClass;
  isStandalone: boolean;
  swControlled: boolean;
};

export type RenderTimings = {
  fcpMs: number;
  responseStartMs: number;
  responseEndMs: number;
};

export type RenderTimingPayload = RenderTimings & RenderEnvironment;

/** 幅や UA ではなく入力方式で判定する（ウィンドウを狭めただけで mobile にならない）。 */
export function classifyEnvironment(s: EnvironmentSignals): RenderEnvironment {
  return {
    deviceClass: s.coarsePointer ? "mobile" : "desktop",
    isStandalone: s.displayModeStandalone || s.navigatorStandalone,
    swControlled: s.swControlled,
  };
}

function isValidMs(v: number): boolean {
  return Number.isFinite(v) && v > 0 && v <= MAX_TIMING_MS;
}

/** 値が 1 つでも不正（0 以下・NaN・上限超え）なら null。送っても 400 になるだけなので送らない。 */
export function buildRenderTimingPayload(
  timings: RenderTimings,
  env: RenderEnvironment,
): RenderTimingPayload | null {
  if (
    !isValidMs(timings.fcpMs) ||
    !isValidMs(timings.responseStartMs) ||
    !isValidMs(timings.responseEndMs)
  ) {
    return null;
  }
  return {
    fcpMs: timings.fcpMs,
    responseStartMs: timings.responseStartMs,
    responseEndMs: timings.responseEndMs,
    deviceClass: env.deviceClass,
    isStandalone: env.isStandalone,
    swControlled: env.swControlled,
  };
}

export type RenderTimingCollector = {
  recordFcp(fcpMs: number): void;
  /** FCP より前に呼ばれたら、そのページロードは計測しない（バックグラウンド読み込みで値が歪む）。 */
  recordHidden(): void;
  setToken(accessToken: string): void;
};

/**
 * 送信条件（最初の URL が対象ルート・FCP 前に非表示になっていない・FCP とトークンが揃った）を
 * 管理する。FCP とトークンはどちらも最初の 1 回しか受け付けず、揃うのはその 2 回のうちの
 * ちょうど 1 回なので、送信は 1 ページロードにつき高々 1 回になる（失敗しても再送しない）。
 */
export function createRenderTimingCollector(opts: {
  eligible: boolean;
  send: (accessToken: string, fcpMs: number) => void;
}): RenderTimingCollector {
  let fcpMs: number | undefined;
  let token: string | undefined;
  let hiddenBeforeFcp = false;

  function trySend() {
    if (!opts.eligible || fcpMs === undefined || token === undefined) return;
    try {
      opts.send(token, fcpMs);
    } catch {
      // 計測の失敗で画面を壊さない。
    }
  }

  return {
    recordFcp(ms) {
      if (fcpMs !== undefined || hiddenBeforeFcp) return;
      fcpMs = ms;
      trySend();
    },
    recordHidden() {
      if (fcpMs === undefined) hiddenBeforeFcp = true;
    },
    setToken(accessToken) {
      if (token !== undefined) return;
      token = accessToken;
      trySend();
    },
  };
}
