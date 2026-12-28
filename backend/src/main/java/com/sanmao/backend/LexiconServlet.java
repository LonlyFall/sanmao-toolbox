package com.sanmao.backend;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.util.Map;

@WebServlet(urlPatterns = {"/api/lexicon", "/api/lexicon/*", "/api/aliases", "/api/aliases/*"})
public class LexiconServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if ("/api/lexicon".equals(path)) {
                send(resp, 200, Json.map("ok", true, "lexicon", App.lexicon().getLexicon(userId)));
                return;
            }
            if ("/api/aliases".equals(path)) {
                send(resp, 200, Json.map("ok", true, "aliases", App.lexicon().listAliases(userId)));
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
            if ("/api/lexicon/entries".equals(path)) {
                Map<String, Object> r = App.lexicon().create(userId, readBody(req));
                ObjectNode out = Json.ok();
                out.set("entry", Json.MAPPER.valueToTree(r.get("entry")));
                out.set("lexicon", Json.MAPPER.valueToTree(r.get("lexicon")));
                send(resp, 200, out);
                return;
            }
            if (path.startsWith("/api/lexicon/entries/")) {
                String id = decodePath(path.substring("/api/lexicon/entries/".length()));
                Map<String, Object> r = App.lexicon().update(userId, id, readBody(req));
                ObjectNode out = Json.ok();
                out.set("entry", Json.MAPPER.valueToTree(r.get("entry")));
                out.set("lexicon", Json.MAPPER.valueToTree(r.get("lexicon")));
                out.put("changed", Boolean.TRUE.equals(r.get("changed")));
                send(resp, 200, out);
                return;
            }
            if ("/api/aliases".equals(path)) {
                Map<String, Object> alias = App.lexicon().upsertAlias(userId, readBody(req));
                send(resp, 200, Json.map("ok", true, "alias", alias));
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPut(HttpServletRequest req, HttpServletResponse resp) {
        doPost(req, resp);
    }

    @Override
    protected void doDelete(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if (path.startsWith("/api/lexicon/entries/")) {
                String id = decodePath(path.substring("/api/lexicon/entries/".length()));
                String baseVersion = req.getParameter("base_version");
                Map<String, Object> r = App.lexicon().delete(userId, id, baseVersion);
                send(resp, 200, Json.map("ok", true, "removed", r.get("removed"), "lexicon", r.get("lexicon")));
                return;
            }
            if (path.startsWith("/api/aliases/")) {
                String id = decodePath(path.substring("/api/aliases/".length()));
                boolean removed = App.lexicon().removeAlias(userId, id);
                if (!removed) throw new ApiException("NOT_FOUND", "没有这个词条");
                send(resp, 200, Json.map("ok", true));
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }
}
