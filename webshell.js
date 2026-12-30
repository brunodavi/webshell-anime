// Promise API over the native WebShellNative bridge object.
// Include before your own script: <script src="webshell.js"></script>
(function () {
  "use strict";

  if (typeof WebShellNative === "undefined") {
    // Opened outside the web-shell app (e.g. a desktop browser).
    var unavailable = function () {
      return Promise.reject(new Error("WebShellNative not available: open this page inside the web-shell app"));
    };
    window.WebShell = {
      startActivity: unavailable,
      startActivityForResult: unavailable,
      // Native HTTP request: like fetch, but headers the page fetch
    // forbids (Referer, Origin, Cookie, User-Agent) are honored.
    // Resolves with { status, headers, body, url }; body is text.
    fetch: function (url, options) {
      options = options || {};
      return call("fetch", {
        url: String(url),
        method: options.method || "GET",
        headers: options.headers || {},
        body: options.body == null ? null : String(options.body)
      });
    },
    toast: function (message) { console.log("[toast]", message); },
      reload: function () { location.reload(); },
      serve: unavailable,
      fetch: unavailable,
      sharedDir: ""
    };
    return;
  }

  var nextId = 1;
  var pending = {};
  var serveHandler = null;

  function call(method, intent) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        WebShellNative[method](id, JSON.stringify(intent || {}));
      } catch (e) {
        delete pending[id];
        reject(e);
      }
    });
  }

  window.WebShell = {
    // Resolves once Android accepts the intent; rejects if no app handles it.
    startActivity: function (intent) {
      return call("startActivity", intent);
    },
    // Resolves with { resultCode, data, type, extras }.
    // Cancelling resolves too, with resultCode 0.
    startActivityForResult: function (intent) {
      return call("startActivityForResult", intent);
    },
    // Native HTTP request: like fetch, but headers the page fetch
    // forbids (Referer, Origin, Cookie, User-Agent) are honored.
    // Resolves with { status, headers, body, url }; body is text.
    fetch: function (url, options) {
      options = options || {};
      return call("fetch", {
        url: String(url),
        method: options.method || "GET",
        headers: options.headers || {},
        body: options.body == null ? null : String(options.body)
      });
    },
    toast: function (message) {
      WebShellNative.toast(String(message));
    },
    reload: function () {
      WebShellNative.reload();
    },
    // e.g. "/storage/emulated/0/Android/media/com.webshell"
    sharedDir: WebShellNative.getSharedDir(),

    // Local HTTP server on 127.0.0.1. The handler receives
    // { method, path, headers } and returns (or resolves to)
    // { status, headers, body } or { proxy: url, headers }.
    // Resolves to the base URL, e.g. "http://127.0.0.1:54321".
    serve: function (handler) {
      serveHandler = handler;
      var base = WebShellNative.startServer();
      if (!base) {
        return Promise.reject(new Error("local server failed to start"));
      }
      return Promise.resolve(base);
    },
    stopServer: function () {
      serveHandler = null;
      WebShellNative.stopServer();
    },


    // Called by the native side; not part of the public API.
    _onRequest: function (id, request) {
      var answer = function (spec) {
        WebShellNative.respond(id, JSON.stringify(spec || {}));
      };
      if (!serveHandler) {
        answer({ status: 404, body: "no handler" });
        return;
      }
      Promise.resolve()
        .then(function () { return serveHandler(request); })
        .then(answer)
        .catch(function (e) {
          answer({ status: 500, body: String(e && e.message || e) });
        });
    },
    _onResult: function (id, payload) {
      var entry = pending[id];
      if (!entry) return;
      delete pending[id];
      if (payload.ok) {
        entry.resolve(payload.value);
      } else {
        entry.reject(new Error(payload.error || "intent failed"));
      }
    }
  };
})();
