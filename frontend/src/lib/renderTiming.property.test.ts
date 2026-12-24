import * as fc from "fast-check";
import { describe, it } from "vitest";
import { createRenderTimingCollector } from "./renderTiming";

// 収集の状態遷移を、ランダムなイベント列と単純な参照モデル（オラクル）で突き合わせる。
// 例ベースのテストは renderTiming.test.ts に置いてある。

type Ev =
  | { type: "fcp"; ms: number }
  | { type: "hidden" }
  | { type: "token"; value: string };

const eventArb: fc.Arbitrary<Ev> = fc.oneof(
  fc.record({
    type: fc.constant("fcp" as const),
    ms: fc.double({ min: 1, max: 120_000, noNaN: true }),
  }),
  fc.record({ type: fc.constant("hidden" as const) }),
  fc.record({
    type: fc.constant("token" as const),
    value: fc.string({ minLength: 1, maxLength: 8 }),
  }),
);

// 参照モデル: 何回送られるべきか、送るなら何を送るか。
function expected(eligible: boolean, events: Ev[]) {
  if (!eligible) return null;
  let hiddenBeforeFcp = false;
  let fcp: number | undefined;
  let token: string | undefined;
  for (const e of events) {
    if (e.type === "hidden" && fcp === undefined) hiddenBeforeFcp = true;
    if (e.type === "fcp" && fcp === undefined && !hiddenBeforeFcp) fcp = e.ms;
    if (e.type === "token" && token === undefined) token = e.value;
  }
  // 送信は「FCP とトークンが揃った最初の時点」で起きる。揃った時点のトークンは
  // 最初に来たものなので、後から来たトークンでは上書きされない。
  return fcp !== undefined && token !== undefined ? { token, fcp } : null;
}

describe("render timing collector (model-based)", () => {
  it("送信は 1 ページロードにつき高々 1 回で、参照モデルと一致する", async () => {
    await fc.assert(
      fc.property(
        fc.boolean(),
        fc.array(eventArb, { maxLength: 30 }),
        (eligible, events) => {
          const calls: Array<[string, number]> = [];
          const collector = createRenderTimingCollector({
            eligible,
            send: (token, fcpMs) => calls.push([token, fcpMs]),
          });
          for (const e of events) {
            if (e.type === "fcp") collector.recordFcp(e.ms);
            else if (e.type === "hidden") collector.recordHidden();
            else collector.setToken(e.value);
          }
          const want = expected(eligible, events);
          if (calls.length > 1) return false;
          if (want === null) return calls.length === 0;
          return (
            calls.length === 1 &&
            calls[0][0] === want.token &&
            calls[0][1] === want.fcp
          );
        },
      ),
    );
  });

  it("send が常に例外を投げても、どんなイベント列でも例外は漏れず送信は高々 1 回", async () => {
    await fc.assert(
      fc.property(fc.array(eventArb, { maxLength: 30 }), (events) => {
        let n = 0;
        const collector = createRenderTimingCollector({
          eligible: true,
          send: () => {
            n++;
            throw new Error("boom");
          },
        });
        for (const e of events) {
          if (e.type === "fcp") collector.recordFcp(e.ms);
          else if (e.type === "hidden") collector.recordHidden();
          else collector.setToken(e.value);
        }
        return n <= 1;
      }),
    );
  });
});
