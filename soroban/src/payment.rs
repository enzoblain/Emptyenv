//! Rules of a server payment: what it can call, whom it can pay, how much per
//! day, and only once.

use crate::{setting, spent_on, today, DataKey, Error, Spent, ENTRY_TTL, ENTRY_TTL_THRESHOLD};
use soroban_sdk::{auth::ContractContext, symbol_short, Address, BytesN, Env, TryFromVal};

/// Applies the owner's rules to a server payment and counts it. Nothing here
/// depends on the proof, so the rules hold even if the verifier is wrong.
pub fn check_payment(env: &Env, call: &ContractContext) -> Result<(), Error> {
    if setting(env, &DataKey::Paused) {
        return Err(Error::Paused);
    }
    if call.contract != setting(env, &DataKey::Token) || call.fn_name != symbol_short!("transfer") {
        return Err(Error::CallNotAllowed);
    }

    let (Some(from), Some(to), Some(amount), 3) = (
        call.args.get(0),
        call.args.get(1),
        call.args.get(2),
        call.args.len(),
    ) else {
        return Err(Error::BadArguments);
    };
    // A multiplexed recipient is not an `Address`, and is refused here.
    let (Ok(from), Ok(to), Ok(amount)) = (
        Address::try_from_val(env, &from),
        Address::try_from_val(env, &to),
        i128::try_from_val(env, &amount),
    ) else {
        return Err(Error::BadArguments);
    };
    if from != env.current_contract_address() {
        return Err(Error::BadArguments);
    }
    if amount <= 0 {
        return Err(Error::BadAmount);
    }

    let recipient = DataKey::Recipient(to);
    let storage = env.storage().persistent();
    if !storage.has(&recipient) {
        return Err(Error::UnknownRecipient);
    }
    storage.extend_ttl(&recipient, ENTRY_TTL_THRESHOLD, ENTRY_TTL);

    let cap: i128 = setting(env, &DataKey::DailyCap);
    let day = today(env);
    let amount = spent_on(env, day)
        .checked_add(amount)
        .filter(|total| *total <= cap)
        .ok_or(Error::OverCap)?;
    env.storage()
        .instance()
        .set(&DataKey::Spent, &Spent { amount, day });
    Ok(())
}

/// Refuses a call hash already used, and remembers it until its proof expires.
///
/// The host's nonce already prevents this. The second lock does not depend on
/// how the call hash is built or on which mechanism proves it.
pub fn use_once(env: &Env, hash: BytesN<32>, expires: u64) -> Result<(), Error> {
    let used = DataKey::Used(hash);
    let storage = env.storage().temporary();
    if storage.has(&used) {
        return Err(Error::Replayed);
    }
    storage.set(&used, &());
    // Lifetimes count ledgers, not seconds. One ledger per second is well above
    // the network's pace, so the entry always outlives the proof.
    let ledgers = expires.saturating_sub(env.ledger().timestamp()) as u32;
    storage.extend_ttl(&used, ledgers, ledgers);
    Ok(())
}
