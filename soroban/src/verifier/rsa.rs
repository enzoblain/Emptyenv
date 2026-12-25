//! RSASSA-PKCS1-v1_5 with SHA-256, 2048-bit keys and exponent 65537
//! (RFC 8017, section 8.2.2). Verification only: nothing here is secret, so it
//! does not need to run in constant time.

/// Size of a modulus and of a signature.
pub const BYTES: usize = 256;
const LIMBS: usize = BYTES / 4;

/// Little-endian 32-bit limbs: WebAssembly has no 64x64 to 128-bit multiply.
type Number = [u32; LIMBS];

/// DER prefix of a SHA-256 `DigestInfo` (RFC 8017, section 9.2, note 1).
const DIGEST_INFO: [u8; 19] = [
    0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01, 0x05,
    0x00, 0x04, 0x20,
];

/// Whether `modulus` can be used here: odd and exactly 2048 bits long.
pub fn is_supported(modulus: &[u8; BYTES]) -> bool {
    modulus[0] & 0x80 != 0 && modulus[BYTES - 1] & 1 == 1
}

/// Whether `signature` is valid for a message whose SHA-256 is `digest`.
///
/// The expected encoding is rebuilt and compared in full, so no part of the
/// padding is skipped or parsed. `modulus` must satisfy [`is_supported`].
pub fn verify(modulus: &[u8; BYTES], digest: &[u8; 32], signature: &[u8; BYTES]) -> bool {
    let n = from_bytes(modulus);
    let s = from_bytes(signature);
    if at_least(&s, &n) {
        return false;
    }
    let mut expected = [0xff; BYTES];
    expected[0] = 0;
    expected[1] = 1;
    expected[BYTES - 52] = 0;
    expected[BYTES - 51..BYTES - 32].copy_from_slice(&DIGEST_INFO);
    expected[BYTES - 32..].copy_from_slice(digest);
    power_65537(&s, &n) == from_bytes(&expected)
}

fn from_bytes(bytes: &[u8; BYTES]) -> Number {
    let mut number = [0; LIMBS];
    for (limb, chunk) in number.iter_mut().rev().zip(bytes.chunks_exact(4)) {
        *limb = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
    }
    number
}

fn at_least(a: &Number, b: &Number) -> bool {
    a.iter().rev().ge(b.iter().rev())
}

/// `a -= b`, modulo 2^2048.
fn subtract(a: &mut Number, b: &Number) {
    let mut borrow = false;
    for (x, y) in a.iter_mut().zip(b) {
        let (d, b1) = x.overflowing_sub(*y);
        let (d, b2) = d.overflowing_sub(u32::from(borrow));
        *x = d;
        borrow = b1 | b2;
    }
}

/// `a = 2a mod n`, for `a < n`.
fn double(a: &mut Number, n: &Number) {
    let mut carry = 0;
    for limb in a.iter_mut() {
        let next = *limb >> 31;
        *limb = (*limb << 1) | carry;
        carry = next;
    }
    if carry != 0 || at_least(a, n) {
        subtract(a, n);
    }
}

/// Montgomery product `a * b / 2^2048 mod n`; `inverse` is `-1/n mod 2^32`.
fn multiply(a: &Number, b: &Number, n: &Number, inverse: u32) -> Number {
    let mut t = [0u32; LIMBS];
    let mut top = 0u64;
    for &limb in a {
        // No sum below can overflow: (2^32-1)^2 + 2(2^32-1) = 2^64-1.
        let limb = u64::from(limb);
        let x = u64::from(t[0]) + limb * u64::from(b[0]);
        let m = u64::from((x as u32).wrapping_mul(inverse));
        let y = u64::from(x as u32) + m * u64::from(n[0]);
        let (mut carry_x, mut carry_y) = (x >> 32, y >> 32);
        for j in 1..LIMBS {
            let x = u64::from(t[j]) + limb * u64::from(b[j]) + carry_x;
            carry_x = x >> 32;
            let y = u64::from(x as u32) + m * u64::from(n[j]) + carry_y;
            carry_y = y >> 32;
            t[j - 1] = y as u32;
        }
        let sum = top + carry_x + carry_y;
        t[LIMBS - 1] = sum as u32;
        top = sum >> 32;
    }
    if top != 0 || at_least(&t, n) {
        subtract(&mut t, n);
    }
    t
}

/// `base^65537 mod n`, for an odd 2048-bit `n` and `base < n`.
fn power_65537(base: &Number, n: &Number) -> Number {
    // Newton's iteration doubles the correct low bits each time: 1 to 32.
    let mut inverse = 1u32;
    for _ in 0..5 {
        inverse = inverse.wrapping_mul(2u32.wrapping_sub(n[0].wrapping_mul(inverse)));
    }
    let inverse = inverse.wrapping_neg();

    // R = 2^2048. Start from R mod n = R - n (the top bit of n is set), double
    // to 2^64 R, then square five times to reach 2^2048 R = R^2 mod n.
    let mut r_squared = [0; LIMBS];
    subtract(&mut r_squared, n);
    for _ in 0..64 {
        double(&mut r_squared, n);
    }
    for _ in 0..5 {
        r_squared = multiply(&r_squared, &r_squared, n, inverse);
    }

    let base_r = multiply(base, &r_squared, n, inverse);
    let mut power = base_r;
    for _ in 0..16 {
        power = multiply(&power, &power, n, inverse);
    }
    // Multiplying by the plain base also leaves the Montgomery form.
    multiply(&power, base, n, inverse)
}
