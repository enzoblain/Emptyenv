//! What the token verifier refuses.

use super::*;

/// A token for the right call, with one part of its claims replaced.
fn with_claim(from: &str, to: &str) -> Result<(), Error> {
    Setup::new().check_token(|hash| {
        let valid = claims(hash);
        let changed = valid.replacen(from, to, 1);
        assert_ne!(valid, changed, "{from} not found");
        sign(&changed)
    })
}

fn with_header(header: &str) -> Result<(), Error> {
    Setup::new().check_token(|hash| sign_with(test_key(), header, &claims(hash)))
}

/// Signs a padded block chosen by the test: `block^d mod n`.
fn raw_sign(block: &[u8; 256]) -> [u8; 256] {
    let key = test_key();
    let signature =
        rsa::BigUint::from_bytes_be(block).modpow(rsa::traits::PrivateKeyParts::d(key), key.n());
    let bytes = signature.to_bytes_be();
    let mut padded = [0; 256];
    padded[256 - bytes.len()..].copy_from_slice(&bytes);
    padded
}

#[test]
fn accepts_a_valid_token() {
    assert_eq!(Setup::new().check_token(|hash| sign(&claims(hash))), Ok(()));
}

#[test]
fn refuses_another_project() {
    assert_eq!(
        with_claim("prj_test", "prj_other"),
        Err(Error::WrongProject)
    );
    assert_eq!(with_claim("prj_test", "prj_tes"), Err(Error::WrongProject));
}

#[test]
fn refuses_other_environments() {
    for other in ["preview", "development", "Production", "production "] {
        assert_eq!(
            with_claim("\"production\"", &format!("\"{other}\"")),
            Err(Error::WrongEnvironment)
        );
    }
}

#[test]
fn refuses_another_issuer() {
    assert_eq!(
        with_claim(ISSUER, "https://test-issuer.invalid"),
        Err(Error::WrongIssuer)
    );
}

#[test]
fn refuses_an_expired_token() {
    let expires = |at: u64| {
        with_claim(
            &format!("\"exp\":{}", NOW + 7_200),
            &format!("\"exp\":{at}"),
        )
    };
    assert_eq!(expires(NOW - 1), Err(Error::Expired));
    assert_eq!(expires(NOW), Err(Error::Expired));
    assert_eq!(expires(NOW + 1), Ok(()));
    assert_eq!(expires(NOW + DAY), Ok(()));
    assert_eq!(expires(NOW + DAY + 1), Err(Error::LifetimeTooLong));
    assert_eq!(expires(u64::MAX), Err(Error::LifetimeTooLong));
}

#[test]
fn refuses_a_token_from_the_future() {
    let starts = |at: u64| with_claim(&format!("\"nbf\":{NOW}"), &format!("\"nbf\":{at}"));
    assert_eq!(starts(NOW + 60), Ok(()));
    assert_eq!(starts(NOW + 61), Err(Error::NotYetValid));
}

#[test]
fn refuses_a_token_for_another_call() {
    let setup = Setup::new();
    let payload = [7; 32];
    let signed = setup.transfer(&setup.shop, 100);
    let proof = setup.server(&sign(&claims(&setup.hash(&payload, &signed))));

    let sent = setup.transfer(&setup.shop, 101);
    assert_eq!(
        setup.check(payload, proof.clone(), &[Context::Contract(sent)]),
        Err(Error::WrongAudience)
    );
    // Same call, but another nonce or expiration ledger.
    assert_eq!(
        setup.check([8; 32], proof.clone(), &[Context::Contract(signed.clone())]),
        Err(Error::WrongAudience)
    );
    // Same everything, on another network.
    setup.env.ledger().set_network_id([9; 32]);
    assert_eq!(
        setup.check(payload, proof, &[Context::Contract(signed)]),
        Err(Error::WrongAudience)
    );
}

#[test]
fn refuses_a_token_for_another_account() {
    let (a, b) = (Setup::new(), Setup::new());
    let other = Address::generate(&a.env);
    let call = a.transfer(&a.shop, 100);
    let mine = a.hash(&[7; 32], &call);
    let theirs = Setup { id: other, ..b }.hash(&[7; 32], &call);
    assert_ne!(mine, theirs);
    let proof = a.server(&sign(&claims(&theirs)));
    assert_eq!(
        a.check([7; 32], proof, &[Context::Contract(call)]),
        Err(Error::WrongAudience)
    );
}

#[test]
fn reads_the_top_level_audience_only() {
    // The right hash sits in the nested `act`, first in the text.
    let result = Setup::new().check_token(|hash| {
        let right = hex(hash);
        sign(&claims(&[1; 32]).replacen("https://test-issuer.invalid/default", &right, 1))
    });
    assert_eq!(result, Err(Error::WrongAudience));
    // Without a top-level audience, the nested one is not a substitute.
    let result = Setup::new().check_token(|hash| {
        let right = hex(hash);
        let text = claims(hash)
            .replacen(&format!(r#""aud":"{right}","#), "", 1)
            .replacen("https://test-issuer.invalid/default", &right, 1);
        assert_eq!(text.matches("\"aud\"").count(), 1);
        sign(&text)
    });
    assert_eq!(result, Err(Error::MalformedToken));
}

#[test]
fn refuses_duplicate_claims() {
    for (from, to) in [
        ("{", r#"{"project_id":"prj_test","#),
        ("{", r#"{"environment":"preview","#),
        ("{", r#"{"exp":1,"#),
        ("{", r#"{"unused":1,"unused":1,"#),
        // `aud` written with an escape.
        ("{", r#"{"\u0061ud":"x","#),
    ] {
        assert_eq!(with_claim(from, to), Err(Error::MalformedToken), "{to}");
    }
}

#[test]
fn refuses_malformed_claims() {
    let exp = format!("\"exp\":{}", NOW + 7_200);
    for (from, to) in [
        ("\"production\"", "production"),
        ("\"production\"", "[\"production\"]"),
        ("\"production\"", "\"product\\u0069on\""),
        ("\"production\"", "true"),
        ("\"environment\"", "\"Environment\""),
        ("\"prj_test\"", "null"),
        ("\"aud\":\"", "\"aud\":[\""),
        ("\"iss\":", "\"iss\""),
        ("{", "{,"),
        ("{", "[{"),
        (exp.as_str(), "\"exp\":\"9999999999\""),
        (exp.as_str(), "\"exp\":1800007200.0"),
        (exp.as_str(), "\"exp\":18e8"),
        (exp.as_str(), "\"exp\":-1"),
        (exp.as_str(), "\"exp\":01800007200"),
        (exp.as_str(), "\"exp\":99999999999999999999"),
        ("\"exp\"", "\"expires\""),
        ("\"nbf\"", "\"notBefore\""),
    ] {
        assert_eq!(with_claim(from, to), Err(Error::MalformedToken), "{to}");
    }
}

#[test]
fn refuses_malformed_tokens() {
    let setup = Setup::new();
    let edit = |change: fn(Text) -> Text| setup.check_token(|hash| change(sign(&claims(hash))));
    assert_eq!(edit(|_| Text::new()), Err(Error::MalformedToken));
    assert_eq!(edit(|t| t + "."), Err(Error::MalformedToken));
    assert_eq!(edit(|t| format!(" {t}")), Err(Error::MalformedToken));
    assert_eq!(
        edit(|t| t.rsplit_once('.').unwrap().0.to_string()),
        Err(Error::MalformedToken)
    );
    assert_eq!(
        edit(|t| t.replacen('.', "=.", 1)),
        Err(Error::MalformedToken)
    );
    assert_eq!(edit(|_| "a".repeat(4_097)), Err(Error::MalformedToken));
    // The signature: missing, padded, too short, or with stray low bits.
    let unsigned = |t: Text| t.rsplit_once('.').unwrap().0.to_string() + ".";
    assert_eq!(
        setup.check_token(|h| unsigned(sign(&claims(h)))),
        Err(Error::BadSignature)
    );
    assert_eq!(edit(|t| t + "=="), Err(Error::BadSignature));
    assert_eq!(
        edit(|t| t[..t.len() - 4].to_string()),
        Err(Error::BadSignature)
    );
    assert_eq!(
        edit(|mut t| {
            let last = t.pop().unwrap();
            t.push((last as u8 + 1) as char);
            t
        }),
        Err(Error::BadSignature)
    );
}

#[test]
fn refuses_other_algorithms_and_headers() {
    let kid = format!("\"kid\":\"{KID}\"");
    for alg in ["none", "HS256", "RS384", "RS512", "PS256", "ES256", "rs256"] {
        assert_eq!(
            with_header(&format!(r#"{{"alg":"{alg}",{kid}}}"#)),
            Err(Error::WrongAlgorithm)
        );
    }
    for header in [
        format!("{{{kid}}}"),
        format!(r#"{{"alg":"none","alg":"RS256",{kid}}}"#),
        format!(r#"{{"alg":"RS256",{kid},"crit":["b64"],"b64":false}}"#),
        r#"{"alg":"RS256"}"#.to_string(),
        r#"{"alg":"RS256","kid":1}"#.to_string(),
        "not json".to_string(),
    ] {
        assert_eq!(with_header(&header), Err(Error::MalformedToken), "{header}");
    }
}

#[test]
fn refuses_an_unknown_kid() {
    for kid in ["other", "", "test-key2", &"k".repeat(129)] {
        assert_eq!(
            with_header(&format!(r#"{{"alg":"RS256","kid":"{kid}"}}"#)),
            Err(Error::UnknownKey)
        );
    }
}

#[test]
fn refuses_a_signature_from_another_key() {
    let result = Setup::new().check_token(|hash| sign_with(other_key(), &header(), &claims(hash)));
    assert_eq!(result, Err(Error::BadSignature));
}

#[test]
fn refuses_claims_changed_after_signing() {
    let result = Setup::new().check_token(|hash| {
        let preview = claims(hash).replace("production", "preview");
        let signed = sign(&preview);
        let signature = signed.rsplit_once('.').unwrap().1;
        let body = [header(), claims(hash)].map(|part| base64url(part.as_bytes()));
        format!("{}.{}.{signature}", body[0], body[1])
    });
    assert_eq!(result, Err(Error::BadSignature));
}

type Change<'a> = &'a dyn Fn(&mut [u8; 256]);

#[test]
fn refuses_bad_padding() {
    let setup = Setup::new();
    let with_block = |change: Change| {
        setup.check_token(|hash| {
            let signed = sign(&claims(hash));
            let body = signed.rsplit_once('.').unwrap().0;
            let mut block = [0xff; 256];
            block[0] = 0;
            block[1] = 1;
            block[204] = 0;
            block[205..224].copy_from_slice(&[
                0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02,
                0x01, 0x05, 0x00, 0x04, 0x20,
            ]);
            block[224..].copy_from_slice(&sha256(body.as_bytes()));
            change(&mut block);
            format!("{body}.{}", base64url(&raw_sign(&block)))
        })
    };
    assert_eq!(with_block(&|_| ()), Ok(()), "the unchanged block is valid");
    let bad: [(&str, Change); 6] = [
        ("block type 2", &|b| b[1] = 2),
        ("one padding byte changed", &|b| b[100] = 0xfe),
        ("no separator", &|b| b[204] = 0xff),
        ("SHA-512 identifier", &|b| b[219] = 3),
        // Bleichenbacher's 2006 forgery: short padding, garbage at the end.
        ("short padding, then garbage", &|b| {
            b.copy_within(204..256, 10);
            b[62..].fill(0xaa);
        }),
        // DigestInfo without its NULL parameters, a historic variant.
        ("missing NULL", &|b| {
            let digest: [u8; 32] = b[224..].try_into().unwrap();
            b[204..207].copy_from_slice(&[0xff, 0xff, 0x00]);
            b[207..224].copy_from_slice(&[
                0x30, 0x2f, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02,
                0x01, 0x04, 0x20,
            ]);
            b[224..].copy_from_slice(&digest);
        }),
    ];
    for (name, change) in bad {
        assert_eq!(with_block(change), Err(Error::BadSignature), "{name}");
    }
}

#[test]
fn refuses_a_signature_not_below_the_modulus() {
    // s + n verifies in a careless implementation, but has 257 bytes unless s
    // is small, so sign until it fits.
    let setup = Setup::new();
    let n = test_key().n();
    for i in 0..2_000u32 {
        let mut fits = false;
        let result = setup.check_token(|hash| {
            let signed = sign(&claims(hash).replacen('{', &format!("{{\"i\":{i},"), 1));
            let (body, signature) = signed.rsplit_once('.').unwrap();
            let mut decoded = [0; 256];
            crate::base64url::decode(signature.as_bytes(), &mut decoded).unwrap();
            let larger = (rsa::BigUint::from_bytes_be(&decoded) + n).to_bytes_be();
            fits = larger.len() == 256;
            format!("{body}.{}", base64url(&larger[..256]))
        });
        assert_eq!(result, Err(Error::BadSignature));
        if fits {
            return;
        }
    }
    panic!("no signature was small enough");
}
