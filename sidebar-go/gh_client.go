package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const ghAPIBase = "https://api.github.com"

var errGHNotFound = errors.New("github: not found")

type ghResp struct {
	Body         []byte
	Changed      bool
	PollInterval time.Duration
}

type ghCondEntry struct {
	etags   []string
	lastMod string
	body    []byte
	used    time.Time
}

type ghClient struct {
	base  string
	http  *http.Client
	token func() (string, error)

	tokMu sync.Mutex
	tok   string

	mu           sync.Mutex
	cache        map[string]*ghCondEntry
	blockedUntil time.Time

	nOK, nNotModified, nFailed atomic.Int64
}

func (c *ghClient) takeStats() (ok, notModified, failed int64) {
	return c.nOK.Swap(0), c.nNotModified.Swap(0), c.nFailed.Swap(0)
}

func newGHClient() *ghClient {
	return &ghClient{
		base:  ghAPIBase,
		http:  &http.Client{Timeout: 15 * time.Second},
		token: ghCLIToken,
		cache: make(map[string]*ghCondEntry),
	}
}

func ghCLIToken() (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, cachedLookPath("gh"), "auth", "token").Output()
	if err != nil {
		return "", fmt.Errorf("gh auth token: %w", err)
	}
	tok := strings.TrimSpace(string(out))
	if tok == "" {
		return "", errors.New("gh auth token: empty")
	}
	return tok, nil
}

func (c *ghClient) currentToken() (string, error) {
	c.tokMu.Lock()
	defer c.tokMu.Unlock()
	if c.tok != "" {
		return c.tok, nil
	}
	tok, err := c.token()
	if err != nil {
		return "", err
	}
	c.tok = tok
	return tok, nil
}

func (c *ghClient) dropToken() {
	c.tokMu.Lock()
	c.tok = ""
	c.tokMu.Unlock()
}

func (c *ghClient) get(ctx context.Context, path string) (ghResp, error) {
	resp, err := c.do(ctx, path)
	if errors.Is(err, errGHUnauthorized) {
		c.dropToken()
		resp, err = c.do(ctx, path)
	}
	switch {
	case err != nil:
		c.nFailed.Add(1)
	case resp.Changed:
		c.nOK.Add(1)
	default:
		c.nNotModified.Add(1)
	}
	return resp, err
}

var errGHUnauthorized = errors.New("github: unauthorized")

func (c *ghClient) do(ctx context.Context, path string) (ghResp, error) {
	tok, err := c.currentToken()
	if err != nil {
		return ghResp{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/"+strings.TrimPrefix(path, "/"), nil)
	if err != nil {
		return ghResp{}, err
	}
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	req.Header.Set("Authorization", "Bearer "+tok)

	c.mu.Lock()
	if until := c.blockedUntil; time.Now().Before(until) {
		c.mu.Unlock()
		return ghResp{}, fmt.Errorf("%w until %s", errGHRateLimited, until.Format("15:04:05"))
	}
	entry := c.cache[path]
	var cached []byte
	if entry != nil {
		cached = entry.body
		entry.used = time.Now()
		// actions/runs?branch= flips between two ETags across replicas; either one still 304s
		if len(entry.etags) > 0 {
			req.Header.Set("If-None-Match", strings.Join(entry.etags, ", "))
		}
		if entry.lastMod != "" {
			req.Header.Set("If-Modified-Since", entry.lastMod)
		}
	}
	c.mu.Unlock()

	res, err := c.http.Do(req)
	if err != nil {
		c.http.CloseIdleConnections()
		return ghResp{}, err
	}
	defer res.Body.Close()
	poll := pollIntervalHeader(res.Header)
	if until, ok := ghRateLimitUntil(res, time.Now()); ok {
		c.block(until)
		if res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests {
			return ghResp{}, fmt.Errorf("%w until %s", errGHRateLimited, until.Format("15:04:05"))
		}
	}

	switch {
	case res.StatusCode == http.StatusNotModified && entry != nil:
		return ghResp{Body: cached, PollInterval: poll}, nil
	case res.StatusCode == http.StatusOK:
		body, err := io.ReadAll(res.Body)
		if err != nil {
			return ghResp{}, err
		}
		c.store(path, res.Header, body)
		return ghResp{Body: body, Changed: true, PollInterval: poll}, nil
	case res.StatusCode == http.StatusUnauthorized:
		return ghResp{}, errGHUnauthorized
	case res.StatusCode == http.StatusNotFound:
		return ghResp{}, errGHNotFound
	default:
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, 200))
		return ghResp{}, fmt.Errorf("github %s: HTTP %d: %s", path, res.StatusCode, strings.TrimSpace(string(snippet)))
	}
}

func (c *ghClient) graphql(ctx context.Context, query string, vars map[string]any, out any) error {
	err := c.graphqlOnce(ctx, query, vars, out)
	if errors.Is(err, errGHUnauthorized) {
		c.dropToken()
		err = c.graphqlOnce(ctx, query, vars, out)
	}
	return err
}

func (c *ghClient) graphqlOnce(ctx context.Context, query string, vars map[string]any, out any) error {
	tok, err := c.currentToken()
	if err != nil {
		return err
	}
	body, err := json.Marshal(map[string]any{"query": query, "variables": vars})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/graphql", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+tok)
	c.mu.Lock()
	until := c.blockedUntil
	c.mu.Unlock()
	if time.Now().Before(until) {
		return fmt.Errorf("%w until %s", errGHRateLimited, until.Format("15:04:05"))
	}
	res, err := c.http.Do(req)
	if err != nil {
		c.http.CloseIdleConnections()
		return err
	}
	defer res.Body.Close()
	if until, ok := ghRateLimitUntil(res, time.Now()); ok {
		c.block(until)
		if res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusTooManyRequests {
			return fmt.Errorf("%w until %s", errGHRateLimited, until.Format("15:04:05"))
		}
	}
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return errGHUnauthorized
	default:
		snippet, _ := io.ReadAll(io.LimitReader(res.Body, 200))
		return fmt.Errorf("github graphql: HTTP %d: %s", res.StatusCode, strings.TrimSpace(string(snippet)))
	}
	var env struct {
		Data   json.RawMessage `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := json.NewDecoder(res.Body).Decode(&env); err != nil {
		return fmt.Errorf("github graphql: %w", err)
	}
	if len(env.Data) > 0 && string(env.Data) != "null" {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return err
		}
	}
	if len(env.Errors) > 0 {
		return fmt.Errorf("github graphql: %s", env.Errors[0].Message)
	}
	return nil
}

var errGHRateLimited = errors.New("github: rate limited")

const (
	ghRateFloor        = 200
	ghSecondaryBackoff = time.Minute
)

func ghRateLimitUntil(res *http.Response, now time.Time) (time.Time, bool) {
	if s := res.Header.Get("Retry-After"); s != "" {
		if secs, err := strconv.Atoi(s); err == nil {
			return now.Add(time.Duration(secs) * time.Second), true
		}
	}
	remaining, err := strconv.Atoi(res.Header.Get("X-RateLimit-Remaining"))
	if err != nil || remaining >= ghRateFloor {
		if res.StatusCode == http.StatusTooManyRequests {
			return now.Add(ghSecondaryBackoff), true
		}
		return time.Time{}, false
	}
	reset, err := strconv.ParseInt(res.Header.Get("X-RateLimit-Reset"), 10, 64)
	if err != nil {
		return now.Add(ghSecondaryBackoff), true
	}
	return time.Unix(reset, 0), true
}

func (c *ghClient) block(until time.Time) {
	c.mu.Lock()
	extend := until.After(c.blockedUntil)
	if extend {
		c.blockedUntil = until
	}
	c.mu.Unlock()
	if extend {
		fmt.Fprintf(os.Stderr, "[%s] gh: rate limit, pausing requests until %s\n", time.Now().Format("15:04:05"), until.Format("15:04:05"))
	}
}

func (c *ghClient) store(path string, h http.Header, body []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.cache[path]
	if entry == nil {
		entry = &ghCondEntry{}
		c.cache[path] = entry
	}
	if tag := h.Get("ETag"); tag != "" {
		etags := []string{tag}
		for _, old := range entry.etags {
			if old != tag && len(etags) < 2 {
				etags = append(etags, old)
			}
		}
		entry.etags = etags
	}
	entry.lastMod = h.Get("Last-Modified")
	entry.body = body
	entry.used = time.Now()
}

func (c *ghClient) evictUnused(olderThan time.Duration) {
	cutoff := time.Now().Add(-olderThan)
	c.mu.Lock()
	for k, e := range c.cache {
		if e.used.Before(cutoff) {
			delete(c.cache, k)
		}
	}
	c.mu.Unlock()
}

func pollIntervalHeader(h http.Header) time.Duration {
	n, err := strconv.Atoi(h.Get("X-Poll-Interval"))
	if err != nil || n <= 0 {
		return 0
	}
	return time.Duration(n) * time.Second
}
