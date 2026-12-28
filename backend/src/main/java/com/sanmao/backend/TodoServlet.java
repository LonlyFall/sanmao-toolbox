package com.sanmao.backend;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.util.Map;

@WebServlet(urlPatterns = {"/api/todos", "/api/todos/*", "/api/stats", "/api/parse"})
public class TodoServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if ("/api/todos".equals(path)) {
                send(resp, 200, Json.map("ok", true, "todos", App.todos().list(userId)));
                return;
            }
            if ("/api/stats".equals(path)) {
                send(resp, 200, Json.map("ok", true, "stats", App.todos().stats(userId)));
                return;
            }
            if (path.startsWith("/api/todos/")) {
                String id = decodePath(path.substring("/api/todos/".length()));
                Map<String, Object> todo = App.todos().find(userId, id);
                if (todo == null) throw new ApiException("NOT_FOUND", "这条待办已经不存在了");
                send(resp, 200, Json.map("ok", true, "todo", todo));
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if ("/api/parse".equals(path)) {
                Map<String, Object> user = requireUser(req);
                ObjectNode body = readBody(req);
                String input = Json.text(body, "inputText", Json.text(body, "input_text", ""));
                ObjectNode schema = App.parse().parse(input, uid(user), body.get("lexicon"));
                send(resp, 200, Json.map("ok", true, "data", schema));
                return;
            }
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            if ("/api/todos".equals(path)) {
                Map<String, Object> todo = App.todos().create(userId, readBody(req));
                send(resp, 200, Json.map("ok", true, "todo", todo));
                return;
            }
            if ("/api/todos/demo".equals(path)) {
                int added = App.todos().addDemo(userId);
                send(resp, 200, Json.map("ok", true, "added", added));
                return;
            }
            if (path.startsWith("/api/todos/")) {
                String rest = decodePath(path.substring("/api/todos/".length()));
                if (rest.endsWith("/toggle")) {
                    String id = rest.substring(0, rest.length() - "/toggle".length());
                    send(resp, 200, Json.map("ok", true, "todo", App.todos().toggle(userId, id)));
                    return;
                }
                if (rest.endsWith("/advice")) {
                    String id = rest.substring(0, rest.length() - "/advice".length());
                    send(resp, 200, Json.map("ok", true, "todo", App.advice().generate(userId, id)));
                    return;
                }
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }

    @Override
    protected void doPut(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            Map<String, Object> user = requireUser(req);
            long userId = uid(user);
            String path = requestPath(req);
            if (path.startsWith("/api/todos/")) {
                String rest = decodePath(path.substring("/api/todos/".length()));
                if (rest.contains("/")) throw new ApiException("NOT_FOUND", "接口不存在");
                Map<String, Object> todo = App.todos().update(userId, rest, readBody(req));
                send(resp, 200, Json.map("ok", true, "todo", todo));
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
            if ("/api/todos/demo".equals(path)) {
                int removed = App.todos().clearDemo(userId);
                send(resp, 200, Json.map("ok", true, "removed", removed));
                return;
            }
            if (path.startsWith("/api/todos/")) {
                String id = decodePath(path.substring("/api/todos/".length()));
                App.todos().delete(userId, id);
                send(resp, 200, Json.ok());
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }
}
