package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;

import java.net.http.HttpTimeoutException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** 连通性自检：Java 后端直接探测 LM Studio 与 Node 工具网关。 */
public class ConnectivityService {
    private final SettingsService settingsService;

    public ConnectivityService(SettingsService settingsService) {
        this.settingsService = settingsService;
    }

    public Map<String, Object> report() {
        SettingsService.Settings s = settingsService.get();
        Map<String, Object> model = probeModel(s);
        Map<String, Object> gateway = probeGateway(s);
        boolean ok = "ok".equals(model.get("kind")) && "ok".equals(gateway.get("kind"));
        String advice = advice(ok, String.valueOf(model.get("kind")), String.valueOf(gateway.get("kind")), s);
        return Json.map("ok", ok, "model", model, "gateway", gateway, "advice", advice,
                "headline", ok ? "都通了" : "有问题，按建议处理");
    }

    private String advice(boolean ok, String mk, String gk, SettingsService.Settings s) {
        if (ok) return "模型和工具网关都通了，可以正常生成建议。";
        if ("no_model".equals(mk)) return "电脑网络是通的，但模型没加载或模型名不对；请在 LM Studio 加载 " + s.modelName() + "，确认端口 1234。";
        if ("not_service".equals(mk)) return "模型地址能连上，但不像 LM Studio 服务；检查模型地址和端口。";
        if ("no_model".equals(gk) || "not_ready".equals(gk)) return "模型可用，但工具网关没就绪；请启动 backend/tool-gateway。";
        if ("not_service".equals(gk)) return "工具网关地址能连上，但不像工具网关；检查端口 7801。";
        if ("timeout".equals(mk) || "timeout".equals(gk)) return "请求超时；检查本机服务是否启动、地址和端口是否正确。";
        if ("unreachable".equals(mk) && "unreachable".equals(gk)) return "连不上本机模型和工具网关；请确认 LM Studio（1234）与工具网关（7801）已启动。";
        if ("unreachable".equals(mk)) return "连不上模型服务；检查 modelBase（默认 http://127.0.0.1:1234）。";
        if ("unreachable".equals(gk)) return "连不上工具网关；检查 gatewayBase（默认 http://127.0.0.1:7801）。";
        return "至少有一项没通，按上面的状态逐项排查。";
    }

    private Map<String, Object> probeModel(SettingsService.Settings s) {
        long started = System.currentTimeMillis();
        try {
            HttpJson.Result r = HttpJson.get(s.modelBase() + "/v1/models", 6000);
            long ms = System.currentTimeMillis() - started;
            if (r.status() == 404) return kind("not_service", "地址通了，但不是模型服务（/v1/models 404）", ms);
            if (r.status() == 503) return kind("no_model", "模型服务在线，但模型没加载", ms);
            if (r.status() < 200 || r.status() >= 300) return kind("http_error", "模型服务返回 HTTP " + r.status(), ms);
            JsonNode data = r.json().path("data");
            List<String> ids = new ArrayList<>();
            if (data.isArray()) for (JsonNode m : data) if (m.path("id").isTextual()) ids.add(m.path("id").asText());
            if (ids.isEmpty()) return kind("no_model", "电脑连上了，但模型列表是空的", ms);
            if (!s.modelName().isBlank() && !ids.contains(s.modelName())) return kind("no_model", "连上了，但没有模型 " + s.modelName(), ms);
            return kind("ok", "模型 " + (s.modelName().isBlank() ? ids.get(0) : s.modelName()) + " 可用", ms);
        } catch (HttpTimeoutException e) {
            return kind("timeout", "请求超时，先确认模型服务已启动", System.currentTimeMillis() - started);
        } catch (Exception e) {
            return kind("unreachable", "连不上，端口可能没开或地址不对", System.currentTimeMillis() - started);
        }
    }

    private Map<String, Object> probeGateway(SettingsService.Settings s) {
        long started = System.currentTimeMillis();
        try {
            HttpJson.Result r = HttpJson.get(s.gatewayBase() + "/health", 6000);
            long ms = System.currentTimeMillis() - started;
            if (r.status() == 404) return kind("not_service", "地址通了，但不是工具网关（/health 404）", ms);
            if (r.status() == 503) return kind("not_ready", "工具网关在线，但还没就绪", ms);
            if (r.status() < 200 || r.status() >= 300) return kind("http_error", "工具网关返回 HTTP " + r.status(), ms);
            JsonNode h = r.json();
            if (h.path("ok").asBoolean(false)) return kind("ok", "网关可用", ms);
            return kind("not_ready", "网关返回了，但状态不是 ok", ms);
        } catch (HttpTimeoutException e) {
            return kind("timeout", "请求超时，先确认工具网关已启动", System.currentTimeMillis() - started);
        } catch (Exception e) {
            return kind("unreachable", "连不上，端口可能没开或地址不对", System.currentTimeMillis() - started);
        }
    }

    private Map<String, Object> kind(String kind, String detail, long ms) {
        return Json.map("kind", kind, "detail", detail, "latencyMs", ms);
    }
}
