//! Tests of the whole contract.
//!
//! Every token here comes from a **local test issuer** whose key is generated
//! when the tests start: nothing was signed by Vercel. The owner's passkey is a
//! software key generated the same way.

extern crate std;

mod constructor;
mod lifetime;
mod owner;
mod payment;
mod rsa_vectors;
mod token;
mod vectors;

use crate::{Account, AccountClient, Assertion, Error, Proof, SigningKey, VerifierConfig};
use p256::ecdsa::signature::Signer as _;
use rsa::{
    pkcs1v15::Pkcs1v15Sign,
    sha2::{Digest, Sha256},
    traits::PublicKeyParts,
    RsaPrivateKey,
};
use soroban_sdk::{
    auth::{Context, ContractContext},
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    vec,
    xdr::{
        Hash, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry, SorobanAuthorizedFunction,
        SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, String, Symbol, TryFromVal, Val, Vec,
};
use std::{format, string::ToString, sync::OnceLock};

type Text = std::string::String;

/// 2027-01-15 08:00 UTC.
const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const CAP: i128 = 1_000;
const DELAY: u64 = 3_600;
const ISSUER: &str = "https://test-issuer.invalid/team";
const PROJECT: &str = "prj_test";
const KID: &str = "test-key";

fn test_key() -> &'static RsaPrivateKey {
    static KEY: OnceLock<RsaPrivateKey> = OnceLock::new();
    KEY.get_or_init(|| RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap())
}

fn other_key() -> &'static RsaPrivateKey {
    static KEY: OnceLock<RsaPrivateKey> = OnceLock::new();
    KEY.get_or_init(|| RsaPrivateKey::new(&mut rand::thread_rng(), 2048).unwrap())
}

fn base64url(bytes: &[u8]) -> Text {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut text = Text::new();
    for chunk in bytes.chunks(3) {
        let mut group = [0u8; 3];
        group[..chunk.len()].copy_from_slice(chunk);
        let group = u32::from_be_bytes([0, group[0], group[1], group[2]]);
        for i in 0..=chunk.len() {
            text.push(ALPHABET[(group >> (18 - 6 * i)) as usize & 63] as char);
        }
    }
    text
}

fn hex(bytes: &[u8]) -> Text {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

fn header() -> Text {
    format!(r#"{{"typ":"JWT","alg":"RS256","kid":"{KID}"}}"#)
}

/// Claims of a valid token for `hash`, in the shape Vercel documents: `act`
/// holds the audience of the token that was exchanged.
fn claims(hash: &[u8; 32]) -> Text {
    format!(
        concat!(
            r#"{{"iss":"{}","act":{{"aud":"https://test-issuer.invalid/default","iat":{}}},"#,
            r#""aud":"{}","project_id":"{}","environment":"production","#,
            r#""iat":{},"nbf":{},"exp":{}}}"#
        ),
        ISSUER,
        NOW - 60,
        hex(hash),
        PROJECT,
        NOW,
        NOW,
        NOW + 7_200
    )
}

fn sign_with(key: &RsaPrivateKey, header: &str, claims: &str) -> Text {
    let body = format!(
        "{}.{}",
        base64url(header.as_bytes()),
        base64url(claims.as_bytes())
    );
    let signature = key
        .sign(Pkcs1v15Sign::new::<Sha256>(), &sha256(body.as_bytes()))
        .unwrap();
    format!("{body}.{}", base64url(&signature))
}

fn sign(claims: &str) -> Text {
    sign_with(test_key(), &header(), claims)
}

struct Setup {
    env: Env,
    id: Address,
    account: AccountClient<'static>,
    token: Address,
    shop: Address,
    passkey: p256::ecdsa::SigningKey,
}

impl Setup {
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.ledger().with_mut(|ledger| {
            ledger.timestamp = NOW;
            ledger.sequence_number = 1_000;
            ledger.min_temp_entry_ttl = 720;
            ledger.min_persistent_entry_ttl = 120_960;
            ledger.max_entry_ttl = 3_110_400;
        });
        let passkey = p256::ecdsa::SigningKey::random(&mut rand::thread_rng());
        let token = env
            .register_stellar_asset_contract_v2(Address::generate(&env))
            .address();
        let shop = Address::generate(&env);
        let id = env.register(
            Account,
            (
                public_key(&env, &passkey),
                &token,
                CAP,
                vec![&env, shop.clone()],
                config(&env),
            ),
        );
        env.mock_all_auths();
        StellarAssetClient::new(&env, &token).mint(&id, &1_000_000);
        env.set_auths(&[]);
        let account = AccountClient::new(&env, &id);
        Setup {
            env,
            id,
            account,
            token,
            shop,
            passkey,
        }
    }

    fn balance(&self, of: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(of)
    }

    fn transfer(&self, to: &Address, amount: i128) -> ContractContext {
        self.call(
            &self.token,
            "transfer",
            (self.id.clone(), to, amount).into_val(&self.env),
        )
    }

    fn call(&self, contract: &Address, name: &str, args: Vec<Val>) -> ContractContext {
        ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.env, name),
            args,
        }
    }

    /// Call hash as `docs/api.md` describes it, computed without the contract.
    fn hash(&self, payload: &[u8; 32], call: &ContractContext) -> [u8; 32] {
        let mut bytes = b"emptyenv:call:v1".to_vec();
        bytes.extend(self.env.ledger().network_id().to_array());
        bytes.extend(payload);
        for value in [
            ScVal::from(&self.id),
            ScVal::from(&call.contract),
            ScVal::try_from_val(&self.env, &call.fn_name.to_val()).unwrap(),
            ScVal::from(&call.args),
        ] {
            bytes.extend(value.to_xdr(Limits::none()).unwrap());
        }
        sha256(&bytes)
    }

    fn server(&self, token: &str) -> Proof {
        Proof::Server(Bytes::from_slice(&self.env, token.as_bytes()))
    }

    fn owner(&self, hash: &[u8; 32]) -> Proof {
        self.assertion(&self.passkey, 0x05, &client_data("webauthn.get", hash))
    }

    fn assertion(&self, key: &p256::ecdsa::SigningKey, flags: u8, client_data: &str) -> Proof {
        let mut data = sha256(b"localhost").to_vec();
        data.extend([flags, 0, 0, 0, 0]);
        let mut signed = data.clone();
        signed.extend(sha256(client_data.as_bytes()));
        let signature: p256::ecdsa::Signature = key.sign(&signed);
        let signature = signature.normalize_s().unwrap_or(signature);
        Proof::Owner(Assertion {
            authenticator_data: Bytes::from_slice(&self.env, &data),
            client_data: Bytes::from_slice(&self.env, client_data.as_bytes()),
            signature: BytesN::from_array(&self.env, &signature.to_bytes().into()),
        })
    }

    /// Runs `__check_auth` alone, which gives the exact error.
    fn check(&self, payload: [u8; 32], proof: Proof, calls: &[Context]) -> Result<(), Error> {
        self.env
            .try_invoke_contract_check_auth::<Error>(
                &self.id,
                &BytesN::from_array(&self.env, &payload),
                proof.into_val(&self.env),
                &Vec::from_slice(&self.env, calls),
            )
            .map_err(|error| error.expect("a contract error"))
    }

    /// Checks a payment whose token is made by `token` from the call hash.
    fn check_token(&self, token: impl FnOnce(&[u8; 32]) -> Text) -> Result<(), Error> {
        let payload: [u8; 32] = rand::random();
        let call = self.transfer(&self.shop, 100);
        let proof = self.server(&token(&self.hash(&payload, &call)));
        self.check(payload, proof, &[Context::Contract(call)])
    }

    /// Checks `call` with a token that is valid for it.
    fn check_call(&self, call: ContractContext) -> Result<(), Error> {
        let payload: [u8; 32] = rand::random();
        let claims = claims(&self.hash(&payload, &call)).replace(
            &format!("\"exp\":{}", NOW + 7_200),
            &format!("\"exp\":{}", self.env.ledger().timestamp() + 7_200),
        );
        self.check(
            payload,
            self.server(&sign(&claims)),
            &[Context::Contract(call)],
        )
    }

    /// Builds a real authorization entry, as a client would send it.
    fn authorize(
        &self,
        nonce: i64,
        call: &ContractContext,
        prove: impl FnOnce(&[u8; 32]) -> Proof,
    ) -> SorobanAuthorizationEntry {
        let ScVal::Vec(Some(args)) = ScVal::from(&call.args) else {
            unreachable!()
        };
        let ScVal::Symbol(function_name) =
            ScVal::try_from_val(&self.env, &call.fn_name.to_val()).unwrap()
        else {
            unreachable!()
        };
        let root_invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: (&call.contract).into(),
                function_name,
                args: args.0,
            }),
            sub_invocations: Default::default(),
        };
        let signature_expiration_ledger = self.env.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: Hash(self.env.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger,
            invocation: root_invocation.clone(),
        });
        let payload = sha256(&preimage.to_xdr(Limits::none()).unwrap());
        let proof: Val = prove(&self.hash(&payload, call)).into_val(&self.env);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.id).into(),
                nonce,
                signature_expiration_ledger,
                signature: ScVal::try_from_val(&self.env, &proof).unwrap(),
            }),
            root_invocation,
        }
    }

    /// Authorizes the account's own function `name` with the passkey.
    fn as_owner(&self, name: &str, args: Vec<Val>) -> &AccountClient<'static> {
        let call = self.call(&self.id, name, args);
        let entry = self.authorize(rand::random(), &call, |hash| self.owner(hash));
        self.env.set_auths(&[entry]);
        &self.account
    }
}

fn client_data(kind: &str, hash: &[u8; 32]) -> Text {
    format!(
        r#"{{"type":"{kind}","challenge":"{}","origin":"http://localhost:3000","crossOrigin":false}}"#,
        base64url(hash)
    )
}

fn public_key(env: &Env, key: &p256::ecdsa::SigningKey) -> BytesN<65> {
    let point = key.verifying_key().to_encoded_point(false);
    BytesN::from_array(env, point.as_bytes().try_into().unwrap())
}

fn signing_key(env: &Env, kid: &str, key: &RsaPrivateKey) -> SigningKey {
    SigningKey {
        kid: String::from_str(env, kid),
        modulus: BytesN::from_array(env, &key.n().to_bytes_be().try_into().unwrap()),
    }
}

fn config(env: &Env) -> VerifierConfig {
    VerifierConfig {
        issuer: String::from_str(env, ISSUER),
        key_delay: DELAY,
        keys: vec![env, signing_key(env, KID, test_key())],
        project_id: String::from_str(env, PROJECT),
    }
}
