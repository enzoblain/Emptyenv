//! How long the ledger keeps what the account needs. An entry that nobody
//! renews is archived, and someone must pay to restore it.

use super::*;
use crate::{DataKey, ENTRY_TTL, ENTRY_TTL_THRESHOLD};
use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};

const LEDGERS_PER_DAY: u32 = 17_280;

/// Ledgers left to the instance, which holds the rules, to an allowed
/// recipient and to an issuer key.
#[derive(Debug, PartialEq)]
struct Left {
    instance: u32,
    recipient: u32,
    key: u32,
}

const RENEWED: Left = Left {
    instance: ENTRY_TTL,
    recipient: ENTRY_TTL,
    key: ENTRY_TTL,
};

fn left(setup: &Setup, recipient: &Address, kid: &str) -> Left {
    let env = &setup.env;
    // The verifier keeps the type of its storage keys to itself.
    let key: Val = (Symbol::new(env, "SigningKey"), String::from_str(env, kid)).into_val(env);
    env.as_contract(&setup.id, || Left {
        instance: env.storage().instance().get_ttl(),
        recipient: env
            .storage()
            .persistent()
            .get_ttl(&DataKey::Recipient(recipient.clone())),
        key: env.storage().persistent().get_ttl(&key),
    })
}

fn pass_ledgers(setup: &Setup, count: u32) {
    setup
        .env
        .ledger()
        .with_mut(|ledger| ledger.sequence_number += count);
}

#[test]
fn a_new_account_lives_for_ninety_days() {
    let setup = Setup::new();
    assert_eq!(ENTRY_TTL, 90 * LEDGERS_PER_DAY);
    assert_eq!(left(&setup, &setup.shop, KID), RENEWED);
}

#[test]
fn a_payment_renews_all_that_the_next_one_needs() {
    let setup = Setup::new();
    let pay = || setup.check_call(setup.transfer(&setup.shop, 1));
    let above = ENTRY_TTL_THRESHOLD + 1;

    // Not on every payment, which would then pay rent each time.
    pass_ledgers(&setup, ENTRY_TTL - above);
    let unchanged = Left {
        instance: above,
        recipient: above,
        key: above,
    };
    assert_eq!(left(&setup, &setup.shop, KID), unchanged);
    assert_eq!(pay(), Ok(()));
    assert_eq!(left(&setup, &setup.shop, KID), unchanged);

    pass_ledgers(&setup, 1);
    assert_eq!(pay(), Ok(()));
    assert_eq!(left(&setup, &setup.shop, KID), RENEWED);
}

#[test]
fn what_the_owner_adds_lives_for_ninety_days_and_an_approval_renews_the_rules() {
    let setup = Setup::new();
    let env = &setup.env;
    pass_ledgers(&setup, 40 * LEDGERS_PER_DAY);

    let friend = Address::generate(env);
    setup
        .as_owner("set_recipient", (&friend, true).into_val(env))
        .set_recipient(&friend, &true);
    let key = signing_key(env, "next-key", other_key());
    setup
        .as_owner("add_key", (key.clone(),).into_val(env))
        .add_key(&key);
    assert_eq!(left(&setup, &friend, "next-key"), RENEWED);
}
