package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 知识库：文档、切片、关键词检索（按 user_id 隔离）。 */
public class KbService {
    private static final int DEFAULT_SIZE = 300;
    private static final int DEFAULT_OVERLAP = 50;
    private static final int MAX_TITLE_CHARS = 100;
    private static final int MAX_BODY_CHARS = 64 * 1024;

    public Map<String, Object> list(long userId) throws Exception {
        List<Map<String, Object>> docs = new ArrayList<>();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
                     "SELECT d.id, d.title, d.source, d.created_at, " +
                     "(SELECT COUNT(*) FROM kb_chunk ch WHERE ch.doc_id = d.id) AS chunks " +
                     "FROM kb_doc d WHERE d.user_id = ? ORDER BY d.id DESC")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    docs.add(Json.map(
                            "id", rs.getLong("id"),
                            "title", rs.getString("title"),
                            "source", rs.getString("source"),
                            "created_at", rs.getLong("created_at"),
                            "chunks", rs.getInt("chunks")
                    ));
                }
            }
        }
        return Json.map("documents", docs, "embed", false);
    }

    public Map<String, Object> upload(long userId, JsonNode body) throws Exception {
        String text = Json.text(body, "text", "");
        if (text.trim().isEmpty()) throw new ApiException("BAD_DOC", "内容不能为空");
        String title = Json.text(body, "title", "未命名").trim();
        if (title.isEmpty()) title = "未命名";
        if (SecurityUtil.charLen(title) > MAX_TITLE_CHARS) {
            throw new ApiException("KB_TITLE_TOO_LONG", "标题最多 100 字");
        }
        String source = Json.text(body, "source", "manual").trim();
        if (source.isEmpty()) source = "manual";
        String payload = Json.write(Json.map("title", title, "text", text, "source", source));
        if (payload.length() > MAX_BODY_CHARS) {
            throw new ApiException("KB_TOO_LARGE", "文档太长了（当前 " + payload.length() + " 字符，上限 " + MAX_BODY_CHARS + "），拆成两份再上传");
        }
        List<String> pieces = chunkText(text);
        if (pieces.isEmpty()) throw new ApiException("BAD_DOC", "切不出片段");

        long now = System.currentTimeMillis();
        long docId;
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO kb_doc(user_id, title, source, created_at) VALUES (?, ?, ?, ?)",
                        Statement.RETURN_GENERATED_KEYS)) {
                    ps.setLong(1, userId);
                    ps.setString(2, title);
                    ps.setString(3, source);
                    ps.setLong(4, now);
                    ps.executeUpdate();
                    try (ResultSet keys = ps.getGeneratedKeys()) {
                        keys.next();
                        docId = keys.getLong(1);
                    }
                }
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO kb_chunk(doc_id, user_id, seq, text, embedding, created_at) VALUES (?, ?, ?, ?, NULL, ?)")) {
                    for (int i = 0; i < pieces.size(); i++) {
                        ps.setLong(1, docId);
                        ps.setLong(2, userId);
                        ps.setInt(3, i);
                        ps.setString(4, pieces.get(i));
                        ps.setLong(5, now);
                        ps.addBatch();
                    }
                    ps.executeBatch();
                }
                c.commit();
            } catch (Exception e) {
                c.rollback();
                throw e;
            }
        }
        return Json.map("doc", Json.map("id", docId, "chunks", pieces.size(), "embedded", 0));
    }

    public Map<String, Object> search(long userId, JsonNode body) throws Exception {
        String query = Json.text(body, "query", "").trim();
        if (query.isEmpty()) throw new ApiException("BAD_QUERY", "查询不能为空");
        int topK = 3;
        Long tk = Json.longOrNull(body, "topK");
        if (tk == null) tk = Json.longOrNull(body, "top_k");
        if (tk != null && tk > 0) topK = (int) Math.min(50, tk);

        Set<String> qset = tokenize(query);
        List<Hit> scored = new ArrayList<>();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
                     "SELECT ch.id, ch.doc_id, ch.seq, ch.text, d.title " +
                     "FROM kb_chunk ch JOIN kb_doc d ON d.id = ch.doc_id WHERE ch.user_id = ?")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String text = rs.getString("text");
                    double score = overlapScore(qset, tokenize(text));
                    if (score > 0) {
                        scored.add(new Hit(rs.getLong("id"), rs.getLong("doc_id"), rs.getString("title"),
                                rs.getInt("seq"), text, score));
                    }
                }
            }
        }
        scored.sort(Comparator.comparingDouble((Hit h) -> h.score).reversed());
        List<Map<String, Object>> hits = new ArrayList<>();
        for (int i = 0; i < Math.min(topK, scored.size()); i++) {
            Hit h = scored.get(i);
            hits.add(Json.map(
                    "id", h.id,
                    "docId", h.docId,
                    "title", h.title,
                    "seq", h.seq,
                    "text", h.text,
                    "score", h.score,
                    "mode", "keyword"
            ));
        }
        return Json.map("mode", "keyword", "hits", hits);
    }

    public Map<String, Object> delete(long userId, String idText) throws Exception {
        long id;
        try { id = Long.parseLong(idText.trim()); } catch (Exception e) { throw new ApiException("NOT_FOUND", "没有这份文档"); }
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("DELETE FROM kb_doc WHERE user_id = ? AND id = ?")) {
            ps.setLong(1, userId);
            ps.setLong(2, id);
            int changes = ps.executeUpdate();
            if (changes == 0) throw new ApiException("NOT_FOUND", "没有这份文档");
        }
        return Json.map();
    }

    private record Hit(long id, long docId, String title, int seq, String text, double score) {}

    /** 按段落拼，超长段落用句子边界滑窗切开（对齐 tools/kb.mjs）。 */
    public static List<String> chunkText(String text) {
        int size = DEFAULT_SIZE;
        int overlap = DEFAULT_OVERLAP;
        List<String> chunks = new ArrayList<>();
        String clean = text == null ? "" : text.replace("\r\n", "\n").trim();
        if (clean.isEmpty()) return chunks;
        String[] paras = clean.split("\\n{2,}");
        String buf = "";
        for (String raw : paras) {
            String p = raw.trim();
            if (p.isEmpty()) continue;
            if (p.length() > size) {
                if (!buf.isEmpty()) { chunks.add(buf); buf = ""; }
                int i = 0;
                while (i < p.length()) {
                    int end = Math.min(i + size, p.length());
                    if (end < p.length()) {
                        String slice = p.substring(i, end);
                        int stop = Math.max(Math.max(slice.lastIndexOf('。'), slice.lastIndexOf('！')),
                                Math.max(slice.lastIndexOf('？'), slice.lastIndexOf('\n')));
                        if (stop > size * 0.4) end = i + stop + 1;
                    }
                    String piece = p.substring(i, end).trim();
                    if (!piece.isEmpty()) chunks.add(piece);
                    i = Math.max(end - overlap, i + 1);
                }
                continue;
            }
            String merged = buf.isEmpty() ? p : buf + "\n" + p;
            if (merged.length() <= size) buf = merged;
            else {
                if (!buf.isEmpty()) chunks.add(buf);
                buf = p;
            }
        }
        if (!buf.isEmpty()) chunks.add(buf);
        return chunks;
    }

    private static Set<String> tokenize(String s) {
        String text = String.valueOf(s == null ? "" : s).toLowerCase(Locale.ROOT);
        Set<String> set = new LinkedHashSet<>();
        String han = text.replaceAll("[^\\u4e00-\\u9fa5a-z0-9]+", "");
        for (int i = 0; i < han.length() - 1; i++) set.add(han.substring(i, i + 2));
        Matcher m = Pattern.compile("[a-z0-9]{2,}").matcher(text);
        while (m.find()) set.add(m.group());
        return set;
    }

    private static double overlapScore(Set<String> a, Set<String> b) {
        if (a.isEmpty() || b.isEmpty()) return 0;
        int hit = 0;
        for (String t : a) if (b.contains(t)) hit++;
        return hit / Math.sqrt((double) a.size() * b.size());
    }
}
