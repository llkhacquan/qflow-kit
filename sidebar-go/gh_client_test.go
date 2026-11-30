package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func newTestGHClient(srv *httptest.Server) *ghClient {
	c := newGHClient()
	c.base = srv.URL
	c.token = func() (string, error) { return "tok", nil }
	return c
}

func TestGHClientServesCachedBodyOn304(t *testing.T) {
	var lastINM atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastINM.Store(r.Header.Get("If-None-Match"))
		if r.Header.Get("If-None-Match") != "" {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("ETag", `W/"a"`)
		w.Header().Set("X-Poll-Interval", "60")
		w.Write([]byte(`{"v":1}`))
	}))
	defer srv.Close()
	c := newTestGHClient(srv)

	first, err := c.get(context.Background(), "x")
	if err != nil || !first.Changed || string(first.Body) != `{"v":1}` || first.PollInterval != time.Minute {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := c.get(context.Background(), "x")
	if err != nil || second.Changed || string(second.Body) != `{"v":1}` {
		t.Fatalf("second = %+v, %v", second, err)
	}
	if got := lastINM.Load(); got != `W/"a"` {
		t.Errorf("If-None-Match = %v", got)
	}
}

func TestGHClientSendsLastTwoETags(t *testing.T) {
	var n atomic.Int32
	var lastINM atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		lastINM.Store(r.Header.Get("If-None-Match"))
		tags := []string{`"a"`, `"b"`, `"c"`}
		w.Header().Set("ETag", tags[n.Add(1)-1])
		w.Write([]byte(`[]`))
	}))
	defer srv.Close()
	c := newTestGHClient(srv)
	for range 3 {
		if _, err := c.get(context.Background(), "x"); err != nil {
			t.Fatal(err)
		}
	}
	if got := lastINM.Load(); got != `"b", "a"` {
		t.Errorf("third If-None-Match = %v, want both prior etags", got)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if got := strings.Join(c.cache["x"].etags, ","); got != `"c","b"` {
		t.Errorf("kept etags = %s", got)
	}
}

func TestGHClientRefreshesTokenOn401(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer new" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Write([]byte(`{}`))
	}))
	defer srv.Close()
	c := newTestGHClient(srv)
	toks := []string{"old", "new"}
	var calls int
	c.token = func() (string, error) { calls++; return toks[calls-1], nil }

	if _, err := c.get(context.Background(), "x"); err != nil {
		t.Fatalf("get: %v", err)
	}
	if calls != 2 {
		t.Errorf("token fetched %d times, want 2", calls)
	}
}

func TestGHClientErrors(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/missing":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusForbidden)
			w.Write([]byte("rate limit"))
		}
	}))
	defer srv.Close()
	c := newTestGHClient(srv)
	if _, err := c.get(context.Background(), "missing"); err != errGHNotFound {
		t.Errorf("404 err = %v", err)
	}
	if _, err := c.get(context.Background(), "limited"); err == nil || !strings.Contains(err.Error(), "403") {
		t.Errorf("403 err = %v", err)
	}
}

func TestGHClientBlockNeverShortensPause(t *testing.T) {
	c := newGHClient()
	later := time.Now().Add(time.Hour)
	c.block(later)
	c.block(time.Now().Add(time.Minute))
	if !c.blockedUntil.Equal(later) {
		t.Fatalf("pause cut to %s, want %s", c.blockedUntil, later)
	}
}

func TestGHClientPausesOnRateLimit(t *testing.T) {
	reset := time.Now().Add(time.Hour).Truncate(time.Second)
	cases := []struct {
		name    string
		status  int
		headers map[string]string
		wantErr bool
		until   time.Duration
	}{
		{"exhausted 403", http.StatusForbidden, map[string]string{"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": strconv.FormatInt(reset.Unix(), 10)}, true, time.Until(reset)},
		{"secondary retry-after", http.StatusForbidden, map[string]string{"Retry-After": "90"}, true, 90 * time.Second},
		{"429 no headers", http.StatusTooManyRequests, nil, true, ghSecondaryBackoff},
		{"low budget on 200", http.StatusOK, map[string]string{"X-RateLimit-Remaining": "10", "X-RateLimit-Reset": strconv.FormatInt(reset.Unix(), 10)}, false, time.Until(reset)},
		{"healthy 200", http.StatusOK, map[string]string{"X-RateLimit-Remaining": "4000"}, false, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var hits atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hits.Add(1)
				for k, v := range tc.headers {
					w.Header().Set(k, v)
				}
				w.WriteHeader(tc.status)
				w.Write([]byte(`{}`))
			}))
			defer srv.Close()
			c := newTestGHClient(srv)

			_, err := c.get(context.Background(), "x")
			if gotErr := errors.Is(err, errGHRateLimited); gotErr != tc.wantErr {
				t.Fatalf("first err = %v, want rate limited %v", err, tc.wantErr)
			}
			_, err = c.get(context.Background(), "x")
			if tc.until == 0 {
				if err != nil || hits.Load() != 2 {
					t.Errorf("healthy client paused: err %v, hits %d", err, hits.Load())
				}
				return
			}
			if !errors.Is(err, errGHRateLimited) || hits.Load() != 1 {
				t.Errorf("second call err %v, hits %d; want paused without a request", err, hits.Load())
			}
			if got := time.Until(c.blockedUntil); got < tc.until-5*time.Second || got > tc.until+time.Second {
				t.Errorf("paused for %s, want about %s", got, tc.until)
			}
		})
	}
}
