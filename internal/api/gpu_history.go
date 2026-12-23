package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/Vinggui/iaut/internal/ai"
	"github.com/Vinggui/iaut/internal/auth"
	"github.com/Vinggui/iaut/internal/gpuhistory"
	"github.com/Vinggui/iaut/internal/store"
)

func withGPUTrigger(ctx context.Context, trigger string) context.Context {
	return gpuhistory.WithTrigger(ctx, trigger)
}

func (s *Server) SetGPUHistory(endpoint string, log *slog.Logger) error {
	recorder, err := gpuhistory.New(s.st, endpoint, log)
	if err != nil {
		return err
	}
	s.gpuHistory = recorder
	return nil
}

func (s *Server) aiModel() ai.Model {
	if s.gpuHistory == nil {
		return ai.Model{}
	}
	return ai.Model{Observe: s.gpuHistory.Track}
}

func (s *Server) registerGPUHistory() {
	s.mux.HandleFunc("GET /api/v1/ai/gpu-history", s.admin(s.listGPUHistory))
	s.mux.HandleFunc("GET /api/v1/ai/gpu-history/{id}", s.admin(s.getGPUHistory))
}

func (s *Server) listGPUHistory(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	before := r.URL.Query().Get("before")
	if len(before) > 64 {
		fail(w, 400, "invalid GPU history cursor")
		return
	}
	requests, err := s.st.ListGPURequests(r.Context(), before)
	if err != nil {
		fail(w, 500, "could not load GPU history")
		return
	}
	next := ""
	if len(requests) == 100 {
		next = requests[len(requests)-1].ID
	}
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, map[string]any{"configured": s.gpuHistory.Configured(), "retentionDays": 30, "intervalMs": gpuhistory.SampleInterval.Milliseconds(), "requests": requests, "nextBefore": next})
}

func (s *Server) getGPUHistory(w http.ResponseWriter, r *http.Request, _ *auth.Principal) {
	record, err := s.st.GetGPURequest(r.Context(), r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		fail(w, 404, "GPU request not found")
		return
	}
	if err != nil {
		fail(w, 500, "could not load GPU request")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	write(w, 200, record)
}
