import { describe, expect, it } from "vitest";
import {
  formatSnapshotAge,
  isSnapshotStale,
  STALE_THRESHOLD_MS,
} from "./snapshotAge";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RENDERED_AT = 1_766_200_000_000;

describe("isSnapshotStale: 描画時刻から古い在庫を表示中か判断する", () => {
  it("しきい値は 10 秒", () => {
    expect(STALE_THRESHOLD_MS).toBe(10_000);
  });

  it("ネットワークから届いた直後の一覧（10 秒未満）は古くない", () => {
    expect(isSnapshotStale(RENDERED_AT, RENDERED_AT + 9_999)).toBe(false);
  });

  it("描画から 10 秒以上たった一覧は古い", () => {
    expect(isSnapshotStale(RENDERED_AT, RENDERED_AT + 10_000)).toBe(true);
  });

  it("端末の時計が遅れていて描画時刻が未来に見えても古いとは判断しない", () => {
    expect(isSnapshotStale(RENDERED_AT, RENDERED_AT - 5 * MINUTE)).toBe(false);
  });
});

describe("formatSnapshotAge: 描画からの経過を文言にする", () => {
  it.each([
    [0, "たった今"],
    [MINUTE - 1, "たった今"],
    [MINUTE, "1分前"],
    [5 * MINUTE + 30_000, "5分前"],
    [HOUR - 1, "59分前"],
    [HOUR, "1時間前"],
    [DAY - 1, "23時間前"],
    [DAY, "1日前"],
    [3 * DAY + HOUR, "3日前"],
  ])("経過 %i ms は「%s」", (elapsed, label) => {
    expect(formatSnapshotAge(elapsed)).toBe(label);
  });

  it("経過が負（時計のずれ）なら「たった今」", () => {
    expect(formatSnapshotAge(-MINUTE)).toBe("たった今");
  });
});
