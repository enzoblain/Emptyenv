use soroban_sdk::contracterror;

/// Every way the account refuses. The codes are part of the public interface
/// (`docs/api.md`): never renumber them.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    // Rules: 1-9.
    /// The owner switched server payments off.
    Paused = 1,
    /// The authorization covers something other than one single contract call.
    UnsupportedContext = 2,
    /// The call is not `transfer` on the configured token.
    CallNotAllowed = 3,
    /// The transfer arguments are not `(this account, address, i128)`.
    BadArguments = 4,
    /// The amount is zero or negative.
    BadAmount = 5,
    /// The recipient is not on the allow list.
    UnknownRecipient = 6,
    /// The payment would exceed what is left of today's cap.
    OverCap = 7,
    /// This exact authorization was already used.
    Replayed = 8,

    // Server proof (the token verifier): 10-29.
    /// The token is not a strict compact JWT with the expected claims.
    MalformedToken = 10,
    /// The token is not signed with RS256.
    WrongAlgorithm = 11,
    /// No trusted key has the token's `kid`.
    UnknownKey = 12,
    /// The key exists but its activation delay has not passed.
    KeyNotActive = 13,
    /// The RSA signature or its padding is wrong.
    BadSignature = 14,
    WrongIssuer = 15,
    /// The token was issued for another call.
    WrongAudience = 16,
    WrongProject = 17,
    /// The token does not come from a production deployment.
    WrongEnvironment = 18,
    Expired = 19,
    NotYetValid = 20,
    /// The token expires too far in the future.
    LifetimeTooLong = 21,

    // Owner proof and owner actions: 30-39.
    /// The passkey assertion does not approve this call.
    BadOwnerProof = 30,
    /// A constructor or owner argument is invalid.
    BadConfig = 31,
    /// A key with this `kid` is already registered.
    KeyExists = 32,
    /// No key with this `kid` is registered.
    NoSuchKey = 33,
}
