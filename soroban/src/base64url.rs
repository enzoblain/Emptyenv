/// Decodes unpadded base64url into `out` and returns the written part.
///
/// Strict: only the canonical encoding is accepted, so padding, characters
/// outside the alphabet and non-zero trailing bits all return `None`, as does
/// an output that does not fit.
pub fn decode<'a>(input: &[u8], out: &'a mut [u8]) -> Option<&'a [u8]> {
    if input.len() % 4 == 1 {
        return None;
    }
    let (mut pending, mut bits, mut len) = (0u32, 0u32, 0usize);
    for &c in input {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' => 62,
            b'_' => 63,
            _ => return None,
        };
        pending = (pending << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            *out.get_mut(len)? = (pending >> bits) as u8;
            len += 1;
            pending &= (1 << bits) - 1;
        }
    }
    if pending != 0 {
        return None;
    }
    Some(&out[..len])
}

#[cfg(test)]
mod test {
    use super::decode;

    #[test]
    fn accepts_only_the_canonical_encoding() {
        let mut out = [0u8; 4];
        assert_eq!(decode(b"", &mut out), Some(&b""[..]));
        assert_eq!(decode(b"TQ", &mut out), Some(&b"M"[..]));
        assert_eq!(decode(b"TWE", &mut out), Some(&b"Ma"[..]));
        assert_eq!(decode(b"-_-_", &mut out), Some(&[0xfb, 0xff, 0xbf][..]));
        for bad in [
            &b"T"[..], // impossible length
            b"TQ==",   // padding
            b"TR",     // non-zero trailing bits
            b"TWF",
            b"+/+/", // standard alphabet
            b"TQ\n",
            b"TWFuTWFu", // too long for the output
        ] {
            assert_eq!(decode(bad, &mut out), None, "{bad:?}");
        }
    }
}
