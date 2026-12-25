//! The owner's rules, replay, and payments through the host's authorization.

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::storage::{Instance as _, Temporary as _},
    MuxedAddress,
};

fn pay(setup: &Setup, entry: &SorobanAuthorizationEntry, to: &Address, amount: i128) -> bool {
    setup.env.set_auths(core::slice::from_ref(entry));
    TokenClient::new(&setup.env, &setup.token)
        .try_transfer(&setup.id, to, &amount)
        .is_ok()
}

#[test]
fn pays_once_with_a_real_authorization() {
    let setup = Setup::new();
    let call = setup.transfer(&setup.shop, 100);
    let entry = setup.authorize(1, &call, |hash| setup.server(&sign(&claims(hash))));

    // Someone who reads the entry can only send the same payment.
    assert!(!pay(&setup, &entry, &setup.shop, 101));
    assert!(!pay(&setup, &entry, &Address::generate(&setup.env), 100));
    assert_eq!(setup.account.rules().spent_today, 0);

    assert!(pay(&setup, &entry, &setup.shop, 100));
    assert_eq!(setup.balance(&setup.shop), 100);
    assert_eq!(setup.account.rules().spent_today, 100);

    assert!(!pay(&setup, &entry, &setup.shop, 100), "replay");

    // The same token under another nonce.
    let mut renewed = entry;
    let SorobanCredentials::Address(credentials) = &mut renewed.credentials else {
        unreachable!()
    };
    credentials.nonce = 2;
    assert!(!pay(&setup, &renewed, &setup.shop, 100));
    assert_eq!(setup.balance(&setup.shop), 100);
}

#[test]
fn the_contract_itself_refuses_a_replay() {
    let setup = Setup::new();
    let payload = [7; 32];
    let call = setup.transfer(&setup.shop, 100);
    let hash = setup.hash(&payload, &call);
    let check = || {
        let proof = setup.server(&sign(&claims(&hash)));
        setup.check(payload, proof, &[Context::Contract(call.clone())])
    };
    assert_eq!(check(), Ok(()));
    assert_eq!(check(), Err(Error::Replayed));
    assert_eq!(setup.account.rules().spent_today, 100);

    // The record outlives the token, even at one ledger per second.
    let ttl = setup.env.as_contract(&setup.id, || {
        let key = crate::DataKey::Used(BytesN::from_array(&setup.env, &hash));
        setup.env.storage().temporary().get_ttl(&key)
    });
    assert!(u64::from(ttl) >= 7_200, "{ttl}");
    setup.env.ledger().with_mut(|ledger| {
        ledger.timestamp = NOW + 7_199;
        ledger.sequence_number += 7_199;
    });
    assert_eq!(check(), Err(Error::Replayed));
    setup.env.ledger().set_timestamp(NOW + 7_200);
    assert_eq!(check(), Err(Error::Expired));
}

#[test]
fn refuses_unknown_recipients() {
    let setup = Setup::new();
    for to in [Address::generate(&setup.env), setup.id.clone()] {
        assert_eq!(
            setup.check_call(setup.transfer(&to, 1)),
            Err(Error::UnknownRecipient)
        );
    }
}

#[test]
fn refuses_zero_and_negative_amounts() {
    let setup = Setup::new();
    for amount in [0, -1, i128::MIN] {
        assert_eq!(
            setup.check_call(setup.transfer(&setup.shop, amount)),
            Err(Error::BadAmount)
        );
    }
}

#[test]
fn enforces_the_daily_cap() {
    let setup = Setup::new();
    let pay = |amount| setup.check_call(setup.transfer(&setup.shop, amount));
    assert_eq!(pay(CAP + 1), Err(Error::OverCap));
    assert_eq!(pay(CAP - 1), Ok(()));
    assert_eq!(pay(2), Err(Error::OverCap));
    assert_eq!(pay(i128::MAX), Err(Error::OverCap), "no overflow");
    assert_eq!(pay(1), Ok(()));
    assert_eq!(pay(1), Err(Error::OverCap));
}

#[test]
fn the_cap_restarts_at_midnight_utc() {
    let setup = Setup::new();
    let pay = |amount| setup.check_call(setup.transfer(&setup.shop, amount));
    let midnight = (NOW / DAY + 1) * DAY;
    assert_eq!(pay(CAP), Ok(()));
    setup.env.ledger().set_timestamp(midnight - 1);
    assert_eq!(pay(1), Err(Error::OverCap));
    setup.env.ledger().set_timestamp(midnight);
    assert_eq!(setup.account.rules().spent_today, 0);
    assert_eq!(pay(CAP), Ok(()));
    assert_eq!(pay(1), Err(Error::OverCap));
}

#[test]
fn allows_only_transfer_on_the_token() {
    let setup = Setup::new();
    let env = &setup.env;
    let args: Vec<Val> = (setup.id.clone(), &setup.shop, 1i128).into_val(env);
    let other_token = Address::generate(env);
    for (contract, name) in [
        (&other_token, "transfer"),
        (&setup.token, "approve"),
        (&setup.token, "burn"),
        (&setup.token, "transfer_from"),
        // The rules themselves.
        (&setup.id, "set_paused"),
        (&setup.id, "set_daily_cap"),
        (&setup.id, "set_recipient"),
        (&setup.id, "add_key"),
        (&setup.id, "transfer"),
    ] {
        assert_eq!(
            setup.check_call(setup.call(contract, name, args.clone())),
            Err(Error::CallNotAllowed),
            "{name}"
        );
    }
}

#[test]
fn a_server_token_cannot_change_the_rules() {
    let setup = Setup::new();
    let call = setup.call(&setup.id, "set_paused", (false,).into_val(&setup.env));
    let entry = setup.authorize(1, &call, |hash| setup.server(&sign(&claims(hash))));
    setup.env.set_auths(&[entry]);
    assert!(setup.account.try_set_paused(&false).is_err());
}

#[test]
fn refuses_unexpected_arguments() {
    let setup = Setup::new();
    let env = &setup.env;
    let (me, shop) = (setup.id.clone(), setup.shop.clone());
    let muxed: Val = ScVal::Address(soroban_sdk::xdr::ScAddress::MuxedAccount(
        soroban_sdk::xdr::MuxedEd25519Account {
            id: 1,
            ed25519: soroban_sdk::xdr::Uint256([1; 32]),
        },
    ))
    .into_val(env);
    assert!(MuxedAddress::try_from_val(env, &muxed).is_ok());
    let cases: [Vec<Val>; 6] = [
        Vec::new(env),
        (me.clone(), shop.clone()).into_val(env),
        (me.clone(), shop.clone(), 1i128, 0u32).into_val(env),
        (me.clone(), shop.clone(), 1u32).into_val(env),
        (shop.clone(), shop.clone(), 1i128).into_val(env),
        (me.clone(), muxed, 1i128).into_val(env),
    ];
    for args in cases {
        assert_eq!(
            setup.check_call(setup.call(&setup.token, "transfer", args)),
            Err(Error::BadArguments)
        );
    }
}

#[test]
fn refuses_anything_but_a_single_call() {
    let setup = Setup::new();
    let payload = [7; 32];
    let call = setup.transfer(&setup.shop, 100);
    let hash = setup.hash(&payload, &call);
    let deploy = Context::CreateContractHostFn(soroban_sdk::auth::CreateContractHostFnContext {
        executable: soroban_sdk::auth::ContractExecutable::Wasm(BytesN::from_array(
            &setup.env, &[0; 32],
        )),
        salt: BytesN::from_array(&setup.env, &[0; 32]),
    });
    let call = Context::Contract(call);
    let cases: [&[Context]; 5] = [
        &[],
        &[call.clone(), call.clone()],
        &[call.clone(), deploy.clone()],
        &[deploy.clone(), call.clone()],
        &[deploy],
    ];
    // For the owner's proof as well as for the server's.
    for contexts in cases {
        for proof in [setup.server(&sign(&claims(&hash))), setup.owner(&hash)] {
            assert_eq!(
                setup.check(payload, proof, contexts),
                Err(Error::UnsupportedContext)
            );
        }
    }
}

#[contract]
struct Caller;

#[contractimpl]
impl Caller {
    /// Sends the same payment `times` times in one transaction.
    pub fn repeat(env: Env, token: Address, from: Address, to: Address, amount: i128, times: u32) {
        for _ in 0..times {
            TokenClient::new(&env, &token).transfer(&from, &to, &amount);
        }
    }
}

#[test]
fn one_token_pays_once_even_inside_another_contract() {
    let setup = Setup::new();
    let caller = CallerClient::new(&setup.env, &setup.env.register(Caller, ()));
    let call = setup.transfer(&setup.shop, 100);
    let entry = |nonce| setup.authorize(nonce, &call, |hash| setup.server(&sign(&claims(hash))));
    let run = |times| {
        caller
            .try_repeat(&setup.token, &setup.id, &setup.shop, &100, &times)
            .is_ok()
    };

    setup.env.set_auths(&[entry(1)]);
    assert!(!run(2), "two payments, one token");
    assert_eq!(setup.balance(&setup.shop), 0);

    setup.env.set_auths(&[entry(1), entry(2)]);
    assert!(run(2), "two payments, two tokens");
    assert_eq!(setup.balance(&setup.shop), 200);
    assert_eq!(setup.account.rules().spent_today, 200);
}

#[test]
fn several_tokens_in_one_transaction_share_the_cap() {
    let setup = Setup::new();
    let caller = CallerClient::new(&setup.env, &setup.env.register(Caller, ()));
    let call = setup.transfer(&setup.shop, 600);
    let entry = |nonce| setup.authorize(nonce, &call, |hash| setup.server(&sign(&claims(hash))));
    setup.env.set_auths(&[entry(1), entry(2)]);
    assert!(caller
        .try_repeat(&setup.token, &setup.id, &setup.shop, &600, &2)
        .is_err());
    assert_eq!(setup.balance(&setup.shop), 0);
    assert_eq!(setup.account.rules().spent_today, 0);
}

#[test]
fn refuses_a_hidden_sub_call() {
    let setup = Setup::new();
    let call = setup.transfer(&setup.shop, 100);
    let mut entry = setup.authorize(1, &call, |hash| setup.server(&sign(&claims(hash))));
    let hidden = entry.root_invocation.clone();
    entry.root_invocation.sub_invocations = std::vec![hidden].try_into().unwrap();
    assert!(!pay(&setup, &entry, &setup.shop, 100));
}

#[test]
fn a_payment_keeps_the_account_alive() {
    let setup = Setup::new();
    let ttl = || {
        setup
            .env
            .as_contract(&setup.id, || setup.env.storage().instance().get_ttl())
    };
    setup
        .env
        .ledger()
        .with_mut(|ledger| ledger.sequence_number += 40 * 17_280);
    let before = ttl();
    assert_eq!(setup.check_call(setup.transfer(&setup.shop, 1)), Ok(()));
    assert!(before < crate::ENTRY_TTL_THRESHOLD);
    assert_eq!(ttl(), crate::ENTRY_TTL);
}
