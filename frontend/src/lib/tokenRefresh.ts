import { readJwtClaims } from "./jwtClaims";

// スライディング更新の要否（sliding-refresh-skip-middleware design.md D5）。
// 発行から有効期限の半分以上たっていれば更新する: now - iat >= (exp - iat) / 2。
// しきい値はトークン自身の iat/exp から決まるので、Supabase 側の有効期限を
// 変えてもコードの変更は要らない。iat / exp が読めなければ更新しない。
// 期限切れ（now >= exp）も true になるが、期限切れで起動した場合は最初の
// getSession() が内部で更新するので、呼び出し側が更新後のトークンで判定する
// かぎり二重には更新しない。
// 時刻は秒（Date.now() / 1000）で渡す。
export function shouldRefreshAccessToken(
  accessToken: string,
  nowSeconds: number,
): boolean {
  const { iat, exp } = readJwtClaims(accessToken);
  if (iat === null || exp === null || exp <= iat) return false;
  return nowSeconds - iat >= (exp - iat) / 2;
}

// スライディング更新を成功させたあと、次に実行するまでの最低間隔（秒）。寿命の
// 半分、ただし最低 10 分。端末の時計が進んでいて、発行直後のトークンも「半分
// 過ぎ」と判定されてしまう場合に、更新が連続するのを防ぐ。
export function slidingRefreshMinIntervalSeconds(accessToken: string): number {
  const { iat, exp } = readJwtClaims(accessToken);
  const halfLife = iat !== null && exp !== null ? (exp - iat) / 2 : 0;
  return Math.max(halfLife, 600);
}
