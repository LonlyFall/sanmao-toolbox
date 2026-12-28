package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Map;

/** Servlet 公共层：统一 JSON 读写、Bearer 鉴权与业务错误格式。 */
public abstract class BaseServlet extends HttpServlet {
    @FunctionalInterface
    protected interface Action {
        void run() throws Exception;
    }

    protected void handle(HttpServletRequest req, HttpServletResponse resp, Action action) {
        try {
            action.run();
        } catch (ApiException e) {
            send(resp, 200, Json.error(e.code, e.getMessage(), e.details, e.retryable));
        } catch (Exception e) {
            log("unexpected error", e);
            send(resp, 500, Json.error("INTERNAL", "服务出错了，稍后再试", null, false));
        }
    }

    protected ObjectNode readBody(HttpServletRequest req) throws Exception {
        String text = new String(req.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        if (text.isBlank()) return Json.obj();
        JsonNode node = Json.parse(text);
        if (node == null || !node.isObject()) throw new ApiException("BAD_REQUEST", "请求体必须是 JSON 对象");
        return (ObjectNode) node;
    }

    protected String bearer(HttpServletRequest req) {
        String h = req.getHeader("Authorization");
        if (h == null) return "";
        String s = h.trim();
        if (s.regionMatches(true, 0, "Bearer ", 0, 7)) return s.substring(7).trim();
        return s;
    }

    /** 返回当前登录用户（公开字段 Map）；未登录抛 UNAUTHORIZED。 */
    protected Map<String, Object> requireUser(HttpServletRequest req) throws Exception {
        String token = bearer(req);
        Map<String, Object> user = App.auth().userByToken(token);
        if (user == null) throw new ApiException("UNAUTHORIZED", "请先登录");
        return user;
    }

    protected long uid(Map<String, Object> user) {
        return ((Number) user.get("id")).longValue();
    }

    protected void ok(HttpServletResponse resp, Object body) throws IOException {
        send(resp, 200, body);
    }

    protected void send(HttpServletResponse resp, int status, Object body) {
        try {
            byte[] bytes = Json.write(body).getBytes(StandardCharsets.UTF_8);
            resp.setStatus(status);
            resp.setCharacterEncoding("UTF-8");
            resp.setContentType("application/json; charset=utf-8");
            resp.setContentLength(bytes.length);
            resp.getOutputStream().write(bytes);
        } catch (IOException e) {
            // 客户端断开时忽略
        }
    }

    protected String pathAfter(HttpServletRequest req, String prefix) {
        String path = req.getPathInfo();
        if (path == null) {
            String uri = req.getRequestURI();
            int i = uri.indexOf(prefix);
            if (i >= 0) path = uri.substring(i + prefix.length());
        }
        if (path == null) return "";
        return path.replaceAll("^/+", "");
    }

    /** 去掉 context path 的路径，例如 /api/lexicon/entries/lx_1 */
    protected String requestPath(HttpServletRequest req) {
        String uri = req.getRequestURI();
        String ctx = req.getContextPath();
        return ctx != null && !ctx.isEmpty() ? uri.substring(ctx.length()) : uri;
    }

    protected String decodePath(String s) {
        try {
            return java.net.URLDecoder.decode(s, StandardCharsets.UTF_8);
        } catch (Exception e) {
            return s;
        }
    }
}
