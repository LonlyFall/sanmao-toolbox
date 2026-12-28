/**
 * 浏览器端的最小 uni 兼容层
 * ------------------------------------------------------------------
 * 现有 store / api 模块直接调用 uni.getStorageSync / setStorageSync /
 * removeStorageSync / request；这里用 localStorage + fetch 实现，
 * 让电脑端 Web 复用同一套业务逻辑，而不是另写一套。
 *
 * 必须在 app.js 之前加载。
 */
(function () {
  'use strict';

  const storage = window.localStorage;

  function readStorage(key) {
    try {
      const v = storage.getItem(String(key));
      return v === null ? '' : v;
    } catch (e) {
      return '';
    }
  }

  function writeStorage(key, value) {
    try {
      storage.setItem(String(key), typeof value === 'string' ? value : JSON.stringify(value));
    } catch (e) {
      /* 存储不可用时只保留内存态，和 App 行为一致 */
    }
  }

  function removeStorage(key) {
    try {
      storage.removeItem(String(key));
    } catch (e) {
      /* ignore */
    }
  }

  /**
   * 对齐 uni.request 的回调约定：
   *   - 收到 HTTP 响应（含 4xx/5xx）都调用 success({ statusCode, data })
   *   - 网络错误 / 超时调用 fail({ errMsg })
   * common/agent/http.js 会对状态码做后续判断。
   */
  function request(options) {
    const opts = options || {};
    const method = String(opts.method || 'GET').toUpperCase();
    const headers = Object.assign({}, opts.header || {});
    const timeout = Number(opts.timeout) > 0 ? Number(opts.timeout) : 60000;
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeout);
    const init = { method: method, headers: headers, signal: controller.signal, mode: 'cors' };

    if (method !== 'GET' && method !== 'HEAD' && opts.data !== undefined && opts.data !== null) {
      init.body = typeof opts.data === 'string' ? opts.data : JSON.stringify(opts.data);
    }

    fetch(opts.url, init)
      .then(function (response) {
        return response.text().then(function (text) {
          let data = null;
          if (text) {
            try { data = JSON.parse(text); } catch (e) { data = text; }
          }
          clearTimeout(timer);
          if (typeof opts.success === 'function') {
            opts.success({ statusCode: response.status, data: data });
          }
        });
      })
      .catch(function (error) {
        clearTimeout(timer);
        const aborted = error && error.name === 'AbortError';
        const errMsg = aborted ? 'request:fail timeout' : 'request:fail ' + String((error && error.message) || error);
        if (typeof opts.fail === 'function') opts.fail({ errMsg: errMsg });
      });
  }

  function showModal(options) {
    const opts = options || {};
    const text = [opts.title || '', opts.content || ''].filter(Boolean).join('\n');
    const confirm = window.confirm(text || '确定继续吗？');
    if (typeof opts.success === 'function') opts.success({ confirm: confirm, cancel: !confirm });
  }

  function showToast(options) {
    const opts = options || {};
    if (typeof opts.success === 'function') opts.success();
  }

  globalThis.uni = {
    getStorageSync: readStorage,
    setStorageSync: writeStorage,
    removeStorageSync: removeStorage,
    request: request,
    showModal: showModal,
    showToast: showToast
  };
})();
