# Official RSA test vectors

Run by [`src/test/rsa_vectors.rs`](../src/test/rsa_vectors.rs) against the contract's RSA verification: RSASSA-PKCS1-v1_5, SHA-256, 2048-bit keys. The contract only knows the exponent 65537, so a vector with another exponent cannot be given to it. That is the only reason a vector for this key size and hash is left out.

| | Run | Must be accepted | Must be refused |
|---|---|---|---|
| Wycheproof | 257 | 7 | 250 |
| NIST CAVP | 6 | 1 | 5 |
| **Total** | **263** | **8** | **255** |

## `wycheproof_rsa_signature_2048_sha256_test.json`

- **Source:** [Project Wycheproof](https://github.com/C2SP/wycheproof), `testvectors_v1/rsa_signature_2048_sha256_test.json`, commit `cb2308fa39a7451e03405ef4796d62dc9924d82d`. Unmodified copy.
- **SHA-256:** `94a917b01ff50fb874cfc05bf29b4af44868d944a6558201cf18380da93fb393`
- **License:** Apache License 2.0, the same text as [this repository's](../../LICENSE).
- **Run:** 257 of its 259 vectors: 7 valid, 249 invalid, 1 "acceptable". The other two (258 and 259) use the exponent 3.
- **The "acceptable" one** (8) leaves the NULL out of the `DigestInfo`. The contract must refuse it: [RFC 8017, appendix B.1](https://www.rfc-editor.org/rfc/rfc8017#appendix-B.1), says this field "shall have a value of type NULL" in a signature.
- **Two signatures do not have 256 bytes** (242 and 247). The RSA function only takes 256, so the test sends them in a token to the whole contract, which refuses them.

Not used: `rsa_pkcs1_2048_sig_gen_test.json` of the same folder. It is made for signing, has no invalid signature and contains private keys.

## `nist_sigver15_2048_sha256_e65537.json`

- **Source:** NIST CAVP, [digital signatures](https://csrc.nist.gov/projects/cryptographic-algorithm-validation-program/digital-signatures), FIPS 186-2 archive [`186-2rsatestvectors.zip`](https://csrc.nist.gov/CSRC/media/Projects/Cryptographic-Algorithm-Validation-Program/documents/dss/186-2rsatestvectors.zip), file `SigVer15_186-3.rsp`, read on 2026-12-26. NIST publishes no repository, so there is no commit.
- **SHA-256:** archive `65ea8af4bf3d4ecd09222cf24458b997d6b393d4cd49be32114116f32f42c0df`, `SigVer15_186-3.rsp` inside it `dd8de3c0920e3b75059491e9c5d84f2e399b2a652869977eeb863489eb7dd151`, this file `ec348a793294111f631c42940dede142edf020c17591987e3f3d1f116e2ba5b7`
- **Changed on 2026-12-26:** converted to JSON, private values (`p`, `q`, `d`) removed, leading zeros of `e` removed, and only these vectors kept: 2048 bits, SHA-256, `e` = 65537. That is 6 of the 18 for this size and hash; the other 12 use the exponents 3 and 17. The file's 432 others are for other sizes or hashes.
- **What it adds to Wycheproof:** two other keys, longer messages, and signatures made by another generator.
- **Not used:** the FIPS 186-4 archive (`186-3rsatestvectors.zip`, SHA-256 `8405aeb3572a4f98ed4b1a3ccb3f2f49e725462dd28ec4759d6a15d88855d19c`). None of its 18 vectors for this size and hash uses 65537.
- **License**, in NIST's words: "This data/work was created by employees of the National Institute of Standards and Technology (NIST), an agency of the Federal Government. Pursuant to title 17 United States Code Section 105, works of NIST employees are not subject to copyright protection in the United States. This data/work may be subject to foreign copyright." It is provided as is, without warranty: [full terms](https://www.nist.gov/open/license).
