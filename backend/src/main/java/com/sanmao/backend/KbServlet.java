package com.sanmao.backend;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.util.Map;

@WebServlet(urlPatterns = {"/api/kb/*"})
public class KbServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if ("/api/kb/documents".equals(path)) {
                Map<String, Object> r = App.kb().list(userId);
                ObjectNode out = Json.ok();
                out.set("documents", Json.MAPPER.valueToTree(r.get("documents")));
                out.put("embed", Boolean.TRUE.equals(r.get("embed")));
                send(resp, 200, out);
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if ("/api/kb/documents".equals(path)) {
                Map<String, Object> r = App.kb().upload(userId, readBody(req));
                ObjectNode out = Json.ok();
                out.set("doc", Json.MAPPER.valueToTree(r.get("doc")));
                send(resp, 200, out);
                return;
            }
            if ("/api/kb/search".equals(path)) {
                Map<String, Object> r = App.kb().search(userId, readBody(req));
                ObjectNode out = Json.ok();
                out.put("mode", String.valueOf(r.get("mode")));
                out.set("hits", Json.MAPPER.valueToTree(r.get("hits")));
                send(resp, 200, out);
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doDelete(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if (path.startsWith("/api/kb/documents/")) {
                String id = decodePath(path.substring("/api/kb/documents/".length()));
                App.kb().delete(userId, id);
                send(resp, 200, Json.ok());
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }
}
