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
    wrongLogout,        \* some action cleared the cookie of a valid session
    navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft

vars == <<cookie, refreshable, auth, loc, req, clientChecked, wrongLogout,
          navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>
counters == <<navLeft, expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>
env == <<refreshable, auth>>

TypeOK ==
    /\ cookie \in Cookies
    /\ refreshable \in BOOLEAN
    /\ auth \in AuthStates
    /\ loc \in Pages \cup {"blank"}
    /\ req \in Requests
    /\ clientChecked \in BOOLEAN
    /\ wrongLogout \in BOOLEAN

\* A session the user could keep using without signing in again.
ValidSession ==
    \/ cookie = "fresh"
    \/ cookie = "expired" /\ refreshable
    \/ StrictValidity /\ cookie = "keyRevoked" /\ refreshable

\* --- auth-js 2.120.0 -----------------------------------------------------------

\* Refreshing an expired access token, in getClaims() and getSession() alike.
\* 5xx and network errors are transient (session kept); a refused refresh
\* token and 429 are rejections (auth-js removes the session).
Refresh ==
    CASE auth = "up" /\ refreshable -> "refreshed"
      [] auth = "down"              -> "unconfirmed"
      [] OTHER                      -> "rejected"

\* The cookie after auth-js ran, before the app acts on the result.
CookieAfterAuthJs ==
    IF cookie = "expired"
    THEN CASE Refresh = "refreshed" -> "fresh"
           [] Refresh = "rejected"  -> "none"
           [] OTHER                 -> cookie
    ELSE cookie

\* middleware.ts: getClaims() classified by classifySessionResult().
Claims ==
    CASE cookie = "fresh"      -> "authenticated"     \* verified with the cached JWKS
      [] cookie = "none"       -> "unauthenticated"
      [] cookie = "forged"     -> "unauthenticated"   \* AuthInvalidJwtError
      [] cookie = "keyRevoked" -> IF auth = "down" THEN "undetermined"      \* getUser() fails to fetch
                                                   ELSE "unauthenticated"   \* getUser() AuthApiError
      [] cookie = "expired"    -> CASE Refresh = "refreshed"   -> "authenticated"
                                    [] Refresh = "unconfirmed" -> "undetermined"
                                    [] OTHER                   -> "unauthenticated"

\* Browser getSession(): reads expires_at only, never the signature.
HasClientSession ==
    \/ cookie \in {"fresh", "keyRevoked", "forged"}
    \/ cookie = "expired" /\ Refresh = "refreshed"

\* --- helpers ---------------------------------------------------------------------

\* Every change of the cookie goes through here, so a cleared valid session is recorded.
SetCookie(c) ==
    /\ cookie' = c
    /\ wrongLogout' = (wrongLogout \/ (c = "none" /\ cookie # "none" /\ ValidSession))

KeepCookie == UNCHANGED <<cookie, wrongLogout>>

Render(page) == req' = "none" /\ loc' = page /\ clientChecked' = FALSE
Forward(r)   == req' = r /\ UNCHANGED <<loc, clientChecked>>

\* Abstract Go API (auth.go): statuses it may answer for a token it receives.
\* "Cannot resolve the key" is a free choice here; stage 2 derives it from JWKS.
GoApi(c) ==
    CASE c = "fresh"      -> {200, KeyUnavailableStatus}
      [] c = "keyRevoked" -> {KeyUnavailableStatus}
      [] c = "forged"     -> {401}

\* --- server ------------------------------------------------------------------------

\* middleware.ts for a protected path; `pass` is where the request goes when
\* the middleware lets it through.
Middleware(pass) ==
    LET out == Claims
        c   == IF out = "unauthenticated" /\ ClearCookieOnRedirect THEN "none" ELSE CookieAfterAuthJs
    IN  /\ SetCookie(c)
        /\ IF out = "unauthenticated" THEN Forward("login") ELSE pass

ServeProtected ==
    /\ req = "protected"
    /\ Middleware(Render("protected"))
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

\* AuthContext getSession() once per page; LoginContent pushes /stock-items
\* when it sees a session. Other pages never navigate on their own.
ClientCheck ==
    /\ req = "none"
    /\ loc # "blank"
    /\ ~clientChecked
    /\ clientChecked' = TRUE
    /\ SetCookie(CookieAfterAuthJs)
    /\ req' = IF loc = "login" /\ HasClientSession THEN "stock" ELSE "none"
    /\ UNCHANGED <<loc, env, counters>>

Navigate ==
    /\ req = "none"
    /\ navLeft > 0
    /\ navLeft' = navLeft - 1
    /\ req' \in {"stock", "protected"}
    /\ UNCHANGED <<cookie, wrongLogout, loc, clientChecked, env,
                   expireLeft, revokeLeft, authLeft, refreshRevokeLeft>>

\* --- environment ----------------------------------------------------------------------

Expire ==
    /\ cookie = "fresh" /\ expireLeft > 0
    /\ expireLeft' = expireLeft - 1
    /\ cookie' = "expired"
    /\ UNCHANGED <<wrongLogout, refreshable, auth, loc, req, clientChecked,
                   navLeft, revokeLeft, authLeft, refreshRevokeLeft>>

RevokeKey ==
    /\ cookie = "fresh" /\ revokeLeft > 0
    /\ revokeLeft' = revokeLeft - 1
    /\ cookie' = "keyRevoked"
    /\ UNCHANGED <<wrongLogout, refreshable, auth, loc, req, clientChecked,
                   navLeft, expireLeft, authLeft, refreshRevokeLeft>>

ChangeAuth ==
    /\ authLeft > 0
    /\ authLeft' = authLeft - 1
    /\ auth' \in AuthStates \ {auth}
    /\ UNCHANGED <<cookie, wrongLogout, refreshable, loc, req, clientChecked,
                   navLeft, expireLeft, revokeLeft, refreshRevokeLeft>>

RevokeRefreshToken ==
    /\ refreshable /\ refreshRevokeLeft > 0
    /\ refreshRevokeLeft' = refreshRevokeLeft - 1
    /\ refreshable' = FALSE
    /\ UNCHANGED <<cookie, wrongLogout, auth, loc, req, clientChecked,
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
    /\ wrongLogout = FALSE
    /\ navLeft = MaxNavigations
    /\ expireLeft = MaxExpiries
    /\ revokeLeft = MaxKeyRevocations
    /\ authLeft = MaxAuthChanges
    /\ refreshRevokeLeft = MaxRefreshRevocations

Next == Server \/ ClientCheck \/ Navigate \/ Environment

\* Users and the environment act finitely often, so only the server's
\* redirects and the browser's own navigation decide whether things settle.
Spec == Init /\ [][Next]_vars /\ WF_vars(Server) /\ WF_vars(ClientCheck)

\* --- properties -------------------------------------------------------------------------

NoWrongLogout == ~wrongLogout

EventuallySettles == <>[](req = "none" /\ clientChecked)
====
