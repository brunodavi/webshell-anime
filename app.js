const plugins = [];
const metadataPlugins = [];
window.registerPlugin = (plugin) => plugins.push(plugin);
window.registerMetadataPlugin = (plugin) => metadataPlugins.push(plugin);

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

const ctx = {
  fetch: (...args) => fetch(...args),
  cache,
  log: (...args) => console.log("[plugin]", ...args),
};

// Fresh cache returns directly; stale cache returns immediately
// and refreshes via onUpdate; no cache waits for the network.
async function callPlugin(plugin, method, arg, onUpdate) {
  const key = plugin.id + ":" + method +
    (arg !== undefined ? ":" +
      String(arg && arg.id !== undefined ? arg.id : arg).toLowerCase() : "");
  const hit = cache.get(key);
  const fresh = hit && Date.now() - hit.savedAt < hit.ttl;
  const run = async () => {
    const data = await plugin[method](ctx, arg);
    cache.set(key, data, TTL[method] || 3600e3);
    return data;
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

function section(title, items, variant) {
  const sec = document.createElement("section");
  sec.innerHTML = "<h2></h2>";
  sec.querySelector("h2").textContent = title;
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
  return state.name + ":" + (state.query || state.id || "");
}

function navigate(state, push = true) {
  scrolls[viewKey(view)] = window.scrollY;
  view = state;
  if (push) history.pushState(state, "");
  else history.replaceState(state, "");
  renderView();
}

function renderView() {
  const input = $("search");
  input.value = view.name === "search" ? view.query : "";
  $("clearSearch").style.display = input.value ? "flex" : "none";
  if (view.name === "detail") return openDetail(view.id);
  $("detail").style.display = "none";
  $("home").style.display = "block";
  if (view.name === "search") runSearch(view.query);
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
      if (mine.length) home.appendChild(section("Following", mine));
      home.appendChild(section("Trending", trending));
      home.appendChild(section("Popular", popular));
      home.appendChild(section("Recent", recent));
    };
    const lists = await Promise.all([
      callPlugin(activePlugin, "trending", undefined,
        () => { if (view.name === "home") loadHome(); }),
      callPlugin(activePlugin, "popular", undefined,
        () => { if (view.name === "home") loadHome(); }),
      callPlugin(activePlugin, "recent", undefined,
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
    if (view.name === "search") history.back();
    else { input.value = ""; clear.style.display = "none"; }
    input.focus();
  };
  input.addEventListener("input", () => {
    clear.style.display = input.value ? "flex" : "none";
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
  $("home").style.display = "none";
  $("detail").style.display = "block";
  window.scrollTo(0, 0);
}

function renderEpisodes(item) {
  const box = $("dEpisodes");
  const list = item.episodesList && item.episodesList.length
    ? item.episodesList
    : Array.from({ length: item.episodes || 0 }, (_, i) => ({
        number: i + 1,
      }));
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
    row.querySelector(".name").textContent =
      "EP" + ep.number + (ep.title ? " - " + ep.title : "");
    row.querySelector(".sub").textContent = [
      ep.airingAt
        ? new Date(ep.airingAt * 1000).toLocaleDateString("pt-BR")
        : null,
      ep.runtime ? ep.runtime + " min" : null,
      ep.site,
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
  activePlugin = loaded[0];
  if (!activePlugin) {
    showMessage("No plugin loaded.");
    return;
  }
  $("dFollow").onclick = () => {
    let list = followed();
    list = list.some((i) => i.id === current.id)
      ? list.filter((i) => i.id !== current.id)
      : [current, ...list];
    saveFollowed(list);
    updateFollowBtn();
  };
  $("dBack").onclick = () => history.back();
  bindSearch();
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
