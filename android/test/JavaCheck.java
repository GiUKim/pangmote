package kr.pangmote.app;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.Base64;

/** What android/test-java.js asks of Ed25519 and AdminChan, a line at a time (never part of the app). */
public final class JavaCheck {
    public static void main(String[] args) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        Base64.Decoder d = Base64.getDecoder();
        AdminChan.Key key = null;
        AdminChan.Hello hello = null;
        for (String l; (l = in.readLine()) != null; ) {
            String[] w = l.split(" ", -1);
            switch (w[0]) {
                case "sig": System.out.println(Ed25519.verify(d.decode(w[1]), d.decode(w[2]), d.decode(w[3]))); break;
                case "key": key = w.length > 2 ? new AdminChan.Key(w[1], w[2]) : AdminChan.newKey(); System.out.println(key.pub + " " + key.d); break;
                case "hello": hello = AdminChan.hello(key); System.out.println(Base64.getEncoder().encodeToString(hello.bytes)); break;
                case "answer": {
                    AdminChan.Answer a = AdminChan.answered(hello, d.decode(w[1]));
                    System.out.println(a.why.isEmpty() ? "ok " + Base64.getEncoder().encodeToString(a.up) + " " + Base64.getEncoder().encodeToString(a.down) + " " + a.pc : "no " + a.why);
                    break;
                }
                default: System.out.println("?");
            }
            System.out.flush();
        }
    }
}
