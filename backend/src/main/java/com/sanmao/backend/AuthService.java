package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 账号、会话与 scrypt 密码校验（兼容 Node 旧库的盐/哈希格式）。 */
public class AuthService {
    private static final long SESSION_TTL = 30L * 24 * 3600 * 1000;

    public Map<String, Object> register(JsonNode body) throws Exception {
        String phone = Json.text(body, "phone", "").trim();
        String username = Json.text(body, "username", "").trim();
        String password = Json.text(body, "password", "");
        if (!SecurityUtil.isPhone(phone)) throw new ApiException("BAD_PHONE", "手机号格式不对");
        if (!SecurityUtil.isUsername(username)) throw new ApiException("BAD_USERNAME", "账号名 2–20 位，可用中文");
        if (password.length() < 8) throw new ApiException("WEAK_PASSWORD", "密码至少 8 位");

        try (Connection c = Db.get()) {
            if (findByPhone(c, phone) != null) throw new ApiException("PHONE_TAKEN", "这个手机号已经注册过");
            if (findByUsername(c, username) != null) throw new ApiException("USERNAME_TAKEN", "账号名已被占用");
            String salt = SecurityUtil.randomHex(16);
            String hash = SecurityUtil.scryptHash(password, salt);
            long now = System.currentTimeMillis();
            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO users (phone, username, pwd_salt, pwd_hash, created_at) VALUES (?, ?, ?, ?, ?)",
                    Statement.RETURN_GENERATED_KEYS)) {
                ps.setString(1, phone);
                ps.setString(2, username);
                ps.setString(3, salt);
                ps.setString(4, hash);
                ps.setLong(5, now);
                ps.executeUpdate();
            }
            Map<String, Object> row = findByPhone(c, phone);
            return Json.map("user", publicUser(row));
        }
    }

    public Map<String, Object> login(JsonNode body, String ip) throws Exception {
        String account = Json.text(body, "account", "").trim();
        String password = Json.text(body, "password", "");
        try (Connection c = Db.get()) {
            Map<String, Object> row = SecurityUtil.isPhone(account) ? findByPhone(c, account) : findByUsername(c, account);
            if (row == null) throw new ApiException("BAD_CREDENTIALS", "账号或密码不对");
            String salt = String.valueOf(row.get("pwd_salt"));
            String expected = String.valueOf(row.get("pwd_hash"));
            String actual = SecurityUtil.scryptHash(password, salt);
            if (!SecurityUtil.secureEqualsHex(actual, expected)) throw new ApiException("BAD_CREDENTIALS", "账号或密码不对");

            long now = System.currentTimeMillis();
            long userId = ((Number) row.get("id")).longValue();
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE users SET last_login_at = ?, last_login_ip = ?, last_login_hint = ? WHERE id = ?")) {
                ps.setLong(1, now);
                ps.setString(2, ip == null ? "" : ip);
                ps.setString(3, ipHint(ip));
                ps.setLong(4, userId);
                ps.executeUpdate();
            }
            String token = SecurityUtil.randomHex(32);
            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO sessions(token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")) {
                ps.setString(1, SecurityUtil.sha256Hex(token));
                ps.setLong(2, userId);
                ps.setLong(3, now);
                ps.setLong(4, now + SESSION_TTL);
                ps.executeUpdate();
            }
            try (PreparedStatement ps = c.prepareStatement("DELETE FROM sessions WHERE expires_at < ?")) {
                ps.setLong(1, now - SESSION_TTL);
                ps.executeUpdate();
            }
            Map<String, Object> user = publicUser(findById(c, userId));
            return Json.map("token", token, "user", user, "aliases", listAliases(c, userId));
        }
    }

    /** 返回公开用户信息；token 无效或过期时返回 null。 */
    public Map<String, Object> userByToken(String token) throws Exception {
        if (token == null || token.isBlank()) return null;
        try (Connection c = Db.get()) {
            try (PreparedStatement ps = c.prepareStatement("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?")) {
                ps.setString(1, SecurityUtil.sha256Hex(token));
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) return null;
                    long userId = rs.getLong(1);
                    long expires = rs.getLong(2);
                    if (expires < System.currentTimeMillis()) {
                        try (PreparedStatement del = c.prepareStatement("DELETE FROM sessions WHERE token_hash = ?")) {
                            del.setString(1, SecurityUtil.sha256Hex(token));
                            del.executeUpdate();
                        }
                        return null;
                    }
                    return publicUser(findById(c, userId));
                }
            }
        }
    }

    public void logout(String token) throws Exception {
        if (token == null || token.isBlank()) return;
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("DELETE FROM sessions WHERE token_hash = ?")) {
            ps.setString(1, SecurityUtil.sha256Hex(token));
            ps.executeUpdate();
        }
    }

    public List<Map<String, Object>> listAliasesForToken(String token) throws Exception {
        Map<String, Object> user = userByToken(token);
        if (user == null) return new ArrayList<>();
        try (Connection c = Db.get()) {
            return listAliases(c, ((Number) user.get("id")).longValue());
        }
    }

    private List<Map<String, Object>> listAliases(Connection c, long userId) throws Exception {
        List<Map<String, Object>> out = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT id, term, meaning, created_at, updated_at FROM lexicon_entry WHERE user_id = ? ORDER BY id")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    out.add(Json.map(
                            "id", rs.getLong("id"),
                            "alias", rs.getString("term"),
                            "meaning", rs.getString("meaning"),
                            "created_at", rs.getLong("created_at"),
                            "updated_at", rs.getLong("updated_at")
                    ));
                }
            }
        }
        return out;
    }

    private Map<String, Object> findByPhone(Connection c, String phone) throws Exception {
        return findOne(c, "SELECT * FROM users WHERE phone = ?", phone);
    }

    private Map<String, Object> findByUsername(Connection c, String username) throws Exception {
        return findOne(c, "SELECT * FROM users WHERE username = ?", username);
    }

    private Map<String, Object> findById(Connection c, long id) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM users WHERE id = ?")) {
            ps.setLong(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? row(rs) : null;
            }
        }
    }

    private Map<String, Object> findOne(Connection c, String sql, String value) throws Exception {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setString(1, value);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? row(rs) : null;
            }
        }
    }

    private Map<String, Object> row(ResultSet rs) throws Exception {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getLong("id"));
        m.put("phone", rs.getString("phone"));
        m.put("username", rs.getString("username"));
        m.put("pwd_salt", rs.getString("pwd_salt"));
        m.put("pwd_hash", rs.getString("pwd_hash"));
        m.put("created_at", rs.getLong("created_at"));
        m.put("last_login_at", rs.getObject("last_login_at"));
        m.put("last_login_ip", rs.getString("last_login_ip"));
        m.put("last_login_hint", rs.getString("last_login_hint"));
        return m;
    }

    private Map<String, Object> publicUser(Map<String, Object> row) {
        if (row == null) return null;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", row.get("id"));
        m.put("phone", row.get("phone"));
        m.put("username", row.get("username"));
        m.put("createdAt", row.get("created_at"));
        m.put("lastLoginAt", row.get("last_login_at"));
        m.put("lastLoginIp", row.get("last_login_ip"));
        m.put("lastLoginHint", row.get("last_login_hint"));
        return m;
    }

    private String ipHint(String ip) {
        String s = ip == null ? "" : ip.replaceFirst("^::ffff:", "");
        if (s.isEmpty()) return "未知";
        if (s.startsWith("127.") || s.equals("::1")) return "本机";
        if (s.startsWith("10.") || s.startsWith("192.168.") || s.matches("^172\\.(1[6-9]|2\\d|3[01])\\..*")) return "局域网";
        return "外部网络";
    }
}
