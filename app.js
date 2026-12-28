// App: carrega plugins da lista, oferece ctx {fetch, cache, log},
// cache em localStorage com validade e stale-while-revalidate.
const plugins = [];
window.registerPlugin = (plugin) => plugins.push(plugin);

const TTL = {
  trending: 6 * 3600e3, popular: 6 * 3600e3, recent: 6 * 3600e3,
  search: 24 * 3600e3, details: 7 * 24 * 3600e3,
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
    } catch { /* cheio: segue sem cache */ }
  },
};

const ctx = {
  fetch: (...args) => fetch(...args),
  cache,
  log: (...args) => console.log("[plugin]", ...args),
};

// Chama método do plugin com cache: válido -> direto; vencido ->
// devolve o velho e atualiza em seguida (onUpdate); sem cache ->
// espera a rede. Sem cache e sem rede, o erro sobe.
async function callPlugin(plugin, method, arg, onUpdate) {
  const key = plugin.id + ":" + method +
    (arg !== undefined ? ":" + String(arg).toLowerCase() : "");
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
      s.onerror = () => reject(new Error("não carregou " + file));
      document.head.appendChild(s);
    });
  }
  return plugins;
}

// ---------- interface ----------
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
    sec.innerHTML += '<div class="msg">Nada por aqui ainda.</div>';
  } else {
    const row = document.createElement("div");
    row.className = variant === "busca" ? "grid" : "row";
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
      if (mine.length) home.appendChild(section("Seguindo", mine));
      home.appendChild(section("Em alta", trending, "alta"));
      home.appendChild(section("Populares", popular, "popular"));
      home.appendChild(section("Recentes", recent, "recente"));
    };
    let lists = await Promise.all([
      callPlugin(activePlugin, "trending", undefined, () => loadHome()),
      callPlugin(activePlugin, "popular", undefined, () => loadHome()),
      callPlugin(activePlugin, "recent", undefined, () => loadHome()),
    ]);
    render(...lists);
  } catch (e) {
    home.innerHTML = '<div class="msg">Erro ao carregar: ' + e.message +
      "<br>Sem cache ainda — precisa de rede na primeira vez.</div>";
  }
}

let searchTimer;
function bindSearch() {
  $("search").addEventListener("input", (ev) => {
    clearTimeout(searchTimer);
    const q = ev.target.value.trim();
    searchTimer = setTimeout(async () => {
      if (!q) return loadHome();
      const home = $("home");
      try {
        const results = await callPlugin(activePlugin, "search", q,
          () => bindSearchRefresh(q));
        home.innerHTML = "";
        home.appendChild(section('Resultados para "' + q + '"', results, "busca"));
      } catch (e) {
        home.innerHTML = '<div class="msg">Erro na busca: ' + e.message + "</div>";
      }
    }, 450);
  });
}
async function bindSearchRefresh(q) {
  if ($("search").value.trim() !== q) return;
  const results = await callPlugin(activePlugin, "search", q);
  $("home").innerHTML = "";
  $("home").appendChild(section('Resultados para "' + q + '"', results, "busca"));
}

async function openDetail(id) {
  try {
    current = await callPlugin(activePlugin, "details", id,
      (fresh) => { if (current && current.id === id) showDetail(fresh); });
  } catch (e) { alert("Erro: " + e.message); return; }
  showDetail(current);
}

function showDetail(item) {
  current = item;
  $("dBanner").src = item.banner || item.cover || "";
  $("dTitle").textContent = item.title;
  $("dMeta").textContent = [
    item.score ? "★ " + (item.score / 10).toFixed(1) : null,
    item.year, item.format,
    item.episodes ? item.episodes + " episódios" : null,
    item.status,
    item.nextEpisode ? "próximo: ep. " + item.nextEpisode.episode : null,
  ].filter(Boolean).join("  ·  ");
  $("dGenres").innerHTML = (item.genres || [])
    .map((g) => '<span class="chip">' + g + "</span>").join("");
  $("dDesc").textContent = item.description || "Sem sinopse.";
  updateFollowBtn();
  $("home").style.display = "none";
  $("detail").style.display = "block";
  window.scrollTo(0, 0);
}

function updateFollowBtn() {
  const isFollowing = followed().some((i) => i.id === current.id);
  $("dFollow").textContent = isFollowing ? "✓ Seguindo" : "+ Seguir";
}

async function start() {
  const loaded = await loadPlugins();
  activePlugin = loaded[0];
  if (!activePlugin) {
    $("home").innerHTML = '<div class="msg">Nenhum plugin carregado.</div>';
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
  if (home) home.innerHTML = '<div class="msg">Erro: ' +
    (ev.message || "desconhecido") + "<br>" +
    (ev.filename || "") + ":" + (ev.lineno || "") + "</div>";
});
start().catch((e) => {
  document.getElementById("home").innerHTML =
    '<div class="msg">Erro ao iniciar: ' + e.message + "</div>";
});
