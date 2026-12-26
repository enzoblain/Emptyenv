//! Strict reader for the top level of one JSON object.
//!
//! The whole text is checked against the JSON grammar, but only top-level
//! members can be read: a token's nested `act` object has its own `aud`, which
//! must never be mistaken for the token's.

/// More members than any expected document has; bounds the duplicate check.
const MAX_MEMBERS: usize = 48;
/// Deepest nesting accepted, counting the outer object.
const MAX_DEPTH: u32 = 8;

/// A parsed object whose member names are unique.
pub struct Object<'a> {
    members: [(&'a [u8], &'a [u8]); MAX_MEMBERS],
    len: usize,
}

impl<'a> Object<'a> {
    /// Parses `text`, which must hold exactly one object.
    ///
    /// Returns `None` if the text is not valid JSON, if a top-level name is
    /// repeated, or if one contains an escape (it could hide a repetition).
    pub fn parse(text: &'a [u8]) -> Option<Self> {
        core::str::from_utf8(text).ok()?;
        let mut object = Object {
            members: [(&[], &[]); MAX_MEMBERS],
            len: 0,
        };
        let mut reader = Reader { text, at: 0 };
        reader.space();
        reader.members(1, |name, value| object.insert(name, value))?;
        reader.space();
        (reader.at == text.len()).then_some(object)
    }

    fn insert(&mut self, name: &'a [u8], value: &'a [u8]) -> Option<()> {
        if name.contains(&b'\\') || self.has(name) {
            return None;
        }
        *self.members.get_mut(self.len)? = (name, value);
        self.len += 1;
        Some(())
    }

    fn raw(&self, name: &[u8]) -> Option<&'a [u8]> {
        self.members[..self.len]
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, value)| *value)
    }

    /// Whether the object has a top-level member called `name`.
    pub fn has(&self, name: &[u8]) -> bool {
        self.raw(name).is_some()
    }

    /// Reads a string member. A string that uses escapes is refused rather
    /// than decoded: none of the expected values needs one.
    pub fn string(&self, name: &[u8]) -> Option<&'a [u8]> {
        let inner = self.raw(name)?.strip_prefix(b"\"")?.strip_suffix(b"\"")?;
        (!inner.contains(&b'\\')).then_some(inner)
    }

    /// Reads a non-negative integer member written with digits only.
    pub fn integer(&self, name: &[u8]) -> Option<u64> {
        self.raw(name)?.iter().try_fold(0u64, |total, c| {
            let digit = c.is_ascii_digit().then(|| u64::from(c - b'0'))?;
            total.checked_mul(10)?.checked_add(digit)
        })
    }
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn peek(&self) -> Option<u8> {
        self.text.get(self.at).copied()
    }

    fn next(&mut self) -> Option<u8> {
        let c = self.peek()?;
        self.at += 1;
        Some(c)
    }

    fn eat(&mut self, expected: u8) -> Option<()> {
        (self.next()? == expected).then_some(())
    }

    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.at += 1;
        }
    }

    /// Reads an object, handing each name (without quotes) and raw value over.
    fn members(
        &mut self,
        depth: u32,
        mut each: impl FnMut(&'a [u8], &'a [u8]) -> Option<()>,
    ) -> Option<()> {
        self.eat(b'{')?;
        self.space();
        if self.peek()? == b'}' {
            return self.eat(b'}');
        }
        loop {
            let name = self.string()?;
            self.space();
            self.eat(b':')?;
            self.space();
            let start = self.at;
            self.value(depth)?;
            each(name, &self.text[start..self.at])?;
            self.space();
            match self.next()? {
                b',' => self.space(),
                b'}' => return Some(()),
                _ => return None,
            }
        }
    }

    fn array(&mut self, depth: u32) -> Option<()> {
        self.eat(b'[')?;
        self.space();
        if self.peek()? == b']' {
            return self.eat(b']');
        }
        loop {
            self.value(depth)?;
            self.space();
            match self.next()? {
                b',' => self.space(),
                b']' => return Some(()),
                _ => return None,
            }
        }
    }

    fn value(&mut self, depth: u32) -> Option<()> {
        match self.peek()? {
            b'"' => self.string().map(|_| ()),
            b'{' if depth < MAX_DEPTH => self.members(depth + 1, |_, _| Some(())),
            b'[' if depth < MAX_DEPTH => self.array(depth + 1),
            b't' => self.literal(b"true"),
            b'f' => self.literal(b"false"),
            b'n' => self.literal(b"null"),
            _ => self.number(),
        }
    }

    fn literal(&mut self, word: &[u8]) -> Option<()> {
        word.iter().try_for_each(|c| self.eat(*c))
    }

    fn string(&mut self) -> Option<&'a [u8]> {
        self.eat(b'"')?;
        let start = self.at;
        loop {
            match self.next()? {
                b'"' => return Some(&self.text[start..self.at - 1]),
                b'\\' => match self.next()? {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => (),
                    b'u' => {
                        for _ in 0..4 {
                            self.next()?.is_ascii_hexdigit().then_some(())?;
                        }
                    }
                    _ => return None,
                },
                0..=0x1f => return None,
                _ => (),
            }
        }
    }

    fn digits(&mut self) -> Option<()> {
        self.next()?.is_ascii_digit().then_some(())?;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        Some(())
    }

    fn number(&mut self) -> Option<()> {
        if self.peek()? == b'-' {
            self.at += 1;
        }
        // JSON forbids leading zeros.
        if self.peek()? == b'0' {
            self.at += 1;
        } else {
            self.digits()?;
        }
        if self.peek() == Some(b'.') {
            self.at += 1;
            self.digits()?;
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.at += 1;
            }
            self.digits()?;
        }
        Some(())
    }
}

#[cfg(test)]
mod test;
