package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const (
	callbackURL  = "http://localhost:53789/callback"
	callbackHost = "127.0.0.1:53789"
	authorizeURL = "https://db.lua.tools/auth/v1/authorize"
	pkceURL      = "https://db.lua.tools/auth/v1/token?grant_type=pkce"
	redeemURL    = "https://lua.tools/api/auth/code/redeem"
	verifyURL    = "https://db.lua.tools/auth/v1/verify"
	anonKey      = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3NzYwMzkzNzYsImV4cCI6MTg5MzQ1NjAwMCwicm9sZSI6ImFub24iLCJpc3MiOiJzdXBhYmFzZSJ9.f_-K38u3odjltP-g_67FVmG32Vg-_-k-lNBvIaVUVBM"
)

type Session struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int64  `json:"expires_in"`
	ExpiresAt    int64  `json:"expires_at"`
}

type AuthOperation struct {
	State        string `json:"state"`
	Message      string `json:"message"`
	AuthorizeURL string `json:"authorize_url,omitempty"`
	UpdatedAt    int64  `json:"updated_at"`
}

type Budget struct {
	Used  int `json:"used"`
	Limit int `json:"limit"`
}

type Status struct {
	AuthState        string            `json:"auth_state"`
	Operation        string            `json:"operation"`
	Message          string            `json:"message"`
	ExpiresAt        int64             `json:"expires_at"`
	RefreshAvailable bool              `json:"refresh_available"`
	Budget           map[string]Budget `json:"budget"`
}

func home() string {
	if value := strings.TrimSpace(os.Getenv("HOME")); value != "" {
		return value
	}
	if value, err := os.UserHomeDir(); err == nil && value != "" {
		return value
	}
	return "."
}

func xdgPath(variable, fallback string) string {
	value := strings.TrimSpace(os.Getenv(variable))
	if filepath.IsAbs(value) {
		return filepath.Clean(value)
	}
	return filepath.Join(home(), fallback)
}

func statePath() string {
	return filepath.Join(xdgPath("XDG_DATA_HOME", ".local/share"), "stm", "state.json")
}

func budgetPath() string {
	return filepath.Join(xdgPath("XDG_STATE_HOME", ".local/state"), "stm", "cache", "refresh_budget.json")
}

func cacheDir() string {
	return filepath.Join(xdgPath("XDG_CACHE_HOME", ".cache"), "stm-m")
}

func operationPath() string {
	return filepath.Join(cacheDir(), "luatools-auth-status.json")
}

func writeJSONAtomic(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".stm-m-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer os.Remove(tmpName)
	if err := tmp.Chmod(0600); err != nil {
		tmp.Close()
		return err
	}
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	if dirHandle, err := os.Open(dir); err == nil {
		_ = dirHandle.Sync()
		_ = dirHandle.Close()
	}
	return nil
}

func setOperation(state, message, authorizeURL string) {
	_ = writeJSONAtomic(operationPath(), AuthOperation{
		State: state, Message: message, AuthorizeURL: authorizeURL, UpdatedAt: time.Now().Unix(),
	})
}

func postJSON(endpoint string, body any, withAPIKey bool, output any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(string(data)))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if withAPIKey {
		req.Header.Set("apikey", anonKey)
	}
	response, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	content, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return err
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var details map[string]any
		_ = json.Unmarshal(content, &details)
		for _, key := range []string{"msg", "message", "error_description", "error", "error_code"} {
			if message, ok := details[key].(string); ok && message != "" {
				return fmt.Errorf("HTTP %d: %s", response.StatusCode, message)
			}
		}
		return fmt.Errorf("HTTP %d: request rejected", response.StatusCode)
	}
	if err := json.Unmarshal(content, output); err != nil {
		return fmt.Errorf("invalid server response: %w", err)
	}
	return nil
}

func normalizeSession(session Session) (Session, error) {
	session.AccessToken = strings.TrimSpace(session.AccessToken)
	session.RefreshToken = strings.TrimSpace(session.RefreshToken)
	if session.AccessToken == "" {
		return session, errors.New("lua.tools did not return an access token")
	}
	if session.RefreshToken == "" {
		return session, errors.New("lua.tools did not return a refresh token")
	}
	if session.ExpiresAt <= 0 && session.ExpiresIn > 0 {
		session.ExpiresAt = time.Now().Unix() + session.ExpiresIn
	}
	return session, nil
}

func extractSession(response map[string]json.RawMessage) (Session, error) {
	fields := response
	if nested, ok := response["session"]; ok {
		var candidate map[string]json.RawMessage
		if json.Unmarshal(nested, &candidate) == nil && candidate != nil {
			fields = candidate
		}
	}
	data, err := json.Marshal(fields)
	if err != nil {
		return Session{}, err
	}
	var session Session
	if err := json.Unmarshal(data, &session); err != nil {
		return Session{}, err
	}
	return normalizeSession(session)
}

// STM owns this JSON file. Only update the three lua.tools properties and
// preserve all unrelated settings. The lock coordinates STM-M helper writes;
// STM itself does not currently participate in this lock.
func saveSession(session Session) error {
	session, err := normalizeSession(session)
	if err != nil {
		return err
	}
	path := statePath()
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	lock, err := os.OpenFile(path+".stm-m.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)

	state := make(map[string]json.RawMessage)
	data, err := os.ReadFile(path)
	if err == nil {
		if err := json.Unmarshal(data, &state); err != nil {
			return fmt.Errorf("STM state file contains invalid JSON: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	access, _ := json.Marshal(session.AccessToken)
	refresh, _ := json.Marshal(session.RefreshToken)
	expires, _ := json.Marshal(session.ExpiresAt)
	state["luatools_token"] = access
	state["luatools_refresh_token"] = refresh
	state["luatools_expires_at"] = expires
	return writeJSONAtomic(path, state)
}

func newVerifier() (string, error) {
	bytes := make([]byte, 48)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(bytes), nil
}

func openBrowser(rawURL string) error {
	for _, candidate := range []string{"xdg-open", "gio", "open"} {
		path, err := exec.LookPath(candidate)
		if err != nil {
			continue
		}
		args := []string{rawURL}
		if candidate == "gio" {
			args = []string{"open", rawURL}
		}
		command := exec.Command(path, args...)
		command.Stdout, command.Stderr = io.Discard, io.Discard
		if err := command.Start(); err == nil {
			go command.Wait()
			return nil
		}
	}
	return errors.New("could not find a working xdg-open, gio, or open browser launcher")
}

func exchangePKCE(code, verifier string) (Session, error) {
	var response map[string]json.RawMessage
	if err := postJSON(pkceURL, map[string]string{
		"auth_code": code, "code_verifier": verifier,
	}, true, &response); err != nil {
		return Session{}, err
	}
	return extractSession(response)
}

func login() error {
	verifier, err := newVerifier()
	if err != nil {
		return err
	}
	hash := sha256.Sum256([]byte(verifier))
	challenge := base64.RawURLEncoding.EncodeToString(hash[:])
	parsed, err := url.Parse(authorizeURL)
	if err != nil {
		return err
	}
	query := parsed.Query()
	query.Set("provider", "discord")
	query.Set("redirect_to", callbackURL)
	query.Set("code_challenge", challenge)
	query.Set("code_challenge_method", "s256")
	parsed.RawQuery = query.Encode()

	listener, err := net.Listen("tcp", callbackHost)
	if err != nil {
		return fmt.Errorf("could not start local sign-in listener on port 53789: %w", err)
	}
	defer listener.Close()

	callback := make(chan struct {
		code string
		err  error
	}, 1)
	mux := http.NewServeMux()
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	mux.HandleFunc("/callback", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			http.Error(w, "Unsupported request method.", http.StatusMethodNotAllowed)
			return
		}
		if message := r.URL.Query().Get("error_description"); message != "" {
			http.Error(w, "Sign-in failed. You can close this tab and return to STM-M.", http.StatusBadRequest)
			select {
			case callback <- struct {
				code string
				err  error
			}{"", errors.New(message)}:
			default:
			}
			return
		}
		if message := r.URL.Query().Get("error"); message != "" {
			http.Error(w, "Sign-in failed. You can close this tab and return to STM-M.", http.StatusBadRequest)
			select {
			case callback <- struct {
				code string
				err  error
			}{"", errors.New(message)}:
			default:
			}
			return
		}
		code := r.URL.Query().Get("code")
		if code == "" {
			http.Error(w, "Missing authorization code.", http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, "<!doctype html><html><body><h2>Signed in</h2><p>You can close this tab and return to STM-M.</p></body></html>")
		select {
		case callback <- struct {
			code string
			err  error
		}{code, nil}:
		default:
		}
	})

	serverDone := make(chan struct{})
	go func() { defer close(serverDone); _ = server.Serve(listener) }()
	defer func() { _ = server.Close(); <-serverDone }()

	setOperation("waiting", "Waiting for Discord sign-in in your browser.", parsed.String())
	if err := openBrowser(parsed.String()); err != nil {
		return err
	}

	var result struct {
		code string
		err  error
	}
	select {
	case result = <-callback:
	case <-time.After(5 * time.Minute):
		return errors.New("Discord sign-in timed out after five minutes")
	}
	if result.err != nil {
		return result.err
	}
	setOperation("exchanging", "Discord sign-in received. Completing lua.tools authentication.", "")
	session, err := exchangePKCE(result.code, verifier)
	if err != nil {
		return err
	}
	if err := saveSession(session); err != nil {
		return fmt.Errorf("authenticated, but could not save the STM session: %w", err)
	}
	setOperation("success", "lua.tools account connected successfully.", "")
	return nil
}

func connectCode() error {
	input, err := io.ReadAll(io.LimitReader(os.Stdin, 128))
	if err != nil {
		return err
	}
	code := strings.ToUpper(strings.TrimSpace(string(input)))
	if len([]rune(code)) != 6 {
		return errors.New("connect code must contain exactly six characters")
	}
	setOperation("exchanging", "Redeeming lua.tools connect code.", "")
	var redeemed struct {
		Token string `json:"token"`
	}
	if err := postJSON(redeemURL, map[string]string{"code": code}, false, &redeemed); err != nil {
		return err
	}
	if redeemed.Token == "" {
		return errors.New("lua.tools did not return a connect token")
	}
	var response map[string]json.RawMessage
	if err := postJSON(verifyURL, map[string]string{
		"type": "magiclink", "token_hash": redeemed.Token,
	}, true, &response); err != nil {
		return err
	}
	session, err := extractSession(response)
	if err != nil {
		return err
	}
	if err := saveSession(session); err != nil {
		return fmt.Errorf("authenticated, but could not save the STM session: %w", err)
	}
	setOperation("success", "lua.tools account connected successfully.", "")
	return nil
}

func removeSession() error {
	path := statePath()
	lock, err := os.OpenFile(path+".stm-m.lock", os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX); err != nil {
		return err
	}
	defer syscall.Flock(int(lock.Fd()), syscall.LOCK_UN)

	state := make(map[string]json.RawMessage)
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return fmt.Errorf("STM state file contains invalid JSON: %w", err)
	}
	delete(state, "luatools_token")
	delete(state, "luatools_refresh_token")
	delete(state, "luatools_expires_at")
	return writeJSONAtomic(path, state)
}

func readBudget() map[string]Budget {
	budgets := map[string]Budget{
		"hubcap":   {Used: 0, Limit: 20},
		"luatools": {Used: 0, Limit: 20},
		"ryuu":     {Used: 0, Limit: 40},
	}
	data, err := os.ReadFile(budgetPath())
	if err != nil {
		return budgets
	}
	var file struct {
		Date   string         `json:"date"`
		Counts map[string]int `json:"counts"`
	}
	if json.Unmarshal(data, &file) != nil || file.Date != time.Now().Format("2006-01-02") {
		return budgets
	}
	for provider, budget := range budgets {
		if count, ok := file.Counts[provider]; ok {
			budget.Used = count
			budgets[provider] = budget
		}
	}
	return budgets
}

func readOperation() AuthOperation {
	var operation AuthOperation
	data, err := os.ReadFile(operationPath())
	if err == nil {
		_ = json.Unmarshal(data, &operation)
	}
	if operation.UpdatedAt > 0 && time.Now().Unix()-operation.UpdatedAt > 600 {
		operation = AuthOperation{}
	}
	return operation
}

func readStatus() Status {
	status := Status{AuthState: "not_configured", Budget: readBudget()}
	operation := readOperation()
	status.Operation, status.Message = operation.State, operation.Message
	data, err := os.ReadFile(statePath())
	if err != nil {
		return status
	}
	var state struct {
		AccessToken  string `json:"luatools_token"`
		RefreshToken string `json:"luatools_refresh_token"`
		ExpiresAt    int64  `json:"luatools_expires_at"`
	}
	if json.Unmarshal(data, &state) != nil {
		status.AuthState = "unknown"
		return status
	}
	if state.AccessToken == "" {
		return status
	}
	status.ExpiresAt = state.ExpiresAt
	status.RefreshAvailable = state.RefreshToken != ""
	if state.ExpiresAt > 0 && state.ExpiresAt <= time.Now().Unix() {
		if status.RefreshAvailable {
			status.AuthState = "refreshable"
		} else {
			status.AuthState = "expired"
		}
	} else {
		status.AuthState = "connected"
	}
	return status
}

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: stm-m-luatools-auth login|code|status|logout")
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "login":
		err = login()
	case "code":
		err = connectCode()
	case "status":
		err = json.NewEncoder(os.Stdout).Encode(readStatus())
	case "logout":
		err = removeSession()
		if err == nil {
			setOperation("disconnected", "lua.tools account disconnected.", "")
		}
	default:
		fmt.Fprintln(os.Stderr, "unknown command")
		os.Exit(2)
	}
	if err != nil {
		setOperation("error", err.Error(), "")
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
