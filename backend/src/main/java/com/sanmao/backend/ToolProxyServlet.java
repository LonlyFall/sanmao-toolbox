package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.util.Map;

/**
 * 工具代理与移动端兼容入口：
 *   - /tools/get_weather       转发到 Node 工具网关（天气）
 *   - /v1/todo/parse           Java 解析服务（移动 App 兼容）
 *   - /api/location/nearby     登录校验后转发到工具网关（附近场所）
 */
@WebServlet(urlPatterns = {"/tools/get_weather", "/tools/location/nearby", "/v1/todo/parse", "/api/location/nearby"})
public class ToolProxyServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if ("/api/location/nearby".equals(path)) {
                requireUser(req);
                String query = req.getQueryString();
                String url = App.settings().get().gatewayBase() + "/tools/location/nearby" + (query == null || query.isBlank() ? "" : "?" + query);
                try {
                    HttpJson.Result r = HttpJson.get(url, 10000);
                    JsonNode node = r.json();
                    send(resp, r.status(), node);
                } catch (Exception e) {
                    send(resp, 502, Json.error("POI_UNAVAILABLE", "暂时无法获取附近场所，可手填或选择常用地点", null, true));
                }
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if ("/v1/todo/parse".equals(path)) {
                ObjectNode body = readBody(req);
                String input = Json.text(body, "input_text", "");
                Long userId = null;
                String token = bearer(req);
                if (!token.isBlank()) {
                    Map<String, Object> user = App.auth().userByToken(token);
                    if (user != null) userId = uid(user);
                }
                ObjectNode schema = App.parse().parse(input, userId, body.get("lexicon"));
                send(resp, 200, schema);
                return;
            }
            if ("/tools/get_weather".equals(path)) {
                ObjectNode body = readBody(req);
                String url = App.settings().get().gatewayBase() + "/tools/get_weather";
                try {
                    HttpJson.Result r = HttpJson.post(url, body, 15000);
                    send(resp, r.status(), r.json());
                } catch (Exception e) {
                    send(resp, 502, Json.error("UPSTREAM_ERROR", "天气工具暂时不可用", null, true));
                }
                return;
            }
            if ("/tools/location/nearby".equals(path)) {
                send(resp, 404, Json.error("NOT_FOUND", "接口不存在", null, false));
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }
}
