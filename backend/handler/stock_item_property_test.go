package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/IsaoTakahashi/pantry-panel/backend/middleware"
	"github.com/IsaoTakahashi/pantry-panel/backend/repository"
	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"pgregory.net/rapid"
)

// Property tests for parseImageURLPatch and the PATCH handler's
// body -> repository.UpdateParams conversion (openspec change patch-imageurl-pbt).
// Bodies are built from a model (the state of each field) and the expected
// UpdateParams is read off that model; encoding/json is never used to decode in
// the expectations (design.md 3.). Strings are escaped by a test escaper that
// picks a form per character (design.md 2.). Only the response's message is
// compared as a plain string.

// Distribution (rapid default 100 trials per property). Minimum count per class
// over 30 runs (same-named classes in different properties are merged): string is
// empty 5, wantToBuy null 5, absent and empty body 6, raw string with a literal
// null 6 (handler: 9), array containing null 7, wantToBuy true 10, invalid object
// 11, null after a value of name/category/wantToBuy 11, every other class 11 or
// more. All stay above 3.

const (
	fName = iota
	fCategory
	fWant
	fImage
	fUnknown
)

type kind int

const (
	kAbsent kind = iota
	kNull
	kStr
	kTrue
	kFalse
	kNum
	kObj
	kArr
)

// val is the model of one JSON value. s is the string for kStr.
type val struct {
	kind kind
	s    string
}

func (v val) hasValue() bool { return v.kind == kStr || v.kind == kTrue || v.kind == kFalse }

func (v val) invalidImage() bool { return v.kind >= kTrue && v.kind != kStr && v.kind != kNull }

// pair is one "key": value member of a body.
type pair struct {
	field     int
	key       string
	v         val
	text      string // JSON text of the value
	canonical bool
}

type body struct {
	text  string
	pairs []pair // in wire order
	final [4]val // the last pair of each field; kAbsent when the field has no pair
	last  [4]int // index of the last pair of each field, -1 when absent
}

func (b body) earlier(f int) []pair {
	var out []pair
	for i, p := range b.pairs {
		if p.field == f && i != b.last[f] {
			out = append(out, p)
		}
	}
	return out
}

func (b body) hasEarlier(f int, ok func(val) bool) bool {
	for _, p := range b.earlier(f) {
		if ok(p.v) {
			return true
		}
	}
	return false
}

var spellings = [4][]string{
	fName:     {"name", "Name", "NAME"},
	fCategory: {"category", "Category", "CATEGORY", "cAtEgOrY"},
	fWant:     {"wantToBuy", "WantToBuy", "WANTTOBUY", "wanttobuy"},
	fImage:    {"imageUrl", "ImageUrl", "IMAGEURL", "imageurl"},
}

// nearKeys are keys close to a real field name that must be ignored.
var nearKeys = []string{"image_url", "imageUr", "imageUrls", "image", "names", "category_", "want_to_buy", "wantToBuys"}

var fieldNames = []string{"name", "category", "wanttobuy", "imageurl", "sourceurl"}

var (
	wsGen        = rapid.StringMatching(`[ \t\n\r]{0,3}`)
	randKeyGen   = rapid.StringMatching(`[A-Za-z_]{1,10}`).Filter(isUnknownKey)
	numTextGen   = rapid.SampledFrom([]string{"0", "-0", "1", "42", "-17", "1.5", "-0.25", "1e3", "2E+2", "-1.5e-3"})
	specialStrs  = []string{"", "null", "nullable", "xnullx", `"`, `\`, "a/b", "\u2028", "<>&", "\x00", "😀", "x\"y", "\n"}
	trickyRunes  = []rune{'"', '\\', '/', '\n', '\t', '\x00', '\x1f', '<', '>', '&', '\u2028', 'é', '😀', 'n', 'u', 'l'}
	stringValGen = rapid.OneOf(
		rapid.String(),
		rapid.SampledFrom(specialStrs),
		rapid.SampledFrom(specialStrs),
		rapid.StringOf(rapid.SampledFrom(trickyRunes)),
		rapid.Just("null"),
	)
)

func isUnknownKey(k string) bool {
	for _, n := range fieldNames {
		if strings.EqualFold(k, n) {
			return false
		}
	}
	return true
}

// jsonString escapes s as a JSON string literal, choosing the form per rune
// (literal, short escape, \uXXXX, surrogate pair).
func jsonString(t *rapid.T, s string) string {
	var sb strings.Builder
	sb.WriteByte('"')
	for _, r := range s {
		var opts []string
		if r >= 0x20 && r != '"' && r != '\\' {
			opts = append(opts, string(r))
		}
		switch r {
		case '"':
			opts = append(opts, `\"`)
		case '\\':
			opts = append(opts, `\\`)
		case '/':
			opts = append(opts, `\/`)
		case '\b':
			opts = append(opts, `\b`)
		case '\f':
			opts = append(opts, `\f`)
		case '\n':
			opts = append(opts, `\n`)
		case '\r':
			opts = append(opts, `\r`)
		case '\t':
			opts = append(opts, `\t`)
		}
		if r <= 0xFFFF {
			opts = append(opts, fmt.Sprintf(`\u%04x`, r), fmt.Sprintf(`\u%04X`, r))
		} else {
			v := r - 0x10000
			hi, lo := 0xD800+(v>>10), 0xDC00+(v&0x3FF)
			opts = append(opts, fmt.Sprintf(`\u%04x\u%04x`, hi, lo), fmt.Sprintf(`\u%04X\u%04X`, hi, lo))
		}
		// Literal 3 times in 4 when possible, so that raw text keeps a literal
		// "null" often enough to catch a substring check on the raw bytes.
		if opts[0] == string(r) && rapid.IntRange(0, 3).Draw(t, "literal") < 3 {
			sb.WriteString(opts[0])
			continue
		}
		sb.WriteString(opts[rapid.IntRange(0, len(opts)-1).Draw(t, "escape")])
	}
	sb.WriteByte('"')
	return sb.String()
}

// drawJSON returns arbitrary JSON text, possibly nested.
func drawJSON(t *rapid.T, depth int) string {
	hi := 5
	if depth < 2 {
		hi = 7
	}
	switch rapid.IntRange(0, hi).Draw(t, "jsonKind") {
	case 0:
		return "null"
	case 1:
		return rapid.SampledFrom([]string{"true", "false"}).Draw(t, "bool")
	case 2:
		return numTextGen.Draw(t, "num")
	case 3:
		return jsonString(t, stringValGen.Draw(t, "str"))
	case 4:
		return "{}"
	case 5:
		return "[]"
	case 6:
		return `{"k":` + drawJSON(t, depth+1) + `, "n" : ` + drawJSON(t, depth+1) + `}`
	default:
		return "[" + drawJSON(t, depth+1) + "," + drawJSON(t, depth+1) + "]"
	}
}

// drawInvalidText returns the JSON text of a value that is not null or a
// string: a number, a boolean, an object or an array. hasNull is true for
// arrays that contain null.
func drawInvalidText(t *rapid.T) (text string, k kind, hasNull bool) {
	switch rapid.IntRange(0, 3).Draw(t, "invalidKind") {
	case 0:
		return numTextGen.Draw(t, "num"), kNum, false
	case 1:
		if rapid.Bool().Draw(t, "boolVal") {
			return "true", kTrue, false
		}
		return "false", kFalse, false
	case 2:
		if rapid.Bool().Draw(t, "emptyObj") {
			return "{}", kObj, false
		}
		return `{"k":` + drawJSON(t, 1) + "}", kObj, false
	default:
		switch rapid.IntRange(0, 6).Draw(t, "arrKind") {
		case 0:
			return "[]", kArr, false
		case 1, 4, 5, 6:
			return "[null]", kArr, true
		case 2:
			return `["x"]`, kArr, false
		default:
			return "[" + drawJSON(t, 1) + "," + drawJSON(t, 1) + "]", kArr, false
		}
	}
}

// drawValue draws the model and text for a value of kind k.
func drawValue(t *rapid.T, k kind) val {
	if k == kStr {
		return val{kind: kStr, s: stringValGen.Draw(t, "str")}
	}
	return val{kind: k}
}

func valText(t *rapid.T, v val) (string, val) {
	switch v.kind {
	case kNull:
		return "null", v
	case kStr:
		return jsonString(t, v.s), v
	case kTrue:
		return "true", v
	case kFalse:
		return "false", v
	default:
		text, k, _ := drawInvalidText(t)
		return text, val{kind: k}
	}
}

// drawFinal draws the last state of a field. mode 0: absent, mode 1: has a
// value, otherwise any state.
func drawFinal(t *rapid.T, f, mode int) kind {
	switch {
	case mode == 0:
		return kAbsent
	case f == fWant && mode == 1:
		return rapid.SampledFrom([]kind{kTrue, kFalse}).Draw(t, "wantFinal")
	case mode == 1:
		return kStr
	case f == fWant:
		return rapid.SampledFrom([]kind{kAbsent, kNull, kTrue, kFalse}).Draw(t, "wantFinal")
	default:
		return rapid.SampledFrom([]kind{kAbsent, kNull, kStr}).Draw(t, "final")
	}
}

// drawEarlier draws a value of a pair that a later pair of the same field
// overrides. name / category / wantToBuy only get a valid type or null: another
// type makes Bind fail (design.md 2.). imageUrl may be any JSON value.
func drawEarlier(t *rapid.T, f int) val {
	switch f {
	case fImage:
		k := rapid.SampledFrom([]kind{kNull, kStr, kNull, kStr, kNum, kTrue, kFalse, kObj, kArr}).Draw(t, "earlierImage")
		return drawValue(t, k)
	case fWant:
		return val{kind: rapid.SampledFrom([]kind{kNull, kTrue, kFalse}).Draw(t, "earlierWant")}
	default:
		return drawValue(t, rapid.SampledFrom([]kind{kNull, kStr}).Draw(t, "earlierStr"))
	}
}

func drawKey(t *rapid.T, f int) (string, bool) {
	c := spellings[f]
	i := rapid.IntRange(0, len(c)).Draw(t, "spelling")
	if i == len(c) {
		i = 0
	}
	return c[i], i == 0
}

// drawBody builds a body whose last imageUrl pair has kind imgKind (kAbsent:
// no imageUrl pair; kNum stands for "any invalid type", drawn per pair).
func drawBody(t *rapid.T, imgKind kind) body {
	mode := rapid.SampledFrom([]int{0, 1, 2, 2, 2}).Draw(t, "mode")
	dups := rapid.SampledFrom([]int{0, 1, 1, 2})
	var queues [][]pair
	var b body
	for f := fName; f <= fImage; f++ {
		k := imgKind
		if f != fImage {
			k = drawFinal(t, f, mode)
		}
		if k == kAbsent {
			continue
		}
		var q []pair
		for i, n := 0, dups.Draw(t, "dups"); i < n; i++ {
			key, canon := drawKey(t, f)
			v := drawEarlier(t, f)
			text, v := valText(t, v)
			q = append(q, pair{field: f, key: key, v: v, text: text, canonical: canon})
		}
		key, canon := drawKey(t, f)
		var v val
		var text string
		if f == fImage && k == kNum {
			var ik kind
			text, ik, _ = drawInvalidText(t)
			v = val{kind: ik}
		} else {
			v = drawValue(t, k)
			text, v = valText(t, v)
		}
		q = append(q, pair{field: f, key: key, v: v, text: text, canonical: canon})
		queues = append(queues, q)
	}
	nUnknown := 0
	if mode != 0 || rapid.Bool().Draw(t, "unknownInEmpty") {
		nUnknown = rapid.IntRange(0, 3).Draw(t, "nUnknown")
	}
	for i := 0; i < nUnknown; i++ {
		var key string
		if rapid.Bool().Draw(t, "nearKey") {
			key = rapid.SampledFrom(nearKeys).Draw(t, "near")
		} else {
			key = randKeyGen.Draw(t, "unknownKey")
		}
		queues = append(queues, []pair{{field: fUnknown, key: key, text: drawJSON(t, 0)}})
	}
	for {
		var live []int
		for i, q := range queues {
			if len(q) > 0 {
				live = append(live, i)
			}
		}
		if len(live) == 0 {
			break
		}
		i := live[rapid.IntRange(0, len(live)-1).Draw(t, "next")]
		b.pairs = append(b.pairs, queues[i][0])
		queues[i] = queues[i][1:]
	}
	for f := range b.last {
		b.last[f] = -1
	}
	var sb strings.Builder
	sb.WriteString(wsGen.Draw(t, "ws"))
	sb.WriteByte('{')
	for i, p := range b.pairs {
		if i > 0 {
			sb.WriteByte(',')
		}
		sb.WriteString(wsGen.Draw(t, "ws"))
		sb.WriteString(`"` + p.key + `"`)
		sb.WriteString(wsGen.Draw(t, "ws"))
		sb.WriteByte(':')
		sb.WriteString(wsGen.Draw(t, "ws"))
		sb.WriteString(p.text)
		sb.WriteString(wsGen.Draw(t, "ws"))
		if p.field != fUnknown {
			b.last[p.field] = i
			b.final[p.field] = p.v
		}
	}
	sb.WriteString(wsGen.Draw(t, "ws"))
	sb.WriteByte('}')
	sb.WriteString(wsGen.Draw(t, "ws"))
	b.text = sb.String()
	return b
}

// tally counts how often a generator produced each targeted case; every class
// must be non-zero after rapid.Check (design.md 7.).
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
	for name, n := range c {
		t.Logf("DIST\t%s\t%d", name, n)
		if n == 0 {
			t.Fatalf("generator never produced the targeted case %q", name)
		}
	}
}

type updateCall struct {
	id, groupID uuid.UUID
	params      repository.UpdateParams
}

// sendPatch sends bodyText to the PATCH handler backed by a spy repository.
func sendPatch(bodyText string) (code int, resp string, calls []updateCall, id, groupID uuid.UUID) {
	id, groupID = uuid.New(), uuid.New()
	spy := &mockStockItemRepo{
		updateFn: func(_ context.Context, gotID, gotGroup uuid.UUID, params repository.UpdateParams) (*repository.StockItem, error) {
			calls = append(calls, updateCall{gotID, gotGroup, params})
			return &repository.StockItem{ID: gotID, GroupID: gotGroup}, nil
		},
	}
	e := setupRouterWithAuth(NewStockItemHandler(spy), &middleware.AuthInfo{UserID: uuid.New(), GroupID: groupID, Role: "owner"})
	req := httptest.NewRequest(http.MethodPatch, "/api/stock-items/"+id.String(), strings.NewReader(bodyText))
	req.Header.Set(echo.HeaderContentType, echo.MIMEApplicationJSON)
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec.Code, strings.TrimSpace(rec.Body.String()), calls, id, groupID
}

func strPtrEq(got *string, v val) string {
	switch {
	case v.kind == kStr && (got == nil || *got != v.s):
		return fmt.Sprintf("want %q, got %v", v.s, got)
	case v.kind != kStr && got != nil:
		return fmt.Sprintf("want nil, got %q", *got)
	}
	return ""
}

// checkParams compares the UpdateParams the spy got with the model.
func checkParams(t *rapid.T, b body, p repository.UpdateParams) {
	t.Helper()
	if msg := strPtrEq(p.Name, b.final[fName]); msg != "" {
		t.Fatalf("Name: %s\nbody: %q", msg, b.text)
	}
	if msg := strPtrEq(p.Category, b.final[fCategory]); msg != "" {
		t.Fatalf("Category: %s\nbody: %q", msg, b.text)
	}
	switch w := b.final[fWant].kind; {
	case w == kTrue && (p.WantToBuy == nil || !*p.WantToBuy),
		w == kFalse && (p.WantToBuy == nil || *p.WantToBuy),
		w != kTrue && w != kFalse && p.WantToBuy != nil:
		t.Fatalf("WantToBuy: model %v, got %v\nbody: %q", b.final[fWant], p.WantToBuy, b.text)
	}
	img := b.final[fImage]
	switch {
	case img.kind == kAbsent && p.ImageURL != nil:
		t.Fatalf("ImageURL: want nil, got %+v\nbody: %q", p.ImageURL, b.text)
	case img.kind == kNull && (p.ImageURL == nil || p.ImageURL.Value != nil):
		t.Fatalf("ImageURL: want {Value: nil}, got %+v\nbody: %q", p.ImageURL, b.text)
	case img.kind == kStr && (p.ImageURL == nil || p.ImageURL.Value == nil || *p.ImageURL.Value != img.s):
		t.Fatalf("ImageURL: want %q, got %+v\nbody: %q", img.s, p.ImageURL, b.text)
	}
	if p.SourceURL != nil {
		t.Fatalf("SourceURL: want nil, got %+v\nbody: %q", p.SourceURL, b.text)
	}
}

// countShared adds the B-3 classes, which every Check of B-2 covers.
func countShared(c tally, b body) {
	n, cat := b.final[fName], b.final[fCategory]
	c.add("name and category are different strings", n.kind == kStr && cat.kind == kStr && n.s != cat.s)
	for k, label := range map[kind]string{kTrue: "true", kFalse: "false", kNull: "null", kAbsent: "absent"} {
		c.add("wantToBuy is "+label, b.final[fWant].kind == k)
	}
	dupNull, nonCanon := false, false
	for f := fName; f <= fWant; f++ {
		dupNull = dupNull || (b.final[f].kind == kNull && b.hasEarlier(f, val.hasValue))
		if b.last[f] >= 0 {
			nonCanon = nonCanon || (b.final[f].hasValue() && !b.pairs[b.last[f]].canonical)
		}
	}
	c.add("null after a value of name/category/wantToBuy", dupNull)
	c.add("non-canonical spelling of name/category/wantToBuy with a value", nonCanon)
	c.add("name, category, wantToBuy all have a value",
		b.final[fName].hasValue() && b.final[fCategory].hasValue() && b.final[fWant].hasValue())
	c.add("name, category, wantToBuy all absent",
		b.final[fName].kind == kAbsent && b.final[fCategory].kind == kAbsent && b.final[fWant].kind == kAbsent)
}

func isStr(v val) bool  { return v.kind == kStr }
func isNull(v val) bool { return v.kind == kNull }
func isBad(v val) bool  { return v.invalidImage() }

func lastImageNonCanonical(b body) bool {
	return b.last[fImage] >= 0 && !b.pairs[b.last[fImage]].canonical
}

func checkAccepted(t *rapid.T, b body) {
	t.Helper()
	code, resp, calls, id, groupID := sendPatch(b.text)
	if code != http.StatusOK || len(calls) != 1 {
		t.Fatalf("status %d (%s), %d Update calls\nbody: %q", code, resp, len(calls), b.text)
	}
	if calls[0].id != id || calls[0].groupID != groupID {
		t.Fatalf("Update got id %v group %v, want %v %v", calls[0].id, calls[0].groupID, id, groupID)
	}
	checkParams(t, b, calls[0].params)
}

// B-2 / B-3: imageUrl absent.
func TestPropertyPatchImageURLAbsent(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		b := drawBody(t, kAbsent)
		near := false
		for _, p := range b.pairs {
			near = near || (p.field == fUnknown && containsStr(nearKeys, p.key))
		}
		c.add("absent, only a near spelling of imageUrl", near)
		c.add("absent, empty body", len(b.pairs) == 0)
		countShared(c, b)
		checkAccepted(t, b)
	})
	c.require(t)
}

// B-2 / B-3: imageUrl null.
func TestPropertyPatchImageURLNull(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		b := drawBody(t, kNull)
		c.add("null after a string", b.hasEarlier(fImage, isStr))
		c.add("null, non-canonical spelling", lastImageNonCanonical(b))
		c.add("null, other fields all have a value", b.final[fName].hasValue() && b.final[fCategory].hasValue() && b.final[fWant].hasValue())
		c.add("null, other fields all absent", b.final[fName].kind == kAbsent && b.final[fCategory].kind == kAbsent && b.final[fWant].kind == kAbsent)
		countShared(c, b)
		checkAccepted(t, b)
	})
	c.require(t)
}

// B-2 / B-3: imageUrl string.
func TestPropertyPatchImageURLString(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		b := drawBody(t, kStr)
		s := b.final[fImage].s
		c.add("string after null", b.hasEarlier(fImage, isNull))
		c.add("string after an invalid type", b.hasEarlier(fImage, isBad))
		c.add("string, non-canonical spelling", lastImageNonCanonical(b))
		c.add("string is empty", s == "")
		c.add("string is \"null\"", s == "null")
		c.add("string with a literal null in the raw text", strings.Contains(b.pairs[b.last[fImage]].text, "null"))
		c.add("string, other fields all have a value", b.final[fName].hasValue() && b.final[fCategory].hasValue() && b.final[fWant].hasValue())
		c.add("string, other fields all absent", b.final[fName].kind == kAbsent && b.final[fCategory].kind == kAbsent && b.final[fWant].kind == kAbsent)
		countShared(c, b)
		checkAccepted(t, b)
	})
	c.require(t)
}

// B-4: an invalid last imageUrl is a 400 and the repository is not called.
func TestPropertyPatchImageURLInvalid(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		b := drawBody(t, kNum)
		k := b.final[fImage].kind
		c.add("invalid: number", k == kNum)
		c.add("invalid: boolean", k == kTrue || k == kFalse)
		c.add("invalid: object", k == kObj)
		c.add("invalid: array", k == kArr)
		c.add("invalid after a string or null", b.hasEarlier(fImage, isStr) || b.hasEarlier(fImage, isNull))
		c.add("invalid, another field has a value", b.final[fName].hasValue() || b.final[fCategory].hasValue() || b.final[fWant].hasValue())
		code, resp, calls, _, _ := sendPatch(b.text)
		if code != http.StatusBadRequest || resp != `{"message":"Invalid imageUrl"}` {
			t.Fatalf("status %d, response %s\nbody: %q", code, resp, b.text)
		}
		if len(calls) != 0 {
			t.Fatalf("Update called %d times\nbody: %q", len(calls), b.text)
		}
	})
	c.require(t)
}

func containsStr(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func needsEscape(s string) bool {
	for _, r := range s {
		if r == '"' || r == '\\' || r < 0x20 {
			return true
		}
	}
	return false
}

// B-1: parseImageURLPatch on its own.
func TestPropertyParseImageURLPatchEmpty(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		isNil := rapid.Bool().Draw(t, "nil")
		var raw json.RawMessage
		if !isNil {
			raw = json.RawMessage{}
		}
		c.add("raw is nil", isNil && raw == nil)
		c.add("raw is empty but not nil", !isNil && raw != nil && len(raw) == 0)
		u, err := parseImageURLPatch(raw)
		if u != nil || err != nil {
			t.Fatalf("got %+v, %v; want nil, nil", u, err)
		}
	})
	c.require(t)
}

func TestPropertyParseImageURLPatchNull(t *testing.T) {
	rapid.Check(t, func(t *rapid.T) {
		u, err := parseImageURLPatch(json.RawMessage("null"))
		if err != nil || u == nil || u.Value != nil {
			t.Fatalf("got %+v, %v; want &{Value: nil}, nil", u, err)
		}
	})
}

func TestPropertyParseImageURLPatchString(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		s := stringValGen.Draw(t, "s")
		c.add("string is empty", s == "")
		c.add("string is \"null\"", s == "null")
		c.add("string needs escaping", needsEscape(s))
		raw := jsonString(t, s)
		c.add("raw string with a literal null", strings.Contains(raw, "null"))
		u, err := parseImageURLPatch(json.RawMessage(raw))
		if err != nil || u == nil || u.Value == nil || *u.Value != s {
			t.Fatalf("got %+v, %v; want %q", u, err, s)
		}
	})
	c.require(t)
}

func TestPropertyParseImageURLPatchInvalid(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		text, k, hasNull := drawInvalidText(t)
		c.add("number", k == kNum)
		c.add("boolean", k == kTrue || k == kFalse)
		c.add("object", k == kObj)
		c.add("array", k == kArr)
		c.add("array containing null", hasNull)
		u, err := parseImageURLPatch(json.RawMessage(text))
		if err == nil || u != nil {
			t.Fatalf("raw %s: got %+v, %v; want nil, error", text, u, err)
		}
	})
	c.require(t)
}
