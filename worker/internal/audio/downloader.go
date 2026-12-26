package audio

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

const (
	maxRedirects = 5
	userAgent    = "giga-vox-worker/2.0"
)

// Typed error categories for mapping to Unified Contracts task_failed codes.
var (
	ErrSSRFBlocked  = errors.New("ssrf_blocked")
	ErrFileTooLarge = errors.New("file_too_large")
	ErrDownload     = errors.New("download_failed")
)

var (
	alwaysBlockedPrefixes = mustParsePrefixes(
		"0.0.0.0/8",       // Unspecified / "this network"
		"169.254.0.0/16",  // IPv4 link-local / cloud metadata
		"224.0.0.0/4",     // IPv4 multicast
		"255.255.255.255/32",
		"::/128",          // IPv6 unspecified
		"fe80::/10",       // IPv6 link-local
		"ff00::/8",        // IPv6 multicast
	)
	privatePrefixes = mustParsePrefixes(
		"10.0.0.0/8",      // RFC1918
		"172.16.0.0/12",   // RFC1918
		"192.168.0.0/16",  // RFC1918
		"127.0.0.0/8",     // Loopback
		"100.64.0.0/10",   // CGNAT (RFC6598)
		"192.0.0.0/24",    // IETF protocol assignments
		"192.0.2.0/24",    // TEST-NET-1
		"198.18.0.0/15",   // Benchmarking
		"198.51.100.0/24", // TEST-NET-2
		"203.0.113.0/24",  // TEST-NET-3
		"240.0.0.0/4",     // Reserved
		"::1/128",         // IPv6 loopback
		"fc00::/7",        // IPv6 ULA
		"100::/64",        // IPv6 discard-only
	)
)

func mustParsePrefixes(cidrs ...string) []netip.Prefix {
	out := make([]netip.Prefix, 0, len(cidrs))
	for _, c := range cidrs {
		out = append(out, netip.MustParsePrefix(c))
	}
	return out
}

// HostResolver abstracts DNS resolution for testing anti-DNS-rebinding logic.
type HostResolver interface {
	LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
}

// DownloaderConfig controls SSRF policy, limits, and Master auth.
type DownloaderConfig struct {
	AllowPrivate bool
	AllowedHosts []string
	MasterHosts  []string
	NodeToken    string
	MaxBytes     int64
	Timeout      time.Duration
	TempDir      string
	Resolver     HostResolver
}

// Downloader performs SSRF-hardened, size-bounded audio downloads.
type Downloader struct {
	cfg          DownloaderConfig
	masterHosts  map[string]struct{}
	allowedHosts []string
	resolver     HostResolver
}

// NewDownloader creates a Downloader with pre-normalized host sets.
func NewDownloader(cfg DownloaderConfig) *Downloader {
	masterSet := make(map[string]struct{}, len(cfg.MasterHosts))
	for _, h := range cfg.MasterHosts {
		h = strings.ToLower(strings.TrimSpace(h))
		if h != "" {
			masterSet[h] = struct{}{}
		}
	}
	allowed := make([]string, 0, len(cfg.AllowedHosts))
	for _, h := range cfg.AllowedHosts {
		h = strings.ToLower(strings.TrimSpace(h))
		if h != "" {
			allowed = append(allowed, h)
		}
	}
	res := cfg.Resolver
	if res == nil {
		res = net.DefaultResolver
	}
	if cfg.MaxBytes <= 0 {
		cfg.MaxBytes = 200 * 1024 * 1024
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 120 * time.Second
	}
	return &Downloader{
		cfg:          cfg,
		masterHosts:  masterSet,
		allowedHosts: allowed,
		resolver:     res,
	}
}

// Download fetches rawURL to a temporary file on disk, enforcing SSRF, redirect, and size limits.
// The caller is responsible for removing the returned file path when done.
// On any error, no temporary file is left behind.
func (d *Downloader) Download(ctx context.Context, rawURL string, authRequired bool) (string, int64, error) {
	parsedURL, err := d.validateURL(rawURL)
	if err != nil {
		return "", 0, err
	}

	dlCtx, cancel := context.WithTimeout(ctx, d.cfg.Timeout)
	defer cancel()

	client := d.newHTTPClient(authRequired, parsedURL.Scheme)

	req, err := http.NewRequestWithContext(dlCtx, http.MethodGet, parsedURL.String(), nil)
	if err != nil {
		return "", 0, fmt.Errorf("%w: build request: %v", ErrDownload, err)
	}
	req.Header.Set("User-Agent", userAgent)
	if authRequired && d.isMasterHost(parsedURL.Hostname()) && d.cfg.NodeToken != "" {
		req.Header.Set("Authorization", "Bearer "+d.cfg.NodeToken)
	}

	resp, err := client.Do(req)
	if err != nil {
		if errors.Is(err, ErrSSRFBlocked) {
			return "", 0, err
		}
		return "", 0, fmt.Errorf("%w: %v", ErrDownload, err)
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", 0, fmt.Errorf("%w: unexpected HTTP status %d", ErrDownload, resp.StatusCode)
	}

	if resp.ContentLength > d.cfg.MaxBytes {
		return "", 0, fmt.Errorf("%w: content-length %d exceeds limit %d bytes", ErrFileTooLarge, resp.ContentLength, d.cfg.MaxBytes)
	}

	ext := sanitizeExt(filepath.Ext(parsedURL.Path))
	tmpFile, err := os.CreateTemp(d.cfg.TempDir, "gigavox-audio-*"+ext)
	if err != nil {
		return "", 0, fmt.Errorf("%w: create temp file: %v", ErrDownload, err)
	}
	tmpPath := tmpFile.Name()
	keepFile := false
	defer func() {
		_ = tmpFile.Close()
		if !keepFile {
			_ = os.Remove(tmpPath)
		}
	}()

	limited := io.LimitReader(resp.Body, d.cfg.MaxBytes+1)
	written, err := io.Copy(tmpFile, limited)
	if err != nil {
		return "", 0, fmt.Errorf("%w: read body: %v", ErrDownload, err)
	}
	if written > d.cfg.MaxBytes {
		return "", 0, fmt.Errorf("%w: downloaded size exceeds limit %d bytes", ErrFileTooLarge, d.cfg.MaxBytes)
	}
	if written == 0 {
		return "", 0, fmt.Errorf("%w: downloaded audio file is empty", ErrDownload)
	}
	if err := tmpFile.Close(); err != nil {
		return "", 0, fmt.Errorf("%w: close temp file: %v", ErrDownload, err)
	}

	keepFile = true
	return tmpPath, written, nil
}

func (d *Downloader) newHTTPClient(authRequired bool, initialScheme string) *http.Client {
	transport := &http.Transport{
		Proxy:                 nil, // Never bypass SSRF controls via HTTP_PROXY
		ForceAttemptHTTP2:     false,
		MaxIdleConns:          4,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   15 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
		DialContext:           d.safeDialContext,
	}

	return &http.Client{
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) > maxRedirects {
				return fmt.Errorf("%w: exceeded maximum redirects (%d)", ErrSSRFBlocked, maxRedirects)
			}
			if req.Response != nil && strings.TrimSpace(req.Response.Header.Get("Location")) == "" {
				return fmt.Errorf("%w: redirect missing Location header", ErrSSRFBlocked)
			}
			if _, err := d.validateURL(req.URL.String()); err != nil {
				return err
			}
			// Never leak NODE_TOKEN to non-master hosts or on HTTPS -> HTTP downgrade.
			sameOrUpgraded := !(strings.EqualFold(initialScheme, "https") && strings.EqualFold(req.URL.Scheme, "http"))
			if authRequired && d.isMasterHost(req.URL.Hostname()) && sameOrUpgraded && d.cfg.NodeToken != "" {
				req.Header.Set("Authorization", "Bearer "+d.cfg.NodeToken)
			} else {
				req.Header.Del("Authorization")
			}
			return nil
		},
	}
}

func (d *Downloader) safeDialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid dial address %q", ErrSSRFBlocked, addr)
	}
	hostLower := strings.ToLower(strings.TrimSpace(host))
	isMaster := d.isMasterHost(hostLower)

	if err := d.checkHostAllowlist(hostLower, isMaster); err != nil {
		return nil, err
	}

	var addrs []netip.Addr
	if parsedIP, err := netip.ParseAddr(hostLower); err == nil {
		addrs = []netip.Addr{parsedIP.Unmap()}
	} else {
		resolved, err := d.resolver.LookupIPAddr(ctx, hostLower)
		if err != nil {
			return nil, fmt.Errorf("%w: DNS lookup failed for %q: %v", ErrDownload, hostLower, err)
		}
		if len(resolved) == 0 {
			return nil, fmt.Errorf("%w: DNS returned no addresses for %q", ErrSSRFBlocked, hostLower)
		}
		addrs = make([]netip.Addr, 0, len(resolved))
		for _, ipAddr := range resolved {
			a, ok := netip.AddrFromSlice(ipAddr.IP)
			if !ok {
				continue
			}
			addrs = append(addrs, a.Unmap())
		}
	}

	if len(addrs) == 0 {
		return nil, fmt.Errorf("%w: no valid IP addresses for %q", ErrSSRFBlocked, hostLower)
	}

	// Validate ALL resolved IPs first so a dual-record DNS response cannot sneak past SSRF checks.
	for _, ip := range addrs {
		if err := ValidateIP(ip, isMaster, d.cfg.AllowPrivate); err != nil {
			return nil, err
		}
	}

	dialer := &net.Dialer{
		Timeout:   15 * time.Second,
		KeepAlive: 30 * time.Second,
		Control: func(_, address string, _ syscall.RawConn) error {
			dialHost, _, splitErr := net.SplitHostPort(address)
			if splitErr != nil {
				return fmt.Errorf("%w: invalid socket address %q", ErrSSRFBlocked, address)
			}
			ip, parseErr := netip.ParseAddr(dialHost)
			if parseErr != nil {
				return fmt.Errorf("%w: non-IP socket address %q", ErrSSRFBlocked, dialHost)
			}
			return ValidateIP(ip.Unmap(), isMaster, d.cfg.AllowPrivate)
		},
	}

	// Dial the exact validated IP literal (eliminates DNS rebinding / TOCTOU).
	var lastErr error
	for _, ip := range addrs {
		target := net.JoinHostPort(ip.String(), port)
		conn, dialErr := dialer.DialContext(ctx, network, target)
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

func (d *Downloader) validateURL(rawURL string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil {
		return nil, fmt.Errorf("%w: invalid URL: %v", ErrSSRFBlocked, err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, fmt.Errorf("%w: unsupported URL scheme %q", ErrSSRFBlocked, u.Scheme)
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return nil, fmt.Errorf("%w: URL missing host", ErrSSRFBlocked)
	}
	isMaster := d.isMasterHost(host)
	if err := d.checkHostAllowlist(host, isMaster); err != nil {
		return nil, err
	}
	if ip, err := netip.ParseAddr(host); err == nil {
		if err := ValidateIP(ip.Unmap(), isMaster, d.cfg.AllowPrivate); err != nil {
			return nil, err
		}
	}
	return u, nil
}

func (d *Downloader) isMasterHost(host string) bool {
	_, ok := d.masterHosts[strings.ToLower(strings.TrimSpace(host))]
	return ok
}

func (d *Downloader) checkHostAllowlist(host string, isMaster bool) error {
	if len(d.allowedHosts) == 0 || isMaster {
		return nil
	}
	for _, pattern := range d.allowedHosts {
		if pattern == host {
			return nil
		}
		if strings.HasPrefix(pattern, "*.") {
			suffix := pattern[1:] // ".example.com"
			if strings.HasSuffix(host, suffix) && len(host) > len(suffix) {
				return nil
			}
		} else if strings.HasPrefix(pattern, ".") {
			if strings.HasSuffix(host, pattern) && len(host) > len(pattern) {
				return nil
			}
		}
	}
	return fmt.Errorf("%w: host %q is not in AUDIO_URL_ALLOWED_HOSTS", ErrSSRFBlocked, host)
}

// ValidateIP checks an IP address against SSRF rules.
func ValidateIP(ip netip.Addr, isMasterHost bool, allowPrivate bool) error {
	ip = ip.Unmap()
	if !ip.IsValid() {
		return fmt.Errorf("%w: invalid IP address", ErrSSRFBlocked)
	}
	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsInterfaceLocalMulticast() {
		return fmt.Errorf("%w: blocked address %s", ErrSSRFBlocked, ip.String())
	}
	for _, p := range alwaysBlockedPrefixes {
		if p.Contains(ip) {
			return fmt.Errorf("%w: blocked metadata/link-local/unspecified address %s", ErrSSRFBlocked, ip.String())
		}
	}
	if allowPrivate || isMasterHost {
		return nil
	}
	if ip.IsLoopback() || ip.IsPrivate() {
		return fmt.Errorf("%w: private/loopback address %s blocked", ErrSSRFBlocked, ip.String())
	}
	for _, p := range privatePrefixes {
		if p.Contains(ip) {
			return fmt.Errorf("%w: private/reserved address %s blocked", ErrSSRFBlocked, ip.String())
		}
	}
	return nil
}

func sanitizeExt(ext string) string {
	ext = strings.ToLower(strings.TrimSpace(ext))
	if len(ext) == 0 || len(ext) > 10 || ext[0] != '.' {
		return ".bin"
	}
	for i := 1; i < len(ext); i++ {
		c := ext[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
			return ".bin"
		}
	}
	return ext
}
