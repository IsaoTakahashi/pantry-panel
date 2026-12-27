---- MODULE AuthSession ----
\* Authentication, redirects and forced logout across one browser tab, the
\* Next.js server, Supabase Auth and an abstract Go API (design.md D5 of the
\* openspec change auth-session-tla). README.md maps every action to code.
EXTENDS Naturals

CONSTANTS
    StockItemsRoute,        \* "cookieOnly": /stock-items only checks that a cookie exists (now)
                            \* "middleware": /stock-items goes through the middleware (#260)
    ClearCookieOnRedirect,  \* middleware clears the auth cookie when it redirects to /login (#266)
    KeyUnavailableStatus,   \* Go API status when it cannot resolve the signing key: 503 now, 401 in #309
    AllowRateLimit,         \* Supabase Auth may answer 429
    RateLimitRetryable,     \* the app maps a 429 from Supabase Auth to 503 (supabaseFetch.ts, #393);
                            \* FALSE: auth-js sees the 429 as is (before #393)
    StrictValidity,         \* a keyRevoked token with a usable refresh token counts as a valid session
    MaxNavigations,         \* bounds on user navigations and environment events
    MaxExpiries,
    MaxKeyRevocations,
    MaxAuthChanges,
    MaxRefreshRevocations

Cookies    == {"none", "fresh", "expired", "keyRevoked", "forged"}
Pages      == {"login", "stock", "protected"}
Requests   == {"none", "stock", "ssr", "protected", "login", "clear"}
AuthStates == IF AllowRateLimit THEN {"up", "down", "rateLimited"} ELSE {"up", "down"}

VARIABLES
    cookie,             \* auth cookie the browser holds
    refreshable,        \* the refresh token can still be used
    auth,               \* Supabase Auth: "up", "down" (network error, 5xx) or "rateLimited" (429)
    loc,                \* page the browser shows ("blank" before the first page)
    req,                \* navigation in flight: "none", or what the server handles next
    clientChecked,      \* the browser ran getSession() on the page it shows
    clientSession,      \* that getSession() gave a session (an access token to call the API with)
    clientFetched,      \* /stock-items fetched the list in the browser
    wrongLogout,        \* some action cleared the cookie of a valid session
    navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft

vars == <<cookie, refreshable, auth, loc, req, clientChecked, clientSession, clientFetched,
          wrongLogout, navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>
page == <<loc, clientChecked, clientSession, clientFetched>>
counters == <<navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>
env == <<refreshable, auth>>

TypeOK ==
    /\ cookie \in Cookies
    /\ refreshable \in BOOLEAN
    /\ auth \in AuthStates
    /\ loc \in Pages \cup {"blank"}
    /\ req \in Requests
    /\ clientChecked \in BOOLEAN
    /\ clientSession \in BOOLEAN
    /\ clientFetched \in BOOLEAN
    /\ wrongLogout \in BOOLEAN

\* A session the user could keep using without signing in again.
ValidSession ==
    \/ cookie = "fresh"
    \/ cookie = "expired" /\ refreshable
    \/ StrictValidity /\ cookie = "keyRevoked" /\ refreshable

\* --- auth-js 2.120.1 -----------------------------------------------------------

\* Supabase Auth as auth-js sees it. supabaseFetch.ts turns a 429 into a 503,
\* which auth-js treats like "down" (AuthRetryableFetchError).
AuthSeen == IF RateLimitRetryable /\ auth = "rateLimited" THEN "down" ELSE auth

\* Refreshing with the refresh token: the expired-token refresh in getClaims()
\* and getSession(), and refreshSession() via refreshAccessToken(). 5xx and
\* network errors are transient; a refused refresh token and a 429 that reaches
\* auth-js are rejections.
Refresh ==
    CASE AuthSeen = "up" /\ refreshable -> "refreshed"
      [] AuthSeen = "down"              -> "unconfirmed"
      [] OTHER                          -> "rejected"

\* The cookie after auth-js refreshed an expired token, before the app acts on
\* the result. A rejection removes the session only when the access token has
\* expired.
CookieAfterAuthJs ==
    IF cookie = "expired"
    THEN CASE Refresh = "refreshed" -> "fresh"
           [] Refresh = "rejected"  -> "none"
           [] OTHER                 -> cookie
    ELSE cookie

\* fetchJwk(): a kid missing from the in-memory JWKS (or a stale cache) means a
\* request to /.well-known/jwks.json; 5xx and network errors are retryable,
\* a 429 that reaches auth-js is an AuthApiError.
JwksFetch ==
    CASE AuthSeen = "up"   -> "ok"
      [] AuthSeen = "down" -> "undetermined"
      [] OTHER             -> "unauthenticated"

\* middleware.ts: getClaims() classified by classifySessionResult().
\* jwksCached: this server instance holds a fresh JWKS with the token's kid.
Claims(jwksCached) ==
    CASE cookie = "none"       -> "unauthenticated"
      [] cookie = "fresh"      -> IF jwksCached \/ JwksFetch = "ok" THEN "authenticated" ELSE JwksFetch
      [] cookie = "forged"     -> IF jwksCached \/ JwksFetch = "ok" THEN "unauthenticated"  \* AuthInvalidJwtError
                                                                    ELSE JwksFetch
      [] cookie = "keyRevoked" -> IF AuthSeen = "down" THEN "undetermined"  \* the kid is never cached
                                                   ELSE "unauthenticated"   \* getUser() AuthApiError, or JWKS 429
      [] cookie = "expired"    -> CASE Refresh = "refreshed"   -> "authenticated"
                                    [] Refresh = "unconfirmed" -> "undetermined"
                                    [] OTHER                   -> "unauthenticated"

\* Browser getSession(): reads expires_at only, never the signature.
HasClientSession ==
    \/ cookie \in {"fresh", "keyRevoked", "forged"}
    \/ cookie = "expired" /\ Refresh = "refreshed"

\* signOut() (scope global): removes the session unless Supabase Auth fails
\* the logout request with something other than 401/403/404.
CookieAfterSignOut(c) == IF AuthSeen = "up" THEN "none" ELSE c

\* --- helpers ---------------------------------------------------------------------

\* Every change of the cookie goes through here, so a cleared valid session is
\* recorded. wasValid: the session was valid on the way (a refresh in the same step).
SetCookieVia(c, wasValid) ==
    /\ cookie' = c
    /\ wrongLogout' = (wrongLogout \/ (c = "none" /\ cookie # "none" /\ (ValidSession \/ wasValid)))
SetCookie(c) == SetCookieVia(c, FALSE)

KeepCookie == UNCHANGED <<cookie, wrongLogout>>

Render(p)  == req' = "none" /\ loc' = p /\ clientChecked' = FALSE /\ clientSession' = FALSE /\ clientFetched' = FALSE
Forward(r) == req' = r /\ UNCHANGED page

\* Abstract Go API (auth.go): statuses it may answer for a token it receives.
\* "Cannot resolve the key" is a free choice here; stage 2 derives it from JWKS.
GoApi(c) ==
    CASE c = "fresh"      -> {200, KeyUnavailableStatus}
      [] c = "keyRevoked" -> {KeyUnavailableStatus}
      [] c = "forged"     -> {401, KeyUnavailableStatus}  \* known kid: bad signature; unknown kid
      [] c = "expired"    -> {401}

\* --- server ------------------------------------------------------------------------

\* middleware.ts for a protected path; `pass` is where the request goes when
\* the middleware lets it through.
Middleware(pass) ==
    \E jwksCached \in BOOLEAN:
        LET out == Claims(jwksCached)
            c   == IF out = "unauthenticated" /\ ClearCookieOnRedirect THEN "none" ELSE CookieAfterAuthJs
        IN  /\ SetCookie(c)
            /\ IF out = "unauthenticated" THEN Forward("login") ELSE pass

\* "/" redirects to /stock-items on the server (app/page.tsx); /invite and
\* /no-group render.
ServeProtected ==
    /\ req = "protected"
    /\ Middleware(Render("protected") \/ Forward("stock"))
    /\ UNCHANGED <<env, counters>>

\* /stock-items: next.config.ts redirects (cookieOnly) or the middleware (#260).
ServeStockRoute ==
    /\ req = "stock"
    /\ IF StockItemsRoute = "cookieOnly"
       THEN /\ KeepCookie
            /\ Forward(IF cookie = "none" THEN "login" ELSE "ssr")
       ELSE Middleware(Forward("ssr"))
    /\ UNCHANGED <<env, counters>>

\* getInitialStockItems.ts: skip the API for an expired token; 401 goes to
\* /auth/clear-session; 200 and 503 render the page.
ServeSsr ==
    /\ req = "ssr"
    /\ KeepCookie
    /\ IF cookie \in {"none", "expired"}
       THEN Render("stock")
       ELSE \E status \in GoApi(cookie):
                IF status = 401 THEN Forward("clear") ELSE Render("stock")
    /\ UNCHANGED <<env, counters>>

\* auth/clear-session/route.ts
ServeClearSession ==
    /\ req = "clear"
    /\ SetCookie("none")
    /\ Forward("login")
    /\ UNCHANGED <<env, counters>>

\* /login is excluded from the middleware.
ServeLogin ==
    /\ req = "login"
    /\ KeepCookie
    /\ Render("login")
    /\ UNCHANGED <<env, counters>>

Server == ServeProtected \/ ServeStockRoute \/ ServeSsr \/ ServeClearSession \/ ServeLogin

\* --- browser -------------------------------------------------------------------------

\* AuthContext getSession() once per page. LoginContent pushes /stock-items
\* when it sees a session; /invite pushes /stock-items unless the user owns
\* the group, with or without a session; /stock-items stays.
ClientCheck ==
    /\ req = "none"
    /\ loc # "blank"
    /\ ~clientChecked
    /\ clientChecked' = TRUE
    /\ clientSession' = HasClientSession
    /\ SetCookie(CookieAfterAuthJs)
    /\ CASE loc = "login"     -> req' = IF HasClientSession THEN "stock" ELSE "none"
         [] loc = "protected" -> req' \in {"none", "stock"}
         [] OTHER             -> req' = "none"
    /\ UNCHANGED <<loc, clientFetched, env, counters>>

\* useStockItems.ts: the browser fetches the list with the session's token.
\* On 401 it refreshes once (refreshAccessToken): offline keeps everything,
\* refreshed fetches again, denied or a second 401 calls onAccessDenied(401),
\* which StockItemsClient.tsx turns into signOut() and router.replace("/login").
\* The code signs out only from a stale list (handleStaleRejection); the
\* model lets every fetch take that path.
ClientFetch ==
    /\ req = "none"
    /\ loc = "stock"
    /\ clientChecked /\ clientSession /\ ~clientFetched
    /\ clientFetched' = TRUE
    /\ \E first \in GoApi(cookie):
         IF first # 401 \/ Refresh = "unconfirmed"
         THEN KeepCookie /\ req' = "none"
         ELSE IF Refresh = "refreshed"
              THEN \E second \in GoApi("fresh"):
                     IF second # 401
                     THEN SetCookie("fresh") /\ req' = "none"
                     ELSE SetCookieVia(CookieAfterSignOut("fresh"), TRUE) /\ req' = "login"
              ELSE SetCookie(CookieAfterSignOut(CookieAfterAuthJs)) /\ req' = "login"
    /\ UNCHANGED <<loc, clientChecked, clientSession, env, counters>>

Navigate ==
    /\ req = "none"
    /\ navLeft > 0
    /\ navLeft' = navLeft - 1
    /\ req' \in {"stock", "protected"}
    /\ UNCHANGED <<cookie, wrongLogout, page, env,
                   expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>

\* --- environment ----------------------------------------------------------------------

Expire ==
    /\ cookie = "fresh" /\ expireLeft > 0
    /\ expireLeft' = expireLeft - 1
    /\ cookie' = "expired"
    /\ UNCHANGED <<wrongLogout, env, page, req,
                   navLeft, revokeLeft, authLeft, refreshRevokeLeft>>

RevokeKey ==
    /\ cookie = "fresh" /\ revokeLeft > 0
    /\ revokeLeft' = revokeLeft - 1
    /\ cookie' = "keyRevoked"
    /\ UNCHANGED <<wrongLogout, env, page, req,
                   navLeft, expireLeft, authLeft, refreshRevokeLeft>>

ChangeAuth ==
    /\ authLeft > 0
    /\ authLeft' = authLeft - 1
    /\ auth' \in AuthStates \ {auth}
    /\ UNCHANGED <<cookie, wrongLogout, refreshable, page, req,
                   navLeft, expireLeft, revokeLeft, refreshRevokeLeft>>

RevokeRefreshToken ==
    /\ refreshable /\ refreshRevokeLeft > 0
    /\ refreshRevokeLeft' = refreshRevokeLeft - 1
    /\ refreshable' = FALSE
    /\ UNCHANGED <<cookie, wrongLogout, auth, page, req,
                   navLeft, expireLeft, revokeLeft, authLeft>>

Environment == Expire \/ RevokeKey \/ ChangeAuth \/ RevokeRefreshToken

\* --- spec -----------------------------------------------------------------------------

Init ==
    /\ cookie \in Cookies
    /\ refreshable \in BOOLEAN
    /\ auth \in AuthStates
    /\ loc = "blank"
    /\ req \in {"stock", "protected"}
    /\ clientChecked = FALSE
    /\ clientSession = FALSE
    /\ clientFetched = FALSE
    /\ wrongLogout = FALSE
    /\ navLeft = MaxNavigations
    /\ expireLeft = MaxExpiries
    /\ revokeLeft = MaxKeyRevocations
    /\ authLeft = MaxAuthChanges
    /\ refreshRevokeLeft = MaxRefreshRevocations

Next == Server \/ ClientCheck \/ ClientFetch \/ Navigate \/ Environment

\* Users and the environment act finitely often, so only the server's
\* redirects and the browser's own navigation decide whether things settle.
Spec == Init /\ [][Next]_vars /\ WF_vars(Server) /\ WF_vars(ClientCheck) /\ WF_vars(ClientFetch)

\* --- properties -------------------------------------------------------------------------

NoWrongLogout == ~wrongLogout

EventuallySettles == <>[](req = "none" /\ clientChecked)
====
