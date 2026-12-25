//! Vercel OIDC token verifier: an RS256 JWT whose audience is the call hash.

use super::{rsa, CallVerifier, MAX_LIFETIME};
use crate::{
    base64url, json::Object, require_owner, Account, AccountArgs, AccountClient, Error, ENTRY_TTL,
    ENTRY_TTL_THRESHOLD,
};
use soroban_sdk::{contractevent, contractimpl, contracttype, Bytes, BytesN, Env, String, Vec};

/// Longest accepted token, in bytes. The real length is still unmeasured.
const MAX_TOKEN: usize = 4096;
/// Room for a decoded header or payload of the longest token.
const MAX_JSON: usize = MAX_TOKEN / 4 * 3;
const MAX_KID: u32 = 128;
/// A ledger's timestamp can be several seconds behind the clock that issued
/// the token, so a token used at once would look like it starts in the future.
const NOT_BEFORE_LEEWAY: u64 = 60;
const MIN_KEY_DELAY: u64 = 60 * 60;
const MAX_KEY_DELAY: u64 = 30 * 24 * 60 * 60;
const HEX: &[u8; 16] = b"0123456789abcdef";

/// An RSA public key of the issuer, as published in its key set.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SigningKey {
    /// `kid` of the key, at most 128 bytes.
    pub kid: String,
    /// Big-endian 2048-bit modulus. The exponent is always 65537.
    pub modulus: BytesN<256>,
}

/// Whose tokens the account accepts. Fixed at deployment, except the keys.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VerifierConfig {
    /// Exact `iss` claim, for example `https://oidc.vercel.com/<team>`.
    pub issuer: String,
    /// Seconds before a key added later becomes active (one hour to 30 days).
    pub key_delay: u64,
    /// Keys trusted from the start.
    pub keys: Vec<SigningKey>,
    /// Exact `project_id` claim.
    pub project_id: String,
}

/// A trusted key and the time from which it is accepted.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TrustedKey {
    pub active_at: u64,
    pub modulus: BytesN<256>,
}

#[contracttype]
#[derive(Clone)]
enum VerifierKey {
    Issuer,
    ProjectId,
    KeyDelay,
    SigningKey(String),
}

/// A key was added and becomes valid at `active_at`.
#[contractevent]
pub struct KeyAdded {
    #[topic]
    pub kid: String,
    pub active_at: u64,
}

/// A key stopped being valid.
#[contractevent]
pub struct KeyRemoved {
    #[topic]
    pub kid: String,
}

/// Verifies Vercel OIDC tokens.
pub struct TokenVerifier;

impl TokenVerifier {
    /// Stores the configuration. Called once, by the account's constructor.
    pub fn init(env: &Env, config: &VerifierConfig) -> Result<(), Error> {
        if config.issuer.is_empty()
            || config.project_id.is_empty()
            || config.keys.is_empty()
            || !(MIN_KEY_DELAY..=MAX_KEY_DELAY).contains(&config.key_delay)
        {
            return Err(Error::BadConfig);
        }
        let storage = env.storage().instance();
        storage.set(&VerifierKey::Issuer, &config.issuer);
        storage.set(&VerifierKey::ProjectId, &config.project_id);
        storage.set(&VerifierKey::KeyDelay, &config.key_delay);
        for key in config.keys.iter() {
            store_key(env, &key, env.ledger().timestamp())?;
        }
        Ok(())
    }
}

/// Never overwrites: replacing a modulus in place would skip the delay.
fn store_key(env: &Env, key: &SigningKey, active_at: u64) -> Result<(), Error> {
    if key.kid.is_empty() || key.kid.len() > MAX_KID || !rsa::is_supported(&key.modulus.to_array())
    {
        return Err(Error::BadConfig);
    }
    let id = VerifierKey::SigningKey(key.kid.clone());
    let storage = env.storage().persistent();
    if storage.has(&id) {
        return Err(Error::KeyExists);
    }
    let trusted = TrustedKey {
        active_at,
        modulus: key.modulus.clone(),
    };
    storage.set(&id, &trusted);
    storage.extend_ttl(&id, ENTRY_TTL_THRESHOLD, ENTRY_TTL);
    Ok(())
}

#[contractimpl]
impl Account {
    /// Trusts another issuer key once the configured delay has passed, and
    /// returns when that is. Owner only.
    ///
    /// # Errors
    /// `KeyExists` if the `kid` is registered, `BadConfig` if the key is not
    /// an odd 2048-bit modulus or the `kid` is empty or too long.
    pub fn add_key(env: Env, key: SigningKey) -> Result<u64, Error> {
        require_owner(&env);
        let delay: u64 = stored(&env, &VerifierKey::KeyDelay)?;
        let active_at = env.ledger().timestamp() + delay;
        store_key(&env, &key, active_at)?;
        KeyAdded {
            kid: key.kid,
            active_at,
        }
        .publish(&env);
        Ok(active_at)
    }

    /// Stops trusting a key at once, active or still waiting. Owner only.
    ///
    /// # Errors
    /// `NoSuchKey` if the `kid` is not registered.
    pub fn remove_key(env: Env, kid: String) -> Result<(), Error> {
        require_owner(&env);
        let id = VerifierKey::SigningKey(kid.clone());
        if !env.storage().persistent().has(&id) {
            return Err(Error::NoSuchKey);
        }
        env.storage().persistent().remove(&id);
        KeyRemoved { kid }.publish(&env);
        Ok(())
    }

    /// Returns the key registered for `kid`, if any.
    pub fn signing_key(env: Env, kid: String) -> Option<TrustedKey> {
        env.storage()
            .persistent()
            .get(&VerifierKey::SigningKey(kid))
    }

    /// Returns the exact issuer and project whose tokens are accepted.
    pub fn identity(env: Env) -> Result<(String, String), Error> {
        Ok((
            stored(&env, &VerifierKey::Issuer)?,
            stored(&env, &VerifierKey::ProjectId)?,
        ))
    }
}

fn stored<T: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(
    env: &Env,
    key: &VerifierKey,
) -> Result<T, Error> {
    env.storage().instance().get(key).ok_or(Error::BadConfig)
}

impl CallVerifier for TokenVerifier {
    fn verify(env: &Env, call_hash: &BytesN<32>, proof: &Bytes) -> Result<u64, Error> {
        let mut buffer = [0u8; MAX_TOKEN];
        let token = buffer
            .get_mut(..proof.len() as usize)
            .ok_or(Error::MalformedToken)?;
        proof.copy_into_slice(token);

        let mut parts = token.split(|c| *c == b'.');
        let (Some(header), Some(payload), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return Err(Error::MalformedToken);
        };

        let modulus = trusted_modulus(env, header)?;
        let mut decoded = [0u8; rsa::BYTES];
        if base64url::decode(signature, &mut decoded).map(<[u8]>::len) != Some(rsa::BYTES) {
            return Err(Error::BadSignature);
        }
        let signed = proof.slice(..(header.len() + 1 + payload.len()) as u32);
        let digest = env.crypto().sha256(&signed).to_array();
        if !rsa::verify(&modulus, &digest, &decoded) {
            return Err(Error::BadSignature);
        }
        check_claims(env, call_hash, payload)
    }
}

/// Reads the header and returns the modulus of the key it names.
fn trusted_modulus(env: &Env, header: &[u8]) -> Result<[u8; rsa::BYTES], Error> {
    let mut buffer = [0u8; MAX_JSON];
    let header = parse(header, &mut buffer)?;
    // RFC 7515, section 4.1.11: a critical extension that is not understood
    // makes the token invalid. None is understood here.
    if header.has(b"crit") {
        return Err(Error::MalformedToken);
    }
    if header.string(b"alg").ok_or(Error::MalformedToken)? != b"RS256" {
        return Err(Error::WrongAlgorithm);
    }
    let kid = header.string(b"kid").ok_or(Error::MalformedToken)?;
    // A longer one cannot be registered, and would not fit in a storage key.
    if kid.len() > MAX_KID as usize {
        return Err(Error::UnknownKey);
    }
    let id = VerifierKey::SigningKey(String::from_bytes(env, kid));
    let storage = env.storage().persistent();
    let key: TrustedKey = storage.get(&id).ok_or(Error::UnknownKey)?;
    if env.ledger().timestamp() < key.active_at {
        return Err(Error::KeyNotActive);
    }
    storage.extend_ttl(&id, ENTRY_TTL_THRESHOLD, ENTRY_TTL);
    Ok(key.modulus.to_array())
}

/// Checks a payload whose signature is already verified; returns its expiry.
fn check_claims(env: &Env, call_hash: &BytesN<32>, payload: &[u8]) -> Result<u64, Error> {
    let mut buffer = [0u8; MAX_JSON];
    let claims = parse(payload, &mut buffer)?;
    let text = |name: &[u8]| claims.string(name).ok_or(Error::MalformedToken);
    let time = |name: &[u8]| claims.integer(name).ok_or(Error::MalformedToken);
    let (expires, not_before) = (time(b"exp")?, time(b"nbf")?);

    if String::from_bytes(env, text(b"iss")?) != stored(env, &VerifierKey::Issuer)? {
        return Err(Error::WrongIssuer);
    }
    if String::from_bytes(env, text(b"project_id")?) != stored(env, &VerifierKey::ProjectId)? {
        return Err(Error::WrongProject);
    }
    if text(b"environment")? != b"production" {
        return Err(Error::WrongEnvironment);
    }
    if text(b"aud")? != hex(&call_hash.to_array()) {
        return Err(Error::WrongAudience);
    }

    let now = env.ledger().timestamp();
    if now >= expires {
        return Err(Error::Expired);
    }
    if not_before > now + NOT_BEFORE_LEEWAY {
        return Err(Error::NotYetValid);
    }
    if expires - now > MAX_LIFETIME {
        return Err(Error::LifetimeTooLong);
    }
    Ok(expires)
}

fn parse<'a>(segment: &[u8], buffer: &'a mut [u8]) -> Result<Object<'a>, Error> {
    base64url::decode(segment, buffer)
        .and_then(Object::parse)
        .ok_or(Error::MalformedToken)
}

fn hex(bytes: &[u8; 32]) -> [u8; 64] {
    let mut text = [0u8; 64];
    for (pair, byte) in text.chunks_exact_mut(2).zip(bytes) {
        pair[0] = HEX[usize::from(byte >> 4)];
        pair[1] = HEX[usize::from(byte & 15)];
    }
    text
}
