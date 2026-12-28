package com.sanmao.backend;

/** 服务定位与启动初始化。 */
public final class App {
    private static boolean initialized = false;
    private static SettingsService settings;
    private static AuthService auth;
    private static LexiconService lexicon;
    private static KbService kb;
    private static TodoService todos;
    private static AdviceService advice;
    private static ParseService parse;
    private static ConnectivityService connectivity;

    private App() {}

    public static synchronized void init() throws Exception {
        if (initialized) return;
        Db.init(AppConfig.databaseFile());
        settings = new SettingsService();
        settings.initDefaults();
        auth = new AuthService();
        lexicon = new LexiconService();
        kb = new KbService(settings);
        todos = new TodoService();
        advice = new AdviceService(settings, todos);
        parse = new ParseService();
        connectivity = new ConnectivityService(settings);
        initialized = true;
    }

    public static SettingsService settings() { return settings; }
    public static AuthService auth() { return auth; }
    public static LexiconService lexicon() { return lexicon; }
    public static KbService kb() { return kb; }
    public static TodoService todos() { return todos; }
    public static AdviceService advice() { return advice; }
    public static ParseService parse() { return parse; }
    public static ConnectivityService connectivity() { return connectivity; }
}
