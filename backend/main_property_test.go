package main

import (
	"slices"
	"strconv"
	"strings"
	"testing"

	"pgregory.net/rapid"
)

// Property tests for compileOriginMatcher / parseCORSAllowedOrigins
// (openspec change cors-origin-pbt). Expected values never use regexp: wildcard
// patterns are limited to prefix + "*" + suffix and judged by wildRef, exact
// patterns by strings.EqualFold. Generators are ASCII only (design.md 3.).

// Distribution (rapid default 100 trials per property). Minimum count per class
// over 30 runs: empty fill 6, origin fixed part has uppercase 99, uppercase in
// pattern 68, production pattern matches 10 / rejects 13, rejected only because
// of a dot 100, origin has uppercase and differs only in case 96, true prefix
// rejected 18, delete rejected 13, replace rejected 17, only a later pattern
// matches 11, each B-4 replacement kind 11 (question removed) to 19, unmatched (
// 13, unmatched [ 13, ^ inside 7, $ inside 7, backslash and letter 19,
// whitespace-padded element 88, empty element 88, space inside an element 11,
// empty input 34, non-empty all-empty input 42. A review measured 500 runs and
// found lower minima for rare classes: ^ inside 4, $ inside 5, only a later
// pattern matches 5, empty fill 7. All stay above zero, but they are the classes
// closest to the edge.

const (
	prodPrefix = "https://pantry-panel-"
	prodSuffix = "-rictons-projects.vercel.app"
)

// tally counts how often a generator produced each targeted case. rapid has no
// fc.sample, so each property counts inside the closure and requires every
// class to be non-zero after rapid.Check (design.md 5.).
type tally map[string]int

func (c tally) add(name string, cond bool) {
	if _, ok := c[name]; !ok {
		c[name] = 0
	}
	if cond {
		c[name]++
	}
}

func (c tally) require(t *testing.T) {
	t.Helper()
	t.Logf("distribution: %v", map[string]int(c))
	for name, n := range c {
		if n == 0 {
			t.Fatalf("generator never produced the targeted case %q", name)
		}
	}
}

type portMode int

const (
	portAny portMode = iota
	portNone
	portSome
)

// originPat is a generated pattern. wild: pattern = prefix + "*" + suffix.
// exact: pattern = prefix + suffix (no "*").
type originPat struct {
	wild           bool
	prefix, suffix string
	scheme, port   string // port is "" or digits without ":"
	prod           bool
}

func (p originPat) str() string {
	if p.wild {
		return p.prefix + "*" + p.suffix
	}
	return p.prefix + p.suffix
}

// assemble builds an origin that has the pattern's fixed parts around fill.
func (p originPat) assemble(fill string) string {
	return p.prefix + p.fillOrNone(fill) + p.suffix
}

func (p originPat) ref(origin string) bool {
	if p.wild {
		return wildRef(p.prefix, p.suffix, origin)
	}
	return strings.EqualFold(p.prefix+p.suffix, origin)
}

type wildParts struct {
	lenOK, prefixOK, suffixOK bool
	middle                    string
}

func splitWild(prefix, suffix, origin string) wildParts {
	w := wildParts{lenOK: len(origin) >= len(prefix)+len(suffix)}
	if !w.lenOK {
		return w
	}
	lo, lp, ls := strings.ToLower(origin), strings.ToLower(prefix), strings.ToLower(suffix)
	w.prefixOK = strings.HasPrefix(lo, lp)
	w.suffixOK = strings.HasSuffix(lo, ls)
	if w.prefixOK && w.suffixOK {
		w.middle = lo[len(lp) : len(lo)-len(ls)]
	}
	return w
}

func wildRef(prefix, suffix, origin string) bool {
	w := splitWild(prefix, suffix, origin)
	return w.lenOK && w.prefixOK && w.suffixOK && !strings.Contains(w.middle, ".")
}

type fataler interface {
	Fatalf(format string, args ...any)
}

func mustMatcher(t fataler, patterns ...string) func(string) bool {
	m, err := compileOriginMatcher(patterns)
	if err != nil {
		t.Fatalf("compileOriginMatcher(%q) returned an error: %v", patterns, err)
	}
	return m
}

var (
	schemeGen = rapid.SampledFrom([]string{"http", "https"})
	labelGen  = rapid.StringMatching(`[A-Za-z0-9-]{1,8}`)
	fragGen   = rapid.StringMatching(`[A-Za-z0-9-]{0,5}`)
	// printable ASCII except "."; includes "/", ":", "@", "*" and space.
	noDotFillGen = rapid.StringMatching(`[ -\x2d\x2f-~]{0,20}`)
	randomStrGen = rapid.StringMatching(`[ -~]{0,40}`)
)

func drawPort(t *rapid.T, mode portMode) string {
	has := mode == portSome || (mode == portAny && rapid.Bool().Draw(t, "hasPort"))
	if !has {
		return ""
	}
	return strconv.Itoa(rapid.IntRange(1, 65535).Draw(t, "port"))
}

func drawOriginPat(t *rapid.T, wild bool, mode portMode) originPat {
	scheme := schemeGen.Draw(t, "scheme")
	if wild && mode != portSome && rapid.IntRange(0, 5).Draw(t, "useProd") == 0 {
		return originPat{wild: true, prefix: prodPrefix, suffix: prodSuffix, scheme: "https", prod: true}
	}
	port := drawPort(t, mode)
	portStr := ""
	if port != "" {
		portStr = ":" + port
	}
	if !wild {
		labels := rapid.SliceOfN(labelGen, 1, 4).Draw(t, "labels")
		return originPat{prefix: scheme + "://" + strings.Join(labels, "."), suffix: portStr, scheme: scheme, port: port}
	}
	head := rapid.SliceOfN(labelGen, 0, 2).Draw(t, "head")
	a := fragGen.Draw(t, "a")
	b := fragGen.Draw(t, "b")
	tail := rapid.SliceOfN(labelGen, 1, 3).Draw(t, "tail")
	prefix := scheme + "://"
	if len(head) > 0 {
		prefix += strings.Join(head, ".") + "."
	}
	prefix += a
	// The "*" is never in the last label: suffix always holds "." and the TLD.
	suffix := b + "." + strings.Join(tail, ".") + portStr
	return originPat{wild: true, prefix: prefix, suffix: suffix, scheme: scheme, port: port}
}

func drawFlip(t *rapid.T, label, s string) string {
	if s == "" {
		return s
	}
	flips := rapid.SliceOfN(rapid.Bool(), len(s), len(s)).Draw(t, label)
	b := []byte(s)
	for i, f := range flips {
		if !f {
			continue
		}
		switch c := b[i]; {
		case c >= 'a' && c <= 'z':
			b[i] = c - 32
		case c >= 'A' && c <= 'Z':
			b[i] = c + 32
		}
	}
	return string(b)
}

func drawDotted(t *rapid.T, fill string) string {
	n := rapid.IntRange(1, 3).Draw(t, "dots")
	for i := 0; i < n; i++ {
		pos := rapid.IntRange(0, len(fill)).Draw(t, "dotPos")
		fill = fill[:pos] + "." + fill[pos:]
	}
	return fill
}

// drawNearExact returns an origin close to s: one character appended / deleted /
// replaced by a different letter, or (withCase) s with its case flipped.
func drawNearExact(t *rapid.T, s string, withCase bool) (origin, kind string) {
	kinds := []string{"append", "delete", "replace"}
	if withCase {
		kinds = append(kinds, "case")
	}
	kind = rapid.SampledFrom(kinds).Draw(t, "nearKind")
	ch := rapid.StringMatching(`[A-Za-z0-9.:/-]`).Draw(t, "nearChar")
	pos := rapid.IntRange(0, len(s)-1).Draw(t, "nearPos")
	if strings.EqualFold(ch, s[pos:pos+1]) {
		ch = "#" // a case-only replacement would still match; keep it a real miss
	}
	switch kind {
	case "case":
		return drawFlip(t, "flipCase", s), kind
	case "append":
		return s + ch, kind
	case "delete":
		return s[:pos] + s[pos+1:], kind
	default:
		return s[:pos] + ch + s[pos+1:], kind
	}
}

// B-1: "*" never crosses ".".

// wildRef must not slice with a negative range when prefix and suffix overlap
// in origin.
func TestWildRefOverlappingAffixes(t *testing.T) {
	cases := []struct {
		prefix, suffix, origin string
		want                   bool
	}{
		{"https://a", "a.b", "https://a.b", false},
		{"https://a", "a.b", "https://aa.b", true},
		{"https://a", "a.b", "https://a", false},
		{"ab", "ba", "aba", false},
		{"ab", "ba", "abba", true},
	}
	for _, c := range cases {
		if got := wildRef(c.prefix, c.suffix, c.origin); got != c.want {
			t.Errorf("wildRef(%q, %q, %q) = %v, want %v", c.prefix, c.suffix, c.origin, got, c.want)
		}
	}
}

func TestPropertyWildcardMatchesReference(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		p := drawOriginPat(t, true, portAny)
		var origin string
		switch rapid.IntRange(0, 3).Draw(t, "originKind") {
		case 0:
			origin = p.assemble(noDotFillGen.Draw(t, "fill"))
		case 1:
			origin = p.assemble(drawDotted(t, noDotFillGen.Draw(t, "fill")))
		case 2:
			origin = randomStrGen.Draw(t, "random")
		default: // truncated prefix+suffix; overlap is pinned in TestWildRefOverlappingAffixes
			s := p.prefix + p.suffix
			origin = s[:rapid.IntRange(0, len(s)).Draw(t, "cut")]
		}
		m := mustMatcher(t, p.str())
		if got, want := m(origin), p.ref(origin); got != want {
			t.Fatalf("pattern %q origin %q: matcher=%v reference=%v", p.str(), origin, got, want)
		}
	})
}

func TestPropertyWildcardMatchesWithoutDotFill(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		p := drawOriginPat(t, true, portAny)
		fill := noDotFillGen.Draw(t, "fill")
		prefix := drawFlip(t, "flipPrefix", p.prefix)
		suffix := drawFlip(t, "flipSuffix", p.suffix)
		origin := prefix + fill + suffix
		ref := p.ref(origin)
		if !ref {
			t.Fatalf("reference rejects %q for pattern %q", origin, p.str())
		}
		if !mustMatcher(t, p.str())(origin) {
			t.Fatalf("pattern %q should match %q", p.str(), origin)
		}
		c.add("empty fill", fill == "" && ref)
		// uppercase in the origin's fixed part only: reaches the origin ToLower branch
		c.add("origin fixed part has uppercase", (strings.ToLower(prefix) != prefix || strings.ToLower(suffix) != suffix) && ref)
		c.add("uppercase in pattern", p.str() != strings.ToLower(p.str()) && ref)
		c.add("production pattern matches", p.prod && ref)
	})
	c.require(t)
}

func TestPropertyWildcardRejectsCrossingDot(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		p := drawOriginPat(t, true, portAny)
		fill := drawDotted(t, noDotFillGen.Draw(t, "fill"))
		prefix := drawFlip(t, "flipPrefix", p.prefix)
		suffix := drawFlip(t, "flipSuffix", p.suffix)
		origin := prefix + fill + suffix
		if p.ref(origin) {
			t.Fatalf("reference accepts %q for pattern %q", origin, p.str())
		}
		if mustMatcher(t, p.str())(origin) {
			t.Fatalf("pattern %q must not match %q", p.str(), origin)
		}
		w := splitWild(p.prefix, p.suffix, origin)
		c.add("rejected only because of a dot", w.lenOK && w.prefixOK && w.suffixOK && strings.Contains(w.middle, "."))
		c.add("production pattern rejects", p.prod)
	})
	c.require(t)
}

// B-2: patterns without "*" match only up to case.

func TestPropertyExactMatchesCaseInsensitively(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		p := drawOriginPat(t, false, portAny)
		origin := drawFlip(t, "flip", p.str())
		if !mustMatcher(t, p.str())(origin) {
			t.Fatalf("pattern %q should match %q", p.str(), origin)
		}
		c.add("origin has uppercase and differs only in case", strings.ToLower(origin) != origin && origin != p.str() && strings.EqualFold(p.str(), origin))
		c.add("uppercase in pattern", p.str() != strings.ToLower(p.str()))
	})
	c.require(t)
}

func TestPropertyExactRejectsNearMisses(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		p := drawOriginPat(t, false, portAny)
		origin, kind := drawNearExact(t, p.str(), false)
		want := strings.EqualFold(p.str(), origin)
		if got := mustMatcher(t, p.str())(origin); got != want {
			t.Fatalf("pattern %q origin %q: matcher=%v reference=%v", p.str(), origin, got, want)
		}
		c.add("true prefix of origin is rejected", kind == "append" && !want)
		c.add("delete is rejected", kind == "delete" && !want)
		c.add("replace is rejected", kind == "replace" && !want)
	})
	c.require(t)
}

func TestPropertyMultiplePatternsAreOred(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		n := rapid.IntRange(1, 4).Draw(t, "n")
		pats := make([]originPat, n)
		strs := make([]string, n)
		for i := range pats {
			pats[i] = drawOriginPat(t, rapid.Bool().Draw(t, "wild"), portAny)
			strs[i] = pats[i].str()
		}
		src := pats[rapid.IntRange(0, n-1).Draw(t, "src")]
		var origin string
		if src.wild {
			fill := noDotFillGen.Draw(t, "fill")
			if rapid.Bool().Draw(t, "dotted") {
				fill = drawDotted(t, fill)
			}
			origin = src.assemble(fill)
		} else {
			origin, _ = drawNearExact(t, src.str(), true)
		}
		want := false
		for _, p := range pats {
			want = want || p.ref(origin)
		}
		if got := mustMatcher(t, strs...)(origin); got != want {
			t.Fatalf("patterns %q origin %q: matcher=%v reference=%v", strs, origin, got, want)
		}
		c.add("only a later pattern matches", !pats[0].ref(origin) && want)
	})
	c.require(t)
}

// B-3: scheme, port and surrounding text must match.

var (
	notHGen   = rapid.StringMatching(`[ -GI-gi-~]`)
	restStr   = rapid.StringMatching(`[ -~]{0,10}`)
	appendGen = rapid.OneOf(rapid.Just(".attacker.com"), rapid.StringMatching(`[ -~]{1,10}`))
)

func TestPropertyRejectsSchemePortAndAffixChanges(t *testing.T) {
	kinds := []struct {
		name string
		mode portMode
	}{
		{"scheme", portAny},
		{"port added", portNone},
		{"port removed", portSome},
		{"port changed", portSome},
		{"prefixed", portAny},
		{"suffixed", portAny},
	}
	for _, k := range kinds {
		for _, wild := range []bool{false, true} {
			t.Run(k.name+"/"+patKind(wild), func(t *testing.T) {
				c := tally{}
				rapid.Check(t, func(t *rapid.T) {
					p := drawOriginPat(t, wild, k.mode)
					base := p.assemble(noDotFillGen.Draw(t, "fill"))
					var origin string
					switch k.name {
					case "scheme":
						if strings.HasPrefix(base, "https://") {
							origin = "http://" + strings.TrimPrefix(base, "https://")
						} else {
							origin = "https://" + strings.TrimPrefix(base, "http://")
						}
					case "port added":
						origin = base + ":" + strconv.Itoa(rapid.IntRange(1, 65535).Draw(t, "newPort"))
					case "port removed":
						origin = strings.TrimSuffix(base, ":"+p.port)
					case "port changed":
						old, _ := strconv.Atoi(p.port)
						d := rapid.IntRange(1, 65534).Draw(t, "delta")
						origin = strings.TrimSuffix(base, ":"+p.port) + ":" + strconv.Itoa((old-1+d)%65535+1)
					case "prefixed":
						origin = notHGen.Draw(t, "first") + restStr.Draw(t, "rest") + base
					default:
						origin = base + appendGen.Draw(t, "extra")
					}
					if p.ref(origin) {
						t.Fatalf("reference accepts %q for pattern %q", origin, p.str())
					}
					if mustMatcher(t, p.str())(origin) {
						t.Fatalf("pattern %q must not match %q", p.str(), origin)
					}
					c.add("changed origin differs from the matching one", origin != base)
				})
				c.require(t)
			})
		}
	}
}

// B-4: regexp metacharacters in the pattern are literal.

var specialAtoms = []string{
	"a", "B", "z9", "-", ".", "+", "?", "|", "(", ")", "[", "]", "{", "}", "^", "$",
	`\`, `\d`, `\w`, "(a", "[a", "a{2}",
}

// siteKind is a metacharacter sequence in the fixed part of the pattern and
// the origin that matches it only when read as a regexp.
type siteKind struct {
	name, lit, rep string
	truncate       bool // origin ends right after rep
}

var siteKinds = []siteKind{
	{"dot to x", ".", "x", false},
	{"plus to repeat", "q+", "qq", false},
	{"question removed", "q?", "", false},
	{"alternation left side", "q|r", "q", true},
}

func drawAtoms(t *rapid.T, label string) string {
	return strings.Join(rapid.SliceOfN(rapid.SampledFrom(specialAtoms), 0, 3).Draw(t, label), "")
}

// drawSpecial builds a pattern whose fixed parts hold metacharacters (and the
// site, when given). mutated builds the regexp-only origin for a fill.
func drawSpecial(t *rapid.T, wild bool, site *siteKind) (originPat, func(fill string) string) {
	head := schemeGen.Draw(t, "scheme") + "://"
	pa1, pa2 := drawAtoms(t, "pa1"), drawAtoms(t, "pa2")
	sa1, sa2 := drawAtoms(t, "sa1"), drawAtoms(t, "sa2")
	prefix, suffix := head+pa1+pa2, sa1+sa2+".zz"
	var mutated func(fill string) string
	fillOrNone := func(fill string) string {
		if !wild {
			return ""
		}
		return fill
	}
	if site != nil {
		if rapid.Bool().Draw(t, "inPrefix") {
			prefix = head + pa1 + site.lit + pa2
			mutated = func(fill string) string {
				m := head + pa1 + site.rep
				if !site.truncate {
					m += pa2 + fillOrNone(fill) + suffix
				}
				return m
			}
		} else {
			suffix = sa1 + site.lit + sa2 + ".zz"
			mutated = func(fill string) string {
				m := prefix + fillOrNone(fill) + sa1 + site.rep
				if !site.truncate {
					m += sa2 + ".zz"
				}
				return m
			}
		}
	}
	return originPat{wild: wild, prefix: prefix, suffix: suffix}, mutated
}

func patKind(wild bool) string {
	if wild {
		return "wildcard"
	}
	return "exact"
}

func (p originPat) fillOrNone(fill string) string {
	if !p.wild {
		return ""
	}
	return fill
}

func hasBackslashLetter(s string) bool {
	for i := 0; i+1 < len(s); i++ {
		if s[i] == '\\' && (s[i+1]|0x20 >= 'a' && s[i+1]|0x20 <= 'z') {
			return true
		}
	}
	return false
}

func TestPropertySpecialCharactersAreLiteral(t *testing.T) {
	for _, wild := range []bool{false, true} {
		t.Run(patKind(wild), func(t *testing.T) {
			c := tally{}
			rapid.Check(t, func(t *rapid.T) {
				idx := rapid.IntRange(-1, len(siteKinds)-1).Draw(t, "site")
				var site *siteKind
				if idx >= 0 {
					site = &siteKinds[idx]
				}
				p, _ := drawSpecial(t, wild, site)
				fill := noDotFillGen.Draw(t, "fill")
				origin := drawFlip(t, "flipPrefix", p.prefix) + p.fillOrNone(fill) + drawFlip(t, "flipSuffix", p.suffix)
				if !p.ref(origin) {
					t.Fatalf("reference rejects %q for pattern %q", origin, p.str())
				}
				if !mustMatcher(t, p.str())(origin) {
					t.Fatalf("pattern %q should match %q", p.str(), origin)
				}
				if wild {
					s := p.str()
					c.add("unmatched (", strings.Contains(s, "(") && !strings.Contains(s, ")"))
					c.add("unmatched [", strings.Contains(s, "[") && !strings.Contains(s, "]"))
					c.add("^ inside", strings.Contains(s, "^"))
					c.add("$ inside", strings.Contains(s, "$"))
					c.add("backslash and letter", hasBackslashLetter(s))
				}
			})
			c.require(t)
		})
	}
}

func TestPropertySpecialCharactersAreNotRegexp(t *testing.T) {
	for _, wild := range []bool{false, true} {
		t.Run(patKind(wild), func(t *testing.T) {
			c := tally{}
			rapid.Check(t, func(t *rapid.T) {
				site := rapid.SampledFrom(siteKinds).Draw(t, "site")
				p, mutated := drawSpecial(t, wild, &site)
				fill := noDotFillGen.Draw(t, "fill")
				literal := p.assemble(fill)
				origin := mutated(fill)
				want := p.ref(origin)
				if got := mustMatcher(t, p.str())(origin); got != want {
					t.Fatalf("pattern %q origin %q: matcher=%v reference=%v", p.str(), origin, got, want)
				}
				for _, k := range siteKinds {
					c.add(k.name, k.name == site.name && origin != literal && !want)
				}
			})
			c.require(t)
		})
	}
}

// B-5: parsing ignores spaces and empty elements.

var (
	elemGen  = rapid.StringMatching(`[!-+\x2d-~]([ -+\x2d-~]{0,8}[!-+\x2d-~])?`)
	spaceGen = rapid.StringMatching(`[ \t\n\r\v\f]{0,3}`)
)

// drawJoined joins elems with random whitespace around them and random empty
// elements between them, and returns the env string.
func drawJoined(t *rapid.T, elems []string) string {
	var pieces []string
	empties := func() {
		for n := rapid.IntRange(0, 2).Draw(t, "empties"); n > 0; n-- {
			pieces = append(pieces, spaceGen.Draw(t, "emptyPiece"))
		}
	}
	for _, e := range elems {
		empties()
		pieces = append(pieces, spaceGen.Draw(t, "before")+e+spaceGen.Draw(t, "after"))
	}
	empties()
	return strings.Join(pieces, ",")
}

func TestPropertyParseRestoresElements(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		elems := rapid.SliceOfN(elemGen, 1, 5).Draw(t, "elems")
		env := drawJoined(t, elems)
		if got := parseCORSAllowedOrigins(env); !slices.Equal(got, elems) {
			t.Fatalf("parse(%q) = %q, want %q", env, got, elems)
		}
		padded, empty, inner := false, false, false
		for _, p := range strings.Split(env, ",") {
			trimmed := strings.TrimSpace(p)
			padded = padded || (trimmed != p && trimmed != "")
			empty = empty || trimmed == ""
		}
		for _, e := range elems {
			inner = inner || strings.Contains(e, " ")
		}
		c.add("element with surrounding whitespace", padded)
		c.add("empty element", empty)
		c.add("space inside an element", inner)
	})
	c.require(t)
}

func TestPropertyParseDefaultsWhenAllEmpty(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		env := drawJoined(t, nil)
		if got := parseCORSAllowedOrigins(env); !slices.Equal(got, []string{"http://localhost:3000"}) {
			t.Fatalf("parse(%q) = %q, want the default", env, got)
		}
		c.add("empty input", env == "")
		c.add("non-empty input of whitespace and commas", env != "")
	})
	c.require(t)
}
