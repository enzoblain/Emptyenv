//! Proof that the configured Vercel project authorized one exact call.
//!
//! Everything about the mechanism stays in this module: proof format,
//! algorithm, trusted keys and their rotation, issuer, project, environment.
//! Replacing the mechanism means replacing [`token`] and the two names
//! exported below; the rules in the rest of the contract do not depend on it.

mod rsa;
mod token;

use crate::Error;
use soroban_sdk::{Bytes, BytesN, Env};

pub use token::{SigningKey, TokenVerifier as Verifier, VerifierConfig};

/// Reached directly by the tests that run official vectors.
#[cfg(test)]
pub use rsa::{is_supported as is_supported_modulus, verify as verify_rsa};

/// Proves that the configured Vercel project authorized exactly this call.
pub trait CallVerifier {
    /// Returns when the proof expires (Unix seconds, in the future and at most
    /// [`MAX_LIFETIME`] away), or an error if it is not valid for `call_hash`.
    fn verify(env: &Env, call_hash: &BytesN<32>, proof: &Bytes) -> Result<u64, Error>;
}

/// Longest accepted proof lifetime in seconds. It bounds how long a used
/// authorization has to be remembered. Vercel's tokens last two hours.
pub const MAX_LIFETIME: u64 = 24 * 60 * 60;
