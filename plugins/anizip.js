// Episode metadata plugin: ani.zip is keyed directly by AniList
// id and needs no API key, so it enriches the AniList episode
// list with titles, overviews and stills in one request.
const metadataPlugin = {
  id: "anizip",
  name: "ani.zip",

  async episodes(ctx, item) {
    const res = await ctx.fetch(
      "https://api.ani.zip/mappings?anilist_id=" + item.id);
    if (!res.ok) throw new Error("ani.zip HTTP " + res.status);
    const data = await res.json();
    const episodes = data.episodes || {};
    return Object.values(episodes)
      .filter((ep) => ep && ep.episode != null)
      .map((ep) => ({
        number: Number(ep.episode),
        title: (ep.title && (ep.title.en || ep.title["x-jat"] ||
          ep.title.ja)) || null,
        overview: ep.overview || ep.summary || null,
        thumbnail: ep.image || null,
        airingAt: ep.airDate
          ? Math.floor(Date.parse(ep.airDate) / 1000) || null
          : null,
        runtime: ep.runtime || ep.length || null,
        url: null,
        site: null,
      }))
      .filter((ep) => ep.number > 0)
      .sort((a, b) => a.number - b.number);
  },
};

registerMetadataPlugin(metadataPlugin);
