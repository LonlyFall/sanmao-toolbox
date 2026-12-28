package com.sanmao.backend;

/** 业务异常：统一转成 HTTP 200 + { ok:false, error:{ code, message, retryable, details } }。 */
public class ApiException extends Exception {
    public final String code;
    public final Object details;
    public final boolean retryable;

    public ApiException(String code, String message) {
        this(code, message, null, false);
    }

    public ApiException(String code, String message, Object details) {
        this(code, message, details, false);
    }

    public ApiException(String code, String message, Object details, boolean retryable) {
        super(message);
        this.code = code;
        this.details = details;
        this.retryable = retryable;
    }
}
