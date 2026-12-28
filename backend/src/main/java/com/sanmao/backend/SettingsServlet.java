package com.sanmao.backend;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

@WebServlet(urlPatterns = {"/api/settings", "/api/self-check"})
public class SettingsServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            if (!"/api/settings".equals(requestPath(req))) throw new ApiException("NOT_FOUND", "接口不存在");
            send(resp, 200, Json.map("ok", true, "settings", App.settings().get().toMap()));
        });
    }

    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if ("/api/settings".equals(path)) {
                SettingsService.Settings s = App.settings().update(readBody(req));
                send(resp, 200, Json.map("ok", true, "settings", s.toMap()));
                return;
            }
            if ("/api/self-check".equals(path)) {
                send(resp, 200, Json.map("ok", true, "report", App.connectivity().report()));
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPut(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            if (!"/api/settings".equals(requestPath(req))) throw new ApiException("NOT_FOUND", "接口不存在");
            SettingsService.Settings s = App.settings().update(readBody(req));
            send(resp, 200, Json.map("ok", true, "settings", s.toMap()));
        });
    }
}
