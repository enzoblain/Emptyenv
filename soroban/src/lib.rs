#![no_std]
//! Smart account that pays only when a Vercel project proves it asked for this
//! exact payment, and only within rules that no server can change.
//!
//! There are two kinds of proof, both bound to the same [call hash](call_hash):
//! - **Server**: checked by the [`verifier`], then limited to `transfer` on one
//!   token, to allowed recipients, under a daily cap, while not paused.
//! - **Owner**: a passkey, which can authorize any single call, including the
//!   functions below that change the rules.
//!
//! There is no upgrade function: to change the code, the owner moves the funds
//! to a new account. The interface is described in `docs/api.md`.

mod base64url;
mod error;
mod json;
mod owner;
mod verifier;

#[cfg(test)]
mod test;

pub use error::Error;
pub use owner::Assertion;
pub use verifier::{SigningKey, VerifierConfig};

use soroban_sdk::{
    auth::{Context, ContractContext, CustomAccountInterface},
    contract, contractevent, contractimpl, contracttype,
    crypto::Hash,
    symbol_short,
    xdr::ToXdr,
    Address, Bytes, BytesN, Env, TryFromVal, Vec,
};
use verifier::{CallVerifier, Verifier};

/// First bytes of every call hash. The version changes if the layout does.
const CALL_DOMAIN: &[u8; 16] = b"emptyenv:call:v1";
const SECONDS_PER_DAY: u64 = 24 * 60 * 60;
/// Ledgers per day at the current pace of one every five seconds.
const LEDGERS_PER_DAY: u32 = 17_280;
/// Entries used by a payment are kept alive for 90 days, and renewed when less
/// than 60 are left, so that rent is not paid on every payment.
pub(crate) const ENTRY_TTL: u32 = 90 * LEDGERS_PER_DAY;
pub(crate) const ENTRY_TTL_THRESHOLD: u32 = 60 * LEDGERS_PER_DAY;

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Owner,
    Token,
    DailyCap,
    Paused,
    Spent,
    Recipient(Address),
    Used(BytesN<32>),
}

/// Amount already paid by the server during one UTC day.
#[contracttype]
#[derive(Clone)]
struct Spent {
    amount: i128,
    day: u64,
}

/// Current rules and today's use of the cap.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rules {
    pub daily_cap: i128,
    pub owner: BytesN<65>,
    pub paused: bool,
    pub spent_today: i128,
    pub token: Address,
}

/// What authorizes a call: the account's `signature` in an authorization entry.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Proof {
    /// A proof for the [`verifier`]: the token, as ASCII bytes.
    Server(Bytes),
    Owner(Assertion),
}

/// The owner changed the daily cap.
#[contractevent]
pub struct CapChanged {
    pub daily_cap: i128,
}

/// The owner allowed or removed a recipient.
#[contractevent]
pub struct RecipientChanged {
    #[topic]
    pub recipient: Address,
    pub allowed: bool,
}

/// The owner used the kill switch.
#[contractevent]
pub struct PauseChanged {
    pub paused: bool,
}

#[contract]
pub struct Account;

#[contractimpl]
impl Account {
    /// Runs once, inside the deployment itself: there is no moment at which
    /// someone else could initialize the account, and no way to do it again.
    ///
    /// - `owner`: uncompressed secp256r1 public key of the passkey.
    /// - `token`: the only token the server can pay with.
    /// - `daily_cap`: most the server can pay per UTC day, in token units.
    /// - `recipients`: addresses the server can pay.
    /// - `verifier`: whose proofs are accepted.
    ///
    /// # Errors
    /// `BadConfig` if a value cannot work.
    pub fn __constructor(
        env: Env,
        owner: BytesN<65>,
        token: Address,
        daily_cap: i128,
        recipients: Vec<Address>,
        verifier: VerifierConfig,
    ) -> Result<(), Error> {
        // 0x04 marks an uncompressed point, the only form the host accepts.
        if owner.get(0) != Some(4) || daily_cap < 0 {
            return Err(Error::BadConfig);
        }
        let storage = env.storage().instance();
        storage.set(&DataKey::Owner, &owner);
        storage.set(&DataKey::Token, &token);
        storage.set(&DataKey::DailyCap, &daily_cap);
        storage.set(&DataKey::Paused, &false);
        for recipient in recipients.iter() {
            store_recipient(&env, &recipient);
        }
        Verifier::init(&env, &verifier)?;
        extend_instance(&env);
        Ok(())
    }

    /// Sets the most the server can pay per UTC day. What was already paid
    /// today still counts. Owner only.
    ///
    /// # Errors
    /// `BadConfig` if the cap is negative; zero is allowed.
    pub fn set_daily_cap(env: Env, daily_cap: i128) -> Result<(), Error> {
        require_owner(&env);
        if daily_cap < 0 {
            return Err(Error::BadConfig);
        }
        env.storage().instance().set(&DataKey::DailyCap, &daily_cap);
        CapChanged { daily_cap }.publish(&env);
        Ok(())
    }

    /// Lets the server pay `recipient`, or stops it. Owner only.
    pub fn set_recipient(env: Env, recipient: Address, allowed: bool) {
        require_owner(&env);
        if allowed {
            store_recipient(&env, &recipient);
        } else {
            env.storage()
                .persistent()
                .remove(&DataKey::Recipient(recipient.clone()));
        }
        RecipientChanged { recipient, allowed }.publish(&env);
    }

    /// Kill switch: while paused, no server payment passes. The owner can
    /// still do everything. Owner only.
    pub fn set_paused(env: Env, paused: bool) {
        require_owner(&env);
        env.storage().instance().set(&DataKey::Paused, &paused);
        PauseChanged { paused }.publish(&env);
    }

    /// Returns the rules and what the server already paid today.
    pub fn rules(env: Env) -> Rules {
        Rules {
            daily_cap: setting(&env, &DataKey::DailyCap),
            owner: setting(&env, &DataKey::Owner),
            paused: setting(&env, &DataKey::Paused),
            spent_today: spent_on(&env, today(&env)),
            token: setting(&env, &DataKey::Token),
        }
    }

    /// Whether the server can pay `recipient`.
    pub fn is_recipient(env: Env, recipient: Address) -> bool {
        env.storage()
            .persistent()
            .has(&DataKey::Recipient(recipient))
    }
}

#[contractimpl]
impl CustomAccountInterface for Account {
    type Signature = Proof;
    type Error = Error;

    /// Called by the host whenever this account must authorize something.
    /// Any error refuses the whole transaction, so nothing written here
    /// remains after a refusal.
    fn __check_auth(
        env: Env,
        signature_payload: Hash<32>,
        proof: Proof,
        contexts: Vec<Context>,
    ) -> Result<(), Error> {
        // The host lists every call of the authorized tree, sub-calls included.
        // With exactly one, nothing can hide behind the call that is checked.
        let (Some(Context::Contract(call)), 1) = (contexts.first(), contexts.len()) else {
            return Err(Error::UnsupportedContext);
        };
        let hash = call_hash(&env, &signature_payload.to_bytes(), &call);
        match proof {
            Proof::Server(proof) => {
                check_payment(&env, &call)?;
                let expires = Verifier::verify(&env, &hash, &proof)?;
                use_once(&env, hash, expires)?;
            }
            Proof::Owner(assertion) => {
                owner::verify(&env, &setting(&env, &DataKey::Owner), &hash, &assertion)?;
            }
        }
        extend_instance(&env);
        Ok(())
    }
}

/// Requires the owner's passkey for the current call.
///
/// The account asks itself for authorization, which brings the host back to
/// `__check_auth`. A server proof cannot pass there: it is only accepted for
/// `transfer` on the token contract.
pub(crate) fn require_owner(env: &Env) {
    env.current_contract_address().require_auth();
}

/// Identifies one authorization of one call by this account:
///
/// `sha256(domain || network id || signature payload || account || contract ||
/// function || arguments)`, the last four as `ScVal` XDR.
///
/// `signature_payload` is the host's hash over the nonce, the expiration ledger
/// and the call tree. It makes the hash single-use: the host refuses a nonce
/// that was already consumed for this account.
fn call_hash(env: &Env, signature_payload: &BytesN<32>, call: &ContractContext) -> BytesN<32> {
    let mut preimage = Bytes::from_array(env, CALL_DOMAIN);
    preimage.append(&env.ledger().network_id().into());
    preimage.append(signature_payload.as_ref());
    preimage.append(&env.current_contract_address().to_xdr(env));
    preimage.append(&call.contract.clone().to_xdr(env));
    preimage.append(&call.fn_name.clone().to_xdr(env));
    preimage.append(&call.args.clone().to_xdr(env));
    env.crypto().sha256(&preimage).to_bytes()
}

/// Applies the owner's rules to a server payment and counts it. Nothing here
/// depends on the proof, so the rules hold even if the verifier is wrong.
fn check_payment(env: &Env, call: &ContractContext) -> Result<(), Error> {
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
fn use_once(env: &Env, hash: BytesN<32>, expires: u64) -> Result<(), Error> {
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

fn store_recipient(env: &Env, recipient: &Address) {
    let key = DataKey::Recipient(recipient.clone());
    let storage = env.storage().persistent();
    storage.set(&key, &());
    storage.extend_ttl(&key, ENTRY_TTL_THRESHOLD, ENTRY_TTL);
}

/// Extends the instance but not the code: at this size, 90 days of code rent
/// cost about 26 XLM on testnet, a bill that would fall on one unlucky payment.
/// Anyone can extend the code separately, and an archived one is restored by
/// the next transaction that uses it.
fn extend_instance(env: &Env) {
    env.deployer().extend_ttl_for_contract_instance(
        env.current_contract_address(),
        ENTRY_TTL_THRESHOLD,
        ENTRY_TTL,
    );
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / SECONDS_PER_DAY
}

fn spent_on(env: &Env, day: u64) -> i128 {
    let spent: Option<Spent> = env.storage().instance().get(&DataKey::Spent);
    spent.filter(|s| s.day == day).map_or(0, |s| s.amount)
}

/// Reads a value that the constructor always sets.
fn setting<T: TryFromVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey) -> T {
    env.storage().instance().get(key).unwrap()
}
