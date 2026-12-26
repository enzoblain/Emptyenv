extern crate std;

use super::Object;
use std::{format, string::String};

#[test]
fn reads_top_level_members_only() {
    let text = br#" { "act" : {"aud":"nested","x":[1,{"aud":"deeper"}]}, "aud":"top", "n":12, "e":"\u00e9\"" } "#;
    let object = Object::parse(text).unwrap();
    assert_eq!(object.string(b"aud"), Some(&b"top"[..]));
    assert_eq!(object.integer(b"n"), Some(12));
    assert!(object.has(b"act") && !object.has(b"x"));
    assert_eq!(object.string(b"act"), None);
    assert_eq!(object.string(b"e"), None, "escaped values are not read");
    assert!(Object::parse(b"{}").is_some());
}

#[test]
fn integers_are_plain_digits_that_fit() {
    for (raw, expected) in [
        ("0", Some(0)),
        ("18446744073709551615", Some(u64::MAX)),
        ("18446744073709551616", None),
        ("-1", None),
        ("1.0", None),
        ("1e3", None),
        ("\"1\"", None),
        ("null", None),
    ] {
        let text = format!("{{\"n\":{raw}}}");
        let object = Object::parse(text.as_bytes()).unwrap();
        assert_eq!(object.integer(b"n"), expected, "{raw}");
    }
}

#[test]
fn refuses_anything_malformed_or_ambiguous() {
    for bad in [
        "",
        "[]",
        "null",
        "{",
        "{}{}",
        "{} x",
        r#"{"a":1,}"#,
        r#"{,"a":1}"#,
        r#"{"a" 1}"#,
        r#"{"a":}"#,
        r#"{a:1}"#,
        r#"{'a':1}"#,
        r#"{"a":1 "b":2}"#,
        r#"{"a":01}"#,
        r#"{"a":+1}"#,
        r#"{"a":1.}"#,
        r#"{"a":.5}"#,
        r#"{"a":1e}"#,
        r#"{"a":-}"#,
        r#"{"a":tru}"#,
        r#"{"a":NaN}"#,
        r#"{"a":[1,]}"#,
        r#"{"a":[1}"#,
        r#"{"a":{"b":1]}"#,
        r#"{"a":"\x"}"#,
        r#"{"a":"\u12g4"}"#,
        "{\"a\":\"line\nbreak\"}",
        r#"{"a":"open}"#,
        r#"{"a":1}//"#,
        // Repeated names, plain or hidden behind an escape.
        r#"{"a":1,"a":1}"#,
        r#"{"aud":1,"a\u0075d":2}"#,
    ] {
        assert!(Object::parse(bad.as_bytes()).is_none(), "{bad}");
    }
    assert!(Object::parse(b"{\"a\":\"\xff\"}").is_none(), "not UTF-8");
}

#[test]
fn bounds_depth_and_member_count() {
    let nested = |n: usize| format!("{{\"a\":{}{}}}", "[".repeat(n), "]".repeat(n));
    assert!(Object::parse(nested(7).as_bytes()).is_some());
    assert!(Object::parse(nested(8).as_bytes()).is_none());

    let wide = |n: usize| {
        let members: std::vec::Vec<String> = (0..n).map(|i| format!("\"{i}\":0")).collect();
        format!("{{{}}}", members.join(","))
    };
    assert!(Object::parse(wide(48).as_bytes()).is_some());
    assert!(Object::parse(wide(49).as_bytes()).is_none());
}
