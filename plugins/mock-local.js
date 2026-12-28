// Fully offline fake source: same contract, data in memory.
// Useful to test source switching and wrong-title matching.
const mockCatalog = [
  { id: "naruto", title: "Naruto", year: 2002, score: 79, episodes: 220 },
  { id: "naruto-shippuden", title: "Naruto: Shippuden", year: 2007,
    score: 82, episodes: 500 },
  { id: "boruto", title: "Boruto: Naruto Next Generations", year: 2017,
    score: 60, episodes: 293 },
  { id: "one-piece", title: "One Piece", year: 1999, score: 88,
    episodes: 1100 },
  { id: "bleach", title: "Bleach", year: 2004, score: 78, episodes: 366 },
];

const mockPlugin = {
  id: "mock-local",
  name: "Mock Local",
  lang: "EN",

  async search(ctx, query) {
    const q = query.toLowerCase();
    return mockCatalog.filter((a) => a.title.toLowerCase().includes(q));
  },

  async episodes(ctx, match) {
    const anime = mockCatalog.find((a) => a.id === match.id);
    const total = Math.min(anime ? anime.episodes : 12, 24);
    return Array.from({ length: total }, (_, i) => ({
      number: i + 1,
      animeId: match.id,
      // Public sample streams, only to prove the player path offline.
      stream: "https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8",
    }));
  },

  async streams(ctx, episode) {
    return [{ name: "HLS sample", url: episode.stream,
      type: "application/vnd.apple.mpegurl" }];
  },
};
registerSourcePlugin(mockPlugin);
