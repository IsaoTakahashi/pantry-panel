package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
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
// over 30 runs (30 回実行の最小; same-named classes in different properties are
// merged): array containing null 4, literal null in the raw text 5 (B-1 and
// handler), escaped surrogate pair 6, string is "null" 6, wantToBuy is null 6,
// invalid object 7, string is empty 7, every other class 8 or more (escaped
// slash and the rest well above). A reviewer's 500 runs, before the escaper and
// generator weights were changed, gave lower minima: string is empty 3, array
// containing null 4, wantToBuy is null 4, literal null in the raw text 4, every
// other class 5 or more.

type field int

const (
	fName field = iota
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
	kInvalid // only as a request to drawBody: "any invalid type", drawn per pair
)

// val is the model of one JSON value. s is the string for kStr.
type val struct {
	kind kind
	s    string
}

func (v val) hasValue() bool { return v.kind == kStr || v.kind == kTrue || v.kind == kFalse }

// invalidImage reports whether v is a JSON type imageUrl does not accept.
func (v val) invalidImage() bool {
	return v.kind == kTrue || v.kind == kFalse || v.kind == kNum || v.kind == kObj || v.kind == kArr
}

// pair is one "key": value member of a body.
type pair struct {
	field     field
	key       string
	v         val
	text      string // JSON text of the value
	forms     escForms
	canonical bool
}

type body struct {
	text  string
	pairs []pair // in wire order
	final [4]val // the last pair of each field; kAbsent when the field has no pair
	last  [4]int // index of the last pair of each field, -1 when absent
}

func (b body) earlier(f field) []pair {
	var out []pair
	for i, p := range b.pairs {
		if p.field == f && i != b.last[f] {
			out = append(out, p)
		}
	}
	return out
}

func (b body) hasEarlier(f field, ok func(val) bool) bool {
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
var nearKeys = []string{"image_url", "imageUr", "imageUrls", "image", "names", "category_", "want_to_buy", "wantToBuys",
	// sourceUrl is set only on creation; PATCH ignores it (#401).
	"sourceUrl", "SourceUrl", "SOURCEURL", "sourceurl"}

var fieldNames = []string{"name", "category", "wanttobuy", "imageurl"}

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
		rapid.Just(""),
		rapid.Just("https://example.com/a/b.png"),
		rapid.Just("https://example.com/a/b.png"),
		rapid.Just("null"),
		rapid.StringOfN(rapid.SampledFrom([]rune{'/', 'a', '😀'}), 1, 6, -1),
		rapid.StringOfN(rapid.SampledFrom([]rune{'/', 'a', '😀'}), 1, 6, -1),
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

// escForms records which escape forms jsonString used.
type escForms struct{ slash, bmp, surrogate bool }

// jsonString escapes s as a JSON string literal, choosing the form per rune
// (literal, short escape, \uXXXX, surrogate pair), and reports the forms used.
func jsonString(t *rapid.T, s string) (string, escForms) {
	var forms escForms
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
			opts = append(opts, `\/`, `\/`)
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
		// ASCII letters stay literal 3 times in 4, so that raw text keeps a literal
		// "null" often enough to catch a substring check on the raw bytes. Other
		// characters pick uniformly so that rare forms (\/, surrogate pairs) show up.
		isLetter := r < 0x80 && (r|0x20 >= 'a' && r|0x20 <= 'z')
		if isLetter && rapid.IntRange(0, 3).Draw(t, "literal") < 3 {
			sb.WriteString(opts[0])
			continue
		}
		chosen := opts[rapid.IntRange(0, len(opts)-1).Draw(t, "escape")]
		forms.slash = forms.slash || chosen == `\/`
		forms.bmp = forms.bmp || (r <= 0xFFFF && strings.HasPrefix(chosen, `\u`))
		forms.surrogate = forms.surrogate || (r > 0xFFFF && strings.HasPrefix(chosen, `\u`))
		sb.WriteString(chosen)
	}
	sb.WriteByte('"')
	return sb.String(), forms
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
		text, _ := jsonString(t, stringValGen.Draw(t, "str"))
		return text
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

// drawInvalidKind picks a JSON type that imageUrl does not accept.
func drawInvalidKind(t *rapid.T) kind {
	return rapid.SampledFrom([]kind{kNum, kTrue, kFalse, kObj, kArr}).Draw(t, "invalidKind")
}

// invalidText draws JSON text of kind k (number, boolean, object or array).
// hasNull is true for arrays that contain null.
func invalidText(t *rapid.T, k kind) (text string, hasNull bool) {
	switch k {
	case kNum:
		return numTextGen.Draw(t, "num"), false
	case kTrue:
		return "true", false
	case kFalse:
		return "false", false
	case kObj:
		if rapid.Bool().Draw(t, "emptyObj") {
			return "{}", false
		}
		return `{"k":` + drawJSON(t, 1) + "}", false
	default:
		switch rapid.IntRange(0, 8).Draw(t, "arrKind") {
		case 0:
			return "[]", false
		case 1, 4, 5, 6, 7, 8:
			return "[null]", true
		case 2:
			return `["x"]`, false
		default:
			return "[" + drawJSON(t, 1) + "," + drawJSON(t, 1) + "]", false
		}
	}
}

// drawInvalidText draws an invalid kind and its JSON text.
func drawInvalidText(t *rapid.T) (text string, k kind, hasNull bool) {
	k = drawInvalidKind(t)
	text, hasNull = invalidText(t, k)
	return text, k, hasNull
}

// drawValue draws the model of a value of kind k (a string for kStr).
func drawValue(t *rapid.T, k kind) val {
	if k == kStr {
		return val{kind: kStr, s: stringValGen.Draw(t, "str")}
	}
	return val{kind: k}
}

// valText returns the JSON text of v and the escape forms used.
func valText(t *rapid.T, v val) (string, escForms) {
	switch v.kind {
	case kNull:
		return "null", escForms{}
	case kStr:
		return jsonString(t, v.s)
	default:
		text, _ := invalidText(t, v.kind)
		return text, escForms{}
	}
}

// drawFinal draws the last state of a field. mode 0: absent, mode 1: has a
// value, otherwise any state.
func drawFinal(t *rapid.T, f field, mode int) kind {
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
func drawEarlier(t *rapid.T, f field) val {
	switch f {
	case fImage:
		k := rapid.SampledFrom([]kind{kNull, kStr, kNull, kStr, kInvalid}).Draw(t, "earlierImage")
		if k == kInvalid {
			k = drawInvalidKind(t)
		}
		return drawValue(t, k)
	case fWant:
		return val{kind: rapid.SampledFrom([]kind{kNull, kTrue, kFalse}).Draw(t, "earlierWant")}
	default:
		return drawValue(t, rapid.SampledFrom([]kind{kNull, kStr}).Draw(t, "earlierStr"))
	}
}

func drawKey(t *rapid.T, f field) (string, bool) {
	c := spellings[f]
	i := rapid.IntRange(0, len(c)).Draw(t, "spelling")
	if i == len(c) {
		i = 0
	}
	return c[i], i == 0
}

// drawBody builds a body whose last imageUrl pair has kind imgKind (kAbsent:
// no imageUrl pair; kInvalid: an invalid type, drawn per pair).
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
			text, forms := valText(t, v)
			q = append(q, pair{field: f, key: key, v: v, text: text, forms: forms, canonical: canon})
		}
		key, canon := drawKey(t, f)
		if k == kInvalid {
			k = drawInvalidKind(t)
		}
		v := drawValue(t, k)
		text, forms := valText(t, v)
		q = append(q, pair{field: f, key: key, v: v, text: text, forms: forms, canonical: canon})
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
		b.othersAll(val.hasValue))
	c.add("name, category, wantToBuy all absent",
		b.othersAll(isAbsent))
}

// othersAll reports whether the final state of name, category and wantToBuy
// all satisfy ok.
func (b body) othersAll(ok func(val) bool) bool {
	return ok(b.final[fName]) && ok(b.final[fCategory]) && ok(b.final[fWant])
}

func (b body) othersAny(ok func(val) bool) bool {
	return ok(b.final[fName]) || ok(b.final[fCategory]) || ok(b.final[fWant])
}

func isAbsent(v val) bool { return v.kind == kAbsent }
func isStr(v val) bool    { return v.kind == kStr }
func isNull(v val) bool   { return v.kind == kNull }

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
			near = near || (p.field == fUnknown && slices.Contains(nearKeys, p.key))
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
		c.add("null, other fields all have a value", b.othersAll(val.hasValue))
		c.add("null, other fields all absent", b.othersAll(isAbsent))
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
		c.add("string after an invalid type", b.hasEarlier(fImage, val.invalidImage))
		c.add("string, non-canonical spelling", lastImageNonCanonical(b))
		c.add("string is empty", s == "")
		c.add("string is \"null\"", s == "null")
		last := b.pairs[b.last[fImage]]
		c.add("string with a literal null in the raw text", strings.Contains(last.text, "null"))
		c.add("string with an escaped slash", last.forms.slash)
		c.add("string with a BMP \\uXXXX escape", last.forms.bmp)
		c.add("string with an escaped surrogate pair", last.forms.surrogate)
		c.add("string, other fields all have a value", b.othersAll(val.hasValue))
		c.add("string, other fields all absent", b.othersAll(isAbsent))
		countShared(c, b)
		checkAccepted(t, b)
	})
	c.require(t)
}

// B-4: an invalid last imageUrl is a 400 and the repository is not called.
func TestPropertyPatchImageURLInvalid(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		b := drawBody(t, kInvalid)
		k := b.final[fImage].kind
		c.add("invalid: number", k == kNum)
		c.add("invalid: boolean", k == kTrue || k == kFalse)
		c.add("invalid: object", k == kObj)
		c.add("invalid: array", k == kArr)
		c.add("invalid after a string or null", b.hasEarlier(fImage, isStr) || b.hasEarlier(fImage, isNull))
		c.add("invalid, another field has a value", b.othersAny(val.hasValue))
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

func needsEscape(s string) bool {
	for _, r := range s {
		if r == '"' || r == '\\' || r < 0x20 {
			return true
		}
	}
	return false
}

// B-1: parseImageURLPatch on its own.
func TestParseImageURLPatchEmptyAndNull(t *testing.T) {
	for name, raw := range map[string]json.RawMessage{"nil": nil, "empty": {}} {
		if u, err := parseImageURLPatch(raw); u != nil || err != nil {
			t.Errorf("%s: got %+v, %v; want nil, nil", name, u, err)
		}
	}
	u, err := parseImageURLPatch(json.RawMessage("null"))
	if err != nil || u == nil || u.Value != nil {
		t.Errorf("null: got %+v, %v; want &{Value: nil}, nil", u, err)
	}
}

func TestPropertyParseImageURLPatchString(t *testing.T) {
	c := tally{}
	rapid.Check(t, func(t *rapid.T) {
		s := stringValGen.Draw(t, "s")
		c.add("string is empty", s == "")
		c.add("string is \"null\"", s == "null")
		c.add("string needs escaping", needsEscape(s))
		raw, forms := jsonString(t, s)
		c.add("raw string with a literal null", strings.Contains(raw, "null"))
		c.add("raw string with an escaped slash", forms.slash)
		c.add("raw string with a BMP \\uXXXX escape", forms.bmp)
		c.add("raw string with an escaped surrogate pair", forms.surrogate)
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
