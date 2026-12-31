/* 数据加载：本地打包 + 运行时 fetch JSON（file:// 也可用则 fallback 内联） */
window.GAME_DATA = window.GAME_DATA || {};
window.loadGameData = async function () {
  const files = { words: 'data/words.json', idioms: 'data/idioms.json', sayings: 'data/sayings.json', poems: 'data/poems.json', xiehouyu: 'data/xiehouyu.json', places: 'data/places.json' };
  const out = {};
  for (const k of Object.keys(files)) {
    try {
      const r = await fetch(files[k], { cache: 'force-cache' });
      if (!r.ok) throw new Error('http ' + r.status);
      out[k] = await r.json();
    } catch (e) {
      console.warn('[data] load failed', k, e);
      out[k] = [];
    }
  }
  window.GAME_DATA = out;
  return out;
};
