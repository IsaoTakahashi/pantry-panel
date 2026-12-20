// Package main is the entry point for the Pantry Panel backend API server.
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/IsaoTakahashi/pantry-panel/backend/db"
	"github.com/IsaoTakahashi/pantry-panel/backend/handler"
	"github.com/IsaoTakahashi/pantry-panel/backend/imagesearch"
	jwtmiddleware "github.com/IsaoTakahashi/pantry-panel/backend/middleware"
	"github.com/IsaoTakahashi/pantry-panel/backend/repository"
	"github.com/IsaoTakahashi/pantry-panel/backend/urlextract"
	keyfunc "github.com/MicahParks/keyfunc/v3"
	"github.com/labstack/echo/v5"
	"github.com/labstack/echo/v5/middleware"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo})))

	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		dsn = "postgres://pantry:pantry@localhost:5432/pantry_panel?sslmode=disable"
	}

	pool, err := db.Connect(dsn)
	if err != nil {
		slog.Error("failed to connect to database", "error", err)
		os.Exit(1)
	}
	if err := db.Ping(pool); err != nil {
		slog.Error("failed to ping database", "error", err)
		os.Exit(1)
	}

	stockItemRepo := repository.NewPgStockItemRepository(pool)
	stockItemHandler := handler.NewStockItemHandler(stockItemRepo)

	groupRepo := repository.NewPgGroupRepository(pool)
	groupHandler := handler.NewGroupHandler(groupRepo)

	renderTimingHandler := handler.NewRenderTimingHandler(repository.NewPgRenderTimingRepository(pool))

	var imageClient imagesearch.Client
	googleKey := os.Getenv("GOOGLE_CSE_API_KEY")
	googleCSE := os.Getenv("GOOGLE_CSE_ID")
	if googleKey != "" && googleCSE != "" {
		imageClient = imagesearch.NewGoogleClient(googleKey, googleCSE)
	} else {
		slog.Warn("GOOGLE_CSE_API_KEY / GOOGLE_CSE_ID not set; image search disabled")
	}
	imageSearchHandler := handler.NewImageSearchHandler(imageClient)
	defaultExtractor := urlextract.NewDefaultExtractor()
	urlExtractHandler := handler.NewURLExtractHandler(defaultExtractor)
	urlExtractStreamHandler := handler.NewURLExtractStreamHandler(defaultExtractor)

	noopMW := func(next echo.HandlerFunc) echo.HandlerFunc { return next }
	jwtGroupMW := echo.MiddlewareFunc(noopMW)
	jwtOnlyMW := echo.MiddlewareFunc(noopMW)

	jwksURL := os.Getenv("SUPABASE_JWKS_URL")
	if jwksURL != "" {
		override := keyfunc.Override{}
		if anonKey := os.Getenv("SUPABASE_ANON_KEY"); anonKey != "" {
			override.Client = &http.Client{
				Transport: &apiKeyTransport{key: anonKey},
			}
		}
		given, err := keyfunc.NewDefaultOverrideCtx(context.Background(), []string{jwksURL}, override)
		if err != nil {
			slog.Error("failed to initialize JWKS", "error", err)
			os.Exit(1)
		}
		// 鍵を解決できない（JWKS 障害・未知の kid）ときに 401 ではなく 503 を返すため、鍵ストアを先に引くラッパーで包む
		keyFunc := jwtmiddleware.NewKeyStoreFirstKeyfunc(given)
		jwtGroupMW = jwtmiddleware.NewJWTAuth(jwtmiddleware.JWTAuthConfig{
			KeyFunc:      keyFunc,
			GroupRepo:    groupRepo,
			RequireGroup: true,
		})
		jwtOnlyMW = jwtmiddleware.NewJWTAuth(jwtmiddleware.JWTAuthConfig{
			KeyFunc:      keyFunc,
			GroupRepo:    groupRepo,
			RequireGroup: false,
		})
		slog.Info("JWT authentication enabled")
	} else {
		slog.Warn("SUPABASE_JWKS_URL not set; authentication disabled")
	}

	matcher, err := compileOriginMatcher(parseCORSAllowedOrigins(os.Getenv("CORS_ALLOWED_ORIGINS")))
	if err != nil {
		slog.Error("failed to compile CORS origin matcher", "error", err)
		os.Exit(1)
	}

	e := echo.New()
	e.Use(newCORSMiddleware(matcher))

	e.Use(middleware.ContextTimeoutWithConfig(middleware.ContextTimeoutConfig{
		Timeout: 25 * time.Second,
	}))

	e.GET("/health", handler.HealthCheck(pool))

	e.POST("/api/groups", groupHandler.CreateGroup, jwtOnlyMW)
	e.GET("/api/groups/me", groupHandler.GetMyGroups, jwtOnlyMW)
	e.PATCH("/api/groups/:id", groupHandler.UpdateGroup, jwtGroupMW)
	e.DELETE("/api/groups/:id", groupHandler.DeleteGroup, jwtGroupMW)
	e.POST("/api/invitations", groupHandler.CreateInvitation, jwtGroupMW)
	e.POST("/api/invitations/:token/accept", groupHandler.AcceptInvitation, jwtOnlyMW)

	registerRenderTimingRoute(e, renderTimingHandler, jwtOnlyMW)

	e.GET("/api/stock-items", stockItemHandler.List, jwtGroupMW)
	e.GET("/api/image-search", imageSearchHandler.Search, jwtGroupMW)
	e.POST("/api/extract-from-url", urlExtractHandler.Extract, jwtGroupMW)
	e.POST("/api/extract-from-url/stream", urlExtractStreamHandler.ExtractStream, jwtGroupMW)
	e.POST("/api/stock-items", stockItemHandler.Create, jwtGroupMW)
	e.PATCH("/api/stock-items/:id", stockItemHandler.Update, jwtGroupMW)
	e.DELETE("/api/stock-items/:id", stockItemHandler.Delete, jwtGroupMW)

	if err := e.Start(":" + parsePort(os.Getenv("PORT"))); err != nil {
		slog.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

type apiKeyTransport struct{ key string }

func (t *apiKeyTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	req.Header.Set("apikey", t.key)
	return http.DefaultTransport.RoundTrip(req)
}

func parsePort(env string) string {
	if env == "" {
		return "8080"
	}
	return env
}

func parseCORSAllowedOrigins(env string) []string {
	if env == "" {
		return []string{"http://localhost:3000"}
	}
	parts := strings.Split(env, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			out = append(out, t)
		}
	}
	if len(out) == 0 {
		return []string{"http://localhost:3000"}
	}
	return out
}

// newCORSMiddleware builds the CORS middleware used by the app. MaxAge is set to
// 7200 seconds (2 hours), the effective cap Chromium-based browsers clamp to, so
// browsers can cache preflight (OPTIONS) results instead of sending one before
// every API call. See openspec/changes/archive/2026-09-02-cors-max-age/design.md for the rationale.
func newCORSMiddleware(matcher func(origin string) bool) echo.MiddlewareFunc {
	return middleware.CORSWithConfig(middleware.CORSConfig{
		UnsafeAllowOriginFunc: func(_ *echo.Context, origin string) (string, bool, error) {
			if matcher(origin) {
				return origin, true, nil
			}
			return "", false, nil
		},
		MaxAge: 7200,
	})
}

func compileOriginMatcher(patterns []string) (func(origin string) bool, error) {
	type rule struct {
		exact string
		regex *regexp.Regexp
	}

	rules := make([]rule, 0, len(patterns))
	for _, p := range patterns {
		lower := strings.ToLower(p)
		if !strings.Contains(lower, "*") {
			rules = append(rules, rule{exact: lower})
			continue
		}

		escaped := regexp.QuoteMeta(lower)
		regexStr := strings.ReplaceAll(escaped, `\*`, `[^.]*`)
		compiled, err := regexp.Compile("^" + regexStr + "$")
		if err != nil {
			return nil, fmt.Errorf("invalid CORS pattern %q: %w", p, err)
		}
		rules = append(rules, rule{regex: compiled})
	}

	return func(origin string) bool {
		lower := strings.ToLower(origin)
		for _, r := range rules {
			if r.regex != nil {
				if r.regex.MatchString(lower) {
					return true
				}
			} else if r.exact == lower {
				return true
			}
		}
		return false
	}, nil
}

const maxRenderTimingBodyBytes = 1024

// registerRenderTimingRoute は実ユーザー計測の受け口を登録する。認証のみ必須（グループ不要）。
func registerRenderTimingRoute(e *echo.Echo, h *handler.RenderTimingHandler, auth echo.MiddlewareFunc) {
	// 正規のペイロードは 200 バイト前後。認証済みでも大きな本文は受け付けない（乱用の足切り）。
	e.POST("/api/render-timings", h.Create, middleware.BodyLimit(maxRenderTimingBodyBytes), auth)
}
