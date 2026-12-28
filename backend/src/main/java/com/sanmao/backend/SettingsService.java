package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.LinkedHashMap;
import java.util.Map;

/** 后端连接设置（模型地址、模型名、工具网关地址、城市），存放在 app_settings 表。 */
public class SettingsService {

    public record Settings(String modelBase, String modelName, String gatewayBase, String city) {
        public Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("modelBase", modelBase);
            m.put("modelName", modelName);
            m.put("gatewayBase", gatewayBase);
            m.put("city", city);
            return m;
        }
    }

    public void initDefaults() throws Exception {
        Map<String, String> defaults = new LinkedHashMap<>();
        defaults.put("modelBase", AppConfig.defaultModelBase());
        defaults.put("modelName", AppConfig.defaultModelName());
        defaults.put("gatewayBase", AppConfig.defaultGatewayBase());
        defaults.put("city", AppConfig.defaultCity());
        long now = System.currentTimeMillis();
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement(
                     "INSERT OR IGNORE INTO app_settings(key, value, updated_at) VALUES (?, ?, ?)")) {
            for (Map.Entry<String, String> e : defaults.entrySet()) {
                ps.setString(1, e.getKey());
                ps.setString(2, e.getValue());
                ps.setLong(3, now);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    public Settings get() {
        Map<String, String> values = new LinkedHashMap<>();
        values.put("modelBase", AppConfig.defaultModelBase());
        values.put("modelName", AppConfig.defaultModelName());
        values.put("gatewayBase", AppConfig.defaultGatewayBase());
        values.put("city", AppConfig.defaultCity());
        try (Connection c = Db.get();
             PreparedStatement ps = c.prepareStatement("SELECT key, value FROM app_settings")) {
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    if (rs.getString(1) != null && rs.getString(2) != null) {
                        values.put(rs.getString(1), rs.getString(2));
                    }
                }
            }
        } catch (Exception e) {
            // 读取失败时使用环境默认值
        }
        return new Settings(
                values.get("modelBase").replaceAll("/+$", ""),
                values.get("modelName"),
                values.get("gatewayBase").replaceAll("/+$", ""),
                values.get("city")
        );
    }

    public Settings update(JsonNode body) throws Exception {
        Settings cur = get();
        String modelBase = body != null && body.has("modelBase") ? Json.text(body, "modelBase", cur.modelBase()).trim() : cur.modelBase();
        String modelName = body != null && body.has("modelName") ? Json.text(body, "modelName", cur.modelName()).trim() : cur.modelName();
        String gatewayBase = body != null && body.has("gatewayBase") ? Json.text(body, "gatewayBase", cur.gatewayBase()).trim() : cur.gatewayBase();
        String city = body != null && body.has("city") ? Json.text(body, "city", cur.city()).trim() : cur.city();

        if (!modelBase.matches("^https?://.+")) throw new ApiException("BAD_REQUEST", "模型服务地址要以 http:// 开头");
        if (!gatewayBase.matches("^https?://.+")) throw new ApiException("BAD_REQUEST", "工具网关地址要以 http:// 开头");
        if (modelName.isEmpty()) throw new ApiException("BAD_REQUEST", "模型名不能为空");
        if (city.isEmpty()) city = "广州";
        modelBase = modelBase.replaceAll("/+$", "");
        gatewayBase = gatewayBase.replaceAll("/+$", "");

        long now = System.currentTimeMillis();
        try (Connection c = Db.get()) {
            c.setAutoCommit(false);
            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO app_settings(key, value, updated_at) VALUES (?, ?, ?) " +
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")) {
                Map<String, String> values = new LinkedHashMap<>();
                values.put("modelBase", modelBase);
                values.put("modelName", modelName);
                values.put("gatewayBase", gatewayBase);
                values.put("city", city);
                for (Map.Entry<String, String> e : values.entrySet()) {
                    ps.setString(1, e.getKey());
                    ps.setString(2, e.getValue());
                    ps.setLong(3, now);
                    ps.addBatch();
                }
                ps.executeBatch();
            }
            c.commit();
        }
        return new Settings(modelBase, modelName, gatewayBase, city);
    }
}
