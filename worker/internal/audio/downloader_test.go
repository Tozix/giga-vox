package audio

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type staticResolver struct {
	records map[string][]string
}

func (r staticResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	ips, ok := r.records[strings.ToLower(host)]
	if !ok {
		return nil, &net.DNSError{Err: "no such host", Name: host}
	}
	out := make([]net.IPAddr, 0, len(ips))
	for _, s := range ips {
		out = append(out, net.IPAddr{IP: net.ParseIP(s)})
	}
	return out, nil
}

func TestValidateIPRules(t *testing.T) {
	alwaysBlocked := []string{
		"169.254.169.254",
		"169.254.0.1",
		"fe80::1",
		"0.0.0.0",
		"0.1.2.3",
		"::",
		"224.0.0.1",
		"ff02::1",
		"255.255.255.255",
	}
	for _, raw := range alwaysBlocked {
		ip := netip.MustParseAddr(raw)
		for _, allowPriv := range []bool{false, true} {
			for _, isMaster := range []bool{false, true} {
				if err := ValidateIP(ip, isMaster, allowPriv); !errors.Is(err, ErrSSRFBlocked) {
					t.Errorf("IP %s (master=%v, allowPriv=%v) should ALWAYS be blocked, got %v", raw, isMaster, allowPriv, err)
				}
			}
		}
	}

	privateIPs := []string{"127.0.0.1", "::1", "10.0.0.5", "172.16.0.10", "192.168.1.50", "100.64.0.1", "fc00::1"}
	for _, raw := range privateIPs {
		ip := netip.MustParseAddr(raw)
		if err := ValidateIP(ip, false, false); !errors.Is(err, ErrSSRFBlocked) {
			t.Errorf("private IP %s should be blocked when allowPrivate=false & !master", raw)
		}
		if err := ValidateIP(ip, true, false); err != nil {
			t.Errorf("private IP %s should be allowed for Master host, got %v", raw, err)
		}
		if err := ValidateIP(ip, false, true); err != nil {
			t.Errorf("private IP %s should be allowed when allowPrivate=true, got %v", raw, err)
		}
	}

	pub := netip.MustParseAddr("93.184.216.34")
	if err := ValidateIP(pub, false, false); err != nil {
		t.Errorf("public IP should be allowed, got %v", err)
	}
}

func TestDownloaderMasterAutoAllowAndBearerAuth(t *testing.T) {
	var seenAuth atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenAuth.Store(r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("fake-audio-bytes"))
	}))
	defer srv.Close()

	tmpDir := t.TempDir()
	dl := NewDownloader(DownloaderConfig{
		AllowPrivate: false,
		MasterHosts:  []string{"127.0.0.1"},
		NodeToken:    "secret_worker_token_12345",
		MaxBytes:     1024,
		Timeout:      5 * time.Second,
		TempDir:      tmpDir,
	})

	path, n, err := dl.Download(context.Background(), srv.URL+"/api/internal/files/abc", true)
	if err != nil {
		t.Fatalf("Master download should succeed with AllowPrivate=false: %v", err)
	}
	defer os.Remove(path)
	if n != 16 {
		t.Fatalf("written = %d, want 16", n)
	}
	if got := seenAuth.Load().(string); got != "Bearer secret_worker_token_12345" {
		t.Fatalf("Authorization = %q, want Bearer token", got)
	}

	// authRequired=false must NOT send Authorization even to Master host.
	path2, _, err := dl.Download(context.Background(), srv.URL+"/public.wav", false)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	defer os.Remove(path2)
	if got := seenAuth.Load().(string); got != "" {
		t.Fatalf("Authorization should be empty when authRequired=false, got %q", got)
	}
}

func TestDownloaderBlocksPrivateAndDNSRebinding(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("should-not-reach"))
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)

	dl := NewDownloader(DownloaderConfig{
		AllowPrivate: false,
		MasterHosts:  []string{"master.internal"},
		MaxBytes:     1024,
		Timeout:      5 * time.Second,
		TempDir:      t.TempDir(),
		Resolver: staticResolver{
			records: map[string][]string{
				"rebind.example.com": {"127.0.0.1"},
				"meta.example.com":   {"169.254.169.254"},
			},
		},
	})

	// Direct loopback blocked
	if _, _, err := dl.Download(context.Background(), srv.URL+"/a.wav", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for direct loopback, got %v", err)
	}

	// DNS resolving to loopback blocked in DialContext
	if _, _, err := dl.Download(context.Background(), "http://rebind.example.com:"+u.Port()+"/a.wav", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for DNS loopback rebind, got %v", err)
	}

	// DNS resolving to cloud metadata blocked in DialContext
	if _, _, err := dl.Download(context.Background(), "http://meta.example.com/latest/meta-data/", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for DNS metadata, got %v", err)
	}
}

func TestDownloaderAllowedHostsAndBearerNotLeakedOnRedirect(t *testing.T) {
	var externalAuth atomic.Value
	externalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		externalAuth.Store(r.Header.Get("Authorization"))
		_, _ = w.Write([]byte("external-audio"))
	}))
	defer externalSrv.Close()
	extURL, _ := url.Parse(externalSrv.URL)

	masterSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://cdn.allowed.test:"+extURL.Port()+"/file.wav", http.StatusFound)
	}))
	defer masterSrv.Close()
	masterURL, _ := url.Parse(masterSrv.URL)

	dl := NewDownloader(DownloaderConfig{
		AllowPrivate: true, // allow local httptest sockets
		MasterHosts:  []string{"master.test"},
		AllowedHosts: []string{"*.allowed.test"},
		NodeToken:    "top_secret_node_token_999",
		MaxBytes:     1024,
		Timeout:      5 * time.Second,
		TempDir:      t.TempDir(),
		Resolver: staticResolver{
			records: map[string][]string{
				"master.test":      {"127.0.0.1"},
				"cdn.allowed.test": {"127.0.0.1"},
				"evil.other.test":  {"127.0.0.1"},
			},
		},
	})

	// Allowed host redirect succeeds, AND Authorization header MUST be stripped!
	path, _, err := dl.Download(context.Background(), "http://master.test:"+masterURL.Port()+"/redir", true)
	if err != nil {
		t.Fatalf("redirect to allowed host failed: %v", err)
	}
	defer os.Remove(path)
	if got := externalAuth.Load().(string); got != "" {
		t.Fatalf("SECURITY BUG: Bearer token leaked on external redirect: %q", got)
	}

	// Non-allowlisted host blocked
	if _, _, err := dl.Download(context.Background(), "http://evil.other.test:"+extURL.Port()+"/x.wav", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked for non-allowlisted host, got %v", err)
	}
}

func TestDownloaderMaxRedirectsAndSizeLimitTempCleanup(t *testing.T) {
	// 1. Too many redirects (>5)
	var hops atomic.Int32
	redirSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := hops.Add(1)
		if h <= 10 {
			http.Redirect(w, r, "/hop", http.StatusFound)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))
	defer redirSrv.Close()

	tmpDir := t.TempDir()
	dl := NewDownloader(DownloaderConfig{
		AllowPrivate: true,
		MaxBytes:     32,
		Timeout:      5 * time.Second,
		TempDir:      tmpDir,
	})

	if _, _, err := dl.Download(context.Background(), redirSrv.URL+"/start", false); !errors.Is(err, ErrSSRFBlocked) {
		t.Fatalf("expected ErrSSRFBlocked on >5 redirects, got %v", err)
	}

	// 2. Streaming body exceeding MaxBytes (chunked, no Content-Length) cleans up temp file
	bigSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		flusher, _ := w.(http.Flusher)
		for i := 0; i < 4; i++ {
			_, _ = w.Write([]byte("0123456789abcdef")) // 64 bytes total > 32 limit
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer bigSrv.Close()

	if _, _, err := dl.Download(context.Background(), bigSrv.URL+"/big.wav", false); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("expected ErrFileTooLarge, got %v", err)
	}

	entries, err := os.ReadDir(tmpDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("expected 0 leftover temp files after ErrFileTooLarge, found %d", len(entries))
	}
}
