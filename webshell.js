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
      toast: function (message) { console.log("[toast]", message); },
      reload: function () { location.reload(); },
      sharedDir: ""
    };
    return;
  }

  var nextId = 1;
  var pending = {};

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
    toast: function (message) {
      WebShellNative.toast(String(message));
    },
    reload: function () {
      WebShellNative.reload();
    },
    // e.g. "/storage/emulated/0/Android/media/com.webshell"
    sharedDir: WebShellNative.getSharedDir(),

    // content:// URI for a shared-folder file, to hand to other apps.
    fileUri: function (name) {
      return WebShellNative.fileUri(String(name));
    },

    // Called by the native side; not part of the public API.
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
