//! A small JSON reader for the recipe (plan 6.5, 8.1 R2): objects, arrays, strings, numbers, booleans and null.
//! The recipe crosses a trust boundary, so input length and nesting depth are capped and anything malformed is an error.
//! Numbers go through `str::parse::<f64>`, which rounds correctly, so V8's shortest round-trip output comes back bit for bit.

/// A normalized recipe with all 65 face slots filled in is about 180 KB (plan 7.1 allows face numbers up to 64), so the cap is 256 KiB.
pub const MAX_LEN: usize = 256 * 1024;
pub const MAX_DEPTH: usize = 16;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    String(String),
    Array(Vec<Value>),
    /// Keys in input order; duplicate keys are rejected while parsing.
    Object(Vec<(String, Value)>),
}

impl Value {
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Object(entries) => entries.iter().find(|(name, _)| name == key).map(|(_, value)| value),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonError(pub &'static str);

pub fn parse(input: &[u8]) -> Result<Value, JsonError> {
    if input.len() > MAX_LEN {
        return Err(JsonError("input too long"));
    }
    let text = std::str::from_utf8(input).map_err(|_| JsonError("invalid UTF-8"))?;
    let mut parser = Parser { bytes: text.as_bytes(), text, pos: 0 };
    parser.skip_ws();
    let value = parser.value(0)?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() {
        return Err(JsonError("trailing characters"));
    }
    Ok(value)
}

struct Parser<'a> {
    bytes: &'a [u8],
    text: &'a str,
    pos: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    fn literal(&mut self, word: &str, value: Value) -> Result<Value, JsonError> {
        if self.bytes[self.pos..].starts_with(word.as_bytes()) {
            self.pos += word.len();
            Ok(value)
        } else {
            Err(JsonError("unexpected character"))
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, JsonError> {
        match self.peek() {
            None => Err(JsonError("unexpected end")),
            Some(b'{') => self.object(depth + 1),
            Some(b'[') => self.array(depth + 1),
            Some(b'"') => self.string().map(Value::String),
            Some(b't') => self.literal("true", Value::Bool(true)),
            Some(b'f') => self.literal("false", Value::Bool(false)),
            Some(b'n') => self.literal("null", Value::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            Some(_) => Err(JsonError("unexpected character")),
        }
    }

    fn object(&mut self, depth: usize) -> Result<Value, JsonError> {
        if depth > MAX_DEPTH {
            return Err(JsonError("nesting too deep"));
        }
        self.pos += 1;
        let mut entries: Vec<(String, Value)> = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Value::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(JsonError("expected a key"));
            }
            let key = self.string()?;
            if entries.iter().any(|(name, _)| *name == key) {
                return Err(JsonError("duplicate key"));
            }
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(JsonError("expected ':'"));
            }
            self.pos += 1;
            self.skip_ws();
            let value = self.value(depth)?;
            entries.push((key, value));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(Value::Object(entries));
                }
                _ => return Err(JsonError("expected ',' or '}'")),
            }
        }
    }

    fn array(&mut self, depth: usize) -> Result<Value, JsonError> {
        if depth > MAX_DEPTH {
            return Err(JsonError("nesting too deep"));
        }
        self.pos += 1;
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Value::Array(items));
        }
        loop {
            self.skip_ws();
            items.push(self.value(depth)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(Value::Array(items));
                }
                _ => return Err(JsonError("expected ',' or ']'")),
            }
        }
    }

    fn hex4(&mut self) -> Result<u32, JsonError> {
        let digits = self.text.get(self.pos..self.pos + 4).ok_or(JsonError("short \\u escape"))?;
        if !digits.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(JsonError("bad \\u escape"));
        }
        self.pos += 4;
        Ok(u32::from_str_radix(digits, 16).expect("checked hex digits"))
    }

    fn string(&mut self) -> Result<String, JsonError> {
        self.pos += 1;
        let mut out = String::new();
        loop {
            let start = self.pos;
            while let Some(b) = self.peek() {
                if b == b'"' || b == b'\\' || b < 0x20 {
                    break;
                }
                self.pos += 1;
            }
            out.push_str(&self.text[start..self.pos]);
            match self.peek() {
                None => return Err(JsonError("unterminated string")),
                Some(b'"') => {
                    self.pos += 1;
                    return Ok(out);
                }
                Some(b'\\') => {
                    self.pos += 1;
                    let escape = self.peek().ok_or(JsonError("unterminated string"))?;
                    self.pos += 1;
                    match escape {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'/' => out.push('/'),
                        b'b' => out.push('\u{8}'),
                        b'f' => out.push('\u{c}'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let high = self.hex4()?;
                            let code = if (0xd800..0xdc00).contains(&high) {
                                if !self.bytes[self.pos..].starts_with(b"\\u") {
                                    return Err(JsonError("lone surrogate"));
                                }
                                self.pos += 2;
                                let low = self.hex4()?;
                                if !(0xdc00..0xe000).contains(&low) {
                                    return Err(JsonError("lone surrogate"));
                                }
                                0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00)
                            } else {
                                high
                            };
                            out.push(char::from_u32(code).ok_or(JsonError("lone surrogate"))?);
                        }
                        _ => return Err(JsonError("bad escape")),
                    }
                }
                Some(_) => return Err(JsonError("control character in string")),
            }
        }
    }

    fn digits(&mut self) -> usize {
        let start = self.pos;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        self.pos - start
    }

    fn number(&mut self) -> Result<Value, JsonError> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        if self.peek() == Some(b'0') {
            self.pos += 1;
        } else if self.digits() == 0 {
            return Err(JsonError("bad number"));
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if self.digits() == 0 {
                return Err(JsonError("bad number"));
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if self.digits() == 0 {
                return Err(JsonError("bad number"));
            }
        }
        let value: f64 = self.text[start..self.pos].parse().map_err(|_| JsonError("bad number"))?;
        // JSON.parse turns 1e999 into Infinity; a recipe never carries one, so treat it as malformed.
        if !value.is_finite() {
            return Err(JsonError("number out of range"));
        }
        Ok(Value::Number(value))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_kind() {
        let value = parse(br#" {"a": [1, -0.5, 2e3, true, false, null], "s": "x\"\\\/\n\u00e9\ud83d\ude00", "o": {}} "#).unwrap();
        assert_eq!(
            value.get("a"),
            Some(&Value::Array(vec![
                Value::Number(1.0),
                Value::Number(-0.5),
                Value::Number(2000.0),
                Value::Bool(true),
                Value::Bool(false),
                Value::Null
            ]))
        );
        assert_eq!(value.get("s"), Some(&Value::String("x\"\\/\n\u{e9}\u{1f600}".into())));
        assert_eq!(value.get("o"), Some(&Value::Object(vec![])));
    }

    #[test]
    fn numbers_round_trip_like_v8() {
        // V8 prints the shortest round-trip decimal; parse must give the same bits back.
        for bits in [0x3fb999999999999au64, 0x3fd5555555555555, 0x3fefffffffffffff, 0x0000000000000001, 0x7fefffffffffffff] {
            let text = format!("{:?}", f64::from_bits(bits));
            assert_eq!(parse(text.as_bytes()), Ok(Value::Number(f64::from_bits(bits))), "{text}");
        }
        assert!(matches!(parse(b"-0"), Ok(Value::Number(z)) if z == 0.0 && z.is_sign_negative()));
    }

    #[test]
    fn rejects_malformed_input() {
        let bad: &[&[u8]] = &[
            b"", b"{", b"}", b"[1,]", b"{\"a\":1,}", b"{\"a\" 1}", b"{a:1}", b"01", b"1.", b".5", b"-", b"1e", b"+1",
            b"NaN", b"Infinity", b"1e999", b"tru", b"nul", b"\"abc", b"\"\\x\"", b"\"\\ud800\"", b"\"\\udc00\"",
            b"\"a\nb\"", b"{\"a\":1}{", b"[1] 2", b"{\"a\":1,\"a\":2}", b"\xff", b"'a'",
        ];
        for input in bad {
            assert!(parse(input).is_err(), "{:?}", String::from_utf8_lossy(input));
        }
    }

    #[test]
    fn caps_depth_and_length() {
        let nested = |depth: usize| format!("{}{}", "[".repeat(depth), "]".repeat(depth));
        assert!(parse(nested(MAX_DEPTH).as_bytes()).is_ok());
        assert_eq!(parse(nested(MAX_DEPTH + 1).as_bytes()), Err(JsonError("nesting too deep")));
        let objects = |depth: usize| format!("{}1{}", "{\"a\":".repeat(depth), "}".repeat(depth));
        assert!(parse(objects(MAX_DEPTH).as_bytes()).is_ok());
        assert!(parse(objects(MAX_DEPTH + 1).as_bytes()).is_err());
        let long = format!("\"{}\"", "a".repeat(MAX_LEN - 2));
        assert!(parse(long.as_bytes()).is_ok());
        assert_eq!(parse(format!("{long} ").as_bytes()), Err(JsonError("input too long")));
        // A deep input far past the cap fails at the cap, not with a stack overflow.
        assert!(parse(nested(10_000).as_bytes()).is_err());
    }
}
