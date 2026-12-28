package com.sanmao.backend;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/** SQLite 连接与初始化。每个请求使用独立连接，WAL + foreign_keys。 */
public final class Db {
    private static Path dbFile;
    private static Path schemaFile;

    private Db() {}

    public static synchronized void init(Path file) throws Exception {
        dbFile = file;
        Files.createDirectories(file.toAbsolutePath().getParent());
        schemaFile = AppConfig.home().resolve("database").resolve("schema.sql");
        if (!Files.exists(schemaFile)) {
            throw new IllegalStateException("找不到建表脚本: " + schemaFile + "（请设置 MMBOX_HOME 为仓库根目录）");
        }
        Class.forName("org.sqlite.JDBC");
        try (Connection c = DriverManager.getConnection("jdbc:sqlite:" + dbFile)) {
            try (Statement st = c.createStatement()) {
                st.execute("PRAGMA journal_mode = WAL");
                st.execute("PRAGMA foreign_keys = ON");
            }
            String sql = Files.readString(schemaFile, StandardCharsets.UTF_8);
            for (String statement : splitSql(sql)) {
                if (statement.isBlank()) continue;
                try (Statement st = c.createStatement()) {
                    st.executeUpdate(statement);
                }
            }
        }
    }

    private static List<String> splitSql(String sql) {
        StringBuilder clean = new StringBuilder();
        for (String line : sql.split("\\r?\\n")) {
            String t = line.trim();
            if (t.startsWith("--")) continue;
            clean.append(line).append('\n');
        }
        List<String> out = new ArrayList<>();
        for (String part : clean.toString().split(";")) {
            String s = part.trim();
            if (!s.isEmpty()) out.add(s);
        }
        return out;
    }

    public static Connection get() throws SQLException {
        if (dbFile == null) throw new SQLException("数据库尚未初始化");
        Connection c = DriverManager.getConnection("jdbc:sqlite:" + dbFile);
        try (Statement st = c.createStatement()) {
            st.execute("PRAGMA foreign_keys = ON");
            st.execute("PRAGMA busy_timeout = 5000");
        }
        return c;
    }

    public static Path file() {
        return dbFile;
    }

    public static Path schemaFile() {
        return schemaFile;
    }
}
