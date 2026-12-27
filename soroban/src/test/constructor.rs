//! What the constructor refuses, with the last value it accepts.

use super::*;
use soroban_sdk::contract;

/// Lends its storage to the constructor, which `env.register` runs without
/// giving back its error.
#[contract]
struct Blank;

/// Runs the constructor alone, with one of its values changed.
fn construct(
    owner_prefix: u8,
    cap: i128,
    change: impl FnOnce(&Env, &mut VerifierConfig),
) -> Result<(), Error> {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    let mut owner = [7; 65];
    owner[0] = owner_prefix;
    let owner = BytesN::from_array(&env, &owner);
    let token = Address::generate(&env);
    let mut verifier = config(&env);
    change(&env, &mut verifier);
    let id = env.register(Blank, ());
    env.as_contract(&id, || {
        Account::__constructor(env.clone(), owner, token, cap, Vec::new(&env), verifier)
    })
}

#[test]
fn takes_only_an_uncompressed_owner_key() {
    assert_eq!(construct(4, CAP, |_, _| {}), Ok(()));
    for prefix in [0, 2, 3, 5] {
        assert_eq!(
            construct(prefix, CAP, |_, _| {}),
            Err(Error::BadConfig),
            "prefix {prefix}"
        );
    }
}

#[test]
fn takes_a_cap_of_zero_but_not_below() {
    assert_eq!(construct(4, 0, |_, _| {}), Ok(()));
    assert_eq!(construct(4, -1, |_, _| {}), Err(Error::BadConfig));
}

#[test]
fn takes_a_key_delay_from_one_hour_to_thirty_days() {
    let delayed = |delay| construct(4, CAP, |_, config| config.key_delay = delay);
    for delay in [3_600, 2_592_000] {
        assert_eq!(delayed(delay), Ok(()), "{delay} s");
    }
    for delay in [3_599, 2_592_001] {
        assert_eq!(delayed(delay), Err(Error::BadConfig), "{delay} s");
    }
}

#[test]
fn refuses_an_empty_issuer_or_project() {
    let issuer = |text| {
        construct(4, CAP, |env, config| {
            config.issuer = String::from_str(env, text);
        })
    };
    let project = |text| {
        construct(4, CAP, |env, config| {
            config.project_id = String::from_str(env, text);
        })
    };
    assert_eq!(issuer("a"), Ok(()));
    assert_eq!(issuer(""), Err(Error::BadConfig));
    assert_eq!(project("a"), Ok(()));
    assert_eq!(project(""), Err(Error::BadConfig));
}
