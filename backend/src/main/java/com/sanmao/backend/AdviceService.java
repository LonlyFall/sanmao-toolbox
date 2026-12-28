package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.net.http.HttpTimeoutException;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 智能建议（Java 版 harness）：分类/日期/天气事实 → 结构化决策 → 校验 → 确定性渲染。
 * 天气来自工具网关，模型来自 LM Studio（OpenAI 兼容接口）。
 */
public class AdviceService {
    private final SettingsService settingsService;
    private final TodoService todoService;

    public AdviceService(SettingsService settingsService, TodoService todoService) {
        this.settingsService = settingsService;
        this.todoService = todoService;
    }

    private static final String OUTDOOR = String.join("|",
            "跑步", "晨跑", "夜跑", "长跑", "越野", "徒步", "爬山", "登山", "爬", "露营", "野餐",
            "钓鱼", "游泳", "海边", "沙滩", "公园", "动物园", "植物园", "拍照", "摄影",
            "洗车", "晾", "晒被子", "晒衣服", "晾晒", "郊游", "踏青", "打球", "篮球",
            "足球", "羽毛球", "网球", "高尔夫", "滑雪", "滑板", "骑行", "骑车", "单车",
            "步行", "散步", "出门", "出行", "通勤", "上班", "下班", "带伞", "雨伞",
            "穿什么", "穿啥", "穿衣", "冷热", "风大", "航班", "高铁", "火车", "自驾",
            "旅游", "旅行", "逛", "公里", "跑\\s*\\d", "天气", "下雨", "台风",
            "降温", "升温", "冷空气", "温度");
    private static final Pattern OUTDOOR_RE = Pattern.compile(OUTDOOR);
    private static final Pattern OUTING_RE = Pattern.compile("(?:出门|出去|外出|户外|露天)|(?:去|到|前往|赴|赶去|跑去)[^，。；！？]{0,6}(?:图书馆|自习室|教室|食堂|饭堂|超市|商场|菜市场|市场|医院|银行|邮局|车站|机场|驿站|快递点|便利店|药店|健身房|操场|体育馆|打印店|书店|教学楼|办公室|电影院|剧场|音乐厅|咖啡厅|咖啡馆|餐厅|饭馆|景点|景区|展会|学校|公司|单位|宿舍楼下)");
    private static final Pattern INDOOR_RE = Pattern.compile("开会|会议|打电话|电话|写代码|编程|写报告|报告|交作业|作业|背单词|单词|看电影|看剧|追剧|整理房间|打扫|做饭|洗碗|睡觉|午睡|学习|读书|复习|考试|网购|付款|缴费|洗衣服|做家务|在家");
    private static final Pattern HOURLY_RE = Pattern.compile("凌晨|清晨|早上|上午|中午|午后|下午|傍晚|晚上|今晚|明早|明晚|夜里|几点|什么时候|时段|跑步|晨跑|夜跑|骑车|骑行|通勤|上班|下班|\\d{1,2}[:：]\\d{2}");

    private static final String[] BLOCKING = {"out_of_range", "tool_error", "no_hourly", "no_slot_for_period"};
    private static final String[] VERDICTS = {"suitable", "caution", "unsuitable", "unknown"};
    private static final String[] RISKS = {"rain", "heat", "cold", "wind", "sun"};
    private static final String[] ACTIONS = {"go_as_planned", "bring_umbrella", "wear_more", "change_time", "avoid_outdoor", "prepare_indoors"};
    private static final String[] UNKNOWNS = {"no_hourly", "no_slot_for_period", "no_precip_prob", "out_of_range", "tool_error"};
    private static final String[] DECISION_KEYS = {"schema_version", "verdict", "focus_slots", "evidence_ids", "risks", "actions", "unknowns", "confidence"};
    private static final String SCHEMA_VERSION = "todo-advice-v0.2";

    /* ---------------- 公开入口 ---------------- */

    public Map<String, Object> generate(long userId, String todoId) throws Exception {
        Map<String, Object> todo = todoService.find(userId, todoId);
        if (todo == null) throw new ApiException("NOT_FOUND", "这条待办已经不存在了");
        SettingsService.Settings settings = settingsService.get();
        long started = System.currentTimeMillis();
        String title = String.valueOf(todo.get("title"));
        String note = String.valueOf(todo.getOrDefault("note", ""));
        String place = String.valueOf(todo.getOrDefault("place", ""));
        Long dueAt = todo.get("dueAt") instanceof Number ? ((Number) todo.get("dueAt")).longValue() : null;
        String mode = "compact".equals(todo.get("mode")) ? "compact" : "daily";
        String text = title + " " + note;

        boolean outdoor = OUTDOOR_RE.matcher(text).find() || OUTING_RE.matcher(text).find();
        boolean indoor = INDOOR_RE.matcher(text).find();
        String planMode = outdoor ? "outdoor" : (indoor ? "indoor" : "unknown");
        boolean needHourly = outdoor && HOURLY_RE.matcher(text).find();

        LocalDate today = LocalDate.now(AppConfig.ZONE);
        ResolvedDate resolved = resolveDate(text, today, dueAt);
        PeriodInfo periodInfo = resolvePeriod(text);
        String period = periodInfo.period;

        Map<String, Object> trace = new LinkedHashMap<>();
        trace.put("rounds", 0);
        trace.put("toolCalls", new ArrayList<>());
        trace.put("latencyMs", 0);
        trace.put("promptVersion", "java-2.0");
        trace.put("model", settings.modelName());
        trace.put("action", "advice");
        trace.put("schemaOk", true);
        trace.put("degraded", "");
        trace.put("fallback", false);
        trace.put("classification", Json.map("mode", planMode, "need", needHourly ? "hourly" : "daily"));
        trace.put("dateResolution", Json.map(
                "resolved_date", resolved.date.toString(),
                "resolved_period", period,
                "dateSource", resolved.source,
                "raw_expression", resolved.raw
        ));

        Evidence ev = new Evidence();
        ev.mode = planMode;
        ev.need = needHourly ? "hourly" : "daily";
        ev.date = resolved.date;
        ev.today = today;
        ev.period = period;
        ev.outOfRange = resolved.outOfRange;
        ev.placeName = place;
        addFact(ev.facts, "date.resolved", resolved.date.toString(), "date-resolver", null, null);
        addFact(ev.facts, "date.today", today.toString(), "date-resolver", null, null);
        if (!place.isBlank()) addFact(ev.facts, "place.name", place.trim(), "user", null, null);

        JsonNode payload = null;
        boolean toolError = false;
        long toolStarted = System.currentTimeMillis();
        String dateText = resolved.date.toString();
        if (!resolved.outOfRange) {
            String gw = settings.gatewayBase();
            if (!gw.isBlank()) {
                try {
                    HttpJson.Result wr = HttpJson.post(gw + "/tools/get_weather",
                            Json.map("city", settings.city(), "date", dateText, "need", ev.need), 12000);
                    JsonNode w = wr.json();
                    if (wr.status() == 200 && w.path("ok").asBoolean(false)) payload = w;
                    else toolError = true;
                } catch (Exception e) {
                    toolError = true;
                }
            } else toolError = true;
        }
        ev.toolError = toolError;
        @SuppressWarnings("unchecked")
        List<Object> toolCalls = (List<Object>) trace.get("toolCalls");
        toolCalls.add(Json.map(
                "name", "get_weather", "ok", payload != null,
                "args", Json.map("city", settings.city(), "date", dateText, "need", ev.need),
                "latencyMs", System.currentTimeMillis() - toolStarted, "forced", true
        ));

        buildEvidence(ev, payload);

        if ("outdoor".equals(planMode) && ev.verdictMustBeUnknown) {
            ObjectNode decision = fallbackDecision(ev);
            String content = appendKbRecommendation(renderDecision(ev, decision, title, resolved, mode, periodInfo),
                    userId, title, note, place);
            trace.put("action", "advice_unknown");
            trace.put("rounds", 0);
            trace.put("verdict", "unknown");
            trace.put("risks", new ArrayList<>());
            trace.put("actions", new ArrayList<>());
            trace.put("unknowns", ev.requiredUnknowns);
            trace.put("evidenceIds", new ArrayList<>());
            trace.put("dataStatus", ev.dataStatus);
            trace.put("latencyMs", System.currentTimeMillis() - started);
            trace.put("schemaOk", true);
            trace.put("degraded", "");
            trace.put("fallback", true);
            todoService.saveSuggestion(userId, todoId, "ok", content, null, trace, System.currentTimeMillis());
            return todoService.find(userId, todoId);
        }

        String system = systemPrompt(today, settings.city()) + "\n\n" + buildEvidencePrompt(ev, resolved, period);
        String user = buildUserMessage(todo, resolved, period, planMode, mode);
        ModelResult mr;
        try {
            mr = callModel(settings, system, user, trace);
        } catch (ModelException me) {
            trace.put("degraded", me.code);
            trace.put("latencyMs", System.currentTimeMillis() - started);
            trace.put("rounds", 1);
            todoService.saveSuggestion(userId, todoId, "failed", null, me.code, trace, System.currentTimeMillis());
            return todoService.find(userId, todoId);
        }

        ObjectNode decision = null;
        String degraded = "";
        if (mr.json == null) {
            degraded = "schema_invalid";
        } else {
            String err = validateDecision(mr.json, ev);
            if (err == null) decision = mr.json;
            else degraded = err;
        }
        boolean usedFallback = false;
        if (decision == null) {
            decision = fallbackDecision(ev);
            usedFallback = true;
            trace.put("schemaOk", false);
            trace.put("degraded", degraded);
        }
        trace.put("fallback", usedFallback);
        trace.put("rounds", 1);
        trace.put("verdict", decision.path("verdict").asText(""));
        trace.put("risks", decision.path("risks"));
        trace.put("actions", decision.path("actions"));
        trace.put("unknowns", decision.path("unknowns"));
        trace.put("evidenceIds", decision.path("evidence_ids"));
        trace.put("dataStatus", ev.dataStatus);
        trace.put("latencyMs", System.currentTimeMillis() - started);
        String content = appendKbRecommendation(renderDecision(ev, decision, title, resolved, mode, periodInfo),
                userId, title, note, place);
        todoService.saveSuggestion(userId, todoId, "ok", content, null, trace, System.currentTimeMillis());
        return todoService.find(userId, todoId);
    }

    /**
     * 待办地点与当前账号知识库匹配时，追加“推荐去最近的 xx 店”的建议。
     * 只做确定性匹配（检索片段里必须出现该地点名），不额外调用模型、不编造门店。
     */
    private String appendKbRecommendation(String content, long userId, String title, String note, String place) {
        if (place == null || place.isBlank()) return content;
        try {
            Map<String, Object> listed = App.kb().list(userId);
            Object docsObj = listed.get("documents");
            if (!(docsObj instanceof List<?> docs) || docs.isEmpty()) return content;
            ObjectNode q = Json.obj();
            String query = (title == null ? "" : title) + " " + (note == null ? "" : note) + " " + place;
            q.put("query", query.trim());
            q.put("topK", 6);
            Map<String, Object> r = App.kb().search(userId, q);
            Object hitsObj = r.get("hits");
            if (hitsObj instanceof List<?> hits) {
                String target = place.trim();
                for (Object o : hits) {
                    if (o instanceof Map<?, ?> h) {
                        String chunk = h.get("text") == null ? "" : String.valueOf(h.get("text"));
                        if (chunk.contains(target)) {
                            String docTitle = h.get("title") == null ? "" : String.valueOf(h.get("title"));
                            int seq = 0;
                            try { seq = Integer.parseInt(String.valueOf(h.get("seq"))); } catch (Exception ignore) {}
                            return content + "\n\n**知识库推荐**：推荐去最近的「" + target + "」。（来源：《" + docTitle + "》第" + (seq + 1) + "段）";
                        }
                    }
                }
            }
        } catch (Exception e) {
            // 知识库推荐是加分项，失败不影响已生成的建议
        }
        return content;
    }

    /* ---------------- 日期 / 时段 ---------------- */

    private static class ResolvedDate {
        LocalDate date;
        LocalDate today;
        String raw = "";
        String source = "default";
        boolean outOfRange;
        boolean due;
    }

    private static class PeriodInfo {
        String period = "unspecified";
    }

    private ResolvedDate resolveDate(String text, LocalDate today, Long dueAt) {
        ResolvedDate r = new ResolvedDate();
        r.date = today;
        r.today = today;
        if (dueAt != null && dueAt > 0) {
            r.date = Instant.ofEpochMilli(dueAt).atZone(AppConfig.ZONE).toLocalDate();
            r.raw = "(待办日期)";
            r.source = "todo";
            r.due = true;
            r.outOfRange = r.date.isBefore(today) || r.date.isAfter(today.plusDays(6));
            return r;
        }
        String s = String.valueOf(text == null ? "" : text);
        if (s.matches("(?s).*下周.*") || s.matches("(?s).*下星期.*") || s.matches("(?s).*下个?月.*") || s.matches("(?s).*明年.*") || s.matches("(?s).*年底.*")) {
            r.date = today.plusDays(10);
            r.raw = "超出可查范围";
            r.source = "text";
            r.outOfRange = true;
            return r;
        }
        Matcher md = Pattern.compile("(\\d{1,2})月(\\d{1,2})[日号]").matcher(s);
        if (md.find()) {
            try {
                r.date = LocalDate.of(today.getYear(), Integer.parseInt(md.group(1)), Integer.parseInt(md.group(2)));
                r.raw = md.group(0);
                r.source = "text";
            } catch (Exception e) { r.date = today; }
            r.outOfRange = r.date.isBefore(today) || r.date.isAfter(today.plusDays(6));
            return r;
        }
        Map<String, Integer> words = new LinkedHashMap<>();
        words.put("大后天", 3); words.put("三天后", 3); words.put("后天", 2);
        words.put("明天", 1); words.put("明早", 1); words.put("明晚", 1); words.put("明日", 1);
        words.put("今天", 0); words.put("今晚", 0); words.put("今日", 0);
        for (Map.Entry<String, Integer> e : words.entrySet()) {
            if (s.contains(e.getKey())) {
                r.date = today.plusDays(e.getValue());
                r.raw = e.getKey();
                r.source = "text";
                r.outOfRange = r.date.isAfter(today.plusDays(6));
                return r;
            }
        }
        if (s.contains("周末")) {
            int delta = (6 - today.getDayOfWeek().getValue() + 7) % 7;
            if (delta == 0) delta = 7;
            r.date = today.plusDays(delta);
            r.raw = "周末";
            r.source = "text";
            r.outOfRange = r.date.isAfter(today.plusDays(6));
            return r;
        }
        Matcher wd = Pattern.compile("(?:周|星期|礼拜)([一二三四五六日天])").matcher(s);
        if (wd.find()) {
            int idx = "一二三四五六日天".indexOf(wd.group(1));
            int target = idx <= 5 ? idx + 1 : 7; // 周一=1 ... 周六=6，周日=7
            int cur = today.getDayOfWeek().getValue();
            int delta = (target - cur + 7) % 7;
            if (delta == 0) delta = 0;
            r.date = today.plusDays(delta);
            r.raw = wd.group(0);
            r.source = "text";
            r.outOfRange = r.date.isAfter(today.plusDays(6));
            return r;
        }
        return r;
    }

    private PeriodInfo resolvePeriod(String text) {
        PeriodInfo p = new PeriodInfo();
        String s = String.valueOf(text == null ? "" : text);
        Matcher hm = Pattern.compile("(\\d{1,2})[:：](\\d{2})").matcher(s);
        if (hm.find()) {
            int h = Math.min(23, Integer.parseInt(hm.group(1)));
            int m = Math.min(59, Integer.parseInt(hm.group(2)));
            p.period = String.format("%02d:%02d", h, m);
            return p;
        }
        if (s.contains("凌晨") || s.contains("清晨") || s.contains("早上") || s.contains("上午") || s.contains("明早")) p.period = "morning";
        else if (s.contains("中午")) p.period = "noon";
        else if (s.contains("下午") || s.contains("午后")) p.period = "afternoon";
        else if (s.contains("傍晚") || s.contains("晚上") || s.contains("今晚") || s.contains("明晚") || s.contains("夜里")) p.period = "evening";
        return p;
    }

    private boolean periodSpecific(String period) {
        return period != null && !period.isBlank() && !"unspecified".equals(period) && !"daytime_unspecified".equals(period);
    }

    private List<String> slotsForPeriod(List<String> slots, String period) {
        List<String> out = new ArrayList<>();
        if (!periodSpecific(period)) return new ArrayList<>(slots);
        if (period.matches("\\d{2}:\\d{2}")) {
            if (slots.contains(period)) out.add(period);
            return out;
        }
        int lo = 0, hi = 24;
        if ("morning".equals(period)) { lo = 5; hi = 12; }
        else if ("noon".equals(period)) { lo = 11; hi = 14; }
        else if ("afternoon".equals(period)) { lo = 12; hi = 18; }
        else if ("evening".equals(period)) { lo = 18; hi = 24; }
        for (String slot : slots) {
            int h = Integer.parseInt(slot.substring(0, 2));
            if (h >= lo && h < hi) out.add(slot);
        }
        return out;
    }

    /* ---------------- 证据 ---------------- */

    private static class Evidence {
        String mode;
        String need;
        LocalDate date;
        LocalDate today;
        String period;
        String placeName = "";
        boolean outOfRange;
        boolean toolError;
        boolean verdictMustBeUnknown;
        boolean hasPrecip;
        String dataStatus = "missing";
        List<Map<String, Object>> facts = new ArrayList<>();
        List<String> allowedSlots = new ArrayList<>();
        List<String> focusAllowed = new ArrayList<>();
        List<String> requiredUnknowns = new ArrayList<>();
    }

    private void addFact(List<Map<String, Object>> facts, String id, Object value, String source, String unit, String validFor) {
        if (value == null) return;
        if (value instanceof String && ((String) value).trim().isEmpty()) return;
        if (value instanceof Number && !Double.isFinite(((Number) value).doubleValue())) return;
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("id", id);
        f.put("value", value);
        f.put("source", source);
        if (unit != null) f.put("unit", unit);
        if (validFor != null) f.put("validFor", validFor);
        facts.add(f);
    }

    private void buildEvidence(Evidence ev, JsonNode payload) {
        ev.facts.removeIf(f -> String.valueOf(f.get("id")).startsWith("weather."));
        ev.allowedSlots.clear();
        ev.focusAllowed.clear();
        ev.requiredUnknowns.clear();
        if (payload != null) {
            String date = payload.path("date").asText(ev.date.toString());
            String prefix = "weather." + date;
            JsonNode daily = payload.path("daily");
            if (daily.isObject()) {
                for (String key : new String[]{"condition_day", "condition_night", "wind_dir"}) {
                    if (daily.path(key).isTextual() && !daily.path(key).asText().isBlank()) {
                        addFact(ev.facts, prefix + ".daily." + key, daily.path(key).asText(), "weather", null, date);
                    }
                }
                if (daily.path("wind_scale").isTextual() || daily.path("wind_scale").isNumber()) {
                    addFact(ev.facts, prefix + ".daily.wind_scale", daily.path("wind_scale").asText(""), "weather", "级", date);
                }
                if (daily.path("temp_min_c").isNumber()) addFact(ev.facts, prefix + ".daily.temp_min_c", daily.path("temp_min_c").asDouble(), "weather", "℃", date);
                if (daily.path("temp_max_c").isNumber()) addFact(ev.facts, prefix + ".daily.temp_max_c", daily.path("temp_max_c").asDouble(), "weather", "℃", date);
            }
            if (payload.path("precip_prob").isNumber()) {
                addFact(ev.facts, prefix + ".precip_prob", payload.path("precip_prob").asDouble(), "weather", "%", date);
            }
            Set<String> slots = new LinkedHashSet<>();
            JsonNode hourly = payload.path("hourly");
            if (hourly.isArray()) {
                for (JsonNode h : hourly) {
                    String slot = normalizeSlot(h.path("time").asText(""));
                    if (slot.isEmpty()) continue;
                    slots.add(slot);
                    String hp = prefix + ".hourly." + slot;
                    if (h.path("temp_c").isNumber()) addFact(ev.facts, hp + ".temp_c", h.path("temp_c").asDouble(), "weather", "℃", date);
                    if (h.path("humidity").isNumber()) addFact(ev.facts, hp + ".humidity", h.path("humidity").asDouble(), "weather", "%", date);
                    if (h.path("precip_prob").isNumber()) addFact(ev.facts, hp + ".precip_prob", h.path("precip_prob").asDouble(), "weather", "%", date);
                    if (h.path("condition").isTextual() && !h.path("condition").asText().isBlank()) addFact(ev.facts, hp + ".condition", h.path("condition").asText(), "weather", null, date);
                }
            }
            JsonNode ts = payload.path("time_slots");
            if (ts.isArray()) {
                for (JsonNode t : ts) {
                    String slot = normalizeSlot(t.asText(""));
                    if (!slot.isEmpty()) slots.add(slot);
                }
            }
            ev.allowedSlots = new ArrayList<>(slots);
            ev.allowedSlots.sort(String::compareTo);
        }
        boolean hourlyWanted = "outdoor".equals(ev.mode) && "hourly".equals(ev.need);
        ev.focusAllowed = hourlyWanted ? slotsForPeriod(ev.allowedSlots, ev.period) : new ArrayList<>();
        ev.hasPrecip = ev.facts.stream().anyMatch(f -> String.valueOf(f.get("id")).endsWith(".precip_prob") && f.get("value") instanceof Number);

        if (ev.outOfRange) ev.requiredUnknowns.add("out_of_range");
        else if (ev.toolError) ev.requiredUnknowns.add("tool_error");
        else {
            if (hourlyWanted) {
                if (ev.allowedSlots.isEmpty()) ev.requiredUnknowns.add("no_hourly");
                else if (periodSpecific(ev.period) && ev.focusAllowed.isEmpty()) ev.requiredUnknowns.add("no_slot_for_period");
            }
            if (!ev.hasPrecip) ev.requiredUnknowns.add("no_precip_prob");
        }
        ev.verdictMustBeUnknown = "outdoor".equals(ev.mode) && ev.requiredUnknowns.stream().anyMatch(r -> List.of(BLOCKING).contains(r));
        if (ev.outOfRange) ev.dataStatus = "out_of_range";
        else if (ev.toolError) ev.dataStatus = "tool_error";
        else if (payload == null) ev.dataStatus = "missing";
        else if (ev.requiredUnknowns.stream().anyMatch(r -> List.of(BLOCKING).contains(r))) ev.dataStatus = "missing";
        else ev.dataStatus = "ok";
    }

    private String normalizeSlot(String raw) {
        Matcher m = Pattern.compile("^(\\d{1,2}):(\\d{2})$").matcher(String.valueOf(raw == null ? "" : raw).trim());
        if (!m.matches()) return "";
        int h = Integer.parseInt(m.group(1));
        int mi = Integer.parseInt(m.group(2));
        if (h > 23 || mi > 59) return "";
        return String.format("%02d:%02d", h, mi);
    }

    private Object findValue(List<Map<String, Object>> facts, String suffix, boolean excludeHourly) {
        for (Map<String, Object> f : facts) {
            String id = String.valueOf(f.get("id"));
            if (!id.endsWith(suffix)) continue;
            if (excludeHourly && id.contains(".hourly.")) continue;
            return f.get("value");
        }
        return null;
    }

    private Object hasWeatherFactValue(List<Map<String, Object>> facts, String suffix) {
        return findValue(facts, suffix, false);
    }

    /* ---------------- 模型调用 ---------------- */

    private static class ModelResult {
        ObjectNode json;
        String content;
    }

    private static class ModelException extends Exception {
        final String code;
        ModelException(String code, String message) { super(message); this.code = code; }
    }

    private ModelResult callModel(SettingsService.Settings settings, String system, String user, Map<String, Object> trace) throws Exception {
        String url = settings.modelBase() + "/v1/chat/completions";
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("model", settings.modelName());
        List<Map<String, Object>> messages = new ArrayList<>();
        messages.add(Json.map("role", "system", "content", system));
        messages.add(Json.map("role", "user", "content", user));
        body.put("messages", messages);
        body.put("temperature", 0);
        body.put("top_p", 0.8);
        body.put("top_k", 20);
        body.put("max_tokens", 1000);
        body.put("stream", false);
        body.put("reasoning_effort", "none");
        body.put("chat_template_kwargs", Json.map("enable_thinking", false));

        HttpJson.Result res;
        try {
            res = HttpJson.post(url, body, 60000);
        } catch (HttpTimeoutException e) {
            throw new ModelException("MODEL_TIMEOUT", "模型响应太慢");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ModelException("MODEL_UNREACHABLE", "模型请求被中断");
        } catch (Exception e) {
            throw new ModelException("MODEL_UNREACHABLE", "连不上电脑上的模型服务");
        }
        if (res.status() < 200 || res.status() >= 300) {
            String code = res.status() == 503 ? "MODEL_NOT_READY" : (res.status() == 400 ? "BAD_RESPONSE" : "MODEL_UNREACHABLE");
            throw new ModelException(code, "模型服务返回 HTTP " + res.status());
        }
        JsonNode root;
        try { root = Json.parse(res.body()); } catch (Exception e) { throw new ModelException("BAD_RESPONSE", "模型响应不是合法 JSON"); }
        String content = root.path("choices").path(0).path("message").path("content").asText("");
        ModelResult out = new ModelResult();
        out.content = content;
        out.json = parseJsonObject(content);
        return out;
    }

    private ObjectNode parseJsonObject(String content) {
        if (content == null) return null;
        String s = content.trim();
        if (s.startsWith("```")) {
            int nl = s.indexOf('\n');
            if (nl >= 0) s = s.substring(nl + 1);
            int end = s.lastIndexOf("```");
            if (end >= 0) s = s.substring(0, end);
            s = s.trim();
        }
        int first = s.indexOf('{');
        int last = s.lastIndexOf('}');
        if (first < 0 || last <= first) return null;
        s = s.substring(first, last + 1);
        try {
            JsonNode n = Json.parse(s);
            return n.isObject() ? (ObjectNode) n : null;
        } catch (Exception e) {
            return null;
        }
    }

    /* ---------------- 提示词 ---------------- */

    private String weekdayCn(LocalDate date) {
        DayOfWeek d = date.getDayOfWeek();
        return switch (d) {
            case MONDAY -> "周一";
            case TUESDAY -> "周二";
            case WEDNESDAY -> "周三";
            case THURSDAY -> "周四";
            case FRIDAY -> "周五";
            case SATURDAY -> "周六";
            case SUNDAY -> "周日";
        };
    }

    private String systemPrompt(LocalDate today, String city) {
        return "你在一个中文待办 App 里，负责为一条待办做出「决策」。你不写正文，正文由代码按你的决策和系统证据生成。\n\n"
                + "今天是 " + today + "（" + weekdayCn(today) + "），用户在 " + city + "，时区 Asia/Shanghai。\n"
                + "日期与天气由系统查好（室内、室外都会查），写在后面的「系统证据 Evidence」里。你看不到证据之外的数据。\n\n"
                + "规则：\n"
                + "1. 只能引用 Evidence 的 facts 里出现的事实与 id；不得编造数值、日期、时刻、天气描述。\n"
                + "2. 先看 verdict_must_be_unknown：为 true 时 verdict 必须是 \"unknown\"，risks 必须是 []，focus_slots 必须是 []；为 false 时 verdict 通常是 \"suitable\" / \"caution\" / \"unsuitable\" 之一。若仍有 required_unknowns（如 no_precip_prob）导致无法判断，也可以用 \"unknown\"。\n"
                + "3. unknowns 必须原样等于 Evidence 里的 required_unknowns（可能为空数组 []）。\n"
                + "4. focus_slots 只能从 focus_slots_allowed 里原样挑；daily 待办、室内待办必须为 []。当 focus_slots_allowed 非空且 verdict 不是 unknown 时，至少选一个（最多两个）。verdict 为 unknown 时 focus_slots 必须为 []。\n"
                + "5. evidence_ids 必须逐字复制 facts 的 id；verdict 不是 unknown 且 Evidence 里有 weather.* 事实时，无论室内还是室外，至少引用一条 weather.* 的事实。不得引用不存在的 id。\n"
                + "6. risks 只能从枚举中选，并且必须有数据支撑：rain（所选时段/当天的降水概率 ≥ 30%）；heat（最高温 ≥ 30℃）；cold（最低温 ≤ 10℃）；wind（风力 ≥ 5 级）；sun（白天天气含「晴」）。没有对应数据时不要选。\n"
                + "7. actions 只能从枚举中选：go_as_planned、bring_umbrella（需 rain 的支撑）、wear_more（最低温 ≤ 18℃）、change_time（至少有两个可查时段）、avoid_outdoor / prepare_indoors（需有天气数据）。\n"
                + "8. 室内或一般事项（mode 不是 outdoor）：focus_slots 必须为 []；系统同样代查当天天气，verdict 按天气给 \"suitable\"/\"caution\"（确实无法判断天气时可用 \"unknown\"），evidence_ids 在存在 weather.* 事实时至少引用一条，risks、actions 按规则 6、7 依据当天数据选择，unknowns 仍必须原样等于 required_unknowns。\n"
                + "9. 只输出一个 JSON 对象，不要代码块、不要 JSON 以外的文字。字段固定：\n"
                + "   - schema_version：\"todo-advice-v0.2\"\n"
                + "   - verdict：\"suitable\" | \"caution\" | \"unsuitable\" | \"unknown\"\n"
                + "   - focus_slots：字符串数组\n"
                + "   - evidence_ids：字符串数组\n"
                + "   - risks：\"rain\" | \"heat\" | \"cold\" | \"wind\" | \"sun\" 中选\n"
                + "   - actions：\"go_as_planned\" | \"bring_umbrella\" | \"wear_more\" | \"change_time\" | \"avoid_outdoor\" | \"prepare_indoors\" 中选\n"
                + "   - unknowns：\"no_hourly\" | \"no_slot_for_period\" | \"no_precip_prob\" | \"out_of_range\" | \"tool_error\" 中选\n"
                + "   - confidence：0–1 的数字\n"
                + "10. 不要建议设置闹钟、提醒或修改待办，那属于其他模块。";
    }

    private String buildEvidencePrompt(Evidence ev, ResolvedDate resolved, String period) {
        StringBuilder sb = new StringBuilder();
        sb.append("系统证据 Evidence（只能引用 facts 的 id；facts 里没有的事实、数值、日期、时刻一律不得使用）：\n");
        sb.append("date: ").append(resolved.date).append(" | mode: ").append(ev.mode).append(" | need: ").append(ev.need).append(" | period: ").append(period).append('\n');
        sb.append("focus_slots_allowed: ").append(Json.write(ev.focusAllowed)).append('\n');
        sb.append("verdict_must_be_unknown: ").append(ev.verdictMustBeUnknown).append('\n');
        sb.append("required_unknowns: ").append(Json.write(ev.requiredUnknowns)).append('\n');
        sb.append("facts:\n");
        for (Map<String, Object> f : ev.facts) {
            sb.append("- ").append(f.get("id")).append(" = ").append(Json.write(f.get("value")));
            if (f.get("unit") != null) sb.append(' ').append(f.get("unit"));
            sb.append(" [source=").append(f.get("source"));
            if (f.get("validFor") != null) sb.append(", validFor=").append(f.get("validFor"));
            sb.append("]\n");
        }
        return sb.toString();
    }

    private String buildUserMessage(Map<String, Object> todo, ResolvedDate resolved, String period, String planMode, String mode) {
        StringBuilder sb = new StringBuilder();
        sb.append("待办：").append(todo.get("title"));
        if (todo.get("note") != null && !String.valueOf(todo.get("note")).trim().isEmpty()) sb.append("\n补充：").append(todo.get("note"));
        if (todo.get("place") != null && !String.valueOf(todo.get("place")).trim().isEmpty()) sb.append("\n地点：").append(todo.get("place"));
        if (todo.get("dueAt") instanceof Number) {
            long ms = ((Number) todo.get("dueAt")).longValue();
            var dt = Instant.ofEpochMilli(ms).atZone(AppConfig.ZONE);
            sb.append("\n提醒时间（已定，按此判断早晚）：").append(dt.toLocalDate()).append(' ')
                    .append(String.format("%02d:%02d", dt.getHour(), dt.getMinute()));
        }
        sb.append("\n系统已解析（必须原样使用）：");
        sb.append("\nraw_expression: ").append(resolved.raw == null || resolved.raw.isBlank() ? "(无日期)" : resolved.raw);
        sb.append("\nresolved_date: ").append(resolved.date);
        sb.append("\nresolved_period: ").append(period);
        sb.append("\ntoday: ").append(resolved.today);
        sb.append("\n出行分类（系统按关键词判定，不得改判）：").append(planMode)
                .append("outdoor".equals(planMode) ? "（需要出门，天气已由系统代查）" : ("indoor".equals(planMode) ? "（室内为主，当天概况够用）" : ""));
        sb.append("\n格式：").append("compact".equals(mode) ? "简洁" : "日常");
        return sb.toString();
    }

    /* ---------------- 校验 / 兜底 ---------------- */

    private String validateDecision(ObjectNode d, Evidence ev) {
        return validateDecisionInner(d, ev);
    }

    private String validateDecisionInner(ObjectNode d, Evidence ev) {
        for (String key : DECISION_KEYS) if (!d.has(key)) return "schema_invalid";
        for (var it = d.fieldNames(); it.hasNext();) {
            if (!Set.of(DECISION_KEYS).contains(it.next())) return "schema_invalid";
        }
        if (!SCHEMA_VERSION.equals(d.path("schema_version").asText(""))) return "schema_invalid";
        if (!d.path("verdict").isTextual() || !List.of(VERDICTS).contains(d.path("verdict").asText())) return "schema_invalid";
        if (!d.path("focus_slots").isArray() || !d.path("evidence_ids").isArray() || !d.path("risks").isArray() || !d.path("actions").isArray() || !d.path("unknowns").isArray()) return "schema_invalid";
        if (d.path("focus_slots").size() > 2 || d.path("evidence_ids").size() > 8) return "schema_invalid";
        for (JsonNode n : d.path("evidence_ids")) if (!n.isTextual()) return "schema_invalid";
        for (JsonNode n : d.path("focus_slots")) if (!n.isTextual()) return "schema_invalid";
        for (JsonNode n : d.path("risks")) if (!n.isTextual() || !List.of(RISKS).contains(n.asText())) return "schema_invalid";
        for (JsonNode n : d.path("actions")) if (!n.isTextual() || !List.of(ACTIONS).contains(n.asText())) return "schema_invalid";
        for (JsonNode n : d.path("unknowns")) if (!n.isTextual() || !List.of(UNKNOWNS).contains(n.asText())) return "schema_invalid";
        if (!d.path("confidence").isNumber() || d.path("confidence").asDouble() < 0 || d.path("confidence").asDouble() > 1) return "schema_invalid";

        Set<String> factIds = new LinkedHashSet<>();
        for (Map<String, Object> f : ev.facts) factIds.add(String.valueOf(f.get("id")));
        for (JsonNode n : d.path("evidence_ids")) if (!factIds.contains(n.asText())) return "evidence_invalid";
        for (JsonNode n : d.path("focus_slots")) if (!ev.focusAllowed.contains(n.asText())) return "slot_not_allowed";

        List<String> expected = new ArrayList<>(new LinkedHashSet<>(ev.requiredUnknowns));
        expected.sort(String::compareTo);
        List<String> got = new ArrayList<>();
        for (JsonNode n : d.path("unknowns")) got.add(n.asText());
        got = new ArrayList<>(new LinkedHashSet<>(got));
        got.sort(String::compareTo);
        if (!expected.equals(got)) return "unknown_mismatch";

        String verdict = d.path("verdict").asText();
        if (ev.verdictMustBeUnknown && !"unknown".equals(verdict)) return "verdict_inconsistent";
        if ("unknown".equals(verdict)) {
            if (d.path("unknowns").isEmpty() || !d.path("risks").isEmpty() || !d.path("focus_slots").isEmpty()) return "verdict_inconsistent";
        } else {
            boolean hasWeather = ev.facts.stream().anyMatch(f -> String.valueOf(f.get("id")).startsWith("weather."));
            boolean citesWeather = false;
            for (JsonNode n : d.path("evidence_ids")) if (n.asText().startsWith("weather.")) citesWeather = true;
            if (hasWeather && !citesWeather) return "evidence_missing";
            if ("outdoor".equals(ev.mode) && "hourly".equals(ev.need) && !ev.focusAllowed.isEmpty() && d.path("focus_slots").isEmpty()) return "slot_required";
        }

        RiskAction ra = support(ev);
        for (JsonNode n : d.path("risks")) if (!ra.risk.contains(n.asText())) return "risk_unsupported";
        for (JsonNode n : d.path("actions")) if (!ra.action.contains(n.asText())) return "action_unsupported";
        return null;
    }

    private static class RiskAction {
        Set<String> risk = new LinkedHashSet<>();
        Set<String> action = new LinkedHashSet<>();
    }

    private RiskAction support(Evidence ev) {
        RiskAction ra = new RiskAction();
        Double maxTemp = null, minTemp = null, maxPrecip = null;
        double maxWind = 0;
        boolean sun = false;
        for (Map<String, Object> f : ev.facts) {
            String id = String.valueOf(f.get("id"));
            Object v = f.get("value");
            if (v instanceof Number n) {
                double x = n.doubleValue();
                if (id.endsWith(".temp_max_c") || id.endsWith(".temp_c")) maxTemp = maxTemp == null ? x : Math.max(maxTemp, x);
                if (id.endsWith(".temp_min_c") || id.endsWith(".temp_c")) minTemp = minTemp == null ? x : Math.min(minTemp, x);
                if (id.endsWith(".precip_prob")) maxPrecip = maxPrecip == null ? x : Math.max(maxPrecip, x);
            }
            if (id.endsWith(".daily.wind_scale")) {
                Matcher m = Pattern.compile("\\d+").matcher(String.valueOf(v));
                while (m.find()) maxWind = Math.max(maxWind, Double.parseDouble(m.group()));
            }
            if (id.endsWith(".daily.condition_day") && String.valueOf(v).contains("晴")) sun = true;
        }
        if (maxPrecip != null && maxPrecip >= 30) ra.risk.add("rain");
        if (maxTemp != null && maxTemp >= 30) ra.risk.add("heat");
        if (minTemp != null && minTemp <= 10) ra.risk.add("cold");
        if (maxWind >= 5) ra.risk.add("wind");
        if (sun) ra.risk.add("sun");
        ra.action.add("go_as_planned");
        if (ra.risk.contains("rain")) ra.action.add("bring_umbrella");
        if (minTemp != null && minTemp <= 18) ra.action.add("wear_more");
        if (ev.allowedSlots.size() >= 2) ra.action.add("change_time");
        boolean hasWeather = ev.facts.stream().anyMatch(f -> String.valueOf(f.get("id")).startsWith("weather."));
        if (hasWeather) { ra.action.add("avoid_outdoor"); ra.action.add("prepare_indoors"); }
        return ra;
    }

    private ObjectNode fallbackDecision(Evidence ev) {
        ObjectNode d = Json.obj();
        d.put("schema_version", SCHEMA_VERSION);
        String verdict = "suitable";
        List<String> focus = new ArrayList<>();
        List<String> evidenceIds = new ArrayList<>();
        List<String> actions = new ArrayList<>();
        actions.add("go_as_planned");
        if ("outdoor".equals(ev.mode)) {
            if (ev.verdictMustBeUnknown) {
                verdict = "unknown";
                actions.clear();
            } else {
                verdict = "caution";
                if ("hourly".equals(ev.need) && !ev.focusAllowed.isEmpty()) focus.add(ev.focusAllowed.get(0));
                for (Map<String, Object> f : ev.facts) {
                    String id = String.valueOf(f.get("id"));
                    if (id.startsWith("weather.") && evidenceIds.size() < 4) evidenceIds.add(id);
                }
            }
        } else {
            for (Map<String, Object> f : ev.facts) {
                String id = String.valueOf(f.get("id"));
                if (id.startsWith("weather.") && evidenceIds.size() < 4) evidenceIds.add(id);
            }
        }
        d.put("verdict", verdict);
        d.set("focus_slots", Json.MAPPER.valueToTree(focus));
        d.set("evidence_ids", Json.MAPPER.valueToTree(evidenceIds));
        d.set("risks", Json.MAPPER.valueToTree(new ArrayList<>()));
        d.set("actions", Json.MAPPER.valueToTree(actions));
        d.set("unknowns", Json.MAPPER.valueToTree(ev.requiredUnknowns));
        d.put("confidence", 0.5);
        return d;
    }

    /* ---------------- 渲染 ---------------- */

    private String renderDecision(Evidence ev, ObjectNode d, String title, ResolvedDate resolved, String mode, PeriodInfo periodInfo) {
        String place = ev.placeName;
        String body;
        if ("compact".equals(mode)) body = renderCompact(ev, d, title, place);
        else if ("outdoor".equals(ev.mode)) {
            if ("unknown".equals(d.path("verdict").asText())) body = unknownSentences(ev, d, place);
            else body = regularBody(ev, d, place);
        } else {
            body = indoorBody(ev, d, title, place);
        }
        String label;
        if (resolved.raw != null && !resolved.raw.isBlank() && !resolved.raw.startsWith("(")) label = resolved.raw;
        else if (resolved.due) label = "按待办日期";
        else label = "按今天";
        return "**" + label + "（" + resolved.date + " " + weekdayCn(resolved.date) + "）**：" + body;
    }

    private String dailySummary(Evidence ev) {
        Object day = findValue(ev.facts, ".daily.condition_day", true);
        Object night = findValue(ev.facts, ".daily.condition_night", true);
        String cond = "";
        if (day != null && night != null && !String.valueOf(day).equals(String.valueOf(night))) cond = day + "转" + night;
        else cond = String.valueOf(day != null ? day : (night != null ? night : ""));
        Object lo = findValue(ev.facts, ".daily.temp_min_c", true);
        Object hi = findValue(ev.facts, ".daily.temp_max_c", true);
        Object windDir = findValue(ev.facts, ".daily.wind_dir", true);
        Object windScale = findValue(ev.facts, ".daily.wind_scale", true);
        Object precip = findValue(ev.facts, ".precip_prob", true);
        List<String> parts = new ArrayList<>();
        if (!cond.isEmpty()) parts.add(cond);
        if (lo instanceof Number && hi instanceof Number) parts.add(fmtNum(lo) + "–" + fmtNum(hi) + "℃");
        else if (lo instanceof Number) parts.add(fmtNum(lo) + "℃");
        else if (hi instanceof Number) parts.add(fmtNum(hi) + "℃");
        if (windScale != null) parts.add((windDir != null ? windDir + " " : "") + windScale + " 级");
        if (precip instanceof Number) parts.add("降水概率 " + fmtNum(precip) + "%");
        return String.join("，", parts);
    }

    private String fmtNum(Object v) {
        double d = ((Number) v).doubleValue();
        if (d == Math.rint(d)) return String.valueOf((long) d);
        return String.format("%.1f", d);
    }

    private String slotSummary(Evidence ev, String slot) {
        Object temp = null, precip = null;
        String suffixTemp = ".hourly." + slot + ".temp_c";
        String suffixPrecip = ".hourly." + slot + ".precip_prob";
        for (Map<String, Object> f : ev.facts) {
            String id = String.valueOf(f.get("id"));
            if (id.endsWith(suffixTemp)) temp = f.get("value");
            if (id.endsWith(suffixPrecip)) precip = f.get("value");
        }
        StringBuilder sb = new StringBuilder("**").append(slot).append("**");
        if (temp instanceof Number) sb.append(' ').append(fmtNum(temp)).append("℃");
        if (precip instanceof Number) sb.append("、降水概率 ").append(fmtNum(precip)).append('%');
        return sb.toString();
    }

    private static final Map<String, String> RISK = Map.of("rain", "注意降雨", "heat", "注意高温", "cold", "注意保暖", "wind", "注意大风", "sun", "注意防晒");
    private static final Map<String, String> ACTION = Map.of(
            "bring_umbrella", "建议带伞", "wear_more", "注意添衣", "change_time", "可考虑换个时段",
            "avoid_outdoor", "尽量减少户外停留", "prepare_indoors", "可准备室内备选方案");
    private static final Map<String, String> VERDICT = Map.of(
            "suitable", "**适合按原计划进行**", "caution", "**可以按原计划进行**，但需留意以下提醒",
            "unsuitable", "**不建议按原计划进行**");
    private static final Map<String, String> VERDICT_SHORT = Map.of(
            "suitable", "适合按原计划进行", "caution", "可以，留意风险", "unsuitable", "不建议按原计划进行");

    private String unknownNote(String reason) {
        return switch (reason) {
            case "no_hourly" -> "这一天没有可用的逐小时数据，无法判断该时段是否适合。";
            case "no_precip_prob" -> "缺少降水概率数据，无法判断降雨情况。";
            case "out_of_range" -> "这天的天气超出可查范围，无法判断是否适合。";
            case "tool_error" -> "暂时拿不到天气数据，无法判断是否适合。";
            default -> "";
        };
    }

    private String unknownSentences(Evidence ev, ObjectNode d, String place) {
        List<String> reasons = new ArrayList<>();
        for (JsonNode n : d.path("unknowns")) reasons.add(n.asText());
        List<String> out = new ArrayList<>();
        if (reasons.contains("out_of_range")) out.add(unknownNote("out_of_range"));
        else if (reasons.contains("tool_error")) out.add(unknownNote("tool_error"));
        else if (reasons.contains("no_hourly")) out.add(unknownNote("no_hourly"));
        else if (reasons.contains("no_slot_for_period")) {
            String label = periodLabel(ev.period);
            out.add((label.matches("^\\d.*") ? label + " " : label) + "没有可用的逐小时数据（可查时段：" + String.join("、", ev.allowedSlots) + "），无法判断该时段是否适合。");
        }
        if (reasons.contains("no_precip_prob")) out.add(unknownNote("no_precip_prob"));
        if (out.isEmpty()) out.add("暂时没有足够的数据来判断。");
        if (!reasons.contains("out_of_range") && !reasons.contains("tool_error")) {
            String daily = dailySummary(ev);
            if (!daily.isEmpty()) out.add("当天" + daily + "。");
        }
        List<String> actions = new ArrayList<>();
        for (JsonNode n : d.path("actions")) if (!"go_as_planned".equals(n.asText()) && ACTION.containsKey(n.asText())) actions.add(ACTION.get(n.asText()));
        if (!actions.isEmpty()) out.add(String.join("，", actions) + "。");
        out.add("先按原计划准备，出门前再看一眼实时天气。");
        if (place != null && !place.isBlank()) out.add("地点：**" + place + "**。");
        return String.join("", out);
    }

    private String regularBody(Evidence ev, ObjectNode d, String place) {
        List<String> out = new ArrayList<>();
        List<String> focus = new ArrayList<>();
        for (JsonNode n : d.path("focus_slots")) focus.add(n.asText());
        if (!focus.isEmpty()) {
            List<String> parts = new ArrayList<>();
            for (String s : focus) parts.add(slotSummary(ev, s));
            out.add(String.join("；", parts) + "。");
        } else {
            String daily = dailySummary(ev);
            if (!daily.isEmpty()) out.add("当天" + daily + "。");
        }
        String v = d.path("verdict").asText();
        if (VERDICT.containsKey(v)) out.add(VERDICT.get(v) + "。");
        List<String> risks = new ArrayList<>();
        for (JsonNode n : d.path("risks")) if (RISK.containsKey(n.asText())) risks.add(RISK.get(n.asText()));
        if (!risks.isEmpty()) out.add(String.join("，", risks) + "。");
        List<String> actions = new ArrayList<>();
        for (JsonNode n : d.path("actions")) if (!"go_as_planned".equals(n.asText()) && ACTION.containsKey(n.asText())) actions.add(ACTION.get(n.asText()));
        if (!actions.isEmpty()) out.add(String.join("，", actions) + "。");
        for (JsonNode n : d.path("unknowns")) if ("no_precip_prob".equals(n.asText())) out.add(unknownNote("no_precip_prob"));
        if (place != null && !place.isBlank()) out.add("地点：**" + place + "**。");
        return String.join("", out);
    }

    private String indoorBody(Evidence ev, ObjectNode d, String title, String place) {
        List<String> out = new ArrayList<>();
        out.add("先按原计划安排「" + title + "」，把最关键的一步先做完。");
        String daily = dailySummary(ev);
        if (!daily.isEmpty()) out.add("当天" + daily + "。");
        else if ("out_of_range".equals(ev.dataStatus)) out.add(unknownNote("out_of_range"));
        else if ("tool_error".equals(ev.dataStatus)) out.add(unknownNote("tool_error"));
        else out.add("暂时拿不到天气数据，无法给出天气建议。");
        String v = d.path("verdict").asText();
        if (VERDICT.containsKey(v)) out.add(VERDICT.get(v) + "。");
        List<String> risks = new ArrayList<>();
        for (JsonNode n : d.path("risks")) if (RISK.containsKey(n.asText())) risks.add(RISK.get(n.asText()));
        if (!risks.isEmpty()) out.add(String.join("，", risks) + "。");
        List<String> actions = new ArrayList<>();
        for (JsonNode n : d.path("actions")) if (!"go_as_planned".equals(n.asText()) && ACTION.containsKey(n.asText())) actions.add(ACTION.get(n.asText()));
        if (!actions.isEmpty()) out.add(String.join("，", actions) + "。");
        boolean hasDaily = !daily.isEmpty();
        for (JsonNode n : d.path("unknowns")) if (hasDaily && "no_precip_prob".equals(n.asText())) out.add(unknownNote("no_precip_prob"));
        if (place != null && !place.isBlank()) out.add("地点：**" + place + "**。");
        return String.join("", out);
    }

    private String renderCompact(Evidence ev, ObjectNode d, String title, String place) {
        List<String> lines = new ArrayList<>();
        if (!"outdoor".equals(ev.mode)) {
            lines.add("- 先按原计划安排「" + shortText(title, 12) + "」");
            lines.add("- 把最关键的一步先做完");
            String daily = dailySummary(ev);
            if (!daily.isEmpty()) lines.add("- " + daily);
            else if ("out_of_range".equals(ev.dataStatus)) lines.add("- 天气超出可查范围");
            else lines.add("- 暂时拿不到天气数据");
            String v = d.path("verdict").asText();
            if (VERDICT_SHORT.containsKey(v)) lines.add("- " + VERDICT_SHORT.get(v));
            List<String> extras = new ArrayList<>();
            for (JsonNode n : d.path("risks")) if (RISK.containsKey(n.asText())) extras.add(RISK.get(n.asText()));
            for (JsonNode n : d.path("actions")) if (!"go_as_planned".equals(n.asText()) && ACTION.containsKey(n.asText())) extras.add(ACTION.get(n.asText()));
            if (!extras.isEmpty()) lines.add("- " + String.join(" · ", extras));
            for (JsonNode n : d.path("unknowns")) if (!daily.isEmpty() && "no_precip_prob".equals(n.asText())) lines.add("- 无降水概率数据");
            if (place != null && !place.isBlank()) lines.add("- 地点：" + shortText(place, 14));
            return String.join("\n", lines);
        }
        if ("unknown".equals(d.path("verdict").asText())) {
            List<String> reasons = new ArrayList<>();
            for (JsonNode n : d.path("unknowns")) reasons.add(n.asText());
            if (reasons.contains("out_of_range")) lines.add("- 天气超出可查范围");
            else if (reasons.contains("tool_error")) lines.add("- 暂时拿不到天气数据");
            else if (reasons.contains("no_hourly")) lines.add("- 无逐小时数据");
            else if (reasons.contains("no_slot_for_period")) lines.add("- " + periodLabel(ev.period) + "无逐小时数据");
            if (reasons.contains("no_precip_prob")) lines.add("- 无降水概率数据");
            String daily = dailySummary(ev);
            if (!daily.isEmpty()) lines.add("- " + daily);
            lines.add("- 无法判断，先按原计划准备");
            if (place != null && !place.isBlank()) lines.add("- 地点：" + shortText(place, 14));
            return String.join("\n", lines);
        }
        List<String> focus = new ArrayList<>();
        for (JsonNode n : d.path("focus_slots")) focus.add(n.asText());
        if (!focus.isEmpty()) {
            for (String s : focus) lines.add("- " + s + tempPrecip(ev, s));
        } else {
            String daily = dailySummary(ev);
            if (!daily.isEmpty()) lines.add("- " + daily);
        }
        String v = d.path("verdict").asText();
        if (VERDICT_SHORT.containsKey(v)) lines.add("- " + VERDICT_SHORT.get(v));
        List<String> extras = new ArrayList<>();
        for (JsonNode n : d.path("risks")) if (RISK.containsKey(n.asText())) extras.add(RISK.get(n.asText()));
        for (JsonNode n : d.path("actions")) if (!"go_as_planned".equals(n.asText()) && ACTION.containsKey(n.asText())) extras.add(ACTION.get(n.asText()));
        if (!extras.isEmpty()) lines.add("- " + String.join(" · ", extras));
        for (JsonNode n : d.path("unknowns")) if ("no_precip_prob".equals(n.asText())) lines.add("- 无降水概率数据");
        if (place != null && !place.isBlank()) lines.add("- 地点：" + shortText(place, 14));
        return String.join("\n", lines);
    }

    private String tempPrecip(Evidence ev, String slot) {
        String s = slotSummary(ev, slot).replace("**" + slot + "**", "");
        return s;
    }

    private String shortText(String s, int max) {
        if (s == null) return "";
        return s.length() <= max ? s : s.substring(0, Math.max(0, max - 1)) + "…";
    }

    private String periodLabel(String period) {
        if (period == null) return "全天";
        return switch (period) {
            case "morning" -> "上午";
            case "noon" -> "中午";
            case "afternoon" -> "下午";
            case "evening" -> "晚上";
            case "daytime_unspecified" -> "白天";
            case "unspecified" -> "全天";
            default -> period;
        };
    }
}
