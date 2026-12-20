import { stringToBase64URL } from "@supabase/ssr";
import { describe, expect, it } from "vitest";
import { readJwtClaims } from "./jwtClaims";

function jwtWithPayload(payload: unknown): string {
  return `h.${stringToBase64URL(JSON.stringify(payload))}.s`;
}

describe("readJwtClaims", () => {
  it("exp と iat を数値で返す", () => {
    expect(readJwtClaims(jwtWithPayload({ exp: 2000, iat: 1000 }))).toEqual({
      exp: 2000,
      iat: 1000,
    });
  });

  it("iat が無ければ iat だけ null", () => {
    expect(readJwtClaims(jwtWithPayload({ exp: 2000 }))).toEqual({
      exp: 2000,
      iat: null,
    });
  });

  it("exp が無い・数値でない・有限でない場合は exp が null", () => {
    expect(readJwtClaims(jwtWithPayload({ iat: 1 })).exp).toBeNull();
    expect(readJwtClaims(jwtWithPayload({ exp: "2000" })).exp).toBeNull();
    expect(readJwtClaims(jwtWithPayload({ exp: null })).exp).toBeNull();
  });

  it("payload が壊れている・'.' が足りない・JSON オブジェクトでない場合は両方 null で、例外を投げない", () => {
    const unreadable = { exp: null, iat: null };
    expect(readJwtClaims("h.!!!not-base64!!!.s")).toEqual(unreadable);
    expect(readJwtClaims("tok")).toEqual(unreadable);
    expect(readJwtClaims("")).toEqual(unreadable);
    expect(readJwtClaims(jwtWithPayload(null))).toEqual(unreadable);
    expect(readJwtClaims(`h.${stringToBase64URL("not json")}.s`)).toEqual(
      unreadable,
    );
  });
});
