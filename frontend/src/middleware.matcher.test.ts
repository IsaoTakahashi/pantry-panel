import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "./middleware";

const runs = (url: string) => unstable_doesMiddlewareMatch({ config, url });

// sliding-refresh-skip-middleware design.md D1: /stock-items（完全一致）だけを
// matcher から外し、middleware（Edge, SIN）を経由させない。
describe("middleware config.matcher", () => {
  it.each(["/stock-items", "/stock-items?x=1"])(
    "%s では middleware は動かない",
    (url) => {
      expect(runs(url)).toBe(false);
    },
  );

  it.each([
    "/stock-items/abc",
    "/stock-itemsx",
    "/",
    "/invite",
    "/no-group",
    "/login",
    "/join",
    "/auth/callback",
    "/auth/clear-session",
  ])("%s では middleware が動く", (url) => {
    expect(runs(url)).toBe(true);
  });

  it.each([
    "/_next/static/a.js",
    "/_next/image?url=%2Fa.png&w=64&q=75",
    "/favicon.ico",
    "/manifest.webmanifest",
    "/sw.js",
    "/api/health",
  ])("%s では今までどおり middleware は動かない", (url) => {
    expect(runs(url)).toBe(false);
  });
});
