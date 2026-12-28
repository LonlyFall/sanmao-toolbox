package com.sanmao.backend;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 地点词典（快照版本 + 乐观并发控制），对齐 Node user-store 的 /api/lexicon 语义。 */
public class LexiconService {
    private static final List<String> TYPES = List.of("place", "person", "org", "item", "time_alias", "other");
    private static final int MAX_ENTRIES = 500;
    private static final int MAX_BYTES = 64 * 1024;
    private static final Pattern TIME_ALIAS = Pattern.compile("^([01]\\d|2[0-3]):([0-5]\\d)(?:-([01]\\d|2[0-3]):([0-5]\\d))?$");
    private static final Pattern ENTRY_ID = Pattern.compile("^(?:lx_)?(\\d+)$");
    private static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX");

    private record LexState(long rev, long updatedAt) {}

    private static class EntryFields {
        String term;
        String meaning;
        String type;
        List<String> tags;
    }

    public Map<String, Object> getLexicon(long userId) throws Exception {
        try (Connection c = Db.get()) {
            return snapshot(c, userId);
        }
    }

    public Map<String, Object> create(long userId, JsonNode body) throws Exception {
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                long now = System.currentTimeMillis();
                LexState cur = ensureState(c, userId, now);
                if (baseMismatch(Json.text(body, "base_version", ""), cur)) throw conflict(c, userId, cur);
                EntryFields fields = validate(body, null);
                if (findByTerm(c, userId, fields.term) != null) throw duplicate(fields.term);
                long id;
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO lexicon_entry(user_id, term, meaning, type, tags, version, created_at, updated_at) " +
                        "VALUES (?, ?, ?, ?, ?, 1, ?, ?)", java.sql.Statement.RETURN_GENERATED_KEYS)) {
                    ps.setLong(1, userId);
                    ps.setString(2, fields.term);
                    ps.setString(3, fields.meaning);
                    ps.setString(4, fields.type);
                    ps.setString(5, Json.write(fields.tags));
                    ps.setLong(6, now);
                    ps.setLong(7, now);
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        id = keys.getLong(1);
                    }
                }
                setState(c, userId, cur.rev + 1, now);
                Map<String, Object> lexicon = snapshot(c, userId);
                assertFits(lexicon);
                Map<String, Object> entry = findEntry(lexicon, "lx_" + id);
                c.commit();
                return Json.map("entry", entry, "lexicon", lexicon);
            } catch (Exception e) {
                try { c.rollback(); } catch (Exception ignore) {}
                throw e;
            }
        }
    }

    public Map<String, Object> update(long userId, String idText, JsonNode patch) throws Exception {
        Long id = parseId(idText);
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                long now = System.currentTimeMillis();
                LexState cur = ensureState(c, userId, now);
                if (baseMismatch(Json.text(patch, "base_version", ""), cur)) throw conflict(c, userId, cur);
                Map<String, Object> row = id == null ? null : findRow(c, userId, id);
                if (row == null) throw new ApiException("NOT_FOUND", "没有这个词条，可能已被其他设备删除", Json.map("id", String.valueOf(idText)));
                Map<String, Object> existing = Json.map(
                        "term", row.get("term"),
                        "meaning", row.get("meaning"),
                        "type", row.get("type"),
                        "tags", parseStoredTags(String.valueOf(row.get("tags")))
                );
                EntryFields fields = validate(patch, existing);
                String oldTerm = String.valueOf(row.get("term"));
                if (!fields.term.equals(oldTerm)) {
                    Map<String, Object> dup = findByTerm(c, userId, fields.term);
                    if (dup != null) throw duplicate(fields.term);
                }
                boolean changed = !fields.term.equals(oldTerm)
                        || !fields.meaning.equals(String.valueOf(row.get("meaning")))
                        || !fields.type.equals(String.valueOf(row.get("type")))
                        || !Json.write(fields.tags).equals(Json.write(existing.get("tags")));
                if (!changed) {
                    c.commit();
                    return Json.map("entry", findEntry(snapshot(c, userId), "lx_" + id), "lexicon", snapshot(c, userId), "changed", false);
                }
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE lexicon_entry SET term = ?, meaning = ?, type = ?, tags = ?, version = ?, updated_at = ? " +
                        "WHERE user_id = ? AND id = ?")) {
                    ps.setString(1, fields.term);
                    ps.setString(2, fields.meaning);
                    ps.setString(3, fields.type);
                    ps.setString(4, Json.write(fields.tags));
                    ps.setLong(5, ((Number) row.get("version")).longValue() + 1);
                    ps.setLong(6, now);
                    ps.setLong(7, userId);
                    ps.setLong(8, id);
                    ps.executeUpdate();
                }
                setState(c, userId, cur.rev + 1, now);
                Map<String, Object> lexicon = snapshot(c, userId);
                assertFits(lexicon);
                Map<String, Object> entry = findEntry(lexicon, "lx_" + id);
                c.commit();
                return Json.map("entry", entry, "lexicon", lexicon, "changed", true);
            } catch (Exception e) {
                try { c.rollback(); } catch (Exception ignore) {}
                throw e;
            }
        }
    }

    public Map<String, Object> delete(long userId, String idText, String baseVersion) throws Exception {
        Long id = parseId(idText);
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                long now = System.currentTimeMillis();
                LexState cur = ensureState(c, userId, now);
                if (baseVersion != null && !baseVersion.isBlank() && !baseVersion.equals(version(cur.rev, cur.updatedAt))) {
                    throw conflict(c, userId, cur);
                }
                Map<String, Object> row = id == null ? null : findRow(c, userId, id);
                if (row == null) throw new ApiException("NOT_FOUND", "没有这个词条，可能已被其他设备删除", Json.map("id", String.valueOf(idText)));
                try (PreparedStatement ps = c.prepareStatement("DELETE FROM lexicon_entry WHERE user_id = ? AND id = ?")) {
                    ps.setLong(1, userId);
                    ps.setLong(2, id);
                    ps.executeUpdate();
                }
                setState(c, userId, cur.rev + 1, now);
                Map<String, Object> lexicon = snapshot(c, userId);
                c.commit();
                return Json.map("removed", "lx_" + id, "lexicon", lexicon);
            } catch (Exception e) {
                try { c.rollback(); } catch (Exception ignore) {}
                throw e;
            }
        }
    }

    public List<Map<String, Object>> listAliases(long userId) throws Exception {
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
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

    /** 旧 /api/aliases 兼容层：读写同一份词典表，alias 对应 term。 */
    public Map<String, Object> upsertAlias(long userId, JsonNode body) throws Exception {
        String alias = Json.text(body, "alias", "").trim();
        String meaning = Json.text(body, "meaning", "").trim();
        if (alias.isEmpty()) throw new ApiException("BAD_ALIAS", "地点叫法不能为空");
        if (SecurityUtil.charLen(alias) > 20) throw new ApiException("BAD_ALIAS", "地点叫法最多 20 字");
        if (meaning.isEmpty()) throw new ApiException("BAD_ALIAS", "含义不能为空");
        if (SecurityUtil.charLen(meaning) > 80) throw new ApiException("BAD_ALIAS", "含义最多 80 字");

        Map<String, Object> existing;
        try (Connection c = Db.get()) {
            existing = findByTerm(c, userId, alias);
        }
        if (existing != null) {
            long id = ((Number) existing.get("id")).longValue();
            if (!meaning.equals(String.valueOf(existing.get("meaning")))) {
                ObjectNode patch = Json.obj();
                patch.put("meaning", meaning);
                update(userId, String.valueOf(id), patch);
            }
            return Json.map("id", id, "alias", alias, "meaning", meaning, "updated", true);
        }
        ObjectNode input = Json.obj();
        input.put("term", alias);
        input.put("meaning", meaning);
        input.put("type", "place");
        input.putArray("tags");
        Map<String, Object> created = create(userId, input);
        @SuppressWarnings("unchecked")
        Map<String, Object> entry = (Map<String, Object>) created.get("entry");
        long id = parseId(String.valueOf(entry.get("id")));
        return Json.map("id", id, "alias", alias, "meaning", meaning, "updated", false);
    }

    public boolean removeAlias(long userId, String idText) throws Exception {
        Long id = parseId(idText);
        if (id == null) return false;
        try (Connection c = Db.get()) {
            if (findRow(c, userId, id) == null) return false;
        }
        delete(userId, idText, null);
        return true;
    }

    /* ---------------- 内部工具 ---------------- */

    private Map<String, Object> snapshot(Connection c, long userId) throws Exception {
        LexState st = ensureState(c, userId, System.currentTimeMillis());
        List<Map<String, Object>> entries = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM lexicon_entry WHERE user_id = ? ORDER BY id")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) entries.add(rowToEntry(rs));
            }
        }
        return Json.map(
                "version", version(st.rev, st.updatedAt),
                "source", "user",
                "updated_at", isoShanghai(st.updatedAt),
                "entries", entries
        );
    }

    private Map<String, Object> rowToEntry(ResultSet rs) throws Exception {
        return Json.map(
                "id", "lx_" + rs.getLong("id"),
                "term", rs.getString("term"),
                "meaning", rs.getString("meaning"),
                "type", rs.getString("type"),
                "tags", parseStoredTags(rs.getString("tags")),
                "version", rs.getLong("version")
        );
    }

    private Map<String, Object> findRow(Connection c, long userId, long id) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM lexicon_entry WHERE user_id = ? AND id = ?")) {
            ps.setLong(1, userId);
            ps.setLong(2, id);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return Json.map(
                        "id", rs.getLong("id"), "term", rs.getString("term"), "meaning", rs.getString("meaning"),
                        "type", rs.getString("type"), "tags", rs.getString("tags"), "version", rs.getLong("version")
                );
            }
        }
    }

    private Map<String, Object> findByTerm(Connection c, long userId, String term) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM lexicon_entry WHERE user_id = ? AND term = ?")) {
            ps.setLong(1, userId);
            ps.setString(2, term);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return Json.map("id", rs.getLong("id"), "meaning", rs.getString("meaning"));
            }
        }
    }

    private LexState ensureState(Connection c, long userId, long now) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("SELECT rev, updated_at FROM lexicon_state WHERE user_id = ?")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) return new LexState(rs.getLong("rev"), rs.getLong("updated_at"));
            }
        }
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT INTO lexicon_state(user_id, rev, updated_at) VALUES (?, 0, ?) " +
                "ON CONFLICT(user_id) DO UPDATE SET rev = excluded.rev, updated_at = excluded.updated_at")) {
            ps.setLong(1, userId);
            ps.setLong(2, now);
            ps.executeUpdate();
        }
        return new LexState(0, now);
    }

    private void setState(Connection c, long userId, long rev, long now) throws Exception {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT INTO lexicon_state(user_id, rev, updated_at) VALUES (?, ?, ?) " +
                "ON CONFLICT(user_id) DO UPDATE SET rev = excluded.rev, updated_at = excluded.updated_at")) {
            ps.setLong(1, userId);
            ps.setLong(2, rev);
            ps.setLong(3, now);
            ps.executeUpdate();
        }
        // 保持连接上的状态行可见
    }

    private boolean baseMismatch(String baseVersion, LexState cur) {
        if (baseVersion == null || baseVersion.isBlank()) return false;
        return !baseVersion.equals(version(cur.rev, cur.updatedAt));
    }

    private ApiException conflict(Connection c, long userId, LexState cur) throws Exception {
        Map<String, Object> current = snapshot(c, userId);
        return new ApiException("LEXICON_CONFLICT", "其他设备刚更新了词典，请按最新内容再改一次",
                Json.map("current_version", version(cur.rev, cur.updatedAt), "current", current));
    }

    private ApiException duplicate(String term) {
        return new ApiException("LEXICON_DUPLICATE_TERM", "词典里已经有「" + term + "」了，直接编辑那一条", Json.map("term", term));
    }

    private String version(long rev, long updatedAt) {
        String day = OffsetDateTime.ofInstant(Instant.ofEpochMilli(updatedAt), AppConfig.ZONE).toLocalDate().toString();
        return "lex-" + day + "-" + String.format("%02d", rev);
    }

    private String isoShanghai(long ms) {
        return OffsetDateTime.ofInstant(Instant.ofEpochMilli(ms), AppConfig.ZONE).format(ISO);
    }

    private Long parseId(String text) {
        if (text == null) return null;
        Matcher m = ENTRY_ID.matcher(text.trim());
        if (!m.matches()) return null;
        try {
            long n = Long.parseLong(m.group(1));
            return n > 0 ? n : null;
        } catch (Exception e) {
            return null;
        }
    }

    private List<String> parseStoredTags(String raw) {
        try {
            List<String> list = Json.MAPPER.readValue(raw == null ? "[]" : raw, new TypeReference<List<String>>() {});
            return list == null ? new ArrayList<>() : list;
        } catch (Exception e) {
            return new ArrayList<>();
        }
    }

    private EntryFields validate(JsonNode input, Map<String, Object> existing) throws ApiException {
        boolean has = input != null;
        JsonNode src = input == null ? Json.obj() : input;
        EntryFields out = new EntryFields();
        String baseTerm = existing == null ? "" : String.valueOf(existing.get("term"));
        String baseMeaning = existing == null ? "" : String.valueOf(existing.get("meaning"));
        String baseType = existing == null ? "" : String.valueOf(existing.get("type"));
        @SuppressWarnings("unchecked")
        List<String> baseTags = existing == null ? new ArrayList<>() : new ArrayList<>((List<String>) existing.get("tags"));

        JsonNode termNode = has && src.has("term") ? src.get("term") : null;
        String rawTerm = termNode == null ? baseTerm : (termNode.isTextual() ? termNode.asText() : null);
        if (rawTerm == null) throw invalid("term", "词不能为空");
        String term = rawTerm.trim();
        int tl = SecurityUtil.charLen(term);
        if (tl < 1) throw invalid("term", "词不能为空");
        if (tl > 20) throw invalid("term", "词最多 20 个字");

        JsonNode meaningNode = has && src.has("meaning") ? src.get("meaning") : null;
        String rawMeaning = meaningNode == null ? baseMeaning : (meaningNode.isTextual() ? meaningNode.asText() : null);
        if (rawMeaning == null) throw invalid("meaning", "含义不能为空");
        String meaning = rawMeaning.trim();
        int ml = SecurityUtil.charLen(meaning);
        if (ml < 1) throw invalid("meaning", "含义不能为空");
        if (ml > 80) throw invalid("meaning", "含义最多 80 个字");

        JsonNode typeNode = has && src.has("type") ? src.get("type") : null;
        String rawType = typeNode == null ? baseType : (typeNode.isTextual() ? typeNode.asText() : null);
        if (rawType == null) throw invalid("type", "要选一个词条类型");
        String type = rawType.trim();
        if (!TYPES.contains(type)) throw invalid("type", "类型只能是 place、person、org、item、time_alias、other 之一");

        List<String> tags;
        if (has && src.has("tags")) {
            JsonNode tn = src.get("tags");
            if (tn == null || !tn.isArray()) throw invalid("tags", "标签要写成列表，例如 [\"campus\"]");
            tags = new ArrayList<>();
            for (JsonNode item : tn) {
                if (item == null || !item.isTextual()) throw invalid("tags", "标签必须是文字");
                String t = item.asText().trim();
                int l = SecurityUtil.charLen(t);
                if (l < 1 || l > 12) throw invalid("tags", "每个标签 1–12 个字，不能留空");
                if (!tags.contains(t)) tags.add(t);
            }
            if (tags.size() > 5) throw invalid("tags", "标签最多 5 个");
        } else {
            tags = baseTags;
        }

        if ("time_alias".equals(type)) {
            Matcher m = TIME_ALIAS.matcher(meaning);
            if (!m.matches()) throw invalid("meaning", "类型是「时间别名」时，含义要写成 08:00 或 08:00-09:30");
            if (m.group(3) != null) {
                String a = m.group(1) + m.group(2);
                String b = m.group(3) + m.group(4);
                if (a.compareTo(b) >= 0) throw invalid("meaning", "类型是「时间别名」时，含义要写成 08:00 或 08:00-09:30");
            }
        }
        out.term = term;
        out.meaning = meaning;
        out.type = type;
        out.tags = tags;
        return out;
    }

    private ApiException invalid(String field, String message) {
        return new ApiException("LEXICON_INVALID", message, Json.map("field", field));
    }

    private void assertFits(Map<String, Object> lexicon) throws ApiException {
        @SuppressWarnings("unchecked")
        List<Object> entries = (List<Object>) lexicon.get("entries");
        if (entries.size() > MAX_ENTRIES) {
            throw new ApiException("LEXICON_TOO_LARGE", "词典最多 " + MAX_ENTRIES + " 条，删掉一些再加", Json.map("count", entries.size(), "limit", MAX_ENTRIES));
        }
        int bytes = Json.write(lexicon).getBytes(StandardCharsets.UTF_8).length;
        if (bytes > MAX_BYTES) {
            throw new ApiException("LEXICON_TOO_LARGE", "词典内容超过 64KB，精简或删掉一些词条", Json.map("bytes", bytes, "limit", MAX_BYTES));
        }
    }

    private Map<String, Object> findEntry(Map<String, Object> lexicon, String id) {
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> entries = (List<Map<String, Object>>) lexicon.get("entries");
        for (Map<String, Object> e : entries) if (id.equals(e.get("id"))) return e;
        return null;
    }
}
