//! Table's work core in Rust, first piece: RFC 8785 JSON canonicalization (JCS) — the hash encoding of the
//! shared contract LCE-01 (01-draft.2) and of the store's revisions — with the strict parse it requires
//! (I-JSON, RFC 7493: no duplicate names, no lone surrogates, finite numbers), and SHA-256 of the result.
//! Same bytes as `src/core/jcs.ts` (and the contract's Python tool): checked on the official vectors here
//! and against the TypeScript store's hashes in `scripts/rust-golden.ts`.

use sha2::{Digest, Sha256};

pub mod diff;
pub mod document;
pub mod store;
pub mod module;

/// A JSON value as JCS sees it: every number is an IEEE double; objects keep their names in input order.
#[derive(Clone, Debug, PartialEq)]
pub enum Json { Null, Bool(bool), Num(f64), Str(String), Arr(Vec<Json>), Obj(Vec<(String, Json)>) }

#[derive(Debug, PartialEq)]
pub struct JsonError { pub at: usize, pub message: String }

/// Strict parse (as `parseStrict` in jcs.ts).
pub fn parse_strict(text: &str) -> Result<Json, JsonError> {
    let mut p = Parser { s: text.as_bytes(), i: 0, depth: 0 };
    let v = p.val()?;
    p.ws();
    if p.i != p.s.len() { return p.fail("trailing data") }
    Ok(v)
}

struct Parser<'a> { s: &'a [u8], i: usize, depth: usize }
impl Parser<'_> {
    fn fail<T>(&self, m: &str) -> Result<T, JsonError> { Err(JsonError { at: self.i, message: format!("strict JSON: {m}") }) }
    fn ws(&mut self) { while self.i < self.s.len() && matches!(self.s[self.i], b' ' | b'\t' | b'\n' | b'\r') { self.i += 1 } }
    fn hex4(&self, at: usize) -> Option<u16> {
        let h = self.s.get(at..at + 4)?;
        if !h.iter().all(|c| c.is_ascii_hexdigit()) { return None }
        u16::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok()
    }
    fn str(&mut self) -> Result<String, JsonError> {
        if self.s.get(self.i) != Some(&b'"') { return self.fail("string expected") }
        self.i += 1;
        let mut units: Vec<u16> = vec![];
        loop {
            let Some(&c) = self.s.get(self.i) else { return self.fail("unterminated string") };
            match c {
                b'"' => { self.i += 1; break }
                0..=0x1f => return self.fail("control character in string"),
                b'\\' => {
                    let e = self.s.get(self.i + 1).copied();
                    let simple = match e { Some(b'"') => Some(0x22), Some(b'\\') => Some(0x5c), Some(b'/') => Some(0x2f), Some(b'b') => Some(8), Some(b'f') => Some(12),
                        Some(b'n') => Some(10), Some(b'r') => Some(13), Some(b't') => Some(9), _ => None };
                    if let Some(u) = simple { units.push(u); self.i += 2 }
                    else if e == Some(b'u') { let Some(u) = self.hex4(self.i + 2) else { return self.fail("bad \\u escape") }; units.push(u); self.i += 6 }
                    else { return self.fail("bad escape") }
                }
                _ => {
                    // one UTF-8 character as UTF-16 units
                    let len = if c < 0x80 { 1 } else if c >> 5 == 6 { 2 } else if c >> 4 == 14 { 3 } else { 4 };
                    let Some(ch) = self.s.get(self.i..self.i + len).and_then(|b| std::str::from_utf8(b).ok()) else { return self.fail("invalid UTF-8") };
                    units.extend(ch.encode_utf16());
                    self.i += len;
                }
            }
        }
        String::from_utf16(&units).or_else(|_| self.fail("lone surrogate"))
    }
    fn val(&mut self) -> Result<Json, JsonError> {
        self.ws();
        self.depth += 1;
        if self.depth > 512 { return self.fail("nested too deeply") }
        let v = match self.s.get(self.i) {
            Some(b'{') => {
                self.i += 1;
                let mut o: Vec<(String, Json)> = vec![];
                self.ws();
                if self.s.get(self.i) == Some(&b'}') { self.i += 1 } else {
                    loop {
                        self.ws();
                        let k = self.str()?;
                        if o.iter().any(|(x, _)| *x == k) { return self.fail(&format!("duplicate key {k:?}")) }
                        self.ws();
                        if self.s.get(self.i) != Some(&b':') { return self.fail("\":\" expected") }
                        self.i += 1;
                        let v = self.val()?;
                        o.push((k, v));
                        self.ws();
                        match self.s.get(self.i) { Some(b',') => { self.i += 1; continue } Some(b'}') => { self.i += 1; break } _ => return self.fail("\",\" or \"}\" expected") }
                    }
                }
                Json::Obj(o)
            }
            Some(b'[') => {
                self.i += 1;
                let mut a = vec![];
                self.ws();
                if self.s.get(self.i) == Some(&b']') { self.i += 1 } else {
                    loop {
                        a.push(self.val()?);
                        self.ws();
                        match self.s.get(self.i) { Some(b',') => { self.i += 1; continue } Some(b']') => { self.i += 1; break } _ => return self.fail("\",\" or \"]\" expected") }
                    }
                }
                Json::Arr(a)
            }
            Some(b'"') => Json::Str(self.str()?),
            _ => {
                for (lit, v) in [("true", Json::Bool(true)), ("false", Json::Bool(false)), ("null", Json::Null)] {
                    if self.s[self.i..].starts_with(lit.as_bytes()) { self.i += lit.len(); self.depth -= 1; return Ok(v) }
                }
                // -?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?
                let st = self.i;
                let digits = |p: &mut Self| { let a = p.i; while p.i < p.s.len() && p.s[p.i].is_ascii_digit() { p.i += 1 } p.i - a };
                if self.s.get(self.i) == Some(&b'-') { self.i += 1 }
                match self.s.get(self.i) { Some(b'0') => self.i += 1, Some(b'1'..=b'9') => { digits(self) ; } _ => { self.i = st; return self.fail("value expected") } }
                if self.s.get(self.i) == Some(&b'.') { let save = self.i; self.i += 1; if digits(self) == 0 { self.i = save } }
                if matches!(self.s.get(self.i), Some(b'e' | b'E')) {
                    let save = self.i; self.i += 1;
                    if matches!(self.s.get(self.i), Some(b'+' | b'-')) { self.i += 1 }
                    if digits(self) == 0 { self.i = save }
                }
                let t = std::str::from_utf8(&self.s[st..self.i]).unwrap();
                let n: f64 = t.parse().map_err(|_| JsonError { at: st, message: "strict JSON: bad number".into() })?;
                if !n.is_finite() { return self.fail("number out of range") }
                Json::Num(n)
            }
        };
        self.depth -= 1;
        Ok(v)
    }
}

/// ECMAScript Number::toString (the JCS number form): shortest round-trip digits, then ES's layout rules.
pub fn es_number(v: f64) -> String {
    if v == 0.0 { return "0".into() }
    if !v.is_finite() { return "null".into() }
    let neg = v < 0.0;
    // the fewest significant digits that read back as v, and of those the one closest to v (ES 7.1.12.1):
    // Rust's `{:.N e}` rounds correctly, so the first N that round-trips gives it. (Rust's plain `{:e}`
    // is shortest too but may pick another of equally short candidates: 1658206780088562.3 vs .2.)
    let a = v.abs();
    // integers below 2^53 (most numbers in a work): their decimal digits, no search
    if a < 9007199254740992.0 && a.fract() == 0.0 && a < 1e21 { let i = a as u64; return if neg { format!("-{i}") } else { i.to_string() } }
    // the shortest length is the one `{:e}` finds; the correctly rounded string of that length is ES's choice
    let short = format!("{a:e}");
    let k0 = short.split_once('e').unwrap().0.chars().filter(|c| c.is_ascii_digit()).count();
    let e = (k0..=17).map(|k| format!("{:.*e}", k - 1, a)).find(|s| s.parse::<f64>().ok() == Some(a)).unwrap_or(short);
    let (mant, exp) = e.split_once('e').unwrap();
    let digits: String = mant.chars().filter(|c| *c != '.').collect();
    let k = digits.len() as i32;
    let n = exp.parse::<i32>().unwrap() + 1;
    let body = if k <= n && n <= 21 { format!("{digits}{}", "0".repeat((n - k) as usize)) }
        else if 0 < n && n <= 21 { format!("{}.{}", &digits[..n as usize], &digits[n as usize..]) }
        else if -6 < n && n <= 0 { format!("0.{}{digits}", "0".repeat((-n) as usize)) }
        else {
            let rest = if k > 1 { format!(".{}", &digits[1..]) } else { String::new() };
            format!("{}{rest}e{}{}", &digits[..1], if n - 1 >= 0 { "+" } else { "-" }, (n - 1).abs())
        };
    if neg { format!("-{body}") } else { body }
}

/// JSON.stringify of a string: `"` `\` and controls escaped (\b \f \n \r \t, else \u00xx), the rest as is.
fn es_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""), '\\' => out.push_str("\\\\"), '\u{8}' => out.push_str("\\b"), '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"), '\r' => out.push_str("\\r"), '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// RFC 8785 canonical form.
pub fn canonical(v: &Json) -> String { let mut s = String::new(); write(v, &mut s); s }
fn write(v: &Json, out: &mut String) {
    match v {
        Json::Null => out.push_str("null"),
        Json::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Json::Num(n) => out.push_str(&es_number(*n)),
        Json::Str(s) => es_string(s, out),
        Json::Arr(a) => { out.push('['); for (i, x) in a.iter().enumerate() { if i > 0 { out.push(',') } write(x, out) } out.push(']') }
        Json::Obj(o) => {
            // names in UTF-16 code unit order
            let mut keys: Vec<&(String, Json)> = o.iter().collect();
            keys.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            out.push('{');
            for (i, (k, x)) in keys.into_iter().enumerate() { if i > 0 { out.push(',') } es_string(k, out); out.push(':'); write(x, out) }
            out.push('}');
        }
    }
}

/// The canonical form of a serde_json value directly (no text round trip): the store hashes every work.
pub fn canonical_value(v: &serde_json::Value) -> String { let mut s = String::new(); write_value(v, &mut s); s }
fn write_value(v: &serde_json::Value, out: &mut String) {
    use serde_json::Value as V;
    match v {
        V::Null => out.push_str("null"),
        V::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        V::Number(n) => out.push_str(&es_number(n.as_f64().unwrap_or(f64::NAN))),
        V::String(s) => es_string(s, out),
        V::Array(a) => { out.push('['); for (i, x) in a.iter().enumerate() { if i > 0 { out.push(',') } write_value(x, out) } out.push(']') }
        V::Object(o) => {
            let mut keys: Vec<(&String, &V)> = o.iter().collect();
            keys.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
            out.push('{');
            for (i, (k, x)) in keys.into_iter().enumerate() { if i > 0 { out.push(',') } es_string(k, out); out.push(':'); write_value(x, out) }
            out.push('}');
        }
    }
}

/// SHA-256 (hex) of the canonical form: the store's and the contract's hash of a JSON document.
pub fn hash(v: &Json) -> String { hex(&Sha256::digest(canonical(v).as_bytes())) }
pub fn sha256_hex(bytes: &[u8]) -> String { hex(&Sha256::digest(bytes)) }
fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_rfc8785_vectors() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../contracts/lce-01/vectors/rfc8785");
        let mut n = 0;
        for e in std::fs::read_dir(&dir).unwrap() {
            let p = e.unwrap().path();
            let name = p.file_name().unwrap().to_string_lossy().to_string();
            let Some(stem) = name.strip_suffix(".input.json") else { continue };
            let input = std::fs::read_to_string(&p).unwrap();
            let want = std::fs::read_to_string(dir.join(format!("{stem}.output.json"))).unwrap();
            assert_eq!(canonical(&parse_strict(&input).unwrap()), want.trim_end_matches('\n'), "{stem}");
            n += 1;
        }
        assert!(n >= 4);
    }

    #[test]
    fn strict_parse_refuses_what_jcs_cannot_hash() {
        for bad in [r#"{"a":1,"a":2}"#, r#"{"a":{"b":1,"b":1}}"#, r#"["\ud800"]"#, r#"{"\udc00":1}"#, "[NaN]", "[1e400]", "[01]", r#"{"a":1,}"#, "[1] 2", "\"\u{1}\""] {
            assert!(parse_strict(bad).is_err(), "{bad}");
        }
        assert_eq!(canonical(&parse_strict(r#"{"😂":1,"€":2}"#).unwrap()), "{\"€\":2,\"😂\":1}");
    }

    #[test]
    fn numbers_as_ecmascript_writes_them() {
        for (v, s) in [(0.0, "0"), (-0.0, "0"), (1.0, "1"), (-1.5, "-1.5"), (1e21, "1e+21"), (1e20, "100000000000000000000"), (123456789012345680000.0, "123456789012345680000"),
            (0.000001, "0.000001"), (1e-7, "1e-7"), (1.5e-7, "1.5e-7"), (0.1 + 0.2, "0.30000000000000004"), (5e-324, "5e-324"), (1.7976931348623157e308, "1.7976931348623157e+308"),
            (4.35, "4.35"), (1658206780088562.2, "1658206780088562.2"), (0.5, "0.5"), (100.0, "100"), (123.456, "123.456"), (-1e-6, "-0.000001")] {
            assert_eq!(es_number(v), s, "{v}");
        }
    }
}
