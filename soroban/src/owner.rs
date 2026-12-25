//! Owner proof: a passkey (WebAuthn, secp256r1) assertion over the call hash.

use crate::{base64url, json::Object, Error};
use soroban_sdk::{contracttype, Bytes, BytesN, Env};

/// Authenticator data: 32-byte relying party hash, one flags byte, counter.
const FLAGS_AT: u32 = 32;
const MIN_AUTHENTICATOR_DATA: u32 = 37;
const USER_PRESENT: u8 = 0x01;
const USER_VERIFIED: u8 = 0x04;
const MAX_CLIENT_DATA: usize = 1024;

/// What the browser returns from `navigator.credentials.get()`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Assertion {
    pub authenticator_data: Bytes,
    pub client_data: Bytes,
    /// `r || s`, with `s` in low form.
    pub signature: BytesN<64>,
}

/// Checks that the owner's passkey approved exactly this call, with the user
/// present and verified (biometrics or device code).
///
/// The relying party and origin are not checked: an authenticator only uses a
/// credential for the site that created it.
///
/// # Errors
/// `BadOwnerProof` if the assertion is for something else. A wrong signature
/// stops the call with the host's own crypto error.
pub fn verify(
    env: &Env,
    owner: &BytesN<65>,
    call_hash: &BytesN<32>,
    proof: &Assertion,
) -> Result<(), Error> {
    let data = &proof.authenticator_data;
    let flags = data.get(FLAGS_AT).ok_or(Error::BadOwnerProof)?;
    let required = USER_PRESENT | USER_VERIFIED;
    if data.len() < MIN_AUTHENTICATOR_DATA || flags & required != required {
        return Err(Error::BadOwnerProof);
    }

    let mut buffer = [0u8; MAX_CLIENT_DATA];
    let text = buffer
        .get_mut(..proof.client_data.len() as usize)
        .ok_or(Error::BadOwnerProof)?;
    proof.client_data.copy_into_slice(text);
    let client = Object::parse(text).ok_or(Error::BadOwnerProof)?;
    let mut challenge = [0u8; 32];
    let approved = client
        .string(b"challenge")
        .and_then(|value| base64url::decode(value, &mut challenge));
    if client.string(b"type") != Some(b"webauthn.get")
        || approved != Some(&call_hash.to_array()[..])
    {
        return Err(Error::BadOwnerProof);
    }

    let mut signed = data.clone();
    signed.append(&env.crypto().sha256(&proof.client_data).into());
    let digest = env.crypto().sha256(&signed);
    env.crypto()
        .secp256r1_verify(owner, &digest, &proof.signature);
    Ok(())
}
