package kr.pangmote.app;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.AlgorithmParameters;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.interfaces.ECPrivateKey;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECFieldFp;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPrivateKeySpec;
import java.security.spec.ECPublicKeySpec;
import java.util.Arrays;
import java.util.Base64;

import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * This phone's half of the channel for administrator windows on a Windows PC (host/adminchan.js says what it is and why):
 * the app and the PC's own service agree on keys, and the page seals the person's input with them. Plain Java (no Android
 * class), so that android/test-java.js can try it against the JavaScript.
 */
final class AdminChan {
    private static final byte[] MAGIC = { 'P', 'M', 'A', '1' };
    private static final int PUB = 65;
    private static final String[] WHY = { "", "untrusted", "nokey", "bad", "elevated" };
    private static final Base64.Encoder B64 = Base64.getUrlEncoder().withoutPadding();
    private static ECParameterSpec curve;

    /** A key pair as text: the public half (a point, 65 bytes) and the private one (32 bytes), base64url. */
    static final class Key {
        final String pub, d;
        Key(String pub, String d) { this.pub = pub; this.d = d; }
    }

    /** What came of the helper's answer: the keys of the two directions and the PC's own public key, or why not. */
    static final class Answer {
        String why = "";
        byte[] up, down;
        String pc = "";
    }

    /** One question to the helper: hello() makes it, answered() ends it. */
    static final class Hello {
        byte[] bytes;
        private PrivateKey own, fresh;
    }

    private AdminChan() { }

    static Key newKey() throws Exception {
        KeyPair k = pair();
        return new Key(B64.encodeToString(point((ECPublicKey) k.getPublic())), B64.encodeToString(fixed(((ECPrivateKey) k.getPrivate()).getS())));
    }

    static Hello hello(Key key) throws Exception {
        KeyPair f = pair();
        Hello h = new Hello();
        h.own = KeyFactory.getInstance("EC").generatePrivate(new ECPrivateKeySpec(new BigInteger(1, Base64.getUrlDecoder().decode(key.d)), curve()));
        h.fresh = f.getPrivate();
        h.bytes = join(MAGIC, Base64.getUrlDecoder().decode(key.pub), point((ECPublicKey) f.getPublic()));
        return h;
    }

    static Answer answered(Hello h, byte[] a) {
        Answer r = new Answer();
        r.why = "bad";
        if (h == null || a.length < 5 || !Arrays.equals(Arrays.copyOf(a, 4), MAGIC)) return r;
        if (a[4] != 0) { if (a[4] > 0 && a[4] < WHY.length) r.why = WHY[a[4]]; return r; }
        if (a.length != 5 + 2 * PUB) return r;
        try {
            byte[] pc = Arrays.copyOfRange(a, 5, 5 + PUB);
            PublicKey its = publicKey(pc), fresh = publicKey(Arrays.copyOfRange(a, 5 + PUB, a.length));
            byte[] ikm = join(agreed(h.fresh, fresh), agreed(h.own, fresh), agreed(h.fresh, its));
            byte[] salt = sha("pangmote-admin-v1".getBytes(StandardCharsets.US_ASCII), h.bytes, a);
            byte[] prk = hmac(salt, ikm);
            r.up = hmac(prk, join("pangmote admin c2h".getBytes(StandardCharsets.US_ASCII), new byte[] { 1 })); // HKDF, 32 bytes: one block
            r.down = hmac(prk, join("pangmote admin h2c".getBytes(StandardCharsets.US_ASCII), new byte[] { 1 }));
            r.pc = B64.encodeToString(pc);
            r.why = "";
        } catch (Exception e) {
            r.why = "bad";
        }
        return r;
    }

    // ---- P-256 ------------------------------------------------------------------------------------------------------

    private static synchronized ECParameterSpec curve() throws Exception {
        if (curve == null) {
            AlgorithmParameters p = AlgorithmParameters.getInstance("EC");
            p.init(new ECGenParameterSpec("secp256r1"));
            curve = p.getParameterSpec(ECParameterSpec.class);
        }
        return curve;
    }

    private static KeyPair pair() throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
        g.initialize(new ECGenParameterSpec("secp256r1"));
        return g.generateKeyPair();
    }

    private static byte[] fixed(BigInteger v) {
        byte[] b = v.toByteArray(), out = new byte[32];
        for (int i = 0; i < 32 && i < b.length; i++) out[31 - i] = b[b.length - 1 - i];
        return out;
    }

    private static byte[] point(ECPublicKey k) { return join(new byte[] { 4 }, fixed(k.getW().getAffineX()), fixed(k.getW().getAffineY())); }

    /** A point the other side sent: only one that is on the curve (else the agreement would tell of our key). */
    private static PublicKey publicKey(byte[] b) throws Exception {
        if (b.length != PUB || b[0] != 4) throw new IllegalArgumentException("not a point");
        BigInteger x = new BigInteger(1, Arrays.copyOfRange(b, 1, 33)), y = new BigInteger(1, Arrays.copyOfRange(b, 33, 65));
        ECParameterSpec c = curve();
        BigInteger p = ((ECFieldFp) c.getCurve().getField()).getP();
        if (x.compareTo(p) >= 0 || y.compareTo(p) >= 0) throw new IllegalArgumentException("not on the curve");
        BigInteger right = x.multiply(x).add(c.getCurve().getA()).multiply(x).add(c.getCurve().getB()).mod(p);
        if (!y.multiply(y).mod(p).equals(right)) throw new IllegalArgumentException("not on the curve");
        return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(x, y), c));
    }

    private static byte[] agreed(PrivateKey d, PublicKey q) throws Exception {
        KeyAgreement a = KeyAgreement.getInstance("ECDH");
        a.init(d);
        a.doPhase(q, true);
        byte[] s = a.generateSecret(), out = new byte[32]; // always 32 bytes, with its leading zeros
        System.arraycopy(s, 0, out, 32 - s.length, s.length);
        return sha(out);
    }

    // ---- bytes ------------------------------------------------------------------------------------------------------

    static byte[] sha(byte[]... parts) throws Exception {
        MessageDigest m = MessageDigest.getInstance("SHA-256");
        for (byte[] p : parts) m.update(p);
        return m.digest();
    }

    private static byte[] hmac(byte[] key, byte[] text) throws Exception {
        Mac m = Mac.getInstance("HmacSHA256");
        m.init(new SecretKeySpec(key, "HmacSHA256"));
        return m.doFinal(text);
    }

    private static byte[] join(byte[]... parts) {
        int n = 0;
        for (byte[] p : parts) n += p.length;
        byte[] out = new byte[n];
        n = 0;
        for (byte[] p : parts) { System.arraycopy(p, 0, out, n, p.length); n += p.length; }
        return out;
    }
}
