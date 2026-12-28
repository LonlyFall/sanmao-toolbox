package com.sanmao.backend;

import jakarta.servlet.ServletContextEvent;
import jakarta.servlet.ServletContextListener;
import jakarta.servlet.annotation.WebListener;

@WebListener
public class AppContextListener implements ServletContextListener {
    @Override
    public void contextInitialized(ServletContextEvent sce) {
        try {
            App.init();
            sce.getServletContext().log("Sanmao backend started; database=" + Db.file());
        } catch (Exception e) {
            sce.getServletContext().log("Sanmao backend init failed", e);
            throw new RuntimeException(e);
        }
    }
}
