package kr.pangmote.app;

import java.math.BigInteger;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * Checks an Ed25519 signature (RFC 8032), as Pangmote's releases are signed with. Android has this only from version 13
 * on, and this app runs from 11: so the few lines of the standard here, for all of them. Checking only: everything it
 * works on is public, so its time tells nobody anything. Tested against Node's by android/test-java.js.
 */
final class Ed25519 {
    private static final BigInteger P = BigInteger.ONE.shiftLeft(255).subtract(BigInteger.valueOf(19));
    private static final BigInteger L = BigInteger.ONE.shiftLeft(252).add(new BigInteger("27742317777372353535851937790883648493"));
    private static final BigInteger D = BigInteger.valueOf(-121665).multiply(BigInteger.valueOf(121666).modInverse(P)).mod(P);
    private static final BigInteger D2 = D.shiftLeft(1).mod(P);
    private static final BigInteger ROOT = BigInteger.valueOf(2).modPow(P.subtract(BigInteger.ONE).shiftRight(2), P); // of -1
    // A point as x = X/Z, y = Y/Z, xy = T/Z.
    private static final BigInteger[] ZERO = { BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO };
    private static final BigInteger[] BASE = decode(base());

    private Ed25519() { }

    /** `key`: 32 bytes, or the 44 of its usual wrapping (SubjectPublicKeyInfo). */
    static boolean verify(byte[] key, byte[] msg, byte[] sig) {
        try {
            if (key.length == 44) key = Arrays.copyOfRange(key, 12, 44);
            if (key.length != 32 || sig.length != 64) return false;
            BigInteger[] a = decode(key);
            BigInteger s = little(Arrays.copyOfRange(sig, 32, 64));
            if (a == null || s.compareTo(L) >= 0) return false;
            MessageDigest h = MessageDigest.getInstance("SHA-512");
            h.update(sig, 0, 32);
            h.update(key);
            h.update(msg);
            BigInteger k = little(h.digest()).mod(L);
            BigInteger[] minusA = { P.subtract(a[0]).mod(P), a[1], a[2], P.subtract(a[3]).mod(P) };
            return Arrays.equals(encode(add(times(s, BASE), times(k, minusA))), Arrays.copyOf(sig, 32)); // R = sB - kA
        } catch (Exception e) {
            return false;
        }
    }

    private static byte[] base() { byte[] b = new byte[32]; Arrays.fill(b, (byte) 0x66); b[0] = 0x58; return b; } // y = 4/5

    private static BigInteger little(byte[] b) {
        byte[] r = new byte[b.length + 1];
        for (int i = 0; i < b.length; i++) r[b.length - i] = b[i];
        return new BigInteger(r);
    }

    private static BigInteger[] decode(byte[] b) {
        byte[] c = b.clone();
        boolean odd = (c[31] & 0x80) != 0;
        c[31] &= 0x7f;
        BigInteger y = little(c);
        if (y.compareTo(P) >= 0) return null;
        BigInteger yy = y.multiply(y).mod(P);
        BigInteger xx = yy.subtract(BigInteger.ONE).multiply(yy.multiply(D).add(BigInteger.ONE).modInverse(P)).mod(P);
        BigInteger x = xx.modPow(P.add(BigInteger.valueOf(3)).shiftRight(3), P);
        if (!x.multiply(x).mod(P).equals(xx)) x = x.multiply(ROOT).mod(P);
        if (!x.multiply(x).mod(P).equals(xx) || (x.signum() == 0 && odd)) return null;
        if (x.testBit(0) != odd) x = P.subtract(x);
        return new BigInteger[] { x, y, BigInteger.ONE, x.multiply(y).mod(P) };
    }

    private static byte[] encode(BigInteger[] p) {
        BigInteger z = p[2].modInverse(P), x = p[0].multiply(z).mod(P), y = p[1].multiply(z).mod(P);
        byte[] be = y.toByteArray(), out = new byte[32];
        for (int i = 0; i < 32 && i < be.length; i++) out[i] = be[be.length - 1 - i];
        if (x.testBit(0)) out[31] |= (byte) 0x80;
        return out;
    }

    private static BigInteger[] add(BigInteger[] p, BigInteger[] q) {
        BigInteger a = p[1].subtract(p[0]).multiply(q[1].subtract(q[0])).mod(P), b = p[1].add(p[0]).multiply(q[1].add(q[0])).mod(P);
        BigInteger c = p[3].multiply(D2).mod(P).multiply(q[3]).mod(P), d = p[2].multiply(q[2]).shiftLeft(1).mod(P);
        BigInteger e = b.subtract(a), f = d.subtract(c), g = d.add(c), h = b.add(a);
        return new BigInteger[] { e.multiply(f).mod(P), g.multiply(h).mod(P), f.multiply(g).mod(P), e.multiply(h).mod(P) };
    }

    private static BigInteger[] times(BigInteger n, BigInteger[] p) {
        BigInteger[] r = ZERO;
        for (int i = n.bitLength() - 1; i >= 0; i--) {
            r = add(r, r);
            if (n.testBit(i)) r = add(r, p);
        }
        return r;
    }
}
