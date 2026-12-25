//! Shared example data: the hashes in `contracts/call-hash.json` were computed
//! with the JavaScript SDK, so both sides agree on every byte.

use super::*;
use serde_json::Value;

fn argument(env: &Env, argument: &Value) -> Val {
    let value = &argument["value"];
    match argument["type"].as_str().unwrap() {
        "address" => Address::from_str(env, value.as_str().unwrap()).to_val(),
        "i128" => value
            .as_str()
            .unwrap()
            .parse::<i128>()
            .unwrap()
            .into_val(env),
        "bool" => value.as_bool().unwrap().into_val(env),
        other => panic!("unknown type {other}"),
    }
}

#[test]
fn matches_the_shared_call_hashes() {
    let file: Value =
        serde_json::from_str(include_str!("../../../contracts/call-hash.json")).unwrap();
    let cases = file["cases"].as_array().unwrap();
    assert!(!cases.is_empty());
    for case in cases {
        let text = |name: &str| case[name].as_str().unwrap();
        let mut setup = Setup::new();
        let env = setup.env.clone();
        setup.id = Address::from_str(&env, text("account"));
        env.register_at(
            &setup.id,
            Account,
            (
                public_key(&env, &setup.passkey),
                &setup.token,
                CAP,
                Vec::<Address>::new(&env),
                config(&env),
            ),
        );
        env.ledger()
            .set_network_id(sha256(text("networkPassphrase").as_bytes()));

        let mut args = Vec::new(&env);
        for value in case["args"].as_array().unwrap() {
            args.push_back(argument(&env, value));
        }
        let contract = Address::from_str(&env, text("contract"));
        let call = setup.call(&contract, text("function"), args);
        let payload: std::vec::Vec<u8> = (0..32)
            .map(|i| u8::from_str_radix(&text("signaturePayload")[2 * i..2 * i + 2], 16).unwrap())
            .collect();
        let payload: [u8; 32] = payload.try_into().unwrap();

        let hash = env.as_contract(&setup.id, || {
            crate::call_hash(&env, &BytesN::from_array(&env, &payload), &call)
        });
        assert_eq!(hex(&hash.to_array()), text("callHash"), "{}", text("name"));
        assert_eq!(base64url(&hash.to_array()), text("challenge"));
        assert_eq!(setup.hash(&payload, &call), hash.to_array());
    }
}
