// classify-session-pbt: getClaims() が返す error の生成器。
// sessionOutcome.property.test.ts と middleware.property.test.ts が共有する。
//
// 生成器は値と一緒にラベルを返す。期待値はラベルだけから求め、
// isAuthRetryableFetchError・instanceof・name の比較は期待値の計算に使わない
// （実装の写しになるため）。auth-js のクラスは実装と同じ @supabase/supabase-js
// から import する。
import {
  AuthApiError,
  AuthError,
  AuthImplicitGrantRedirectError,
  AuthInvalidCredentialsError,
  AuthInvalidJwtError,
  AuthInvalidTokenResponseError,
  AuthPKCECodeVerifierMissingError,
  AuthPKCEGrantCodeExchangeError,
  AuthRefreshDiscardedError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
  AuthWeakPasswordError,
  CustomAuthError,
} from "@supabase/supabase-js";
import * as fc from "fast-check";

// none: エラーなし。transient: fail open にすべき一時的なエラー。
// definitive: 確定的なエラー（未認証）。foreignAuth: 別のコピーの auth-js が
// 作った transient のエラー（instanceof は偽、印と name は一致）。
// lookalike: name だけ似ている値など、分類を固定しない値。
export type ErrorLabel =
  "none" | "transient" | "definitive" | "foreignAuth" | "lookalike";

// 分布確認で「狙った分岐に固有の条件」を数えるための、生成器が付ける種類。
export type ErrorKind =
  | "null"
  | "undefined"
  | "retryable" // AuthRetryableFetchError
  | "discarded" // AuthRefreshDiscardedError
  | "apiError" // AuthApiError
  | "authSubclass" // AuthApiError 以外の auth-js のクラス（CustomAuthError の子など）
  | "authError" // AuthError そのもの
  | "customAuthError" // CustomAuthError そのもの
  | "unknownError" // AuthUnknownError（originalError は transient でない）
  | "unknownErrorWrappingTransient" // originalError が transient の AuthUnknownError
  | "error" // Error / TypeError（cause なし）
  | "errorWithTransientCause" // cause が transient の Error / TypeError
  | "symbol"
  | "nullProto"
  | "array"
  | "primitive"
  | "plainObject"
  | "foreignRetryable" // name が AuthRetryableFetchError の foreignAuth
  | "foreignDiscarded" // name が AuthRefreshDiscardedError の foreignAuth
  | "lookalike";

export type LabeledError = {
  label: ErrorLabel;
  kind: ErrorKind;
  // 生成器が指定した status。値から読み出したものではない。なければ null。
  status: number | null;
  value: unknown;
};

const messageArb = fc.string({ maxLength: 12 });

const RETRYABLE_STATUSES = [
  0,
  500,
  501,
  502,
  503,
  504,
  ...Array.from({ length: 11 }, (_, i) => 520 + i),
];

const noneErrorArb: fc.Arbitrary<LabeledError> = fc.constantFrom(
  { label: "none", kind: "null", status: null, value: null },
  { label: "none", kind: "undefined", status: null, value: undefined },
);

const retryableArb: fc.Arbitrary<LabeledError> = fc
  .tuple(messageArb, fc.constantFrom(...RETRYABLE_STATUSES))
  .map(([message, status]) => ({
    label: "transient",
    kind: "retryable",
    status,
    value: new AuthRetryableFetchError(message, status),
  }));

const discardedArb: fc.Arbitrary<LabeledError> = fc
  .option(messageArb, { nil: undefined })
  .map((message) => ({
    label: "transient",
    kind: "discarded",
    status: 409,
    value:
      message === undefined
        ? new AuthRefreshDiscardedError()
        : new AuthRefreshDiscardedError(message),
  }));

const transientErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  retryableArb,
  discardedArb,
);

const codeArb = fc.option(messageArb, { nil: undefined });

const apiErrorArb: fc.Arbitrary<LabeledError> = fc
  .tuple(
    messageArb,
    // 429 を 3 回入れて、分布確認で件数が足りるようにする
    fc.constantFrom(400, 401, 403, 404, 422, 429, 429, 429, 500, 502, 503),
    codeArb,
  )
  .map(([message, status, code]) => ({
    label: "definitive",
    kind: "apiError",
    status,
    value: new AuthApiError(message, status, code),
  }));

// 固定の一覧。transient の 2 つの名前は含めない。
const CUSTOM_NAMES = ["AuthCustomError", "AuthFooError", "SomethingElse"];

// AuthApiError 以外の auth-js のクラス。status は auth-js の実装が渡す値。
const authSubclassArb: fc.Arbitrary<LabeledError> = fc
  .tuple(messageArb, fc.constantFrom(400, 422), fc.nat(7))
  .map(([message, weakStatus, index]) => {
    const makers: [number, () => unknown][] = [
      [400, () => new AuthInvalidJwtError(message)],
      [400, () => new AuthSessionMissingError()],
      [500, () => new AuthInvalidTokenResponseError()],
      [400, () => new AuthInvalidCredentialsError(message)],
      [500, () => new AuthImplicitGrantRedirectError(message)],
      [500, () => new AuthPKCEGrantCodeExchangeError(message)],
      [400, () => new AuthPKCECodeVerifierMissingError()],
      [weakStatus, () => new AuthWeakPasswordError(message, weakStatus, [])],
    ];
    const [status, make] = makers[index];
    return {
      label: "definitive" as const,
      kind: "authSubclass" as const,
      status,
      value: make(),
    };
  });

const authErrorArb: fc.Arbitrary<LabeledError> = fc
  .tuple(messageArb, fc.constantFrom(undefined, 400, 500, 503))
  .map(([message, status]) => ({
    label: "definitive",
    kind: "authError",
    status: status ?? null,
    value: new AuthError(message, status),
  }));

const customAuthErrorArb: fc.Arbitrary<LabeledError> = fc
  .tuple(
    messageArb,
    fc.constantFrom(...CUSTOM_NAMES),
    fc.constantFrom(400, 500, 503),
    codeArb,
  )
  .map(([message, name, status, code]) => ({
    label: "definitive",
    kind: "customAuthError",
    status,
    value: new CustomAuthError(message, name, status, code),
  }));

const unknownErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  fc.tuple(messageArb, messageArb).map(([message, original]) => ({
    label: "definitive" as const,
    kind: "unknownError" as const,
    status: null,
    value: new AuthUnknownError(message, new Error(original)),
  })),
  fc.tuple(messageArb, transientErrorArb).map(([message, inner]) => ({
    label: "definitive" as const,
    kind: "unknownErrorWrappingTransient" as const,
    status: null,
    value: new AuthUnknownError(message, inner.value),
  })),
);

const plainErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  fc.tuple(messageArb, fc.boolean()).map(([message, typeError]) => ({
    label: "definitive" as const,
    kind: "error" as const,
    status: null,
    value: typeError ? new TypeError(message) : new Error(message),
  })),
  fc
    .tuple(messageArb, fc.boolean(), transientErrorArb)
    .map(([message, typeError, cause]) => ({
      label: "definitive" as const,
      kind: "errorWithTransientCause" as const,
      status: null,
      value: typeError
        ? new TypeError(message, { cause: cause.value })
        : new Error(message, { cause: cause.value }),
    })),
);

// キー __isAuthError は出さない（auth-js の判定は `in` で、値が false でも一致する）。
const plainFieldArb = fc.oneof(
  messageArb,
  fc.integer(),
  fc.constant(undefined),
);
const plainObjectArb = fc.dictionary(
  fc.constantFrom("message", "status", "code"),
  plainFieldArb,
);

const nonErrorValueArb: fc.Arbitrary<LabeledError> = fc.oneof(
  {
    arbitrary: fc.constant<LabeledError>({
      label: "definitive",
      kind: "symbol",
      status: null,
      value: Symbol("auth error"),
    }),
    weight: 2,
  },
  {
    arbitrary: plainObjectArb.map((fields) => ({
      label: "definitive" as const,
      kind: "nullProto" as const,
      status: null,
      value: Object.assign(Object.create(null), fields),
    })),
    weight: 2,
  },
  fc.array(fc.oneof(messageArb, fc.integer()), { maxLength: 3 }).map((v) => ({
    label: "definitive" as const,
    kind: "array" as const,
    status: null,
    value: v,
  })),
  fc
    .oneof(
      messageArb,
      fc.integer(),
      fc.constant(Number.NaN),
      fc.boolean(),
      fc.bigInt(),
    )
    .map((v) => ({
      label: "definitive" as const,
      kind: "primitive" as const,
      status: null,
      value: v,
    })),
  plainObjectArb.map((fields) => ({
    label: "definitive" as const,
    kind: "plainObject" as const,
    status: null,
    value: fields,
  })),
);

// Symbol・null プロトタイプ（文字列にできない値）の分布確認の件数を確保するため、
// Error でない値と AuthApiError の重みを大きくする。
const definitiveErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  { arbitrary: apiErrorArb, weight: 3 },
  authSubclassArb,
  authErrorArb,
  customAuthErrorArb,
  unknownErrorArb,
  plainErrorArb,
  { arbitrary: nonErrorValueArb, weight: 4 },
);

// 別のコピーの auth-js が作ったエラー。instanceof は偽、印（__isAuthError）と
// name は一致する。status は同じ名前の実クラスと同じ範囲。
const foreignAuthErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  fc
    .tuple(messageArb, fc.constantFrom(...RETRYABLE_STATUSES))
    .map(([message, status]) => ({
      label: "foreignAuth" as const,
      kind: "foreignRetryable" as const,
      status,
      value: {
        __isAuthError: true,
        name: "AuthRetryableFetchError",
        message,
        status,
      },
    })),
  messageArb.map((message) => ({
    label: "foreignAuth" as const,
    kind: "foreignDiscarded" as const,
    status: 409,
    value: {
      __isAuthError: true,
      name: "AuthRefreshDiscardedError",
      message,
      status: 409,
    },
  })),
);

const TRANSIENT_NAMES = [
  "AuthRetryableFetchError",
  "AuthRefreshDiscardedError",
];

// name だけ transient の名前で印を持たない値など。分類は固定しない
// （P-1 の全域性と P-2 の認証済みにだけ使う）。
const lookalikeErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  fc
    .tuple(messageArb, fc.constantFrom(...TRANSIENT_NAMES))
    .map(([message, name]) => ({
      label: "lookalike" as const,
      kind: "lookalike" as const,
      status: null,
      value: Object.assign(new Error(message), { name }),
    })),
  fc
    .tuple(messageArb, fc.constantFrom(...TRANSIENT_NAMES))
    .map(([message, name]) => ({
      label: "lookalike" as const,
      kind: "lookalike" as const,
      status: null,
      value: { name, message },
    })),
  fc
    .tuple(messageArb, fc.constantFrom(...TRANSIENT_NAMES))
    .map(([message, name]) => ({
      label: "lookalike" as const,
      kind: "lookalike" as const,
      status: null,
      value: { __isAuthError: false, name, message },
    })),
  fc
    .anything({
      withNullPrototype: true,
      withBigInt: true,
      withMap: true,
      withSet: true,
      withDate: true,
      withTypedArray: true,
      withSparseArray: true,
      withBoxedValues: true,
    })
    .map((value) => ({
      label: "lookalike" as const,
      kind: "lookalike" as const,
      status: null,
      value,
    })),
);

// getClaims の error として middleware のテストが使うラベル
// （foreignAuth・lookalike は使わない）。
export const claimsErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  noneErrorArb,
  transientErrorArb,
  definitiveErrorArb,
);

export const errorArbs = {
  none: noneErrorArb,
  transient: transientErrorArb,
  definitive: definitiveErrorArb,
  foreignAuth: foreignAuthErrorArb,
  lookalike: lookalikeErrorArb,
} as const;

// 全ラベル。
export const anyErrorArb: fc.Arbitrary<LabeledError> = fc.oneof(
  noneErrorArb,
  transientErrorArb,
  { arbitrary: definitiveErrorArb, weight: 2 },
  foreignAuthErrorArb,
  lookalikeErrorArb,
);
