package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Types;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 待办 CRUD、完成状态、演示数据与统计（全部按 user_id 隔离）。 */
public class TodoService {
    private static final String[] REMIND = {"notify", "sound", "alarm"};
    private static final String[] CATEGORIES = {"study", "work", "life", "outing", "other"};
    private static final Map<String, String[]> CATEGORY_META = new LinkedHashMap<>();
    static {
        CATEGORY_META.put("study", new String[]{"学习", "#157a52"});
        CATEGORY_META.put("work", new String[]{"工作", "#3f6fa3"});
        CATEGORY_META.put("life", new String[]{"生活", "#c07a32"});
        CATEGORY_META.put("outing", new String[]{"出行", "#8b6db3"});
        CATEGORY_META.put("other", new String[]{"其他", "#9b9891"});
    }
    private static final String DEMO_SEED = "完成数据库课程报告|study|1|6|2|-2;"
            + "复习概率论第三章|study|0|1|0|1;"
            + "背 50 个英语单词|study|1|3|1|-1;"
            + "给导师发阶段汇报|work|1|5|3|-3;"
            + "准备周一组会 PPT|work|0|1|0|2;"
            + "整理本周实验记录|work|0|2|0|-1;"
            + "采购洗衣液和纸巾|life|1|4|2|-2;"
            + "预约校医院体检|life|0|1|0|3;"
            + "给家里打电话|life|1|2|1|-1;"
            + "去图书馆还书|outing|1|3|2|-2;"
            + "周末去操场跑步|outing|0|1|0|2;"
            + "取快递|outing|0|1|0|-1;"
            + "整理这周照片|other|0|1|0|4;"
            + "修一下台灯|other|1|4|3|-3";

    public List<Map<String, Object>> list(long userId) throws Exception {
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("SELECT * FROM todos WHERE user_id = ? ORDER BY created_at DESC")) {
            ps.setLong(1, userId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(mapRow(rs));
            }
        }
        return out;
    }

    public Map<String, Object> find(long userId, String id) throws Exception {
        try (Connection c = Db.get()) {
            return find(c, userId, id);
        }
    }

    public Map<String, Object> create(long userId, JsonNode body) throws Exception {
        String title = Json.text(body, "title", "").trim();
        if (title.isEmpty()) throw new ApiException("BAD_REQUEST", "先写一句要做什么");
        long now = System.currentTimeMillis();
        String id = "td_" + Long.toString(now, 36) + SecurityUtil.randomHex(2);
        String note = Json.text(body, "note", "").trim();
        Long dueAt = Json.longOrNull(body, "dueAt");
        if (dueAt != null && dueAt <= 0) dueAt = null;
        String place = Json.text(body, "place", "").trim();
        String remind = normalizeRemind(Json.text(body, "remind", "notify"));
        String mode = "compact".equals(Json.text(body, "mode", "daily")) ? "compact" : "daily";
        String category = normalizeCategory(Json.text(body, "category", "other"));
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
                     "INSERT INTO todos(id, user_id, title, note, due_at, place, remind, mode, category, status, demo, created_at, updated_at) " +
                     "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?)")) {
            ps.setString(1, id);
            ps.setLong(2, userId);
            ps.setString(3, title);
            ps.setString(4, note);
            setNullableLong(ps, 5, dueAt);
            ps.setString(6, place);
            ps.setString(7, remind);
            ps.setString(8, mode);
            ps.setString(9, category);
            ps.setLong(10, now);
            ps.setLong(11, now);
            ps.executeUpdate();
        }
        return find(userId, id);
    }

    public Map<String, Object> update(long userId, String id, JsonNode body) throws Exception {
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                Map<String, Object> cur = find(c, userId, id);
                if (cur == null) throw new ApiException("NOT_FOUND", "这条待办已经不存在了");
                String title = body.has("title") ? Json.text(body, "title", "").trim() : String.valueOf(cur.get("title"));
                if (title.isEmpty()) throw new ApiException("BAD_REQUEST", "先写一句要做什么");
                String note = body.has("note") ? Json.text(body, "note", "").trim() : String.valueOf(cur.get("note"));
                Long dueAt = body.has("dueAt") ? Json.longOrNull(body, "dueAt") : ((Number) cur.get("dueAt") == null ? null : ((Number) cur.get("dueAt")).longValue());
                if (dueAt != null && dueAt <= 0) dueAt = null;
                String place = body.has("place") ? Json.text(body, "place", "").trim() : String.valueOf(cur.get("place"));
                String remind = body.has("remind") ? normalizeRemind(Json.text(body, "remind", "notify")) : String.valueOf(cur.get("remind"));
                String mode = body.has("mode") ? ("compact".equals(Json.text(body, "mode", "daily")) ? "compact" : "daily") : String.valueOf(cur.get("mode"));
                String category = body.has("category") ? normalizeCategory(Json.text(body, "category", "other")) : String.valueOf(cur.get("category"));
                long now = System.currentTimeMillis();
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE todos SET title = ?, note = ?, due_at = ?, place = ?, remind = ?, mode = ?, category = ?, updated_at = ?, " +
                        "suggestion_state = CASE WHEN suggestion_state = 'ok' THEN 'stale' ELSE suggestion_state END, " +
                        "suggestion_updated_at = CASE WHEN suggestion_state = 'ok' THEN ? ELSE suggestion_updated_at END " +
                        "WHERE user_id = ? AND id = ?")) {
                    ps.setString(1, title);
                    ps.setString(2, note);
                    setNullableLong(ps, 3, dueAt);
                    ps.setString(4, place);
                    ps.setString(5, remind);
                    ps.setString(6, mode);
                    ps.setString(7, category);
                    ps.setLong(8, now);
                    ps.setLong(9, now);
                    ps.setLong(10, userId);
                    ps.setString(11, id);
                    ps.executeUpdate();
                }
                c.commit();
            } catch (Exception e) {
                try { c.rollback(); } catch (Exception ignore) {}
                throw e;
            }
        }
        return find(userId, id);
    }

    public Map<String, Object> toggle(long userId, String id) throws Exception {
        try (Connection c = Db.get()) {
            Map<String, Object> cur = find(c, userId, id);
            if (cur == null) throw new ApiException("NOT_FOUND", "这条待办已经不存在了");
            boolean done = "done".equals(cur.get("status"));
            String next = done ? "open" : "done";
            long now = System.currentTimeMillis();
            try (PreparedStatement ps = c.prepareStatement(
                    "UPDATE todos SET status = ?, completed_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")) {
                ps.setString(1, next);
                if (done) ps.setNull(2, Types.INTEGER); else ps.setLong(2, now);
                ps.setLong(3, now);
                ps.setLong(4, userId);
                ps.setString(5, id);
                ps.executeUpdate();
            }
        }
        return find(userId, id);
    }

    public void delete(long userId, String id) throws Exception {
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("DELETE FROM todos WHERE user_id = ? AND id = ?")) {
            ps.setLong(1, userId);
            ps.setString(2, id);
            if (ps.executeUpdate() == 0) throw new ApiException("NOT_FOUND", "这条待办已经不存在了");
        }
    }

    public int addDemo(long userId) throws Exception {
        long base = System.currentTimeMillis();
        long day = 24L * 3600 * 1000;
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try {
                try (PreparedStatement del = c.prepareStatement("DELETE FROM todos WHERE user_id = ? AND demo = 1")) {
                    del.setLong(1, userId);
                    del.executeUpdate();
                }
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO todos(id, user_id, title, note, due_at, place, remind, mode, category, status, completed_at, demo, created_at, updated_at) " +
                        "VALUES (?, ?, ?, '', ?, '', 'notify', 'daily', ?, ?, ?, 1, ?, ?)")) {
                    String[] seed = DEMO_SEED.split(";");
                    for (int i = 0; i < seed.length; i++) {
                        String[] p = seed[i].split("\\|");
                        boolean done = "1".equals(p[2]);
                        long createdAt = base - Long.parseLong(p[3]) * day;
                        long dueAt = base + Long.parseLong(p[5]) * day;
                        Long completedAt = done ? base - Long.parseLong(p[4]) * day : null;
                        ps.setString(1, "demo_" + (i + 1) + "_" + Long.toString(base, 36));
                        ps.setLong(2, userId);
                        ps.setString(3, p[0]);
                        ps.setLong(4, dueAt);
                        ps.setString(5, normalizeCategory(p[1]));
                        ps.setString(6, done ? "done" : "open");
                        setNullableLong(ps, 7, completedAt);
                        ps.setLong(8, createdAt);
                        ps.setLong(9, completedAt == null ? createdAt : completedAt);
                        ps.addBatch();
                    }
                    ps.executeBatch();
                }
                c.commit();
            } catch (Exception e) {
                try { c.rollback(); } catch (Exception ignore) {}
                throw e;
            }
        }
        return 14;
    }

    public int clearDemo(long userId) throws Exception {
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("DELETE FROM todos WHERE user_id = ? AND demo = 1")) {
            ps.setLong(1, userId);
            return ps.executeUpdate();
        }
    }

    public Map<String, Object> stats(long userId) throws Exception {
        List<Map<String, Object>> todos = list(userId);
        long now = System.currentTimeMillis();
        int total = todos.size();
        int done = 0;
        int open = 0;
        int overdue = 0;
        Map<String, int[]> counts = new LinkedHashMap<>();
        for (String id : CATEGORIES) counts.put(id, new int[]{0, 0, 0});
        for (Map<String, Object> t : todos) {
            boolean isDone = "done".equals(t.get("status"));
            String cat = normalizeCategory(String.valueOf(t.get("category")));
            int[] b = counts.get(cat);
            b[0]++;
            if (isDone) { b[1]++; done++; } else { b[2]++; open++; }
            Object due = t.get("dueAt");
            if (!isDone && due instanceof Number && ((Number) due).longValue() > 0 && ((Number) due).longValue() < now) overdue++;
        }
        List<Map<String, Object>> categories = new ArrayList<>();
        List<Map<String, Object>> active = new ArrayList<>();
        for (String id : CATEGORIES) {
            String[] meta = CATEGORY_META.get(id);
            int[] b = counts.get(id);
            double rate = b[0] == 0 ? 0.0 : (double) b[1] / b[0];
            Map<String, Object> c = Json.map("id", id, "name", meta[0], "color", meta[1],
                    "total", b[0], "done", b[1], "open", b[2], "completionRate", rate);
            categories.add(c);
            if (b[0] > 0) active.add(c);
        }
        List<Map<String, Object>> ranked = new ArrayList<>(active);
        ranked.sort((a, b) -> {
            int cmp = Double.compare(((Number) b.get("completionRate")).doubleValue(), ((Number) a.get("completionRate")).doubleValue());
            if (cmp != 0) return cmp;
            cmp = Integer.compare(((Number) b.get("total")).intValue(), ((Number) a.get("total")).intValue());
            if (cmp != 0) return cmp;
            return String.valueOf(a.get("name")).compareTo(String.valueOf(b.get("name")));
        });
        Map<String, Object> top = ranked.isEmpty() ? null : ranked.get(0);
        boolean hasDemo = todos.stream().anyMatch(t -> Boolean.TRUE.equals(t.get("demo")));
        return Json.map(
                "total", total, "done", done, "open", open, "overdue", overdue,
                "completionRate", total == 0 ? 0.0 : (double) done / total,
                "categories", categories, "activeCategories", active,
                "topCategory", top, "categoryCount", active.size(), "hasDemo", hasDemo
        );
    }

    public void saveSuggestion(long userId, String id, String state, String content, String errorCode, Object trace, Long createdAt) throws Exception {
        long now = System.currentTimeMillis();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
                     "UPDATE todos SET suggestion_state = ?, suggestion_content = ?, suggestion_error_code = ?, suggestion_trace = ?, " +
                     "suggestion_created_at = ?, suggestion_updated_at = ?, updated_at = ? WHERE user_id = ? AND id = ?")) {
            ps.setString(1, state);
            if (content == null) ps.setNull(2, Types.VARCHAR); else ps.setString(2, content);
            if (errorCode == null) ps.setNull(3, Types.VARCHAR); else ps.setString(3, errorCode);
            if (trace == null) ps.setNull(4, Types.VARCHAR); else ps.setString(4, Json.write(trace));
            setNullableLong(ps, 5, createdAt == null ? now : createdAt);
            ps.setLong(6, now);
            ps.setLong(7, now);
            ps.setLong(8, userId);
            ps.setString(9, id);
            ps.executeUpdate();
        }
    }

    private Map<String, Object> find(Connection c, long userId, String id) throws Exception {
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM todos WHERE user_id = ? AND id = ?")) {
            ps.setLong(1, userId);
            ps.setString(2, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? mapRow(rs) : null;
            }
        }
    }

    private Map<String, Object> mapRow(ResultSet rs) throws Exception {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getString("id"));
        m.put("title", rs.getString("title"));
        m.put("note", rs.getString("note"));
        m.put("dueAt", rs.getObject("due_at") == null ? null : rs.getLong("due_at"));
        m.put("place", rs.getString("place"));
        m.put("remind", rs.getString("remind"));
        m.put("mode", rs.getString("mode"));
        m.put("category", rs.getString("category"));
        m.put("createdAt", rs.getLong("created_at"));
        m.put("updatedAt", rs.getLong("updated_at"));
        m.put("completedAt", rs.getObject("completed_at") == null ? null : rs.getLong("completed_at"));
        m.put("status", rs.getString("status"));
        m.put("demo", rs.getInt("demo") == 1);
        String state = rs.getString("suggestion_state");
        if (state != null && !state.isBlank()) {
            Map<String, Object> sug = new LinkedHashMap<>();
            sug.put("state", state);
            if (rs.getString("suggestion_content") != null) sug.put("content", rs.getString("suggestion_content"));
            if (rs.getString("suggestion_error_code") != null) sug.put("errorCode", rs.getString("suggestion_error_code"));
            String trace = rs.getString("suggestion_trace");
            if (trace != null && !trace.isBlank()) {
                try { sug.put("trace", Json.parse(trace)); } catch (Exception e) { sug.put("trace", Json.map()); }
            }
            Object at = rs.getObject("suggestion_created_at");
            sug.put("createdAt", at == null ? rs.getLong("updated_at") : ((Number) at).longValue());
            m.put("suggestion", sug);
        } else {
            m.put("suggestion", null);
        }
        return m;
    }

    private String normalizeRemind(String value) {
        for (String s : REMIND) if (s.equals(value)) return s;
        return "notify";
    }

    private String normalizeCategory(String value) {
        for (String s : CATEGORIES) if (s.equals(value)) return s;
        return "other";
    }

    private void setNullableLong(PreparedStatement ps, int index, Long value) throws Exception {
        if (value == null) ps.setNull(index, Types.INTEGER); else ps.setLong(index, value);
    }
}
