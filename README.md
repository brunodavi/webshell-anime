# webshell-anime

Anime app in plain HTML/CSS/JS, running inside
[web-shell](https://github.com/brunodavi/web-shell): the Android
shell loads this page from the shared folder
`Android/media/com.webshell/` and exposes the JS intent bridge.

No build, no framework, no server: edit a file and reopen the
app to see the change.

## Structure

```
index.html                  visual shell markup
style.css                   dark theme (black/white/gray)
app.js                      home, search, details, follow, cache
plugins.js                  active plugin list
plugins/anilist.js          AniList search plugin
plugins/anizip.js
plugins/test-server.js      source plugin backed by the test stream server
plugins/mock-local.js       offline fake source, same contract           ani.zip episode metadata plugin
webshell.js                 JS <-> Android bridge (intents)
lua-scripts/                REX Player scripts (progress)
```

## Search plugins

A plugin is a plain JS object with on-demand methods in method
shorthand. It receives `ctx { fetch, cache, log }` from the app
and never touches the DOM or `localStorage`, so it can be tested
in Node with a fake `ctx`.

```js
const plugin = {
  id: "anilist",
  name: "AniList",

  async trending(ctx) { /* ... */ },
  async popular(ctx) { /* ... */ },
  async recent(ctx) { /* ... */ },
  async search(ctx, query) { /* ... */ },
  async details(ctx, id) { /* ... */ },
};

registerPlugin(plugin);
```

Every method returns normalized items:
`{ id, title, cover, banner, score, year, episodes, status, genres, description }`.
The interface never sees the source format.

A new plugin is a file in `plugins/` plus one line in
`plugins.js`.

Metadata plugins are separate: they only enrich the episode
list of an item the search plugin already found, via
`registerMetadataPlugin({ id, name, async episodes(ctx, item) })`
returning `[{ number, title, overview, thumbnail, airingAt, runtime }]`.
The bundled one uses ani.zip, keyed directly by AniList id with
no API key. If a metadata plugin fails, the search plugin's own
episode list stays on screen.

## Cache

Responses are kept in the WebView `localStorage`, keyed by
plugin + method + argument, with a TTL per method (lists 6h,
search 24h, details 7 days). Stale cache is shown immediately
and refreshed right after (stale-while-revalidate). The followed
list lives outside the cache, under its own key.

## Progress in REX Player

`lua-scripts/webshell-progress.lua` runs inside REX Player and
writes `progress.json` to the shared folder with position and
duration per playlist item, keyed by title.
`webshell-events.lua` is a diagnostic event collector.

## Source plugins

A source plugin provides playable episodes for a catalog item:

```js
const sourcePlugin = {
  id: "my-source",
  name: "My Source",
  lang: "EN",

  async search(ctx, query) { /* -> [{id, title, cover, year, score}] */ },
  async episodes(ctx, match) { /* -> [{number, animeId, stream}] */ },
  async streams(ctx, episode) {
    /* -> [{name, url, type, headers?, subs?}], best first */
  },
};
registerSourcePlugin(sourcePlugin);
```

On the detail screen the app searches the active source by title,
keeps the match per anime (`app.matches`), and offers **Change
source** and **Wrong title?** (search inside the selected source,
grid or list) to correct it. Tapping an episode opens REX Player
with the whole remaining list as an integrated playlist
(`video_list` + titles, so the Lua progress script can key by
title), plus `headers`/`subs` extras when the stream provides them.
