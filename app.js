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
  el.onclick = () => openDetail(item.id);
  return el;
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
    let lists = await Promise.all([
      callPlugin(activePlugin, "trending", undefined, () => loadHome()),
      callPlugin(activePlugin, "popular", undefined, () => loadHome()),
      callPlugin(activePlugin, "recent", undefined, () => loadHome()),
    ]);
    render(...lists);
  } catch (e) {
    home.innerHTML = '<div class="msg">Failed to load: ' + e.message +
      "<br>No cache yet — network is required the first time.</div>";
  }
}

let searchTimer;
function bindSearch() {
  const clear = $("clearSearch");
  clear.onclick = () => {
    $("search").value = "";
    clear.style.display = "none";
    loadHome();
    $("search").focus();
  };
  $("search").addEventListener("input", (ev) => {
    clear.style.display = ev.target.value ? "flex" : "none";
    clearTimeout(searchTimer);
    const q = ev.target.value.trim();
    searchTimer = setTimeout(async () => {
      if (!q) return loadHome();
      const home = $("home");
      try {
        const results = await callPlugin(activePlugin, "search", q,
          () => bindSearchRefresh(q));
        home.innerHTML = "";
        home.appendChild(section('Results for "' + q + '"', results, "search"));
      } catch (e) {
        home.innerHTML = '<div class="msg">Search failed: ' + e.message + "</div>";
      }
    }, 450);
  });
}
async function bindSearchRefresh(q) {
  if ($("search").value.trim() !== q) return;
  const results = await callPlugin(activePlugin, "search", q);
  $("home").innerHTML = "";
  $("home").appendChild(section('Results for "' + q + '"', results, "search"));
}

async function openDetail(id) {
  try {
    current = await callPlugin(activePlugin, "details", id,
      (fresh) => { if (current && current.id === id) showDetail(fresh); });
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
      if (!rich.length || !current || current.id !== item.id) continue;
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
  $("dGenres").innerHTML = (item.genres || [])
    .map((g) => '<span class="chip">' + g + "</span>").join("");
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
      "Episode " + ep.number + (ep.title ? " — " + ep.title : "");
    row.querySelector(".sub").textContent = [
      ep.airingAt
        ? new Date(ep.airingAt * 1000).toLocaleDateString()
        : null,
      ep.runtime ? ep.runtime + " min" : null,
      ep.site,
    ].filter(Boolean).join("  ·  ");
    if (ep.overview) {
      const overview = document.createElement("div");
      overview.className = "overview";
      overview.textContent = ep.overview;
      row.querySelector(".info").appendChild(overview);
    }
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
    $("home").innerHTML = '<div class="msg">No plugin loaded.</div>';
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
  $("dBack").onclick = () => {
    $("detail").style.display = "none";
    $("home").style.display = "block";
    loadHome();
  };
  bindSearch();
  loadHome();
}

window.addEventListener("error", (ev) => {
  const home = document.getElementById("home");
  if (home) home.innerHTML = '<div class="msg">Error: ' +
    (ev.message || "unknown") + "<br>" +
    (ev.filename || "") + ":" + (ev.lineno || "") + "</div>";
});
start().catch((e) => {
  document.getElementById("home").innerHTML =
    '<div class="msg">Failed to start: ' + e.message + "</div>";
});
