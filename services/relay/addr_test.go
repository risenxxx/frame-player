package main

import (
	"net/http/httptest"
	"testing"
)

func TestAddrOf(t *testing.T) {
	const key = "s3cret"
	cases := []struct {
		name    string
		trust   string
		mirror  string
		headers map[string][]string
		want    string
	}{
		{name: "nothing trusted ignores every header", headers: map[string][]string{
			"X-Forwarded-For": {"1.1.1.1"}, "Cf-Connecting-Ip": {"2.2.2.2"},
			"X-Frame-Player-Visitor-Ip": {"3.3.3.3"}, "X-Frame-Player-Mirror-Key": {key},
		}, want: "192.0.2.1"},
		{name: "forwarded takes the last entry, not the client's", trust: "1",
			headers: map[string][]string{"X-Forwarded-For": {"6.6.6.6, 5.5.5.5"}}, want: "5.5.5.5"},
		{name: "forwarded across repeated headers", trust: "1",
			headers: map[string][]string{"X-Forwarded-For": {"6.6.6.6", "5.5.5.5"}}, want: "5.5.5.5"},
		{name: "forwarded junk falls back to the connection", trust: "1",
			headers: map[string][]string{"X-Forwarded-For": {"evil"}}, want: "192.0.2.1"},
		{name: "forwarded ignores CF-Connecting-IP", trust: "1",
			headers: map[string][]string{"Cf-Connecting-Ip": {"2.2.2.2"}}, want: "192.0.2.1"},
		{name: "cloudflare reads CF-Connecting-IP", trust: "cloudflare",
			headers: map[string][]string{"Cf-Connecting-Ip": {"2001:db8::1"}, "X-Forwarded-For": {"6.6.6.6, 7.7.7.7"}}, want: "2001:db8::1"},
		{name: "cloudflare without its header is the connection", trust: "cloudflare",
			headers: map[string][]string{"X-Forwarded-For": {"6.6.6.6"}}, want: "192.0.2.1"},
		{name: "mirror with the key names the visitor", trust: "cloudflare", mirror: key,
			headers: map[string][]string{
				"Cf-Connecting-Ip": {"9.9.9.9"}, "X-Frame-Player-Visitor-Ip": {"3.3.3.3"}, "X-Frame-Player-Mirror-Key": {key},
			}, want: "3.3.3.3"},
		{name: "mirror with a wrong key is ignored", trust: "cloudflare", mirror: key,
			headers: map[string][]string{
				"Cf-Connecting-Ip": {"9.9.9.9"}, "X-Frame-Player-Visitor-Ip": {"3.3.3.3"}, "X-Frame-Player-Mirror-Key": {"guess"},
			}, want: "9.9.9.9"},
		{name: "mirror key unset ignores the mirror's headers", trust: "cloudflare",
			headers: map[string][]string{
				"Cf-Connecting-Ip": {"9.9.9.9"}, "X-Frame-Player-Visitor-Ip": {"3.3.3.3"}, "X-Frame-Player-Mirror-Key": {""},
			}, want: "9.9.9.9"},
		{name: "mirror without a usable visitor falls through", trust: "cloudflare", mirror: key,
			headers: map[string][]string{
				"Cf-Connecting-Ip": {"9.9.9.9"}, "X-Frame-Player-Visitor-Ip": {"nope"}, "X-Frame-Player-Mirror-Key": {key},
			}, want: "9.9.9.9"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := defaultConfig()
			cfg.TrustProxy = c.trust
			cfg.MirrorKey = c.mirror
			s := &server{cfg: cfg}
			r := httptest.NewRequest("GET", "/ws", nil)
			r.RemoteAddr = "192.0.2.1:5555"
			for k, vs := range c.headers {
				for _, v := range vs {
					r.Header.Add(k, v)
				}
			}
			if got := s.addrOf(r); got != c.want {
				t.Fatalf("addrOf = %q, want %q", got, c.want)
			}
		})
	}
}
