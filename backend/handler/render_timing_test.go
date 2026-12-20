package handler

import (
	"context"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/IsaoTakahashi/pantry-panel/backend/repository"
	"github.com/labstack/echo/v5"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type mockRenderTimingRepo struct {
	inserted []repository.RenderTiming
	err      error
}

func (m *mockRenderTimingRepo) Insert(_ context.Context, t repository.RenderTiming) error {
	if m.err != nil {
		return m.err
	}
	m.inserted = append(m.inserted, t)
	return nil
}

func setupRenderTimingRouter(h *RenderTimingHandler) *echo.Echo {
	e := echo.New()
	e.POST("/api/render-timings", h.Create)
	return e
}

func postRenderTiming(e *echo.Echo, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/api/render-timings", strings.NewReader(body))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec
}

const validBody = `{"fcpMs":812.4,"responseStartMs":120.2,"responseEndMs":300.9,"deviceClass":"mobile","isStandalone":true,"swControlled":false}`

func TestRenderTimingCreate(t *testing.T) {
	t.Run("saves rounded values and returns 201", func(t *testing.T) {
		repo := &mockRenderTimingRepo{}
		rec := postRenderTiming(setupRenderTimingRouter(NewRenderTimingHandler(repo)), validBody)

		assert.Equal(t, http.StatusCreated, rec.Code)
		require.Len(t, repo.inserted, 1)
		assert.Equal(t, repository.RenderTiming{
			FCPMs: 812, ResponseStartMs: 120, ResponseEndMs: 301,
			DeviceClass: "mobile", IsStandalone: true, SWControlled: false,
		}, repo.inserted[0])
	})

	t.Run("returns 500 when the repository fails", func(t *testing.T) {
		repo := &mockRenderTimingRepo{err: errors.New("db down")}
		rec := postRenderTiming(setupRenderTimingRouter(NewRenderTimingHandler(repo)), validBody)
		assert.Equal(t, http.StatusInternalServerError, rec.Code)
	})

	rejected := map[string]string{
		"malformed json":           `{`,
		"missing fcpMs":            `{"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"missing responseStartMs":  `{"fcpMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"missing responseEndMs":    `{"fcpMs":1,"responseStartMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"missing isStandalone":     `{"fcpMs":1,"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","swControlled":true}`,
		"missing swControlled":     `{"fcpMs":1,"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true}`,
		"zero fcpMs":               `{"fcpMs":0,"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"negative responseEndMs":   `{"fcpMs":1,"responseStartMs":1,"responseEndMs":-5,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"fcpMs over the limit":     `{"fcpMs":120001,"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"rounds to zero":           `{"fcpMs":0.4,"responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
		"unknown device class":     `{"fcpMs":1,"responseStartMs":1,"responseEndMs":2,"deviceClass":"tablet","isStandalone":true,"swControlled":true}`,
		"empty device class":       `{"fcpMs":1,"responseStartMs":1,"responseEndMs":2,"deviceClass":"","isStandalone":true,"swControlled":true}`,
		"string instead of number": `{"fcpMs":"1","responseStartMs":1,"responseEndMs":2,"deviceClass":"mobile","isStandalone":true,"swControlled":true}`,
	}
	for name, body := range rejected {
		t.Run("rejects "+name, func(t *testing.T) {
			repo := &mockRenderTimingRepo{}
			rec := postRenderTiming(setupRenderTimingRouter(NewRenderTimingHandler(repo)), body)
			assert.Equal(t, http.StatusBadRequest, rec.Code)
			assert.Empty(t, repo.inserted)
		})
	}

	t.Run("accepts the boundary values 1 and 120000", func(t *testing.T) {
		repo := &mockRenderTimingRepo{}
		body := `{"fcpMs":120000,"responseStartMs":1,"responseEndMs":1,"deviceClass":"desktop","isStandalone":false,"swControlled":false}`
		rec := postRenderTiming(setupRenderTimingRouter(NewRenderTimingHandler(repo)), body)
		assert.Equal(t, http.StatusCreated, rec.Code)
	})
}

// 不変条件: 受理された値は必ず保存可能な範囲（DB の CHECK 制約と同じ）に収まる。
// 範囲外・NaN・Inf・巨大値で panic せず、受理もしない。
func FuzzValidateRenderTiming(f *testing.F) {
	f.Add(812.4, 120.2, 300.9, "mobile")
	f.Add(0.0, 1.0, 1.0, "desktop")
	f.Add(120000.4, 1.0, 1.0, "desktop")
	f.Add(math.NaN(), 1.0, 1.0, "mobile")
	f.Add(math.Inf(1), 1.0, 1.0, "mobile")
	f.Add(1e300, -1e300, 0.5, "tablet")

	f.Fuzz(func(t *testing.T, fcp, start, end float64, device string) {
		got, err := validateRenderTiming(renderTimingRequest{
			FCPMs: &fcp, ResponseStartMs: &start, ResponseEndMs: &end,
			DeviceClass: device, IsStandalone: boolPtr(true), SWControlled: boolPtr(false),
		})
		if err != nil {
			return
		}
		for _, v := range []int{got.FCPMs, got.ResponseStartMs, got.ResponseEndMs} {
			if v < 1 || v > 120000 {
				t.Fatalf("accepted out-of-range value %d (fcp=%v start=%v end=%v)", v, fcp, start, end)
			}
		}
		if got.DeviceClass != "mobile" && got.DeviceClass != "desktop" {
			t.Fatalf("accepted device class %q", got.DeviceClass)
		}
	})
}

func boolPtr(b bool) *bool { return &b }
