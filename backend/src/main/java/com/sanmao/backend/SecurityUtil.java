package com.sanmao.backend;

import org.bouncycastle.crypto.generators.SCrypt;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HexFormat;

public final class SecurityUtil {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final HexFormat HEX = HexFormat.of();

    private SecurityUtil() {}

    /** 与 Node crypto.scryptSync(password, saltString, 64) 的默认参数兼容：N=16384, r=8, p=1。 */
    public static String scryptHash(String password, String saltString) {
        byte[] out = SCrypt.generate(
                password.getBytes(StandardCharsets.UTF_8),
                saltString.getBytes(StandardCharsets.UTF_8),
                16384, 8, 1, 64
        );
        return HEX.formatHex(out);
    }

    public static boolean secureEqualsHex(String a, String b) {
        if (a == null || b == null) return false;
        try {
            byte[] ab = HEX.parseHex(a);
            byte[] bb = HEX.parseHex(b);
            return MessageDigest.isEqual(ab, bb);
        } catch (Exception e) {
            return false;
        }
    }

    public static String sha256Hex(String text) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HEX.formatHex(md.digest(String.valueOf(text).getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    public static String randomHex(int bytes) {
        byte[] buf = new byte[bytes];
        RANDOM.nextBytes(buf);
        return HEX.formatHex(buf);
    }

    public static int charLen(String s) {
        return s == null ? 0 : s.codePointCount(0, s.length());
    }

    public static boolean isPhone(String phone) {
        return phone != null && phone.matches("^1[3-9]\\d{9}$");
    }

    public static boolean isUsername(String username) {
        return username != null && username.matches("^[\\w\\u4e00-\\u9fa5-]{2,20}$");
    }
}
