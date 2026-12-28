package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.net.http.HttpTimeoutException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 一句话待办解析：优先调用本地模型，失败/非法时退化为规则解析。输出 todo-parse-v0.1 结构。 */
public class ParseService {
    private static final DateTimeFormatter ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ssXXX");
    private static final Pattern PLACE_ACTION_PREFIX = Pattern.compile(
            "^(吃|喝|玩|看|买|取|拿|还|借|寄|送|办|做|聊|聚|逛|睡|洗|剪|理|跑步|散步|学习|复习|运动|上课|上班|开会|参加)");

    public ObjectNode parse(String inputText, Long userId, JsonNode requestLexicon) throws Exception {
        String text = inputText == null ? "" : inputText;
        if (text.trim().isEmpty()) throw new ApiException("INPUT_EMPTY", "先写一句要做的事");
        if (SecurityUtil.charLen(text) > 500) throw new ApiException("INPUT_TOO_LONG", "一句话最多 500 字");
        LocalDate today = LocalDate.now(AppConfig.ZONE);
        List<String[]> lexicon = lexiconTerms(userId, requestLexicon);
        List<Map<String, String>> kbHits = kbSnippets(userId, text);

        ObjectNode parse;
        try {
            parse = parseByModel(text, today, lexicon);
        } catch (Exception e) {
            parse = null;
        }
        if (parse == null) parse = parseByRules(text, today, lexicon);
        if (parse != null && !"ok".equals(parse.path("location").path("status").asText())) {
            enrichLocationFromKb(parse, text, kbHits);
        }
        return wrapSchema(text, today, parse);
    }

    private List<String[]> lexiconTerms(Long userId, JsonNode requestLexicon) {
        List<String[]> out = new ArrayList<>();
        try {
            if (userId != null) {
                LexiconService ls = App.lexicon();
                java.util.Map<String, Object> snap = ls.getLexicon(userId);
                Object entriesObj = snap.get("entries");
                if (entriesObj instanceof List<?> entries) {
                    for (Object o : entries) {
                        if (o instanceof java.util.Map<?, ?> e) {
                            out.add(new String[]{String.valueOf(e.get("term")), String.valueOf(e.get("meaning"))});
                        }
                    }
                }
            }
        } catch (Exception e) { /* ignore */ }
        if (requestLexicon != null) {
            JsonNode entries = requestLexicon.isArray() ? requestLexicon : requestLexicon.path("entries");
            if (entries.isArray()) {
                for (JsonNode e : entries) {
                    if (e.path("term").isTextual()) out.add(new String[]{e.path("term").asText(), e.path("meaning").asText("")});
                }
            }
        }
        return out;
    }

    /** 一句话建单时检索当前账号的知识库，把可能相关的片段交给模型作为地点/事项线索。 */
    private List<Map<String, String>> kbSnippets(Long userId, String text) {
        List<Map<String, String>> out = new ArrayList<>();
        if (userId == null || text == null || text.isBlank()) return out;
        try {
            // 没有知识库文档时不触发 embedding 请求，避免无谓延迟
            Map<String, Object> listed = App.kb().list(userId);
            Object docsObj = listed.get("documents");
            if (!(docsObj instanceof List<?> docs) || docs.isEmpty()) return out;
            ObjectNode query = Json.obj();
            query.put("query", text);
            query.put("topK", 6);
            Map<String, Object> r = App.kb().search(userId, query);
            Object hitsObj = r.get("hits");
            if (hitsObj instanceof List<?> hits) {
                for (Object o : hits) {
                    if (o instanceof Map<?, ?> h) {
                        Map<String, String> m = new LinkedHashMap<>();
                        m.put("title", h.get("title") == null ? "" : String.valueOf(h.get("title")));
                        m.put("seq", h.get("seq") == null ? "0" : String.valueOf(h.get("seq")));
                        m.put("text", h.get("text") == null ? "" : String.valueOf(h.get("text")));
                        out.add(m);
                    }
                }
            }
        } catch (Exception e) {
            // 知识库不可用不应影响一句话建单
        }
        return out;
    }

    /**
     * 主解析没有地点时，用知识库向量检索片段做一次针对性的地点消歧。
     * 只有模型明确给出依据（evidence）才填地点，否则保持 missing，避免臆造。
     */
    private void enrichLocationFromKb(ObjectNode parse, String text, List<Map<String, String>> kbHits) {
        if (kbHits == null || kbHits.isEmpty()) return;
        try {
            SettingsService.Settings s = App.settings().get();
            StringBuilder sys = new StringBuilder();
            sys.append("你是地点消歧助手。用户的话是：“").append(text).append("”。\n");
            sys.append("下面是用户知识库的向量检索片段（可能相关，仅供参考，不能编造不存在的内容）：\n");
            int i = 1;
            for (Map<String, String> h : kbHits) {
                int seq = 0;
                try { seq = Integer.parseInt(h.getOrDefault("seq", "0")); } catch (Exception ignore) {}
                sys.append("[").append(i++).append("]《").append(h.getOrDefault("title", "")).append("》第")
                        .append(seq + 1).append("段：").append(h.getOrDefault("text", "")).append("\n");
            }
            sys.append("请从片段中找出与用户需求相关的具体店名或地点，作为候选地点。可以结合常识判断品牌通常经营的品类；只要片段中出现相关店名或品牌即可作为候选。\n");
            sys.append("只输出一个 JSON：{\"location\":{\"status\":\"ok|missing\",\"value\":\"候选店名或地点或 null\",\"hit\":片段编号数字或 null},\"reason\":\"简短原因\"}。\n");
            sys.append("hit 是上面片段编号 [N] 中的数字（从 1 开始），不要自己写标题或段号；有合理候选就填 ok；完全没有相关店名或地点才填 missing。不要编造片段中不存在的店名。\n");

            Map<String, Object> body = new LinkedHashMap<>();
            body.put("model", s.modelName());
            List<Map<String, Object>> messages = new ArrayList<>();
            messages.add(Json.map("role", "system", "content", sys.toString()));
            messages.add(Json.map("role", "user", "content", "请判断"));
            body.put("messages", messages);
            body.put("temperature", 0);
            body.put("max_tokens", 300);
            body.put("stream", false);
            body.put("reasoning_effort", "none");
            body.put("chat_template_kwargs", Json.map("enable_thinking", false));

            HttpJson.Result res = HttpJson.post(s.modelBase() + "/v1/chat/completions", body, 20000);
            if (res.status() < 200 || res.status() >= 300) return;
            JsonNode root = Json.parse(res.body());
            String content = root.path("choices").path(0).path("message").path("content").asText("");
            JsonNode parsed = extractJson(content);
            if (parsed == null || !parsed.isObject()) return;
            JsonNode loc = parsed.path("location");
            if (!"ok".equals(loc.path("status").asText())) return;
            String value = loc.path("value").isTextual() ? loc.path("value").asText().trim() : "";
            int hit = loc.path("hit").isNumber() ? loc.path("hit").asInt(-1) : -1;
            if (value.isEmpty() || hit < 1 || hit > kbHits.size()) return;
            Map<String, String> chosen = kbHits.get(hit - 1);
            int seq = 0;
            try { seq = Integer.parseInt(chosen.getOrDefault("seq", "0")); } catch (Exception ignore) {}
            String evidence = "《" + chosen.getOrDefault("title", "") + "》第" + (seq + 1) + "段";
            ObjectNode outLoc = parse.putObject("location");
            outLoc.put("status", "ok");
            outLoc.put("value", value);
            outLoc.put("source", "unknown");
            outLoc.put("evidence", evidence);
        } catch (Exception e) {
            // 知识库地点消歧是尽力而为，失败不影响主解析结果
        }
    }

    private ObjectNode parseByModel(String text, LocalDate today, List<String[]> lexicon) throws Exception {
        SettingsService.Settings s = App.settings().get();
        StringBuilder sys = new StringBuilder();
        sys.append("你是中文待办解析器。今天是 ").append(today).append("（").append(weekdayCn(today)).append("），时区 Asia/Shanghai。\n")
                .append("把用户输入解析成 JSON，只输出一个 JSON 对象，不要代码块、不要解释。字段固定：\n")
                .append("{\"item\":{\"status\":\"ok|missing|ambiguous|unrecognized\",\"value\":\"事项或 null\"},")
                .append("\"time\":{\"status\":\"ok|missing|ambiguous|unrecognized\",\"expression\":\"时间原话或 null\",\"date\":\"YYYY-MM-DD 或 null\",\"time_start\":\"HH:mm 或 null\",\"time_end\":\"HH:mm 或 null\",\"need_clarification\":true|false,\"clarification_question\":\"需要追问的话或 null\"},")
                .append("\"location\":{\"status\":\"ok|missing|ambiguous|unrecognized\",\"value\":\"地点或 null\",\"source\":\"user_text|lexicon|unknown 或 null\",\"evidence\":\"依据或 null\"},")
                .append("\"overall_action\":\"create|clarify|reject\",\"confidence\":0到1的数字}\n")
                .append("规则：item 尽量取用户原话里的核心事项（保留原始说法）；date 只在能确定日期时填写，time_start 只在能确定具体钟点时填写（HH:mm）；")
                .append("只有日期没有钟点也可以 date+time_start=null；地点只填确实说出的地点；")
                .append("没听清用 reject；日期/时段有歧义用 clarify 并给 clarification_question。\n")
                .append("时间规则（严格按此）：\n")
                .append("- 有明确钟点（如明天上午9点、下午3点半）：time.status=ok，time_start 用 24 小时制 HH:mm，date 按原话换算。\n")
                .append("- 只有模糊时段（凌晨/清晨/早上/上午/中午/午后/下午/傍晚/晚上/夜里/夜晚/晚间，或只说今晚/明晚/明早）而没有具体钟点：time.status=ambiguous，time_start/time_end=null，date 仍要按原话填；overall_action=clarify，time.need_clarification=true，time.clarification_question 追问具体几点（例如“具体几点？”。\n")
                .append("- 只有日期、没有时段和钟点（如明天去银行）：time.status=ok，date 填换算后的日期，time_start/time_end=null。\n")
                .append("- 完全没说时间：time.status=missing，expression/date/time_start/time_end 都为 null，is_relative=false。\n")
                .append("- 没说日期但说了具体钟点（如9点去开会）：date=null，time.status=ambiguous，need_clarification=true，追问具体哪一天，overall_action=clarify。\n");
        if (!lexicon.isEmpty()) {
            sys.append("可用地点词典（词条=含义）：");
            int n = 0;
            for (String[] e : lexicon) {
                if (n++ >= 80) break;
                sys.append(e[0]).append("=").append(e[1]).append("；");
            }
            sys.append("\n");
        }
        String user = "待办原话：" + text;

        java.util.Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("model", s.modelName());
        List<java.util.Map<String, Object>> messages = new ArrayList<>();
        messages.add(Json.map("role", "system", "content", sys.toString()));
        messages.add(Json.map("role", "user", "content", user));
        body.put("messages", messages);
        body.put("temperature", 0);
        body.put("max_tokens", 700);
        body.put("stream", false);
        body.put("reasoning_effort", "none");
        body.put("chat_template_kwargs", Json.map("enable_thinking", false));

        HttpJson.Result res = HttpJson.post(s.modelBase() + "/v1/chat/completions", body, 30000);
        if (res.status() < 200 || res.status() >= 300) return null;
        JsonNode root = Json.parse(res.body());
        String content = root.path("choices").path(0).path("message").path("content").asText("");
        JsonNode parsed = extractJson(content);
        if (parsed == null || !parsed.isObject()) return null;
        ObjectNode p = (ObjectNode) parsed;
        if (p.has("parse") && p.path("parse").isObject()) p = (ObjectNode) p.path("parse");
        return normalizeModelParse(p, text, today);
    }

    private JsonNode extractJson(String content) {
        if (content == null) return null;
        String s = content.trim();
        if (s.startsWith("```")) {
            int nl = s.indexOf('\n');
            if (nl >= 0) s = s.substring(nl + 1);
            int end = s.lastIndexOf("```");
            if (end >= 0) s = s.substring(0, end);
        }
        int first = s.indexOf('{');
        int last = s.lastIndexOf('}');
        if (first < 0 || last <= first) return null;
        try { return Json.parse(s.substring(first, last + 1)); } catch (Exception e) { return null; }
    }

    private ObjectNode normalizeModelParse(ObjectNode p, String originalText, LocalDate today) {
        try {
            String action = p.path("overall_action").asText("");
            if (!List.of("create", "clarify", "reject").contains(action)) return null;
            String itemStatus = p.path("item").path("status").asText("missing");
            String itemValue = p.path("item").path("value").isTextual() ? p.path("item").path("value").asText() : null;
            if (!List.of("ok", "missing", "ambiguous", "unrecognized").contains(itemStatus)) return null;
            String timeStatus = p.path("time").path("status").asText("missing");
            if (!List.of("ok", "missing", "ambiguous", "unrecognized").contains(timeStatus)) return null;
            String date = p.path("time").path("date").isTextual() ? p.path("time").path("date").asText() : null;
            if (date != null && !date.matches("\\d{4}-\\d{2}-\\d{2}")) date = null;
            String timeStart = p.path("time").path("time_start").isTextual() ? p.path("time").path("time_start").asText() : null;
            if (timeStart != null && !timeStart.matches("([01]\\d|2[0-3]):[0-5]\\d")) timeStart = null;
            String expr = p.path("time").path("expression").isTextual() ? p.path("time").path("expression").asText() : null;
            boolean needClarify = p.path("time").path("need_clarification").asBoolean(false);
            String question = p.path("time").path("clarification_question").isTextual() ? p.path("time").path("clarification_question").asText() : null;
            String locStatus = p.path("location").path("status").asText("missing");
            if (!List.of("ok", "missing", "ambiguous", "unrecognized").contains(locStatus)) return null;
            String locValue = p.path("location").path("value").isTextual() ? p.path("location").path("value").asText() : null;
            String locSource = p.path("location").path("source").isTextual() ? p.path("location").path("source").asText() : null;
            String locEvidence = p.path("location").path("evidence").isTextual() ? p.path("location").path("evidence").asText() : null;
            if (locSource == null || !List.of("user_text", "lexicon", "unknown").contains(locSource)) locSource = null;
            if (!"ok".equals(locStatus)) locValue = null;
            if ("ok".equals(locStatus) && (locValue == null || locValue.isBlank())) locStatus = "missing";
            if ("create".equals(action) && ("ok".equals(itemStatus) == false || itemValue == null || itemValue.isBlank())) {
                // 模型说 create 却没事项，退化为整体原话作为事项
                itemStatus = "ok";
                itemValue = originalText.trim();
            }
            boolean statusAmbiguous = "ambiguous".equals(timeStatus) || "ambiguous".equals(locStatus)
                    || "ambiguous".equals(itemStatus) || "missing".equals(itemStatus) || "unrecognized".equals(itemStatus);
            if (!"reject".equals(action) && ("clarify".equals(action) || statusAmbiguous)) {
                action = "clarify";
                needClarify = true;
                if (question == null || question.isBlank()) {
                    if ("ambiguous".equals(timeStatus)) question = (timeStart != null && date == null) ? "具体哪一天？" : "具体几点？";
                    else if ("ambiguous".equals(locStatus)) question = "具体是哪个地点？";
                    else question = "能再具体说一点吗？";
                }
            } else {
                needClarify = false;
                question = null;
            }
            if ("reject".equals(action)) {
                needClarify = false;
                question = null;
            }
            double conf = p.path("confidence").isNumber() ? p.path("confidence").asDouble() : 0.75;
            conf = Math.max(0, Math.min(1, conf));

            ObjectNode out = Json.obj();
            out.put("overall_action", action);
            out.put("confidence", conf);
            ObjectNode item = out.putObject("item");
            item.put("status", itemStatus);
            if (itemValue != null) item.put("value", itemValue); else item.putNull("value");
            ObjectNode time = out.putObject("time");
            time.put("status", timeStatus);
            if (expr != null) time.put("expression", expr); else time.putNull("expression");
            if (date != null) time.put("date", date); else time.putNull("date");
            if (timeStart != null) time.put("time_start", timeStart); else time.putNull("time_start");
            time.putNull("time_end");
            time.put("is_relative", expr != null && expr.matches(".*(今天|明天|明早|明晚|后天|大后天|周|星期|礼拜).*"));
            time.put("need_clarification", needClarify);
            if (question != null) time.put("clarification_question", question); else time.putNull("clarification_question");
            ObjectNode loc = out.putObject("location");
            loc.put("status", locStatus);
            if (locValue != null) loc.put("value", locValue); else loc.putNull("value");
            if (locSource != null) loc.put("source", locSource); else loc.putNull("source");
            if (locEvidence != null) loc.put("evidence", locEvidence); else loc.putNull("evidence");
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    /* ---------------- 规则解析（模型不可用时的兜底） ---------------- */

    private ObjectNode parseByRules(String text, LocalDate today, List<String[]> lexicon) {
        ObjectNode out = Json.obj();
        String raw = text.trim();
        String itemValue = raw;
        String itemStatus = "ok";
        LocalDate date = null;
        String timeStart = null;
        String timeExpr = null;
        boolean clarify = false;
        String question = null;

        // 日期
        String explicitDate = null;
        Integer dayOffset = null;
        Matcher md = Pattern.compile("(\\d{1,2})月(\\d{1,2})[日号]").matcher(raw);
        if (md.find()) {
            try {
                date = LocalDate.of(today.getYear(), Integer.parseInt(md.group(1)), Integer.parseInt(md.group(2)));
                explicitDate = md.group(0);
            } catch (Exception e) { date = null; }
        }
        if (date == null) {
            String[] words = {"大后天", "三天后", "后天", "明天", "明早", "明晚", "明日", "今天", "今晚", "今日"};
            int[] offsets = {3, 3, 2, 1, 1, 1, 1, 0, 0, 0};
            for (int i = 0; i < words.length; i++) {
                if (raw.contains(words[i])) { dayOffset = offsets[i]; explicitDate = words[i]; date = today.plusDays(dayOffset); break; }
            }
        }
        if (date == null && raw.contains("周末")) {
            clarify = true;
            question = "你是指周六还是周日？";
            explicitDate = "周末";
        }
        if (date == null && !clarify) {
            Matcher wd = Pattern.compile("(?:周|星期|礼拜)([一二三四五六日天])").matcher(raw);
            if (wd.find()) {
                int idx = "一二三四五六日天".indexOf(wd.group(1));
                int target = idx <= 5 ? idx + 1 : 7;
                int delta = (target - today.getDayOfWeek().getValue() + 7) % 7;
                date = today.plusDays(delta);
                explicitDate = wd.group(0);
            }
        }
        // 时间
        Matcher hm = Pattern.compile("(\\d{1,2})[:：](\\d{2})").matcher(raw);
        if (hm.find()) {
            int h = Math.min(23, Integer.parseInt(hm.group(1)));
            int m = Math.min(59, Integer.parseInt(hm.group(2)));
            timeStart = String.format("%02d:%02d", h, m);
            timeExpr = hm.group(0);
        } else {
            Matcher tm = Pattern.compile("(凌晨|清晨|早上|上午|中午|下午|午后|傍晚|晚上|今晚|明早|明晚)?\\s*([零一二两三四五六七八九十\\d]{1,3})\\s*点\\s*(半|[零一二两三四五六七八九十\\d]{1,3}\\s*分?)?").matcher(raw);
            if (tm.find()) {
                int h = parseCnNumber(tm.group(2));
                int m = 0;
                String suffix = tm.group(3);
                if (suffix != null && !suffix.isBlank()) {
                    if (suffix.startsWith("半")) m = 30;
                    else m = parseCnNumber(suffix.replace("分", "").trim());
                }
                String period = tm.group(1) == null ? "" : tm.group(1);
                if ((period.contains("下午") || period.contains("午后") || period.contains("傍晚") || period.contains("晚上") || period.contains("今晚") || period.contains("明晚")) && h < 12) h += 12;
                if (period.contains("凌晨") && h == 12) h = 0;
                if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
                    timeStart = String.format("%02d:%02d", h, m);
                    timeExpr = tm.group(0).trim();
                }
            }
        }
        // 只有模糊时段（明天中午/明天上午等）而没有具体钟点时，按契约应追问几点
        String periodWord = null;
        if (timeStart == null) {
            Matcher pw = Pattern.compile("(凌晨|清晨|早上|早晨|上午|中午|午后|下午|傍晚|晚上|夜里|夜晚|晚间|明早|今早|明晚|今晚)").matcher(raw);
            if (pw.find()) periodWord = pw.group(1);
        }
        if (date == null && (timeStart != null || periodWord != null)) {
            clarify = true;
            if (question == null || question.isBlank()) question = "具体哪一天？";
        } else if (date != null && timeStart == null && periodWord != null) {
            clarify = true;
            if (question == null || question.isBlank()) question = "具体几点？";
        }
        if (timeStart == null && periodWord != null) {
            StringBuilder te = new StringBuilder();
            if (explicitDate != null && !explicitDate.contains(periodWord)) te.append(explicitDate);
            te.append(periodWord);
            timeExpr = te.toString();
        } else if (explicitDate != null) {
            timeExpr = explicitDate + (timeExpr != null ? " " + timeExpr : "");
        }

        // 地点：词典优先，其次 去/到/前往 + … 并裁掉动作尾巴
        String place = null;
        String locSource = null;
        String bestTerm = null;
        for (String[] e : lexicon) {
            if (e[0] != null && !e[0].isBlank() && raw.contains(e[0]) && (bestTerm == null || e[0].length() > bestTerm.length())) {
                bestTerm = e[0];
                place = e[0];
                locSource = "lexicon";
            }
        }
        if (place == null) {
            Matcher pm = Pattern.compile("(?:去|到|前往|赴|赶往)([^，。；！？\\s]{2,20})").matcher(raw);
            if (pm.find()) {
                String cand = pm.group(1);
                String[] cuts = {"还书", "看书", "跑步", "散步", "吃饭", "上课", "开会", "取", "买", "看", "办", "参加", "玩", "学习", "复习", "吃", "喝"};
                int cut = cand.length();
                for (String c : cuts) {
                    int i = cand.indexOf(c);
                    if (i >= 2 && i < cut) cut = i;
                }
                String p = cand.substring(0, cut).trim();
                if (p.length() >= 2 && !p.matches(".*(吃饭|睡觉|跑步|学习|复习|买|取).*")
                        && !PLACE_ACTION_PREFIX.matcher(p).find()) {
                    place = p;
                    locSource = "user_text";
                }
            }
        }

        String action = clarify ? "clarify" : (itemStatus.equals("ok") ? "create" : "reject");
        out.put("overall_action", action);
        out.put("confidence", 0.65);
        ObjectNode item = out.putObject("item");
        item.put("status", itemStatus);
        if ("ok".equals(itemStatus)) item.put("value", itemValue); else item.putNull("value");
        ObjectNode time = out.putObject("time");
        boolean hasTime = date != null || timeStart != null || timeExpr != null;
        String ruleTimeStatus = (clarify && (periodWord != null || timeStart != null)) ? "ambiguous" : (hasTime ? "ok" : "missing");
        time.put("status", ruleTimeStatus);
        if (timeExpr != null) time.put("expression", timeExpr); else time.putNull("expression");
        if (date != null) time.put("date", date.toString()); else time.putNull("date");
        if (timeStart != null) time.put("time_start", timeStart); else time.putNull("time_start");
        time.putNull("time_end");
        time.put("is_relative", explicitDate != null && explicitDate.matches(".*(今天|明天|明早|明晚|后天|大后天|三天后|周末|周|星期|礼拜).*"));
        time.put("need_clarification", clarify);
        if (question != null) time.put("clarification_question", question); else time.putNull("clarification_question");
        ObjectNode loc = out.putObject("location");
        loc.put("status", place != null ? "ok" : "missing");
        if (place != null) loc.put("value", place); else loc.putNull("value");
        if (locSource != null) loc.put("source", locSource); else loc.putNull("source");
        return out;
    }

    private int parseCnNumber(String s) {
        if (s == null) return -1;
        String t = s.trim();
        if (t.matches("\\d+")) {
            try { return Integer.parseInt(t); } catch (Exception e) { return -1; }
        }
        int ten = t.indexOf('十');
        if (ten >= 0) {
            int tens = ten == 0 ? 1 : cnDigit(t.charAt(0));
            int ones = ten == t.length() - 1 ? 0 : cnDigit(t.charAt(ten + 1));
            return tens * 10 + ones;
        }
        return cnDigit(t.charAt(0));
    }

    private int cnDigit(char c) {
        return switch (c) {
            case '零' -> 0;
            case '一' -> 1;
            case '二', '两' -> 2;
            case '三' -> 3;
            case '四' -> 4;
            case '五' -> 5;
            case '六' -> 6;
            case '七' -> 7;
            case '八' -> 8;
            case '九' -> 9;
            default -> -1;
        };
    }

    private ObjectNode wrapSchema(String text, LocalDate today, ObjectNode parse) {
        ObjectNode root = Json.obj();
        root.put("schema_version", "todo-parse-v0.1");
        root.put("input_text", text);
        root.put("reference_now", OffsetDateTime.now(AppConfig.ZONE).format(ISO));
        root.put("timezone", "Asia/Shanghai");
        root.set("parse", parse);
        return root;
    }

    private String weekdayCn(LocalDate date) {
        return switch (date.getDayOfWeek()) {
            case MONDAY -> "周一";
            case TUESDAY -> "周二";
            case WEDNESDAY -> "周三";
            case THURSDAY -> "周四";
            case FRIDAY -> "周五";
            case SATURDAY -> "周六";
            case SUNDAY -> "周日";
        };
    }
}
