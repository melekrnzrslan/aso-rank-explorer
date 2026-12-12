// Talks to Apple's public search endpoints. Three sources, because none of them matches a phone exactly:
//   itunes : the public iTunes Search API
//   store  : the App Store search service the App Store app historically used (MZStore)
//   web    : the public apps.apple.com iPhone search page (first page of results only)
import fs from 'node:fs';

const STOREFRONTS = JSON.parse(fs.readFileSync(new URL('../data/storefronts.json', import.meta.url), 'utf8'));
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const GAP_MS = Number(process.env.ASO_GAP_MS || 600);
const BACKOFF_MS = [4000, 12000, 30000];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One shared gate: every request to Apple leaves at least GAP_MS after the previous one.
let nextFree = 0;
async function gate() {
  const slot = Math.max(Date.now(), nextFree);
  nextFree = slot + GAP_MS;
  const wait = slot - Date.now();
  if (wait > 0) await sleep(wait);
}

async function get(url, headers = {}) {
  let lastError;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    await gate();
    try {
      const response = await fetch(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(30000) });
      if (response.ok) return await response.text();
      lastError = new Error(`Apple answered ${response.status}`);
      if (![403, 429, 500, 502, 503, 504].includes(response.status)) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < BACKOFF_MS.length) await sleep(BACKOFF_MS[attempt]);
  }
  throw lastError;
}

export const countryCodes = () => Object.keys(STOREFRONTS).map((c) => c.toLowerCase()).sort();
export const isCountry = (cc) => typeof cc === 'string' && Object.hasOwn(STOREFRONTS, cc.toUpperCase());

const app = (r) => ({
  id: r.trackId,
  name: r.trackName,
  icon: r.artworkUrl100 || r.artworkUrl60 || '',
  seller: r.sellerName || '',
  rating: r.averageUserRating ?? null,
  ratings: r.userRatingCount ?? 0,
  genre: r.primaryGenreName || '',
  released: r.releaseDate || '',
  updated: r.currentVersionReleaseDate || '',
});

export async function lookup(ids, cc) {
  if (!ids.length) return [];
  const url = `https://itunes.apple.com/lookup?id=${ids.join(',')}&country=${cc}&entity=software`;
  const data = JSON.parse(await get(url));
  const byId = new Map(data.results.map((r) => [String(r.trackId), app(r)]));
  return ids.map((id) => byId.get(String(id))).filter(Boolean);
}

async function searchItunes(term, cc) {
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&country=${cc}&entity=software&limit=200`;
  const data = JSON.parse(await get(url));
  const apps = data.results.map(app);
  return { ids: apps.map((a) => a.id), top: apps.slice(0, 6) };
}

async function searchStore(term, cc) {
  const storeId = STOREFRONTS[cc.toUpperCase()];
  const url = `https://search.itunes.apple.com/WebObjects/MZStore.woa/wa/search?clientApplication=Software&media=software&term=${encodeURIComponent(term)}`;
  const data = JSON.parse(await get(url, { 'X-Apple-Store-Front': `${storeId},24 t:native`, 'Accept-Language': 'en-us' }));
  const ids = (((data.bubbles || [])[0] || {}).results || []).map((r) => Number(r.id)).filter(Boolean).slice(0, 200);
  return { ids, top: await lookup(ids.slice(0, 6), cc) };
}

// The App Store ranks differently per display language (a French-language Canada search is not an English one),
// so the web source takes the language the phone uses.
async function searchWeb(term, cc, lang) {
  const url = `https://apps.apple.com/${cc}/iphone/search?term=${encodeURIComponent(term)}${lang ? `&l=${encodeURIComponent(lang)}` : ''}`;
  const html = await get(url);
  const ids = [];
  for (const m of html.matchAll(/apps\.apple\.com\/[a-z]{2}\/app\/[^"'\s<>]*?\/id(\d+)/g)) {
    const id = Number(m[1]);
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids, top: await lookup(ids.slice(0, 6), cc) };
}

export const SOURCES = {
  itunes: { label: 'iTunes Search API (önerilen)', run: searchItunes },
  store: { label: 'App Store arama servisi (iyimser)', run: searchStore },
  web: { label: 'Apple web (iPhone), ilk sayfa, dil seçilebilir', run: searchWeb, usesLang: true },
};
