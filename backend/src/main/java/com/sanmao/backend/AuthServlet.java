package com.sanmao.backend;

import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import java.util.Map;

@WebServlet(urlPatterns = {"/api/register", "/api/login", "/api/logout", "/api/me"})
public class AuthServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if (!"/api/me".equals(path)) throw new ApiException("NOT_FOUND", "接口不存在");
            String token = bearer(req);
            Map<String, Object> user = App.auth().userByToken(token);
            if (user == null) throw new ApiException("UNAUTHORIZED", "请先登录");
            ObjectNode out = Json.ok();
            out.set("user", Json.MAPPER.valueToTree(user));
            out.set("aliases", Json.MAPPER.valueToTree(App.lexicon().listAliases(uid(user))));
            send(resp, 200, out);
        });
    }

    @Override
    protected void doPost(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> {
            String path = requestPath(req);
            if ("/api/register".equals(path)) {
                Map<String, Object> r = App.auth().register(readBody(req));
                ObjectNode out = Json.ok();
                out.set("user", Json.MAPPER.valueToTree(r.get("user")));
                send(resp, 200, out);
                return;
            }
            if ("/api/login".equals(path)) {
                Map<String, Object> r = App.auth().login(readBody(req), req.getRemoteAddr());
                ObjectNode out = Json.ok();
                out.put("token", String.valueOf(r.get("token")));
                out.set("user", Json.MAPPER.valueToTree(r.get("user")));
                out.set("aliases", Json.MAPPER.valueToTree(r.get("aliases")));
                send(resp, 200, out);
                return;
            }
            if ("/api/logout".equals(path)) {
                App.auth().logout(bearer(req));
                send(resp, 200, Json.ok());
                return;
            }
            throw new ApiException("NOT_FOUND", "接口不存在");
        });
    }
}
