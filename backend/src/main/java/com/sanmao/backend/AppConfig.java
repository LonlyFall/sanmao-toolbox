package com.sanmao.backend;

import java.nio.file.Path;
import java.nio.file.Paths;
import java.time.ZoneId;

/** 后端配置：数据库路径与模型/工具网关默认地址，可用环境变量或 -Dmmbox.* 覆盖。 */
public final class AppConfig {
    public static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");

    private AppConfig() {}

    private static String value(String key, String fallback) {
        String prop = System.getProperty("mmbox." + key);
        if (prop != null && !prop.isBlank()) return prop.trim();
        String envKey = "MMBOX_" + key.toUpperCase().replace('.', '_').replace('-', '_');
        String env = System.getenv(envKey);
        if (env != null && !env.isBlank()) return env.trim();
        return fallback;
    }

    private static String env(String key, String fallback) {
        String v = System.getenv(key);
        return v != null && !v.isBlank() ? v.trim() : fallback;
    }

    public static Path home() {
        String h = value("home", System.getProperty("user.dir"));
        return Paths.get(h).toAbsolutePath().normalize();
    }

    public static Path databaseFile() {
        String db = value("database", null);
        if (db != null) return Paths.get(db).toAbsolutePath().normalize();
        return home().resolve("database").resolve("users.db");
    }

    public static String defaultModelBase() {
        return value("model.base", "http://127.0.0.1:1234").replaceAll("/+$", "");
    }

    public static String defaultModelName() {
        return value("model.name", "qwen3.5-9b");
    }

    public static String defaultGatewayBase() {
        return value("gateway.base", "http://127.0.0.1:7801").replaceAll("/+$", "");
    }

    public static String defaultCity() {
        return value("city", "广州");
    }

    /** 向量模型地址；留空代表沿用 modelBase（旧的 EMBED_BASE 环境变量也兼容）。 */
    public static String defaultEmbedBase() {
        String base = value("embed.base", "");
        if (base.isBlank()) base = env("EMBED_BASE", "");
        return base.replaceAll("/+$", "");
    }

    /** 向量模型名；旧 EMBED_MODEL 环境变量也兼容，未配置时使用本地 embedding 模型。 */
    public static String defaultEmbedModel() {
        String model = value("embed.model", "");
        if (model.isBlank()) model = env("EMBED_MODEL", "");
        if (model.isBlank()) model = "text-embedding-nomic-embed-text-v1.5";
        return model;
    }
}
