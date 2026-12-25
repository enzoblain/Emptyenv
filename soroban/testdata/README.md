# Official RSA test vectors

Run by [`src/test/rsa_vectors.rs`](../src/test/rsa_vectors.rs) against the contract's RSA verification: RSASSA-PKCS1-v1_5, SHA-256, 2048-bit keys, exponent 65537. The contract has no other size, hash or exponent.

They are every such vector of one Wycheproof file and of two NIST archives, named below, and not every one that exists: Wycheproof has more in other files, listed under *Not used*.

| | Run | Must be accepted | Must be refused |
|---|---|---|---|
| Wycheproof | 257 | 7 | 250 |
| NIST CAVP | 18 | 11 | 7 |
| **Total** | **275** | **18** | **257** |

## `wycheproof_rsa_signature_2048_sha256_test.json`

- **Source:** [Project Wycheproof](https://github.com/C2SP/wycheproof), `testvectors_v1/rsa_signature_2048_sha256_test.json`, commit `cb2308fa39a7451e03405ef4796d62dc9924d82d`. Unmodified copy.
- **SHA-256:** `94a917b01ff50fb874cfc05bf29b4af44868d944a6558201cf18380da93fb393`
- **License:** Apache License 2.0, the same text as [this repository's](../../LICENSE).
- **Run:** 257 of its 259 vectors: 7 valid, 249 invalid, 1 "acceptable". The other two (258 and 259) use the exponent 3.
- **The "acceptable" one** (8) leaves the NULL out of the `DigestInfo`. The contract must refuse it: [RFC 8017, appendix B.1](https://www.rfc-editor.org/rfc/rfc8017#appendix-B.1), says this field "shall have a value of type NULL" in a signature.
- **Two signatures do not have 256 bytes** (242 and 247). The RSA function only takes 256, so the test sends them in a token to the whole contract, which refuses them.

**Not used**, from the same folder:

- `rsa_pkcs1_2048_sig_gen_test.json`, made for signing, contains private keys. Of its 8 vectors with this hash and exponent, 7 are already in the file above.
- `json_web_signature_test.json` and `json_web_crypto_test.json` hold complete RS256 tokens. Their claims are not those of a Vercel token, so the contract would refuse even the valid ones.

## `nist_pkcs1v15_2048_sha256_e65537.json`

- **Source:** NIST CAVP, [digital signatures](https://csrc.nist.gov/projects/cryptographic-algorithm-validation-program/digital-signatures), FIPS 186-2 archive [`186-2rsatestvectors.zip`](https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/dss/186-2rsatestvectors.zip), read on 2026-12-26. NIST publishes no repository, so there is no commit.
- **SHA-256:** archive `65ea8af4bf3d4ecd09222cf24458b997d6b393d4cd49be32114116f32f42c0df`, this file `9b5e55657b13b08a4f9881c4acb943afbaf541e30a4a1bc2e27e2515c15ca319`

| File of the archive | SHA-256 | Kept | Left out, other exponent |
|---|---|---|---|
| `SigVer15_186-3.rsp` | `dd8de3c0920e3b75059491e9c5d84f2e399b2a652869977eeb863489eb7dd151` | 6: 1 valid, 5 invalid | 12 |
| `SigVer15EMTest.txt` | `01711bd35ab5477bd09c9c64dd969f8988b5c7bcd16cb33eeccb6c0926e7d402` | 2 invalid | 4 |
| `SigGen15_186-2.txt` | `3be501e600f8b2f624b7f0ed043b0f35e17eeca864445f835301e1bf72009687` | 10 valid | 0 |

- **Changed on 2026-12-26:** converted to JSON with only the public fields `n`, `e`, `Msg`, `S` and `Result`. The private values (`d`, `p`, `q`) were never copied. Leading zeros of `e` are removed, and `file` names the origin. `SigGen15_186-2.txt` lists correct signatures without a result, so `P` was added to them. Other key sizes and hashes are left out.
- **Not kept in this archive:** `SigGen15_186-2.rsp` repeats the same 10 signatures, and the 10 of `SigGen15_186-3.rsp` for this size and hash use the exponent 0x1001. The remaining files are for key generation or other signature schemes (PSS, X9.31).
- **What it adds to Wycheproof:** four other keys, longer messages, and signatures made by another generator.
- **Not used:** the FIPS 186-4 archive (`186-3rsatestvectors.zip`, SHA-256 `8405aeb3572a4f98ed4b1a3ccb3f2f49e725462dd28ec4759d6a15d88855d19c`). None of its PKCS#1 v1.5 vectors for this size and hash uses 65537: 18 in `SigVer15_186-3.rsp`, 10 in `SigGen15_186-3.rsp`.
- **License**, in NIST's words: "This data/work was created by employees of the National Institute of Standards and Technology (NIST), an agency of the Federal Government. Pursuant to title 17 United States Code Section 105, works of NIST employees are not subject to copyright protection in the United States. This data/work may be subject to foreign copyright." It is provided as is, without warranty: [full terms](https://www.nist.gov/open/license).
