const plugins = [];
const metadataPlugins = [];
const sourcePlugins = [];
window.registerPlugin = (plugin) => plugins.push(plugin);
window.registerMetadataPlugin = (plugin) => metadataPlugins.push(plugin);
window.registerSourcePlugin = (plugin) => sourcePlugins.push(plugin);

const TTL = {
  trending: 6 * 3600e3, popular: 6 * 3600e3, recent: 6 * 3600e3,
  search: 24 * 3600e3, details: 7 * 24 * 3600e3,
  episodes: 7 * 24 * 3600e3,
};

const cache = {
  get(key) {
    try {
      const raw = localStorage.getItem("cache:" + key);
      return raw ? JSON.parse(raw) : null;
    } catch { return null; }
  },
  set(key, data, ttl) {
    try {
      localStorage.setItem("cache:" + key,
        JSON.stringify({ savedAt: Date.now(), ttl, data }));
    } catch { /* storage full: continue without cache */ }
  },
};

// Verbose mode (config.json): timestamped log of everything the
// app does, kept in memory; copyLogs() in the Eruda console
// copies it for bug reports.
const verbose = window.APP_CONFIG?.verbose === true;
// Player package: config.json may point at a fork/debug build
// (e.g. "xyz.mpv.rex.debug"); default is the stock REX Player.
const playerPackage = window.APP_CONFIG?.playerPackage || "xyz.mpv.rex";
const logBuffer = [];
function vlog(...args) {
  if (!verbose) return;
  const line = new Date().toISOString().slice(11, 23) + " " +
    args.map((a) => typeof a === "string" ? a
      : JSON.stringify(a)).join(" ");
  logBuffer.push(line);
  if (logBuffer.length > 500) logBuffer.shift();
  console.log("[verbose]", line);
}
if (verbose) {
  window.addEventListener("error", (e) =>
    vlog("window error:", e.message, e.filename + ":" + e.lineno));
  window.addEventListener("unhandledrejection", (e) =>
    vlog("unhandled rejection:", String(e.reason?.stack || e.reason)));
  // No on-screen button: run copyLogs() from the Eruda console.
  window.copyLogs = async () => {
    const text = logBuffer.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      console.log("Copied " + logBuffer.length + " log lines");
    } catch {
      prompt("Copy the log:", text);
    }
    return text;
  };
  vlog("verbose on, config:", window.APP_CONFIG);
  // Direct probes from the Eruda console, e.g.:
  //   await debug.search("animefire", "naruto")
  //   await debug.streams("animefire", episodeId)
  //   await debug.play(url)            single, no playlist
  //   await debug.play(url, {headers}) with headers
  //   await debug.playlist([u1, u2])   integrated playlist
  window.debug = {
    // Drop only plugin cache entries; followed/progress/sources stay.
    clearCache: () => {
      let removed = 0;
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("cache:")) {
          localStorage.removeItem(key);
          removed++;
        }
      }
      vlog("debug.clearCache removed", removed, "entries");
      return removed;
    },
    // Everything: app storage (followed, progress, imported
    // sources included) plus WebView cache/cookies/storage.
    clearAll: () => {
      localStorage.clear();
      sessionStorage.clear();
      if (window.WebShell?.clearWebViewData) {
        WebShell.clearWebViewData();
      }
      vlog("debug.clearAll done; restart to apply cleanly");
    },
    // Page reload, or full activity restart when the shell
    // supports it (fresh WebView/bridge/server, stays in recents).
    restart: () => {
      if (window.WebShell?.restartApp) WebShell.restartApp();
      else location.reload();
    },
    sources: () => sourcePlugins.map((p) => p.id),
    source: (id) => sourcePlugins.find((p) => p.id === id),
    // ctx is declared below this block; read it lazily.
    ctx: () => ctx,
    search: (id, q) => window.debug.source(id).search(ctx, q),
    episodes: (id, match) => window.debug.source(id).episodes(ctx, match),
    streams: (id, episodeId) =>
      window.debug.source(id).streams(ctx, { episodeId }),
    play: async (url, opts = {}) => {
      const intent = {
        action: "android.intent.action.VIEW",
        data: url,
        type: opts.type || "application/vnd.apple.mpegurl",
        package: opts.package || playerPackage,
        extras: { title: opts.title || "debug play" },
      };
      if (opts.headers) {
        intent.extras.headers = Object.entries(opts.headers).flat();
      }
      if (opts.flags) intent.flags = opts.flags;
      vlog("debug.play intent:", intent);
      const result = await WebShell.startActivityForResult(intent);
      vlog("debug.play result:", result);
      return result;
    },
    // Serves one stream through the local server: the manifest is
    // rewritten so segments become /seg/<n>.m4s proxy routes with
    // the source headers, then REX opens the local .m3u8.
    serveTest: async (stream) => {
      const manifestUrl = stream.url;
      const headers = stream.headers || {};
      const base = manifestUrl.slice(0, manifestUrl.lastIndexOf("/") + 1);
      const segments = [];
      const handler = async (req) => {
        vlog("serve:", req.method, req.path);
        if (req.path === "/ep.m3u8") {
          const res = await fetch(manifestUrl, { headers });
          const text = await res.text();
          segments.length = 0;
          const fix = (uri) => {
            const abs = uri.startsWith("http") ? uri : base + uri;
            const name = "/seg/" + segments.length + ".m4s";
            segments.push(abs);
            return name;
          };
          const body = text.split("\n").map((line) => {
            const t = line.trim();
            if (!t) return line;
            if (t.startsWith("#")) {
              return line.replace(/URI="([^"]+)"/g,
                (_, uri) => 'URI="' + fix(uri) + '"');
            }
            return fix(t);
          }).join("\n");
          return {
            status: 200,
            headers: { "Content-Type": "application/vnd.apple.mpegurl" },
            body,
          };
        }
        const seg = req.path.match(/^\/seg\/(\d+)\.m4s/);
        if (seg && segments[Number(seg[1])]) {
          const proxyHeaders = { ...headers };
          if (req.headers.range) proxyHeaders.Range = req.headers.range;
          return { proxy: segments[Number(seg[1])], headers: proxyHeaders };
        }
        return { status: 404, body: "not found: " + req.path };
      };
      const serverBase = await WebShell.serve(handler);
      vlog("local server:", serverBase);
      return window.debug.play(serverBase + "/ep.m3u8",
        { title: "debug serve" });
    },
    playlist: async (urls, opts = {}) => {
      const titles = urls.map((_, i) => "debug EP" + (i + 1));
      const intent = {
        action: "android.intent.action.VIEW",
        data: urls[0],
        type: opts.type || "application/vnd.apple.mpegurl",
        package: opts.package || playerPackage,
        clipData: urls,
        flags: ["GRANT_READ_URI_PERMISSION"],
        extras: {
          video_list: { $type: "uriArray", value: urls },
          "video_list.name": titles,
          video_list_is_explicit: true,
          title: titles[0],
        },
      };
      if (opts.headers) {
        intent.extras.headers = Object.entries(opts.headers).flat();
      }
      vlog("debug.playlist intent:", intent);
      const result = await WebShell.startActivityForResult(intent);
      vlog("debug.playlist result:", result);
      return result;
    },
  };
}

const ctx = {
  // Every plugin request times out: a hung source must surface as
  // an error on screen, never as infinite loading.
  fetch: async (url, options = {}) => {
    const started = performance.now();
    vlog("fetch", options.method || "GET", url);
    try {
      // Page fetch silently drops forbidden headers (Referer,
      // Origin, Cookie, User-Agent); sources that need them go
      // through the shell's native fetch instead.
      const forbidden = ["referer", "origin", "cookie",
        "user-agent", "host"];
      const needsNative = Object.keys(options.headers || {})
        .some((key) => forbidden.includes(key.toLowerCase()));
      let res;
      if (needsNative && window.WebShell?.fetch) {
        const native = await WebShell.fetch(url, options);
        res = {
          ok: native.status >= 200 && native.status < 300,
          status: native.status,
          url: native.url,
          headers: {
            get: (name) =>
              native.headers[name.toLowerCase()] ?? null,
          },
          text: async () => native.body,
          json: async () => JSON.parse(native.body),
        };
      } else {
        res = await fetch(url, {
          ...options,
          signal: options.signal || AbortSignal.timeout(15000),
        });
      }
      vlog("fetch done", res.status, url,
        Math.round(performance.now() - started) + "ms");
      return res;
    } catch (e) {
      vlog("fetch failed", url, e.name, e.message,
        Math.round(performance.now() - started) + "ms");
      throw e;
    }
  },
  cache,
  log: (...args) => { console.log("[plugin]", ...args); vlog("[plugin]", ...args); },
};

// Fresh cache returns directly; stale cache returns immediately
// and refreshes via onUpdate; no cache waits for the network.
async function callPlugin(plugin, method, arg, onUpdate, extra) {
  const key = plugin.id + ":" + method +
    (arg !== undefined ? ":" +
      String(arg && arg.id !== undefined ? arg.id : arg).toLowerCase() : "") +
    (extra !== undefined ? ":" + JSON.stringify(extra) : "");
  const hit = cache.get(key);
  const fresh = hit && Date.now() - hit.savedAt < hit.ttl;
  vlog("callPlugin", key, fresh ? "cache fresh"
    : hit ? "cache stale, revalidating" : "cache miss");
  const run = async () => {
    const started = performance.now();
    try {
      const data = await plugin[method](ctx, arg, extra);
      vlog("callPlugin done", key,
        Array.isArray(data) ? data.length + " items" : typeof data,
        Math.round(performance.now() - started) + "ms");
      cache.set(key, data, TTL[method] || 3600e3);
      return data;
    } catch (e) {
      vlog("callPlugin failed", key, e.name, e.message);
      throw e;
    }
  };
  if (fresh) return hit.data;
  if (hit) {
    run().then((data) => onUpdate && onUpdate(data)).catch(() => {});
    return hit.data;
  }
  return run();
}

async function loadPlugins() {
  for (const file of window.PLUGIN_FILES || []) {
    await new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = file;
      s.onload = resolve;
      s.onerror = () => reject(new Error("failed to load " + file));
      document.head.appendChild(s);
    });
  }
  return plugins;
}

const $ = (id) => document.getElementById(id);
const followed = () => JSON.parse(localStorage.getItem("app.followed") || "[]");
const saveFollowed = (list) =>
  localStorage.setItem("app.followed", JSON.stringify(list));
let activePlugin = null;
let current = null;

function card(item) {
  const el = document.createElement("div");
  el.className = "card";
  el.innerHTML =
    '<div class="poster"><img loading="lazy" alt="">' +
    '<div class="overlay"><div class="t"></div></div></div>' +
    '<div class="badges">' +
    '<span class="pill">' + (item.score ? (item.score / 10).toFixed(1) : "—") + "</span>" +
    '<span class="pill">' + (item.year || "—") + "</span></div>";
  el.querySelector("img").src = item.cover || "";
  el.querySelector(".t").textContent = item.title;
  el.onclick = () => navigate({ name: "detail", id: item.id });
  return el;
}

function showMessage(text) {
  const home = $("home");
  home.innerHTML = "";
  const msg = document.createElement("div");
  msg.className = "msg";
  msg.textContent = text;
  home.appendChild(msg);
}

function section(title, items, variant, kind) {
  const sec = document.createElement("section");
  const heading = document.createElement("h2");
  heading.textContent = title;
  if (kind) {
    heading.className = "more";
    const chev = document.createElement("span");
    chev.className = "chev";
    chev.textContent = "  ›";
    heading.appendChild(chev);
    heading.onclick = () =>
      navigate({ name: "list", kind, title });
  }
  sec.appendChild(heading);
  if (!items.length) {
    sec.innerHTML += '<div class="msg">Nothing here yet.</div>';
  } else {
    const row = document.createElement("div");
    row.className = variant === "search" ? "grid" : "row";
    for (const item of items) row.appendChild(card(item));
    sec.appendChild(row);
  }
  return sec;
}

// Single-page routing on the WebView history: home -> search -> detail.
// The Android back button already walks this history, so back from a
// detail opened in search returns to the search, then to home.
let view = { name: "home" };
const scrolls = {};

function viewKey(state) {
  return state.name + ":" + (state.query || state.id || state.kind || "");
}

function navigate(state, push = true) {
  scrolls[viewKey(view)] = window.scrollY;
  view = state;
  if (push) history.pushState(state, "");
  else history.replaceState(state, "");
  renderView();
}

function renderView() {
  vlog("renderView", view);
  const input = $("search");
  input.value = view.name === "search" ? view.query
    : (view.name === "list" && view.kind === "following"
      ? followingFilter : "");
  input.placeholder = view.name === "list" && view.kind === "following"
    ? "Search following…" : "Search anime…";
  $("clearSearch").style.display = input.value ? "flex" : "none";
  if (view.name === "detail") return openDetail(view.id);
  $("detail").style.display = "none";
  $("home").style.display = "block";
  if (view.name === "search") runSearch(view.query);
  else if (view.name === "list" && view.kind === "following") loadFollowing();
  else if (view.name === "list") loadList();
  else loadHome();
}

window.addEventListener("popstate", (ev) => {
  view = ev.state || { name: "home" };
  renderView();
});

async function loadHome() {
  const home = $("home");
  try {
    const render = (trending, popular, recent) => {
      home.innerHTML = "";
      const mine = followed();
      if (mine.length) home.appendChild(section("Following", mine, null, "following"));
      home.appendChild(section("Recent", recent, null, "recent"));
      home.appendChild(section("Popular", popular, null, "popular"));
      home.appendChild(section("Trending", trending, null, "trending"));
    };
    const lists = await Promise.all([
      callPlugin(activePlugin, "trending", 1,
        () => { if (view.name === "home") loadHome(); }),
      callPlugin(activePlugin, "popular", 1,
        () => { if (view.name === "home") loadHome(); }),
      callPlugin(activePlugin, "recent", 1,
        () => { if (view.name === "home") loadHome(); }),
    ]);
    if (view.name !== "home") return;
    render(...lists);
    window.scrollTo(0, scrolls[viewKey(view)] || 0);
  } catch (e) {
    showMessage("Failed to load: " + e.message +
      " — no cache yet, network is required the first time.");
  }
}

// Pull down at the top of home/search: drop only the home list
// caches (followed, progress and matches stay) and refetch.
function bindPullRefresh() {
  const indicator = $("pullRefresh");
  let startY = null;
  let pulling = false;
  document.addEventListener("touchstart", (ev) => {
    startY = window.scrollY <= 0 && view.name !== "detail"
      ? ev.touches[0].clientY : null;
    pulling = false;
  }, { passive: true });
  document.addEventListener("touchmove", (ev) => {
    if (startY === null) return;
    const dy = ev.touches[0].clientY - startY;
    if (dy > 0) {
      pulling = dy > 70;
      indicator.style.height = Math.min(dy * 0.5, 44) + "px";
      indicator.textContent = pulling
        ? "↻ Release to refresh" : "↓ Pull to refresh";
    }
  }, { passive: true });
  document.addEventListener("touchend", async () => {
    if (!pulling) { indicator.style.height = "0"; return; }
    pulling = false;
    startY = null;
    indicator.style.height = "44px";
    indicator.textContent = "↻ Refreshing…";
    for (const key of Object.keys(localStorage)) {
      if (/^cache:[^:]+:(recent|popular|trending)(:|$)/.test(key)) {
        localStorage.removeItem(key);
      }
    }
    try {
      if (view.name === "search") await runSearch(view.query);
      else if (view.name === "list") { delete listMemory[view.kind]; await loadList(); }
      else await loadHome();
    } finally {
      indicator.style.height = "0";
    }
  });
}

// Full list behind a home section title: same grid as search.
// State is explicit: `busy` guards requests, `footer` is the
// status line, `done` stops pagination. Next page loads on a
// swipe up at the bottom; nothing loads on scroll.
let listState = null;
// Loaded pages per section, kept while the app stays open so
// returning from a detail restores the list where it was.
const listMemory = {};

function setListFooter(state, text) {
  state.footer.textContent = text;
}


// Following screen: local grid (same as search/releases), local
// search filter, sort select and JSON backup export/import.
const FOLLOW_SORTS = {
  addedDesc: ["Recently added", (a, b) => (b.addedAt || 0) - (a.addedAt || 0)],
  addedAsc: ["Oldest added", (a, b) => (a.addedAt || 0) - (b.addedAt || 0)],
  releaseDesc: ["Release date (newest)",
    (a, b) => (b.startDate || b.year * 10000 || 0) -
      (a.startDate || a.year * 10000 || 0)],
  releaseAsc: ["Release date (oldest)",
    (a, b) => (a.startDate || a.year * 10000 || 0) -
      (b.startDate || b.year * 10000 || 0)],
  name: ["Name", (a, b) => a.title.localeCompare(b.title)],
  score: ["Score", (a, b) => (b.score || 0) - (a.score || 0)],
};
let followingFilter = "";

function loadFollowing() {
  const home = $("home");
  home.innerHTML = "";
  const sec = document.createElement("section");
  const heading = document.createElement("h2");
  heading.textContent = "Following";
  const tools = document.createElement("div");
  tools.className = "following-tools";
  const sort = document.createElement("select");
  sort.className = "following-sort";
  for (const [value, [label]] of Object.entries(FOLLOW_SORTS)) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    sort.appendChild(opt);
  }
  sort.value = localStorage.getItem("app.followedSort") || "addedDesc";
  sort.onchange = () => {
    localStorage.setItem("app.followedSort", sort.value);
    renderFollowingGrid();
  };
  const exportBtn = document.createElement("button");
  exportBtn.className = "btn ghost";
  exportBtn.textContent = "Export backup";
  exportBtn.onclick = exportFollowed;
  const importBtn = document.createElement("button");
  importBtn.className = "btn ghost";
  importBtn.textContent = "Import backup";
  const file = document.createElement("input");
  file.type = "file";
  file.accept = ".json,application/json";
  file.style.display = "none";
  file.onchange = () => importFollowed(file.files[0]);
  importBtn.onclick = () => file.click();
  tools.append(sort, exportBtn, importBtn, file);
  const grid = document.createElement("div");
  grid.className = "grid";
  grid.id = "followingGrid";
  sec.append(heading, tools, grid);
  home.appendChild(sec);
  renderFollowingGrid();
  backfillFollowed();
  window.scrollTo(0, scrolls[viewKey(view)] || 0);
}

// Old followed items predate addedAt/popularity/startDate, so
// those sorts tie at 0. Fetch details once and fill them in;
// addedAt falls back to list position (newest first).
async function backfillFollowed() {
  const list = followed();
  const missing = list.filter((i) =>
    i.popularity == null || i.startDate == null);
  list.forEach((item, index) => {
    if (item.addedAt == null) item.addedAt = Date.now() - index * 1000;
  });
  if (!missing.length) { saveFollowed(list); renderFollowingGrid(); return; }
  for (const item of missing) {
    try {
      const fresh = await callPlugin(activePlugin, "details", item.id);
      item.popularity = fresh.popularity || 0;
      item.startDate = fresh.startDate || item.startDate || 0;
      if (item.score == null) item.score = fresh.score;
      if (item.year == null) item.year = fresh.year;
    } catch { /* keep zeros; retry next visit */ }
  }
  saveFollowed(list);
  if (view.name === "list" && view.kind === "following") {
    renderFollowingGrid();
  }
}

function renderFollowingGrid() {
  const grid = $("followingGrid");
  if (!grid) return;
  const sortKey = localStorage.getItem("app.followedSort") || "addedDesc";
  const cmp = (FOLLOW_SORTS[sortKey] || FOLLOW_SORTS.addedDesc)[1];
  const q = followingFilter.trim().toLowerCase();
  const items = followed()
    .filter((i) => !q || i.title.toLowerCase().includes(q))
    .sort(cmp);
  grid.innerHTML = "";
  if (!items.length) {
    grid.innerHTML = '<div class="msg">Nothing here.</div>';
    return;
  }
  for (const item of items) grid.appendChild(card(item));
}

async function exportFollowed() {
  const text = JSON.stringify(
    { app: "webshell-anime", kind: "followed", version: 1,
      exportedAt: new Date().toISOString(),
      // Minimal fields only: full followed items carry episode
      // lists and make the backup too big to copy/paste.
      items: followed().map((i) => ({
        id: i.id, title: i.title, cover: i.cover, year: i.year,
        score: i.score, popularity: i.popularity,
        startDate: i.startDate, addedAt: i.addedAt,
      })) },
    null, 2);
  // No blob download: navigating the WebView to a blob: URL
  // blacks out the page. Clipboard, with a prompt fallback.
  try {
    await navigator.clipboard.writeText(text);
    alert("Backup copied to clipboard (" +
      followed().length + " anime). Paste it into a file to keep it.");
  } catch {
    prompt("Copy the backup JSON:", text);
  }
}

async function importFollowed(file) {
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const items = Array.isArray(data) ? data : data.items;
    if (!Array.isArray(items)) throw new Error("no items in backup");
    const byId = new Map(followed().map((i) => [i.id, i]));
    let added = 0;
    for (const item of items) {
      if (!item || item.id == null || byId.has(item.id)) continue;
      byId.set(item.id, item);
      added++;
    }
    saveFollowed([...byId.values()]);
    vlog("following backup imported:", added, "new of", items.length);
    renderFollowingGrid();
  } catch (e) {
    alert("Import failed: " + e.message);
  }
}

async function loadList() {
  const home = $("home");
  home.innerHTML = "";
  const sec = document.createElement("section");
  const heading = document.createElement("h2");
  heading.textContent = view.title;
  const grid = document.createElement("div");
  grid.className = "grid";
  const footer = document.createElement("div");
  footer.className = "list-loading";
  sec.append(heading, grid, footer);
  home.appendChild(sec);
  const saved = listMemory[view.kind];
  listState = {
    kind: view.kind,
    page: saved ? saved.page : 0,
    busy: false,
    done: saved ? saved.done : false,
    seen: new Set(saved ? saved.items.map((i) => i.id) : []),
    items: saved ? saved.items : [],
    grid,
    footer,
  };
  for (const item of listState.items) grid.appendChild(card(item));
  if (listState.items.length) {
    setListFooter(listState,
      listState.done ? "" : "↑ Swipe up to load more");
  } else {
    await loadNextPage();
  }
  if (view.name === "list") {
    window.scrollTo(0, scrolls[viewKey(view)] || 0);
  }
}

async function loadNextPage() {
  const state = listState;
  if (!state || state.busy || state.done) return;
  state.busy = true;
  setListFooter(state, "Loading…");
  try {
    const items = await callPlugin(activePlugin, state.kind,
      state.page + 1);
    if (listState !== state) return;
    state.page += 1;
    let added = 0;
    for (const item of items) {
      if (state.seen.has(item.id)) continue;
      state.seen.add(item.id);
      state.items.push(item);
      state.grid.appendChild(card(item));
      added += 1;
    }
    listMemory[state.kind] = {
      page: state.page, done: state.done, items: state.items,
    };
    if (!added) {
      state.done = true;
      setListFooter(state, state.seen.size ? "" : "Nothing here.");
    } else {
      setListFooter(state, "↑ Swipe up to load more");
    }
    listMemory[state.kind].done = state.done;
  } catch (e) {
    if (listState !== state) return;
    state.done = true;
    setListFooter(state, "Failed to load: " + e.message);
  } finally {
    state.busy = false;
  }
}

function bindSwipeLoadMore() {
  let startY = null;
  document.addEventListener("touchstart", (ev) => {
    const atBottom = window.innerHeight + window.scrollY >=
      document.body.scrollHeight - 4;
    startY = view.name === "list" && atBottom
      ? ev.touches[0].clientY : null;
  }, { passive: true });
  document.addEventListener("touchend", (ev) => {
    if (startY === null) return;
    const dy = ev.changedTouches[0].clientY - startY;
    startY = null;
    if (dy < -70) loadNextPage();
  }, { passive: true });
}

let searchTimer;

function renderSearch(q, results) {
  const home = $("home");
  home.innerHTML = "";
  home.appendChild(section('Results for "' + q + '"', results, "search"));
  window.scrollTo(0, scrolls[viewKey(view)] || 0);
}

async function runSearch(q) {
  try {
    const results = await callPlugin(activePlugin, "search", q, (fresh) => {
      if (view.name === "search" && view.query === q) {
        renderSearch(q, fresh);
      }
    });
    if (view.name === "search" && view.query === q) {
      renderSearch(q, results);
    }
  } catch (e) {
    showMessage("Search failed: " + e.message);
  }
}

function bindSearch() {
  const input = $("search");
  const clear = $("clearSearch");
  clear.onclick = () => {
    if (view.name === "list" && view.kind === "following") {
      input.value = "";
      followingFilter = "";
      clear.style.display = "none";
      renderFollowingGrid();
    } else if (view.name === "search") history.back();
    else { input.value = ""; clear.style.display = "none"; }
    input.focus();
  };
  input.addEventListener("input", () => {
    clear.style.display = input.value ? "flex" : "none";
    if (view.name === "list" && view.kind === "following") {
      followingFilter = input.value;
      renderFollowingGrid();
      return;
    }
    clearTimeout(searchTimer);
    const q = input.value.trim();
    searchTimer = setTimeout(() => {
      if (!q) {
        if (view.name === "search") history.back();
      } else if (view.name === "search") {
        navigate({ name: "search", query: q }, false);
      } else {
        navigate({ name: "search", query: q });
      }
    }, 450);
  });
}

async function openDetail(id) {
  try {
    current = await callPlugin(activePlugin, "details", id,
      (fresh) => {
        if (view.name === "detail" && current && current.id === id) {
          showDetail(fresh);
        }
      });
  } catch (e) { alert("Error: " + e.message); return; }
  showDetail(current);
  enrichEpisodes(current);
}

// Metadata plugins only enrich the episode list; any failure
// keeps the search plugin's own episodes on screen.
async function enrichEpisodes(item) {
  for (const meta of metadataPlugins) {
    try {
      const rich = await callPlugin(meta, "episodes", item,
        () => { if (current && current.id === item.id) enrichEpisodes(item); });
      if (!rich.length || view.name !== "detail" ||
          !current || current.id !== item.id) continue;
      const byNumber = new Map(
        (item.episodesList || []).map((ep) => [ep.number, ep]));
      item.episodesList = rich.map((ep) => ({
        ...(byNumber.get(ep.number) || {}),
        ...Object.fromEntries(
          Object.entries(ep).filter(([, v]) => v != null)),
      }));
      renderEpisodes(item);
      return;
    } catch { /* keep AniList episodes */ }
  }
}

// Source plugins provide playable episodes. Contract:
//   search(ctx, query)   -> [{id, title, cover, year, score}]
//   episodes(ctx, match) -> [{number, animeId, stream?, title?}]
// Real sources resolve the stream lazily in streams(); only the
// mock carries a ready `stream` URL on each episode.
//   streams(ctx, episode)-> [{name, url, type, headers?, subs?}]
// Optional per-anime choices the plugin defines itself (season,
// dubbed/subbed, ...): the app renders them as chip rows in the
// source card and passes the selection back to episodes().
//   options(ctx, match)  -> [{id, label, default?,
//                              choices: [{value, label}]}]
//   episodes(ctx, match, selection)
// The match between the catalog item and the source entry is kept
// per anime, so a wrong auto-match can be corrected once.
let activeSource = null;
let sourceMatch = null;
let sourceEpisodes = [];
let sourceOptions = [];
let sourceSelection = {};

const matches = () =>
  JSON.parse(localStorage.getItem("app.matches") || "{}");
function saveMatch(animeId, sourceId, match) {
  const all = matches();
  all[animeId] = { sourceId, match };
  localStorage.setItem("app.matches", JSON.stringify(all));
}
function preferredSource() {
  const id = localStorage.getItem("app.source");
  return sourcePlugins.find((p) => p.id === id) || sourcePlugins[0] || null;
}

function openSheet(title) {
  $("sheetTitle").textContent = title;
  $("sheetBody").innerHTML = "";
  $("sheet").hidden = false;
  document.body.classList.add("sheet-open");
  return $("sheetBody");
}
function closeSheet() {
  $("sheet").hidden = true;
  document.body.classList.remove("sheet-open");
}

async function loadSource(item) {
  activeSource = preferredSource();
  sourceMatch = null;
  sourceEpisodes = [];
  sourceOptions = [];
  sourceSelection = {};
  renderSourceCard(item, "Searching source…");
  if (!activeSource) return renderSourceCard(item, "No source plugin.");
  try {
    const saved = matches()[item.id];
    if (saved && saved.sourceId === activeSource.id) {
      sourceMatch = saved.match;
    } else {
      const results = await callPlugin(activeSource, "search", item.title);
      sourceMatch = results.find((r) =>
        r.title.toLowerCase() === item.title.toLowerCase()) ||
        results[0] || null;
      if (sourceMatch) saveMatch(item.id, activeSource.id, sourceMatch);
    }
    if (!sourceMatch) {
      return renderSourceCard(item, "Not found in this source.");
    }
    if (activeSource.options) {
      sourceOptions = await callPlugin(activeSource, "options",
        sourceMatch).catch(() => []);
      const saved = JSON.parse(
        localStorage.getItem("app.sourceOptions") || "{}");
      sourceSelection = saved[item.id + ":" + activeSource.id] || {};
      for (const opt of sourceOptions) {
        if (sourceSelection[opt.id] === undefined) {
          sourceSelection[opt.id] = opt.default ??
            opt.choices[0]?.value;
        }
      }
    }
    await loadSourceEpisodes(item);
    if (current && current.id === item.id) {
      renderSourceCard(item);
      renderEpisodes(item);
      updateWatchBtn(item);
    }
  } catch (e) {
    renderSourceCard(item, "Source error: " + e.message);
  }
}

async function loadSourceEpisodes(item, force) {
  if (force) {
    // Refresh button: drop this source's cached episode lists
    // so callPlugin goes back to the network.
    const prefix = "cache:" + activeSource.id + ":episodes:";
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key);
    }
  }
  sourceEpisodes = await callPlugin(activeSource, "episodes",
    sourceMatch, null, sourceSelection);
  // Some sources (Aniyomi-style) list newest first.
  sourceEpisodes.sort((a, b) => a.number - b.number);
}

function renderSourceCard(item, note) {
  const box = $("dSource");
  box.innerHTML = "";
  if (!activeSource) return;
  const cardEl = document.createElement("div");
  cardEl.className = "source-card";
  cardEl.innerHTML =
    '<div class="source-name"></div><div class="found"></div>' +
    '<div class="actions">' +
    '<button class="btn ghost" data-act="source">Change source</button>' +
    '<button class="btn ghost" data-act="refresh">Refresh</button>' +
    '<button class="btn ghost" data-act="wrong">Wrong title?</button>' +
    "</div>";
  cardEl.querySelector(".source-name").textContent =
    activeSource.name + (activeSource.lang ? " · " + activeSource.lang : "");
  cardEl.querySelector(".found").textContent = note ||
    ("Found: " + sourceMatch.title + " · " +
     sourceEpisodes.length + " episodes");
  cardEl.querySelector('[data-act="source"]').onclick = () =>
    openSourcePicker(item);
  cardEl.querySelector('[data-act="wrong"]').onclick = () =>
    openWrongTitle(item);
  cardEl.querySelector('[data-act="refresh"]').onclick = async () => {
    // Search failed earlier (no match yet): redo the whole load
    // instead of asking the plugin for episodes of null.
    if (!sourceMatch) return loadSource(item);
    renderSourceCard(item, "Refreshing episodes…");
    try {
      await loadSourceEpisodes(item, true);
    } catch (e) {
      return renderSourceCard(item, "Source error: " + e.message);
    }
    if (current && current.id === item.id) {
      renderSourceCard(item);
      renderEpisodes(item);
      updateWatchBtn(item);
    }
  };
  for (const opt of sourceOptions) {
    const row = document.createElement("div");
    row.className = "option-row";
    const label = document.createElement("span");
    label.className = "option-label";
    label.textContent = opt.label;
    row.appendChild(label);
    const choose = async (value) => {
      sourceSelection[opt.id] = value;
      const saved = JSON.parse(
        localStorage.getItem("app.sourceOptions") || "{}");
      saved[item.id + ":" + activeSource.id] = sourceSelection;
      localStorage.setItem("app.sourceOptions", JSON.stringify(saved));
      renderSourceCard(item, "Loading episodes…");
      try {
        await loadSourceEpisodes(item);
      } catch (e) {
        return renderSourceCard(item, "Source error: " + e.message);
      }
      if (current && current.id === item.id) {
        renderSourceCard(item);
        renderEpisodes(item);
        updateWatchBtn(item);
      }
    };
    if (opt.choices.length > 4) {
      // Many choices (e.g. 22 seasons) become a dropdown instead
      // of a wall of chips.
      const select = document.createElement("select");
      select.className = "option-select";
      for (const choice of opt.choices) {
        const option = document.createElement("option");
        option.value = choice.value;
        option.textContent = choice.label;
        option.selected =
          String(sourceSelection[opt.id]) === String(choice.value);
        select.appendChild(option);
      }
      select.onchange = () => {
        const choice = opt.choices.find(
          (c) => String(c.value) === select.value);
        choose(choice ? choice.value : select.value);
      };
      row.appendChild(select);
    } else {
      for (const choice of opt.choices) {
        const chip = document.createElement("button");
        chip.className = "chip" +
          (String(sourceSelection[opt.id]) === String(choice.value)
            ? " active" : "");
        chip.textContent = choice.label;
        chip.onclick = () => choose(choice.value);
        row.appendChild(chip);
      }
    }
    cardEl.appendChild(row);
  }
  box.appendChild(cardEl);
}

// User-imported source plugins: the plugin file's code is kept in
// localStorage and evaluated on startup, so sources can live
// outside the repository. Same contract as plugins/ files: the
// code calls registerSourcePlugin(plugin).
function customSources() {
  try {
    return JSON.parse(localStorage.getItem("app.customSources") || "{}");
  } catch { return {}; }
}

function saveCustomSources(saved) {
  localStorage.setItem("app.customSources", JSON.stringify(saved));
}

function loadCustomSources() {
  for (const [id, entry] of Object.entries(customSources())) {
    // Entries are code strings, or {code, name} for a renamed copy.
    const code = typeof entry === "string" ? entry : entry.code;
    const before = sourcePlugins.length;
    try {
      new Function(code)();
      const plugin = sourcePlugins[before];
      if (plugin) {
        plugin.id = id;
        if (entry.name) plugin.name = entry.name;
        plugin.custom = true;
      }
      vlog("custom source loaded:", id);
    } catch (e) {
      vlog("custom source failed:", id, e.message);
    }
  }
}

function removeCustomSource(item, source) {
  if (!confirm('Remove source "' + source.name + '"?')) return;
  const saved = customSources();
  delete saved[source.id];
  saveCustomSources(saved);
  const index = sourcePlugins.indexOf(source);
  if (index >= 0) sourcePlugins.splice(index, 1);
  if (localStorage.getItem("app.source") === source.id) {
    localStorage.removeItem("app.source");
  }
  vlog("custom source removed:", source.id);
  openSourcePicker(item);
  loadSource(item);
}

function importSourceFile(item) {
  const input = document.createElement("input");
  input.type = "file";
  // Android has no MIME type for .js, so any filter hides the file.
  input.accept = "*/*";
  input.style.display = "none";
  document.body.appendChild(input);
  input.onchange = async () => {
    const file = input.files[0];
    input.remove();
    if (!file) return;
    const code = await file.text();
    const before = sourcePlugins.length;
    try {
      new Function(code)();
    } catch (e) {
      alert("Could not load source: " + e.message);
      return;
    }
    const added = sourcePlugins.slice(before);
    if (!added.length) {
      alert("That file did not register a source plugin.");
      return;
    }
    const plugin = added[0];
    plugin.custom = true;
    const existing = sourcePlugins.slice(0, before)
      .find((p) => p.id === plugin.id);
    if (existing) {
      // Duplicate: let the user replace, keep both, or cancel.
      sourcePlugins.splice(before);
      const body = openSheet("Source already exists");
      const msg = document.createElement("p");
      msg.textContent = '"' + existing.name + '" (' + existing.id +
        ") is already installed. What do you want to do?";
      body.appendChild(msg);
      const option = (label, fn) => {
        const btn = document.createElement("button");
        btn.className = "btn ghost";
        btn.textContent = label;
        btn.onclick = fn;
        body.appendChild(btn);
      };
      option("Replace it", () => {
        const index = sourcePlugins.indexOf(existing);
        sourcePlugins.splice(index, 1, plugin);
        finishImport(item, plugin, code);
      });
      option("Keep both with a new name", () => {
        const name = prompt("New name for this copy:",
          plugin.name + " copy");
        if (!name) return openSourcePicker(item);
        plugin.name = name;
        plugin.id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, "") || plugin.id + "-copy";
        if (sourcePlugins.some((p) => p.id === plugin.id)) {
          plugin.id += "-" + Date.now().toString(36);
        }
        sourcePlugins.push(plugin);
        finishImport(item, plugin, code, name);
      });
      option("Cancel", () => openSourcePicker(item));
      return;
    }
    finishImport(item, plugin, code);
  };
  input.click();
}

function finishImport(item, plugin, code, renamedTo) {
  const saved = customSources();
  saved[plugin.id] = renamedTo ? { code, name: renamedTo } : code;
  try {
    saveCustomSources(saved);
  } catch {
    alert("Source loaded, but localStorage is full: " +
      "it will not survive a restart.");
  }
  vlog("custom source imported:", plugin.id);
  localStorage.setItem("app.source", plugin.id);
  closeSheet();
  loadSource(item);
}

function openSourcePicker(item) {
  const body = openSheet("Select source");
  for (const source of sourcePlugins) {
    const row = document.createElement("div");
    row.className = "source-row" +
      (activeSource && source.id === activeSource.id ? " selected" : "");
    row.innerHTML = '<div class="grow"><div class="name"></div>' +
      '<div class="sub"></div></div><div class="check"></div>' +
      (source.custom
        ? '<button class="remove" title="Remove source">🗑</button>'
        : "");
    row.querySelector(".name").textContent = source.name;
    row.querySelector(".sub").textContent = source.lang || "";
    row.querySelector(".check").textContent =
      activeSource && source.id === activeSource.id ? "✓" : "";
    row.onclick = () => {
      localStorage.setItem("app.source", source.id);
      closeSheet();
      loadSource(item);
    };
    const remove = row.querySelector(".remove");
    if (remove) {
      remove.onclick = (e) => {
        e.stopPropagation();
        removeCustomSource(item, source);
      };
    }
    body.appendChild(row);
  }
  const add = document.createElement("button");
  add.className = "btn ghost";
  add.textContent = "+ Add source from file";
  add.onclick = () => importSourceFile(item);
  body.appendChild(add);
}

function openWrongTitle(item) {
  const body = openSheet("Wrong title?");
  const bar = document.createElement("div");
  bar.className = "sheet-search";
  bar.innerHTML = '<input type="search" autocomplete="off">' +
    '<button type="button" data-act="toggle">List</button>';
  const input = bar.querySelector("input");
  input.value = item.title;
  const results = document.createElement("div");
  body.append(bar, results);
  let grid = true;
  let timer;
  const pick = async (match) => {
    saveMatch(item.id, activeSource.id, match);
    closeSheet();
    loadSource(item);
  };
  const render = (list) => {
    results.innerHTML = "";
    if (!list.length) {
      results.innerHTML = '<div class="msg">Nothing found.</div>';
      return;
    }
    if (grid) {
      const wrap = document.createElement("div");
      wrap.className = "grid sheet-grid";
      for (const match of list) {
        const el = card(match);
        el.onclick = () => pick(match);
        wrap.appendChild(el);
      }
      results.appendChild(wrap);
    } else {
      for (const match of list) {
        const row = document.createElement("div");
        row.className = "match-row";
        row.innerHTML = '<img alt=""><div class="grow">' +
          '<div class="name"></div><div class="sub"></div></div>';
        row.querySelector("img").src = match.cover || "";
        row.querySelector(".name").textContent = match.title;
        row.querySelector(".sub").textContent =
          [match.year, match.episodes ? match.episodes + " episodes" : null]
            .filter(Boolean).join(" · ");
        row.onclick = () => pick(match);
        results.appendChild(row);
      }
    }
  };
  const run = async () => {
    const q = input.value.trim();
    if (!q) return render([]);
    try {
      render(await callPlugin(activeSource, "search", q));
    } catch (e) {
      results.innerHTML = "";
      const msg = document.createElement("div");
      msg.className = "msg";
      msg.textContent = "Search failed: " + e.message;
      results.appendChild(msg);
    }
  };
  bar.querySelector('[data-act="toggle"]').onclick = (ev) => {
    grid = !grid;
    ev.target.textContent = grid ? "List" : "Grid";
    run();
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 450);
  });
  run();
}

// Progress comes from the REX Lua script (progress.json in the
// shared folder, keyed by the playlist title "Title EPn") and is
// merged into localStorage so it survives the file being replaced
// by the next playback session.
const progressAll = () =>
  JSON.parse(localStorage.getItem("app.progress") || "{}");

// Playlist title for an episode: "EP1 - <ani.zip name>".
// Progress is keyed by this exact string, so lookup also tries
// the older forms with the anime title.
function episodeTitle(item, ep) {
  const meta = (item.episodesList || [])
    .find((e) => e.number === ep.number);
  const name = meta?.title || ep.title;
  return "EP" + ep.number + (name ? " - " + name : "");
}
function episodeProgress(item, number) {
  const all = progressAll();
  const title = episodeTitle(item, { number });
  return all[title] ||
    all[item.title + " " + title] ||
    all[item.title + " EP" + number] || null;
}
function isWatched(progress) {
  return progress && progress.duration > 0 &&
    progress.position / progress.duration >= 0.9;
}
function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const sec = Math.floor(seconds % 60);
  return m + ":" + String(sec).padStart(2, "0");
}

async function refreshProgress(item) {
  try {
    const list = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "progress.json");
      xhr.onload = () => {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch (e) { reject(e); }
      };
      xhr.onerror = reject;
      xhr.send();
    });
    const all = progressAll();
    for (const entry of list) {
      if (entry.title && entry.duration > 0) {
        all[entry.title] = {
          position: entry.position, duration: entry.duration,
        };
      }
    }
    localStorage.setItem("app.progress", JSON.stringify(all));
  } catch { /* no progress file yet */ }
  if (current && current.id === item.id) {
    renderEpisodes(item);
    updateWatchBtn(item);
  }
}

// Continue target: furthest episode started but not finished,
// otherwise the first unwatched playable one.
function watchTarget(item) {
  const playable = sourceEpisodes;
  if (!playable.length) return null;
  const started = playable.filter((ep) => {
    const progress = episodeProgress(item, ep.number);
    return progress && progress.position > 30 && !isWatched(progress);
  });
  if (started.length) {
    const episode = started[started.length - 1];
    return { episode, progress: episodeProgress(item, episode.number) };
  }
  const next = playable.find((ep) =>
    !isWatched(episodeProgress(item, ep.number)));
  return { episode: next || playable[0], progress: null,
    allWatched: !next };
}

function updateWatchBtn(item) {
  const btn = $("dWatch");
  const target = watchTarget(item);
  btn.disabled = !target;
  if (!target) {
    btn.textContent = "▶ Watch";
  } else if (target.progress) {
    btn.textContent = "▶ Continue EP" + target.episode.number +
      " · " + formatTime(target.progress.position);
  } else if (target.allWatched) {
    btn.textContent = "↻ Watch again EP" + target.episode.number;
  } else {
    btn.textContent = "▶ Watch EP" + target.episode.number;
  }
  btn.onclick = target
    ? () => playEpisode(item, target.episode, target.progress)
    : null;
}

const streamCache = new Map();
const streamPending = new Map();
async function resolveStreams(episode) {
  // Key must identify the episode across anime/sources: some
  // plugins only set episodeId, and number alone collides
  // (EP1 of one anime served EP1 of the previous one).
  const key = (activeSource ? activeSource.id : "") + ":" +
    episode.number + ":" +
    (episode.episodeId || episode.url || episode.id || "");
  if (streamCache.has(key)) return streamCache.get(key);
  // /ep/<n> and /ep/<n>/qualities arrive together when advancing
  // in the player; share one in-flight resolution instead of
  // fetching the source page twice (slow sources time out).
  if (streamPending.has(key)) return streamPending.get(key);
  const pending = (async () => {
    let streams = [];
    try {
      streams = await activeSource.streams(ctx, episode);
    } catch { /* fall back to the episode's own stream */ }
    if (!streams.length && episode.stream) {
      streams = [{ name: "Default", url: episode.stream }];
    }
    if (streams.length) streamCache.set(key, streams);
    return streams;
  })();
  streamPending.set(key, pending);
  try {
    return await pending;
  } finally {
    streamPending.delete(key);
  }
}

async function resolveStream(episode) {
  return (await resolveStreams(episode))[0] || null;
}

// Serves the episode list through the shell's local server. Each
// episode is a route resolved on demand by the source plugin when
// the player asks for it, so the playlist can hold the whole rest
// of the series without resolving anything up front. HLS manifests
// are rewritten so disguised segments (.jpg) become /seg routes
// with a media extension, proxied natively with the source headers.
async function serveEpisodes(list) {
  const byNumber = new Map(list.map((ep) => [ep.number, ep]));
  const segments = new Map(); // "ep/index" -> {url, headers}
  const manifests = new Map(); // url -> text, quality switches reuse
  const handler = async (req) => {
    vlog("serve:", req.method, req.path);
    const seg = req.path.match(/^\/seg\/(\d+)\/(\d+)\.m4s/);
    if (seg) {
      const target = segments.get(seg[1] + "/" + seg[2]);
      if (!target) return { status: 404, body: "unknown segment" };
      // Nested playlist (master -> variant/audio): rewrite it
      // too, or its segment/key URIs escape to this server raw.
      if (/\.m3u8(\?|$)/.test(target.url)) {
        return serveManifest(Number(seg[1]), target.url,
          target.headers);
      }
      const headers = { ...target.headers };
      if (req.headers.range) headers.Range = req.headers.range;
      return { proxy: target.url, headers };
    }
    const epMatch = req.path.match(
      /^\/ep\/(\d+)(?:\/(qualities|q\/(\d+)))?(\.(m3u8|mp4|mkv))?$/);
    if (!epMatch) return { status: 404, body: "not found: " + req.path };
    const ep = byNumber.get(Number(epMatch[1]));
    if (!ep) return { status: 404, body: "unknown episode" };
    const streams = await resolveStreams(ep);
    if (!streams.length) {
      return { status: 404, body: "no stream for EP" + ep.number };
    }
    // Lazy qualities: the player asks <item>/qualities and gets
    // the plugin's stream list as routes back into this server,
    // so headers/signatures resolve at play time like the rest.
    if (epMatch[2] === "qualities") {
      const list = streams.map((stream, index) => ({
        label: stream.name || "Server " + (index + 1),
        height: Number((stream.name || "").match(/(\d{3,4})p/)?.[1]) || 0,
        url: "/ep/" + ep.number + "/q/" + index,
      }));
      return {
        status: 200,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(list),
      };
    }
    const stream = epMatch[3] !== undefined
      ? streams[Number(epMatch[3])] : streams[0];
    if (!stream) return { status: 404, body: "unknown quality" };
    const headers = stream.headers || {};
    const isHls = (stream.type || "").includes("mpegurl") ||
      !/\.(mp4|mkv|webm)(\?|$)/.test(stream.url);
    if (!isHls) {
      const proxyHeaders = { ...headers };
      if (req.headers.range) proxyHeaders.Range = req.headers.range;
      return { proxy: stream.url, headers: proxyHeaders };
    }
    // Variant of a master with separate audio renditions: a bare
    // variant playlist has no audio, so serve a synthetic master
    // pairing this variant with the master's audio/subtitle
    // renditions. Plugins opt in via stream.master.
    if (stream.master && stream.master !== stream.url) {
      return serveVariantWithRenditions(ep.number, stream, headers);
    }
    return serveManifest(ep.number, stream.url, headers);
  };
  function register(epNumber, abs, headers) {
    const index = segments.size;
    segments.set(epNumber + "/" + index, { url: abs, headers });
    return "/seg/" + epNumber + "/" + index + ".m4s";
  }
  async function serveVariantWithRenditions(epNumber, stream, headers) {
    const res = await ctx.fetch(stream.master, { headers });
    if (!res.ok) return serveManifest(epNumber, stream.url, headers);
    const lines = (await res.text()).split("\n");
    const out = ["#EXTM3U", "#EXT-X-VERSION:6"];
    let streamInf = null;
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].trim();
      if (t.startsWith("#EXT-X-MEDIA:")) {
        out.push(t.replace(/URI="([^"]+)"/,
          (_, uri) => 'URI="' + register(epNumber,
            new URL(uri, stream.master).href, headers) + '"'));
      } else if (t.startsWith("#EXT-X-STREAM-INF:")) {
        streamInf = t;
      } else if (t && !t.startsWith("#") && streamInf) {
        if (new URL(t, stream.master).href === stream.url) {
          out.push(streamInf);
          out.push(register(epNumber, stream.url, headers));
        }
        streamInf = null;
      }
    }
    if (out.length < 4) {
      return serveManifest(epNumber, stream.url, headers);
    }
    return {
      status: 200,
      headers: { "Content-Type": "application/vnd.apple.mpegurl" },
      body: out.join("\n") + "\n",
    };
  }
  async function serveManifest(epNumber, url, headers) {
    vlog("serveManifest", epNumber, url);
    let text = manifests.get(url);
    if (!text) {
      // No timeout here meant a hung upstream manifest left the
      // player loading forever on quality switch; retry once.
      let lastError = null;
      for (let attempt = 0; attempt < 2 && !text; attempt++) {
        try {
          // ctx.fetch routes forbidden headers (Origin/Referer)
          // through the shell's native fetch; page fetch would
          // drop them and some manifest hosts reject the request.
          const res = await ctx.fetch(url, { headers });
          vlog("serveManifest status", res.status);
          if (!res.ok) {
            return { status: 502, body: "manifest " + res.status };
          }
          text = await res.text();
          vlog("serveManifest bytes", text.length);
        } catch (e) {
          lastError = e;
          vlog("serveManifest failed", url, e.message);
        }
      }
      if (!text) {
        return { status: 502, body: "manifest " + lastError.message };
      }
      manifests.set(url, text);
    }
    const fix = (uri) =>
      register(epNumber, new URL(uri, url).href, headers);
    const body = text.split("\n").map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g,
          (_, uri) => 'URI="' + fix(uri) + '"');
      }
      return fix(t);
    }).join("\n");
    return {
      status: 200,
      headers: { "Content-Type": "application/vnd.apple.mpegurl" },
      body,
    };
  }
  return WebShell.serve(handler);
}

async function playEpisode(item, episode, resume) {
  // Whole series in number order: REX shows the position as
  // index/total and starts at the item matching the intent data,
  // so clicking EP2 opens 2/219, not 1/218.
  const seenNumbers = new Set();
  const list = [...sourceEpisodes]
    .sort((a, b) => a.number - b.number)
    .filter((ep) => !seenNumbers.has(ep.number) &&
      seenNumbers.add(ep.number));
  const startIndex = list.findIndex((ep) => ep.number === episode.number);
  if (startIndex < 0) return;
  // Fail fast if the clicked episode has no stream at all.
  const firstStream = await resolveStream(list[startIndex]);
  if (!firstStream) {
    alert("No stream found for EP" + episode.number);
    return;
  }
  let urls;
  try {
    const base = await serveEpisodes(list);
    vlog("local server:", base);
    urls = list.map((ep) => base + "/ep/" + ep.number);
  } catch (e) {
    // Old shell without the local server: direct URL, first only.
    vlog("local server unavailable, direct play:", e.message);
    urls = [firstStream.url];
  }
  const titles = list.slice(0, urls.length)
    .map((ep) => episodeTitle(item, ep));
  const startUrl = urls.length > 1 ? urls[startIndex] : urls[0];
  const extras = {
    video_list: { $type: "uriArray", value: urls },
    "video_list.name": titles,
    video_list_is_explicit: true,
    title: titles[startIndex] || titles[0],
  };
  if (resume && resume.position > 30 && !isWatched(resume)) {
    extras.position = Math.floor(resume.position * 1000);
  }
  if (firstStream.subs) {
    extras.subs = { $type: "uriArray", value: firstStream.subs };
    extras["subs.enable"] = { $type: "uriArray", value: firstStream.subs };
  }
  const intent = {
    action: "android.intent.action.VIEW",
    data: startUrl,
    type: /\.(mp4|mkv|webm)(\?|$)/.test(firstStream.url)
      ? "video/*" : "application/vnd.apple.mpegurl",
    package: playerPackage,
    clipData: urls,
    flags: ["GRANT_READ_URI_PERMISSION"],
    extras,
  };
  vlog("intent to REX:", intent);
  try {
    const result = await WebShell.startActivityForResult(intent);
    vlog("REX result:", result);
    refreshProgress(item);
  } catch (e) {
    alert("Could not open REX Player: " + e.message);
  }
}

function showDetail(item) {
  current = item;
  $("dBanner").src = item.banner || item.cover || "";
  $("dTitle").textContent = item.title;
  $("dMeta").textContent = [
    item.score ? "★ " + (item.score / 10).toFixed(1) : null,
    item.year, item.format,
    item.episodes ? item.episodes + " episodes" : null,
    item.status,
    item.nextEpisode ? "next: ep. " + item.nextEpisode.episode : null,
  ].filter(Boolean).join("  ·  ");
  const genres = $("dGenres");
  genres.innerHTML = "";
  for (const genre of item.genres || []) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = genre;
    genres.appendChild(chip);
  }
  $("dDesc").textContent = item.description || "No synopsis.";
  renderEpisodes(item);
  updateFollowBtn();
  updateWatchBtn(item);
  loadSource(item);
  refreshProgress(item);
  $("home").style.display = "none";
  $("detail").style.display = "block";
  window.scrollTo(0, 0);
}

function renderEpisodes(item) {
  const box = $("dEpisodes");
  let list = item.episodesList && item.episodesList.length
    ? item.episodesList
    : Array.from({ length: item.episodes || 0 }, (_, i) => ({
        number: i + 1,
      }));
  // With a source selection active (e.g. one season), show only
  // the episodes the source actually has, instead of the whole
  // catalog list with most rows unplayable.
  if (sourceEpisodes.length && sourceOptions.length) {
    const available = new Set(sourceEpisodes.map((ep) => ep.number));
    list = list.filter((ep) => available.has(ep.number));
  }
  if (!list.length) { box.innerHTML = ""; return; }
  box.innerHTML = "<h3>Episodes</h3>";
  for (const ep of list) {
    const row = document.createElement("div");
    row.className = "episode";
    row.innerHTML = (ep.thumbnail
      ? '<img loading="lazy" alt="">'
      : '<div class="thumb-fallback">' + ep.number + "</div>") +
      '<div class="info"><div class="name"></div>' +
      '<div class="sub"></div></div>';
    if (ep.thumbnail) row.querySelector("img").src = ep.thumbnail;
    const playable = sourceEpisodes.find((s) => s.number === ep.number);
    if (playable) {
      row.classList.add("playable");
      const play = document.createElement("div");
      play.className = "play";
      play.textContent = "▶";
      row.appendChild(play);
      row.onclick = () => playEpisode(item, playable,
        episodeProgress(item, ep.number));
    }
    row.querySelector(".name").textContent =
      "EP" + ep.number + (ep.title ? " - " + ep.title : "");
    const progress = episodeProgress(item, ep.number);
    if (progress && progress.duration > 0) {
      const pct = Math.min(100,
        progress.position / progress.duration * 100);
      if (isWatched(progress)) row.classList.add("watched");
      const bar = document.createElement("div");
      bar.className = "progress";
      bar.innerHTML = "<i></i>";
      bar.querySelector("i").style.width = pct + "%";
      row.querySelector(".info").appendChild(bar);
    }
    row.querySelector(".sub").textContent = [
      ep.airingAt
        ? new Date(ep.airingAt * 1000).toLocaleDateString("pt-BR")
        : null,
      ep.runtime ? ep.runtime + " min" : null,
      ep.site,
      progress && progress.position > 30 && !isWatched(progress)
        ? formatTime(progress.position) + " / " +
          formatTime(progress.duration)
        : null,
      isWatched(progress) ? "✓ Watched" : null,
    ].filter(Boolean).join("  ·  ");
    box.appendChild(row);
  }
}

function updateFollowBtn() {
  const isFollowing = followed().some((i) => i.id === current.id);
  $("dFollow").textContent = isFollowing ? "✓ Following" : "+ Follow";
}

async function start() {
  const loaded = await loadPlugins();
  loadCustomSources();
  activePlugin = loaded[0];
  if (!activePlugin) {
    showMessage("No plugin loaded.");
    return;
  }
  $("dFollow").onclick = () => {
    let list = followed();
    list = list.some((i) => i.id === current.id)
      ? list.filter((i) => i.id !== current.id)
      : [{ ...current, addedAt: Date.now() }, ...list];
    saveFollowed(list);
    updateFollowBtn();
  };
  $("sheetClose").onclick = closeSheet;
  document.querySelector(".sheet-backdrop").onclick = closeSheet;
  bindSearch();
  bindPullRefresh();
  bindSwipeLoadMore();
  history.replaceState(view, "");
  renderView();
}

window.addEventListener("error", (ev) => {
  const home = document.getElementById("home");
  if (home) showMessage("Error: " + (ev.message || "unknown") +
    " (" + (ev.filename || "") + ":" + (ev.lineno || "") + ")");
});
start().catch((e) => {
  showMessage("Failed to start: " + e.message);
});
