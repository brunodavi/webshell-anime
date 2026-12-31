// Search plugin: a plain object with on-demand methods. It gets
// ctx { fetch, cache, log } from the app and never touches the DOM
// or localStorage, so it can be tested in Node with a fake ctx.
const plugin = {
  id: "anilist",
  name: "AniList",

  async _query(ctx, query, variables, retried) {
    const res = await ctx.fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429 && !retried) {
      const wait = Math.min(Number(res.headers.get("Retry-After") || 5), 5);
      await new Promise((r) => setTimeout(r, wait * 1000));
      return this._query(ctx, query, variables, true);
    }
    const json = await res.json();
    if (json.errors) throw new Error(json.errors[0].message);
    return json.data;
  },

  _normalize(m) {
    return {
      id: m.id,
      title: m.title.english || m.title.romaji || m.title.native,
      cover: m.coverImage && m.coverImage.large,
      banner: m.bannerImage,
      score: m.averageScore,
      popularity: m.popularity || 0,
      year: m.seasonYear,
      startDate: m.startDate && m.startDate.year
        ? m.startDate.year * 10000 + (m.startDate.month || 1) * 100 +
          (m.startDate.day || 1)
        : (m.seasonYear ? m.seasonYear * 10000 + 101 : 0),
      episodes: m.episodes,
      status: m.status,
      genres: m.genres || [],
      description: (m.description || "").replace(/<[^>]+>/g, ""),
    };
  },

  async _list(ctx, sort, search, page = 1) {
    const data = await this._query(ctx, `
      query ($sort: [MediaSort], $search: String, $page: Int) {
        Page(page: $page, perPage: 9) {
          media(type: ANIME, sort: $sort, search: $search, isAdult: false) {
            id title { romaji english native }
            coverImage { large }
            averageScore seasonYear popularity
            startDate { year month day }
          }
        }
      }`, { sort, search: search || undefined, page });
    return data.Page.media.map((m) => this._normalize(m));
  },

  trending(ctx, page) { return this._list(ctx, ["TRENDING_DESC"], null, page); },
  popular(ctx, page) { return this._list(ctx, ["POPULARITY_DESC"], null, page); },
  // Newest releases first, by start date: this year on the first
  // pages, then older years as you keep loading. Future releases
  // are excluded by capping the start date at today.
  async recent(ctx, page = 1) {
    const now = new Date();
    const today = now.getFullYear() * 10000 +
      (now.getMonth() + 1) * 100 + now.getDate();
    const data = await this._query(ctx, `
      query ($page: Int, $today: FuzzyDateInt) {
        Page(page: $page, perPage: 9) {
          media(type: ANIME, sort: [START_DATE_DESC],
                startDate_lesser: $today,
                status_not_in: [NOT_YET_RELEASED, CANCELLED],
                startDate_greater: 10000101,
                format_not_in: [MUSIC, MOVIE],
                averageScore_greater: 0, isAdult: false) {
            id title { romaji english native }
            coverImage { large }
            averageScore seasonYear popularity
            startDate { year month day }
          }
        }
      }`, { page, today });
    return data.Page.media.map((m) => this._normalize(m));
  },
  search(ctx, query) { return this._list(ctx, ["SEARCH_MATCH"], query); },

  // AniList has no per-episode synopsis: streamingEpisodes gives
  // title/thumbnail for some shows, airingSchedule gives air dates.
  // Merge both by episode number; fall back to plain numbering.
  _episodes(m) {
    const byNumber = new Map();
    for (const node of (m.airingSchedule && m.airingSchedule.nodes) || []) {
      byNumber.set(node.episode, {
        number: node.episode, title: null, thumbnail: null,
        airingAt: node.airingAt, url: null, site: null,
      });
    }
    for (const ep of m.streamingEpisodes || []) {
      const match = /episode\s+(\d+)/i.exec(ep.title || "");
      const number = match ? Number(match[1]) : byNumber.size + 1;
      const title = (ep.title || "").replace(/^episode\s+\d+\s*[-–:]\s*/i, "");
      const existing = byNumber.get(number) || { number, airingAt: null };
      byNumber.set(number, {
        ...existing,
        title: title || null,
        thumbnail: ep.thumbnail || null,
        url: ep.url || null,
        site: ep.site || null,
      });
    }
    if (byNumber.size) {
      return [...byNumber.values()].sort((a, b) => a.number - b.number);
    }
    const total = m.episodes ||
      (m.nextAiringEpisode ? m.nextAiringEpisode.episode - 1 : 0);
    return Array.from({ length: total }, (_, i) => ({
      number: i + 1, title: null, thumbnail: null,
      airingAt: null, url: null, site: null,
    }));
  },

  async details(ctx, id) {
    const data = await this._query(ctx, `
      query ($id: Int) {
        Media(id: $id, type: ANIME) {
          id title { romaji english native }
          coverImage { large } bannerImage
          averageScore seasonYear popularity startDate { year month day } episodes status genres description
          duration format season
          nextAiringEpisode { episode airingAt }
          streamingEpisodes { title thumbnail url site }
          airingSchedule(notYetAired: false, perPage: 50) {
            nodes { episode airingAt }
          }
        }
      }`, { id });
    const item = this._normalize(data.Media);
    item.duration = data.Media.duration;
    item.format = data.Media.format;
    item.season = data.Media.season;
    item.nextEpisode = data.Media.nextAiringEpisode;
    item.episodesList = this._episodes(data.Media);
    return item;
  },
};

registerPlugin(plugin);
