//! What the passkey can do, and what is refused in its name.

use super::*;
use soroban_sdk::testutils::MockAuth;

#[test]
fn the_kill_switch_stops_the_server_but_not_the_owner() {
    let setup = Setup::new();
    let args = |paused: bool| (paused,).into_val(&setup.env);
    setup.as_owner("set_paused", args(true)).set_paused(&true);
    assert!(setup.account.rules().paused);
    let payment = || setup.check_call(setup.transfer(&setup.shop, 1));
    assert_eq!(payment(), Err(Error::Paused));

    // The owner withdraws everything: no cap, no allow list, while paused.
    let safe = Address::generate(&setup.env);
    let call = setup.transfer(&safe, 1_000_000);
    let entry = setup.authorize(5, &call, |hash| setup.owner(hash));
    setup.env.set_auths(&[entry]);
    TokenClient::new(&setup.env, &setup.token).transfer(&setup.id, &safe, &1_000_000);
    assert_eq!(setup.balance(&safe), 1_000_000);

    setup.as_owner("set_paused", args(false)).set_paused(&false);
    assert_eq!(payment(), Ok(()));
}

#[test]
fn the_owner_changes_the_cap_and_recipients() {
    let setup = Setup::new();
    let env = &setup.env;
    let pay = |to: &Address, amount| setup.check_call(setup.transfer(to, amount));
    assert_eq!(pay(&setup.shop, CAP), Ok(()));

    let cap = CAP + 5;
    setup
        .as_owner("set_daily_cap", (cap,).into_val(env))
        .set_daily_cap(&cap);
    assert_eq!(
        pay(&setup.shop, 6),
        Err(Error::OverCap),
        "today still counts"
    );
    assert_eq!(pay(&setup.shop, 5), Ok(()));
    assert_eq!(
        setup
            .as_owner("set_daily_cap", (-1i128,).into_val(env))
            .try_set_daily_cap(&-1),
        Err(Ok(Error::BadConfig))
    );
    setup
        .as_owner("set_daily_cap", (3 * cap,).into_val(env))
        .set_daily_cap(&(3 * cap));

    let friend = Address::generate(env);
    setup
        .as_owner("set_recipient", (&friend, true).into_val(env))
        .set_recipient(&friend, &true);
    assert!(setup.account.is_recipient(&friend));
    assert_eq!(pay(&friend, 1), Ok(()));
    setup
        .as_owner("set_recipient", (&friend, false).into_val(env))
        .set_recipient(&friend, &false);
    assert_eq!(pay(&friend, 1), Err(Error::UnknownRecipient));
}

#[test]
fn a_new_key_waits_and_a_removed_key_stops_at_once() {
    let setup = Setup::new();
    let env = &setup.env;
    let with_new_key = || {
        setup.check_token(|hash| {
            let header = header().replace(KID, "next-key");
            sign_with(other_key(), &header, &claims(hash))
        })
    };
    assert_eq!(with_new_key(), Err(Error::UnknownKey));

    let key = signing_key(env, "next-key", other_key());
    let args: Vec<Val> = (key.clone(),).into_val(env);
    let active_at = setup.as_owner("add_key", args.clone()).add_key(&key);
    assert_eq!(active_at, NOW + DELAY);
    env.ledger().set_timestamp(active_at - 1);
    assert_eq!(with_new_key(), Err(Error::KeyNotActive));

    // Adding it again cannot replace the key or restart its delay.
    assert_eq!(
        setup.as_owner("add_key", args).try_add_key(&key),
        Err(Ok(Error::KeyExists))
    );

    env.ledger().set_timestamp(active_at);
    assert_eq!(with_new_key(), Ok(()));
    let old_key = || setup.check_token(|hash| sign(&claims(hash)));
    assert_eq!(old_key(), Ok(()), "both keys work during a rotation");

    let kid = String::from_str(env, KID);
    let args: Vec<Val> = (kid.clone(),).into_val(env);
    setup.as_owner("remove_key", args.clone()).remove_key(&kid);
    assert_eq!(old_key(), Err(Error::UnknownKey));
    assert_eq!(setup.account.signing_key(&kid), None);
    assert_eq!(
        setup.as_owner("remove_key", args).try_remove_key(&kid),
        Err(Ok(Error::NoSuchKey))
    );
}

#[test]
fn refuses_weak_or_misnamed_keys() {
    let setup = Setup::new();
    let env = &setup.env;
    let good = signing_key(env, "next-key", other_key());
    let modulus = |at: usize, value: u8| {
        let mut bytes = good.modulus.to_array();
        bytes[at] = value;
        SigningKey {
            modulus: BytesN::from_array(env, &bytes),
            ..good.clone()
        }
    };
    let named = |kid: &str| SigningKey {
        kid: String::from_str(env, kid),
        ..good.clone()
    };
    for key in [
        modulus(0, 0x7f),
        modulus(255, 0x02),
        named(""),
        named(&"k".repeat(129)),
    ] {
        assert_eq!(
            setup
                .as_owner("add_key", (key.clone(),).into_val(env))
                .try_add_key(&key),
            Err(Ok(Error::BadConfig))
        );
    }
}

#[test]
fn nobody_else_can_act_as_the_owner() {
    let setup = Setup::new();
    let env = &setup.env;
    env.set_auths(&[]);
    assert!(setup.account.try_set_paused(&true).is_err());

    let stranger = p256::ecdsa::SigningKey::random(&mut rand::thread_rng());
    let call = setup.call(&setup.id, "set_paused", (true,).into_val(env));
    let entry = setup.authorize(1, &call, |hash| {
        setup.assertion(&stranger, 0x05, &client_data("webauthn.get", hash))
    });
    env.set_auths(&[entry]);
    assert!(setup.account.try_set_paused(&true).is_err());

    // Another address, even fully authorized, is not the account.
    let other = Address::generate(env);
    env.mock_auths(&[MockAuth {
        address: &other,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &setup.id,
            fn_name: "set_paused",
            args: (true,).into_val(env),
            sub_invokes: &[],
        },
    }]);
    assert!(setup.account.try_set_paused(&true).is_err());
    env.set_auths(&[]);
    assert!(!setup.account.rules().paused);
}

#[test]
fn an_approval_is_used_once() {
    let setup = Setup::new();
    let env = &setup.env;
    let call = setup.call(&setup.id, "set_paused", (false,).into_val(env));
    let approval = setup.authorize(1, &call, |hash| setup.owner(hash));
    env.set_auths(core::slice::from_ref(&approval));
    setup.account.set_paused(&false);
    // The passkey's old "resume" must not undo a later "pause".
    env.set_auths(&[approval]);
    assert!(setup.account.try_set_paused(&false).is_err());
}

#[test]
fn refuses_assertions_for_something_else() {
    let setup = Setup::new();
    let call = setup.transfer(&setup.shop, 1);
    let payload = [7; 32];
    let hash = setup.hash(&payload, &call);
    let check = |proof| setup.check(payload, proof, &[Context::Contract(call.clone())]);
    let valid = client_data("webauthn.get", &hash);
    let signed = |flags, text: &str| check(setup.assertion(&setup.passkey, flags, text));

    assert_eq!(signed(0x05, &valid), Ok(()));
    assert_eq!(signed(0x1d, &valid), Ok(()), "synced passkey flags");
    let bad = Err(Error::BadOwnerProof);
    assert_eq!(signed(0x01, &valid), bad, "user not verified");
    assert_eq!(signed(0x04, &valid), bad, "user not present");
    assert_eq!(signed(0x05, &client_data("webauthn.create", &hash)), bad);
    assert_eq!(signed(0x05, &client_data("webauthn.get", &[1; 32])), bad);
    let nested = std::format!(r#"{{"type":"webauthn.get","x":{valid}}}"#);
    assert_eq!(signed(0x05, &nested), bad);
    let doubled = valid.replacen('{', r#"{"challenge":"AAAA","#, 1);
    assert_eq!(signed(0x05, &doubled), bad);
    assert_eq!(signed(0x05, &" ".repeat(1_025)), bad);

    let Proof::Owner(mut short) = setup.owner(&hash) else {
        unreachable!()
    };
    short.authenticator_data = short.authenticator_data.slice(..36);
    assert_eq!(check(Proof::Owner(short)), bad);
}

#[test]
#[should_panic(expected = "Error(Contract, #31)")]
fn refuses_a_deployment_without_keys() {
    let setup = Setup::new();
    let env = &setup.env;
    let empty = VerifierConfig {
        keys: Vec::new(env),
        ..config(env)
    };
    let owner = public_key(env, &setup.passkey);
    let recipients: Vec<Address> = Vec::new(env);
    env.register(Account, (owner, &setup.token, CAP, recipients, empty));
}

#[test]
fn cannot_be_initialized_again() {
    let setup = Setup::new();
    let env = &setup.env;
    env.mock_all_auths();
    let args: Vec<Val> = (
        public_key(env, &setup.passkey),
        &setup.token,
        CAP,
        Vec::<Address>::new(env),
        config(env),
    )
        .into_val(env);
    let name = Symbol::new(env, "__constructor");
    let result = env.try_invoke_contract::<Val, soroban_sdk::Error>(&setup.id, &name, args);
    assert!(result.is_err());
}
