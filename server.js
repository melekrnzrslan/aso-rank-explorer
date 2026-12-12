// Local server for the rank explorer. Listens on 127.0.0.1 only; nothing leaves your Mac except the
// searches sent to Apple's public endpoints.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as apple from './lib/apple.js';
import { recordPhoneResults, loadPhone, phoneKey, phoneHistoryKey } from './lib/phone-store.js';
import { syncTraffic, summarizeTraffic } from './lib/asc.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 8787);
const HOST = '127.0.0.1';
const TTL_MS = 12 * 60 * 60 * 1000;
const STATE_FILE = path.join(DATA, 'state.json');
const CACHE_FILE = path.join(DATA, 'cache.json');
const HISTORY_FILE = path.join(DATA, 'history.json');
const MAX_BODY = 2 * 1024 * 1024;

fs.mkdirSync(DATA, { recursive: true });

// ---- persistence
const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};
const writeJson = (file, value) => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
};

let state = readJson(STATE_FILE, { apps: [], keywords: {}, ui: {} });
const cache = new Map(Object.entries(readJson(CACHE_FILE, {})));
// History: every real measurement of an app for a keyword and storefront, newest last. [timestamp, position|null]
const history = new Map(Object.entries(readJson(HISTORY_FILE, {})));
const HISTORY_KEEP = 40;
// Positions read from a real iPhone by the phone probe (phone-probe/run.mjs).
const phone = loadPhone(DATA);
const PHONE_FILE = path.join(DATA, 'phone.json');
let cacheDirty = false;
let historyDirty = false;
let phoneDirty = false;
const flush = () => {
  if (cacheDirty) { cacheDirty = false; writeJson(CACHE_FILE, Object.fromEntries(cache)); }
  if (historyDirty) { historyDirty = false; writeJson(HISTORY_FILE, Object.fromEntries(history)); }
  if (phoneDirty) { phoneDirty = false; writeJson(PHONE_FILE, Object.fromEntries(phone)); }
};
setInterval(flush, 2000).unref();

// ---- searching (one Apple request per keyword, storefront and source; shared by every app)
const inflight = new Map();
const cacheKey = (source, cc, term, lang) => `${source}|${cc}|${term.toLowerCase()}${lang ? `|${lang}` : ''}`;

async function search(term, cc, source, fresh, lang) {
  const key = cacheKey(source, cc, term, lang);
  const hit = cache.get(key);
  if (hit && !fresh && Date.now() - hit.at < TTL_MS) return { entry: hit, fetched: false };
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    const result = await apple.SOURCES[source].run(term, cc, lang);
    const entry = { ids: result.ids, top: result.top, at: Date.now() };
    cache.set(key, entry);
    cacheDirty = true;
    return { entry, fetched: true };
  })().finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

const historyKey = (appId, source, cc, kw, lang) => `${appId}|${source}|${cc}|${kw.toLowerCase()}${lang ? `|${lang}` : ''}`;

function positionOf(entry, appId, hist) {
  const index = entry.ids.indexOf(Number(appId));
  return { pos: index === -1 ? null : index + 1, total: entry.ids.length, at: entry.at, top: entry.top, hist: (hist || []).slice(-12) };
}

// ---- http helpers
const json = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { reject(new Error('Body too large')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); res.end(); return; }
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

const okHost = (req) => {
  const host = (req.headers.host || '').toLowerCase();
  return host === `127.0.0.1:${PORT}` || host === `localhost:${PORT}`;
};

const trafficJobs = new Map();
const isId = (v) => /^\d{5,12}$/.test(String(v));
const cleanTerm = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 100) : '');

const server = http.createServer(async (req, res) => {
  try {
    // Only this Mac's own page may talk to the server (stops other websites and DNS tricks).
    if (!okHost(req)) { res.writeHead(403); res.end('Forbidden'); return; }
    const url = new URL(req.url, `http://${req.headers.host}`);
    const { pathname } = url;

    if (!pathname.startsWith('/api/')) { serveStatic(req, res, pathname); return; }
    if (req.method !== 'GET' && req.headers['x-aso'] !== '1') { json(res, 403, { error: 'Missing header' }); return; }

    if (pathname === '/api/meta' && req.method === 'GET') {
      json(res, 200, {
        countries: apple.countryCodes(),
        sources: { phone: 'Telefon (gerçek cihaz)', ...Object.fromEntries(Object.entries(apple.SOURCES).map(([k, v]) => [k, v.label])) },
        phoneSources: ['phone'],
        langSources: Object.keys(apple.SOURCES).filter((k) => apple.SOURCES[k].usesLang),
        ttlHours: TTL_MS / 3600000,
      });
      return;
    }

    if (pathname === '/api/app' && req.method === 'GET') {
      const id = url.searchParams.get('id');
      const cc = (url.searchParams.get('country') || 'us').toLowerCase();
      if (!isId(id) || !apple.isCountry(cc)) { json(res, 400, { error: 'Bad app id or country' }); return; }
      const [found] = await apple.lookup([id], cc);
      if (!found) { json(res, 404, { error: 'App not found in this storefront' }); return; }
      json(res, 200, found);
      return;
    }

    if (pathname === '/api/state' && req.method === 'GET') { json(res, 200, state); return; }
    if (pathname === '/api/state' && req.method === 'PUT') {
      const body = await readBody(req);
      if (!body || typeof body !== 'object' || !Array.isArray(body.apps) || typeof body.keywords !== 'object') { json(res, 400, { error: 'Bad state' }); return; }
      state = { apps: body.apps, keywords: body.keywords, ui: body.ui || {} };
      writeJson(STATE_FILE, state);
      json(res, 200, { ok: true });
      return;
    }

    // Positions for many (keyword, storefront) pairs. fetch=false answers from the saved results only.
    if (pathname === '/api/ranks' && req.method === 'POST') {
      const body = await readBody(req);
      const { appId, source, fetch: doFetch, fresh, pairs } = body;
      if (!isId(appId) || !(apple.SOURCES[source] || source === 'phone') || !Array.isArray(pairs) || pairs.length > 400) { json(res, 400, { error: 'Bad request' }); return; }
      if (source === 'phone') {
        const out = [];
        for (const pair of pairs) {
          const kw = cleanTerm(pair && pair[0]);
          const cc = String((pair && pair[1]) || '').toLowerCase();
          if (!kw || !apple.isCountry(cc)) continue;
          const hit = phone.get(phoneKey(appId, cc, kw));
          if (hit) out.push({ kw, cc, ...hit, hist: (history.get(phoneHistoryKey(appId, cc, kw)) || []).slice(-12) });
          else if (doFetch) out.push({ kw, cc, error: 'Telefon ölçümü Mac’teki betikle yapılır: node phone-probe/run.mjs' });
        }
        json(res, 200, { results: out });
        return;
      }
      const lang = apple.SOURCES[source].usesLang && /^[a-z]{2}(-[a-z]{2,4})?$/i.test(body.lang || '') ? body.lang.toLowerCase() : '';
      const out = [];
      for (const pair of pairs) {
        const kw = cleanTerm(pair && pair[0]);
        const cc = String((pair && pair[1]) || '').toLowerCase();
        if (!kw || !apple.isCountry(cc)) continue;
        const hit = cache.get(cacheKey(source, cc, kw, lang));
        const hkey = historyKey(appId, source, cc, kw, lang);
        if (!doFetch) {
          if (hit) out.push({ kw, cc, ...positionOf(hit, appId, history.get(hkey)) });
          continue;
        }
        try {
          const { entry, fetched } = await search(kw, cc, source, Boolean(fresh), lang);
          const found = positionOf(entry, appId, history.get(hkey));
          if (fetched) {
            const list = history.get(hkey) || [];
            list.push([entry.at, found.pos]);
            history.set(hkey, list.slice(-HISTORY_KEEP));
            historyDirty = true;
            found.hist = history.get(hkey).slice(-12);
          }
          out.push({ kw, cc, ...found });
        } catch (error) {
          out.push({ kw, cc, error: String(error.message || error).slice(0, 120) });
        }
      }
      json(res, 200, { results: out });
      return;
    }

    if (pathname === '/api/phone-results' && req.method === 'POST') {
      const body = await readBody(req);
      const cc = String(body.cc || '').toLowerCase();
      if (!isId(body.appId) || !apple.isCountry(cc) || !Array.isArray(body.results) || body.results.length > 500) { json(res, 400, { error: 'Bad request' }); return; }
      const ids = [...new Set(body.results.flatMap((r) => (Array.isArray(r && r.top) ? r.top : []).map((a) => String(a && a.id)).filter((id) => isId(id))))];
      const icons = {};
      for (let i = 0; i < ids.length; i += 50) {
        try { for (const a of await apple.lookup(ids.slice(i, i + 50), cc)) icons[a.id] = a.icon; } catch { /* icons are optional */ }
      }
      const { saved } = recordPhoneResults(DATA, { appId: String(body.appId), cc, results: body.results, icons, phone, history, state });
      phoneDirty = true;
      historyDirty = true;
      writeJson(STATE_FILE, state);
      json(res, 200, { saved });
      return;
    }

    // App Store Connect traffic per country (impressions, page views, downloads).
    if (pathname === '/api/traffic' && req.method === 'GET') {
      const appId = url.searchParams.get('appId');
      const days = url.searchParams.get('days') === 'all' ? null : Number(url.searchParams.get('days') || 30);
      if (!isId(appId) || (days !== null && !(days >= 1 && days <= 1000))) { json(res, 400, { error: 'Bad request' }); return; }
      json(res, 200, { ...summarizeTraffic(DATA, appId, days), syncing: trafficJobs.has(appId) });
      return;
    }
    if (pathname === '/api/traffic-sync' && req.method === 'POST') {
      const body = await readBody(req);
      if (!isId(body.appId)) { json(res, 400, { error: 'Bad request' }); return; }
      const appId = String(body.appId);
      if (!trafficJobs.has(appId)) trafficJobs.set(appId, syncTraffic(DATA, appId).finally(() => trafficJobs.delete(appId)));
      try { json(res, 200, await trafficJobs.get(appId)); } catch (error) { json(res, 502, { error: String(error.message || error).slice(0, 200) }); }
      return;
    }

    json(res, 404, { error: 'Unknown endpoint' });
  } catch (error) {
    json(res, 500, { error: String(error.message || error).slice(0, 200) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Rank explorer: http://${HOST}:${PORT}/`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    flush();
    process.exit(0);
  });
}
