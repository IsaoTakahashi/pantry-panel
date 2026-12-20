package handler

import (
	"errors"
	"math"
	"net/http"

	"github.com/IsaoTakahashi/pantry-panel/backend/apierror"
	"github.com/IsaoTakahashi/pantry-panel/backend/repository"
	"github.com/labstack/echo/v5"
)

// maxRenderTimingMs は DB の CHECK 制約（render_timings）と揃えた上限。
const maxRenderTimingMs = 120000

// RenderTimingHandler は /stock-items の初回表示時間（実ユーザー計測）を受け取る。
type RenderTimingHandler struct {
	repo repository.RenderTimingRepository
}

func NewRenderTimingHandler(repo repository.RenderTimingRepository) *RenderTimingHandler {
	return &RenderTimingHandler{repo: repo}
}

// renderTimingRequest のフィールドは、欠落を検出するためすべてポインタにしている。
type renderTimingRequest struct {
	FCPMs           *float64 `json:"fcpMs"`
	ResponseStartMs *float64 `json:"responseStartMs"`
	ResponseEndMs   *float64 `json:"responseEndMs"`
	DeviceClass     string   `json:"deviceClass"`
	IsStandalone    *bool    `json:"isStandalone"`
	SWControlled    *bool    `json:"swControlled"`
}

var errInvalidRenderTiming = errors.New("invalid render timing")

func roundMs(v *float64) (int, bool) {
	if v == nil {
		return 0, false
	}
	r := math.Round(*v)
	// NaN / ±Inf は比較が偽になるのでここで弾かれる。
	if !(r >= 1 && r <= maxRenderTimingMs) {
		return 0, false
	}
	return int(r), true
}

func validateRenderTiming(req renderTimingRequest) (repository.RenderTiming, error) {
	fcp, ok1 := roundMs(req.FCPMs)
	start, ok2 := roundMs(req.ResponseStartMs)
	end, ok3 := roundMs(req.ResponseEndMs)
	if !ok1 || !ok2 || !ok3 {
		return repository.RenderTiming{}, errInvalidRenderTiming
	}
	if req.DeviceClass != "mobile" && req.DeviceClass != "desktop" {
		return repository.RenderTiming{}, errInvalidRenderTiming
	}
	if req.IsStandalone == nil || req.SWControlled == nil {
		return repository.RenderTiming{}, errInvalidRenderTiming
	}
	return repository.RenderTiming{
		FCPMs:           fcp,
		ResponseStartMs: start,
		ResponseEndMs:   end,
		DeviceClass:     req.DeviceClass,
		IsStandalone:    *req.IsStandalone,
		SWControlled:    *req.SWControlled,
	}, nil
}

// Create handles POST /api/render-timings.
func (h *RenderTimingHandler) Create(c *echo.Context) error {
	var req renderTimingRequest
	if err := c.Bind(&req); err != nil {
		return c.JSON(http.StatusBadRequest, apierror.ErrorResponse{Message: "invalid request body"})
	}
	timing, err := validateRenderTiming(req)
	if err != nil {
		return c.JSON(http.StatusBadRequest, apierror.ErrorResponse{Message: "invalid render timing"})
	}
	if err := h.repo.Insert(c.Request().Context(), timing); err != nil {
		return c.JSON(http.StatusInternalServerError, apierror.ErrorResponse{Message: "Internal Server Error"})
	}
	return c.NoContent(http.StatusCreated)
}
