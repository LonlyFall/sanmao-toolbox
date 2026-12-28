package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.util.Map;

public final class Json {
    public static final ObjectMapper MAPPER = new ObjectMapper();

    private Json() {}

    public static ObjectNode obj() {
        return MAPPER.createObjectNode();
    }

    public static ArrayNode arr() {
        return MAPPER.createArrayNode();
    }

    public static JsonNode parse(String text) throws IOException {
        return MAPPER.readTree(text == null || text.isBlank() ? "{}" : text);
    }

    public static String write(Object value) {
        try {
            return MAPPER.writeValueAsString(value);
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    public static ObjectNode error(String code, String message, Object details, boolean retryable) {
        ObjectNode root = obj();
        root.put("ok", false);
        ObjectNode err = root.putObject("error");
        err.put("code", code == null ? "INTERNAL" : code);
        err.put("message", message == null ? "服务出错了" : message);
        err.put("retryable", retryable);
        if (details != null) err.set("details", MAPPER.valueToTree(details));
        return root;
    }

    public static ObjectNode ok() {
        ObjectNode root = obj();
        root.put("ok", true);
        return root;
    }

    public static String text(JsonNode node, String field, String fallback) {
        if (node == null || !node.has(field) || node.get(field).isNull()) return fallback;
        JsonNode v = node.get(field);
        return v.isTextual() ? v.asText() : String.valueOf(v.asText());
    }

    public static String trimText(JsonNode node, String field, String fallback) {
        String s = text(node, field, fallback);
        return s == null ? null : s.trim();
    }

    public static Long longOrNull(JsonNode node, String field) {
        if (node == null || !node.has(field) || node.get(field).isNull()) return null;
        JsonNode v = node.get(field);
        if (v.isNumber()) return v.asLong();
        if (v.isTextual()) {
            try { return Long.parseLong(v.asText().trim()); } catch (Exception e) { return null; }
        }
        return null;
    }

    public static Map<String, Object> map(Object... kv) {
        java.util.LinkedHashMap<String, Object> m = new java.util.LinkedHashMap<>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }
}
