/**
 * 传输层：把 HTTP 请求交给原生发，绕开 WebView 的 CORS 与明文混载限制。
 * HBuilderX 运行时没有壳，退回 uni.request（不受 CORS 约束）。
 */

import * as native from '../native/android.js';

let seq = 0;
const pending = new Map();

if (typeof window !== 'undefined') {
  window.__mmBoxHttp = function (id, status, body, error) {
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    clearTimeout(item.timer);
    if (error) {
      item.reject(Object.assign(new Error(String(error)), { status: 0 }));
      return;
    }
    let json = null;
    try {
      json = body ? JSON.parse(body) : null;
    } catch (e) {
      json = null;
    }
    if (status >= 200 && status < 300) {
      item.resolve(json);
    } else {
      item.reject(Object.assign(new Error('HTTP ' + status), { status, body: json }));
    }
  };
}

function nativeRequest(method, url, payload, timeoutMs, headers) {
  return new Promise((resolve, reject) => {
    const id = 'h' + (++seq);
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(Object.assign(new Error('timeout'), { name: 'AbortError' }));
      }
    }, timeoutMs + 1000);

    pending.set(id, { resolve, reject, timer });

    let r;
    try {
      r = native.httpRequest({
        id,
        url,
        method,
        body: payload === undefined || payload === null ? '' : JSON.stringify(payload),
        timeout: timeoutMs,
        headers: headers || {}
      });
    } catch (e) {
      r = { ok: false, error: String(e && e.message) };
    }
    if (!r || !r.ok) {
      clearTimeout(timer);
      pending.delete(id);
      reject(Object.assign(new Error((r && r.error) || 'native http unavailable'), { status: 0 }));
    }
  });
}

function uniRequest(method, url, payload, timeoutMs = 60000, headers) {
  return new Promise((resolve, reject) => {
    uni.request({
      url,
      method,
      header: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
      data: payload,
      timeout: timeoutMs,
      success(res) {
        if (res.statusCode >= 200 && res.statusCode < 300) resolve(res.data);
        else reject(Object.assign(new Error('HTTP ' + res.statusCode), { status: res.statusCode, body: res.data }));
      },
      fail(err) {
        reject(Object.assign(new Error((err && err.errMsg) || 'request failed'), { status: 0 }));
      }
    });
  });
}

export function requestJSON(method, url, payload, timeoutMs = 60000, headers = null) {
  if (typeof native.httpRequest === 'function') {
    try {
      if (native.httpAvailable && native.httpAvailable()) {
        return nativeRequest(method, url, payload, timeoutMs, headers);
      }
    } catch (e) {
      /* 落到 uni.request */
    }
  }
  return uniRequest(method, url, payload, timeoutMs, headers);
}

export function postJSON(url, payload, timeoutMs = 60000, headers = null) {
  return requestJSON('POST', url, payload, timeoutMs, headers);
}

export function getJSON(url, timeoutMs = 8000, headers = null) {
  return requestJSON('GET', url, null, timeoutMs, headers);
}

export function deleteJSON(url, timeoutMs = 8000, headers = null) {
  return requestJSON('DELETE', url, null, timeoutMs, headers);
}
