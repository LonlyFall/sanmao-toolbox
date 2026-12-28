package com.sanmao.backend;

import jakarta.servlet.annotation.WebServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

@WebServlet(urlPatterns = {"/health", "/api/health"})
public class HealthServlet extends BaseServlet {
    @Override
    protected void doGet(HttpServletRequest req, HttpServletResponse resp) {
        handle(req, resp, () -> send(resp, 200, Json.map(
                "ok", true,
                "role", "java-servlet-backend",
                "context", req.getContextPath(),
                "database", Db.file() == null ? "" : Db.file().toString(),
                "today", java.time.LocalDate.now(AppConfig.ZONE).toString()
        )));
    }
}
