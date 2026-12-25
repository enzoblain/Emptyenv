//! Official vectors for the RSA verification, which is written by hand. Their
//! origin, and why some are left out, is in `soroban/testdata/README.md`.

use super::*;
use crate::verifier::{is_supported_modulus, verify_rsa};
use serde_json::Value;

const WYCHEPROOF: &str =
    include_str!("../../testdata/wycheproof_rsa_signature_2048_sha256_test.json");
const NIST: &str = include_str!("../../testdata/nist_pkcs1v15_2048_sha256_e65537.json");

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap()
}

fn bytes(hex: &str) -> std::vec::Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect()
}

/// Reads a modulus, which may start with the zero byte of a DER integer.
fn modulus(hex: &str) -> [u8; 256] {
    let bytes = bytes(hex);
    let modulus = bytes.strip_prefix(&[0]).unwrap_or(&bytes);
    let modulus = modulus.try_into().unwrap();
    assert!(is_supported_modulus(&modulus));
    modulus
}

/// Presents `signature` in a token that is right in every other way, to an
/// account that trusts `modulus`.
fn check_in_token(modulus: &[u8; 256], signature: &[u8]) -> Result<(), Error> {
    let setup = Setup::new();
    let env = &setup.env;
    let key = SigningKey {
        kid: String::from_str(env, "vector"),
        modulus: BytesN::from_array(env, modulus),
    };
    let active_at = setup
        .as_owner("add_key", (key.clone(),).into_val(env))
        .add_key(&key);
    env.ledger().set_timestamp(active_at);
    setup.check_token(|hash| {
        let header = header().replace(KID, "vector");
        let body = [header, claims(hash)].map(|part| base64url(part.as_bytes()));
        format!("{}.{}.{}", body[0], body[1], base64url(signature))
    })
}

#[test]
fn agrees_with_wycheproof() {
    let file: Value = serde_json::from_str(WYCHEPROOF).unwrap();
    let (mut valid, mut invalid, mut acceptable) = (0, 0, 0);
    let (mut wrong_length, mut other_exponent) = (0, 0);
    for group in file["testGroups"].as_array().unwrap() {
        assert_eq!(text(group, "sha"), "SHA-256");
        let tests = group["tests"].as_array().unwrap();
        // The contract has no exponent to configure: it is always 65537.
        if text(&group["publicKey"], "publicExponent") != "010001" {
            other_exponent += tests.len();
            continue;
        }
        let modulus = modulus(text(&group["publicKey"], "modulus"));
        for test in tests {
            let expected = match text(test, "result") {
                "valid" => {
                    valid += 1;
                    true
                }
                "invalid" => {
                    invalid += 1;
                    false
                }
                // The only one leaves out the NULL of the algorithm identifier.
                // RFC 8017, appendix B.1, requires it in a signature, so the
                // strict answer is to refuse.
                "acceptable" => {
                    acceptable += 1;
                    assert_eq!(test["flags"], serde_json::json!(["MissingNull"]));
                    false
                }
                other => panic!("unknown result {other}"),
            };
            let signature = bytes(text(test, "sig"));
            let accepted = match signature.as_slice().try_into() {
                Ok(signature) => {
                    verify_rsa(&modulus, &sha256(&bytes(text(test, "msg"))), signature)
                }
                // Only the token verifier can receive another length. The other
                // vectors would prove nothing there: their messages are not
                // tokens, so even the valid ones would be refused.
                Err(_) => {
                    wrong_length += 1;
                    assert_eq!(
                        check_in_token(&modulus, &signature),
                        Err(Error::BadSignature)
                    );
                    false
                }
            };
            assert_eq!(accepted, expected, "{} {}", test["tcId"], test["comment"]);
        }
    }
    assert_eq!((valid, invalid, acceptable), (7, 249, 1));
    assert_eq!((wrong_length, other_exponent), (2, 2));
}

#[test]
fn agrees_with_nist() {
    let vectors: Value = serde_json::from_str(NIST).unwrap();
    let (mut valid, mut invalid) = (0, 0);
    for vector in vectors.as_array().unwrap() {
        assert_eq!(text(vector, "e"), "10001");
        let result = text(vector, "Result");
        let expected = result == "P";
        assert!(expected || result.starts_with('F'), "{result}");
        *(if expected { &mut valid } else { &mut invalid }) += 1;
        let accepted = verify_rsa(
            &modulus(text(vector, "n")),
            &sha256(&bytes(text(vector, "Msg"))),
            &bytes(text(vector, "S")).try_into().unwrap(),
        );
        assert_eq!(accepted, expected, "{result}");
    }
    assert_eq!((valid, invalid), (11, 7));
}
