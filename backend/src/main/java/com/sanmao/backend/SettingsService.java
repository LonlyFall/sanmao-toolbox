package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.LinkedHashMap;
import java.util.Map;

/** 后端连接设置（模型、工具网关、城市、向量模型），存放在 app_settings 表。 */
public class SettingsService {

    public record Settings(String modelBase, String modelName, String gatewayBase, String city,
                           String embedBase, String embedModel) {
        public Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("modelBase", modelBase);
            m.put("modelName", modelName);
            m.put("gatewayBase", gatewayBase);
            m.put("city", city);
            m.put("embedBase", embedBase);
            m.put("embedModel", embedModel);
            return m;
        }

        /** 向量服务地址留空时沿用模型地址；知识库上传/检索都用这个地址的 /v1/embeddings。 */
        public String effectiveEmbedBase() {
            return embedBase == null || embedBase.isBlank() ? modelBase : embedBase;
        }

        /** 向量模型名为空表示关闭向量检索（只走关键词）。 */
        public boolean embedEnabled() {
            return embedModel != null && !embedModel.isBlank();
        }
    }

    public void initDefaults() throws Exception {
        Map<String, String> defaults = new LinkedHashMap<>();
        defaults.put("modelBase", AppConfig.defaultModelBase());
        defaults.put("modelName", AppConfig.defaultModelName());
        defaults.put("gatewayBase", AppConfig.defaultGatewayBase());
        defaults.put("city", AppConfig.defaultCity());
        defaults.put("embedBase", AppConfig.defaultEmbedBase());
        defaults.put("embedModel", AppConfig.defaultEmbedModel());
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
        values.put("embedBase", AppConfig.defaultEmbedBase());
        values.put("embedModel", AppConfig.defaultEmbedModel());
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
                values.get("city"),
                values.get("embedBase").replaceAll("/+$", ""),
                values.get("embedModel")
        );
    }

    public Settings update(JsonNode body) throws Exception {
        Settings cur = get();
        String modelBase = body != null && body.has("modelBase") ? Json.text(body, "modelBase", cur.modelBase()).trim() : cur.modelBase();
        String modelName = body != null && body.has("modelName") ? Json.text(body, "modelName", cur.modelName()).trim() : cur.modelName();
        String gatewayBase = body != null && body.has("gatewayBase") ? Json.text(body, "gatewayBase", cur.gatewayBase()).trim() : cur.gatewayBase();
        String city = body != null && body.has("city") ? Json.text(body, "city", cur.city()).trim() : cur.city();
        String embedBase = body != null && body.has("embedBase") ? Json.text(body, "embedBase", cur.embedBase()).trim() : cur.embedBase();
        String embedModel = body != null && body.has("embedModel") ? Json.text(body, "embedModel", cur.embedModel()).trim() : cur.embedModel();

        if (!modelBase.matches("^https?://.+")) throw new ApiException("BAD_REQUEST", "模型服务地址要以 http:// 开头");
        if (!gatewayBase.matches("^https?://.+")) throw new ApiException("BAD_REQUEST", "工具网关地址要以 http:// 开头");
        if (!embedBase.isEmpty() && !embedBase.matches("^https?://.+")) throw new ApiException("BAD_REQUEST", "向量模型地址要以 http:// 开头，或留空沿用模型地址");
        if (modelName.isEmpty()) throw new ApiException("BAD_REQUEST", "模型名不能为空");
        if (city.isEmpty()) city = "广州";
        modelBase = modelBase.replaceAll("/+$", "");
        gatewayBase = gatewayBase.replaceAll("/+$", "");
        embedBase = embedBase.replaceAll("/+$", "");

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
                values.put("embedBase", embedBase);
                values.put("embedModel", embedModel);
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
        return new Settings(modelBase, modelName, gatewayBase, city, embedBase, embedModel);
    }
}
