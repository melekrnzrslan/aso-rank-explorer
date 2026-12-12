// App Store Connect analytics: impressions, product page views and downloads per country.
// Uses the same API key as aso-mcp (~/.aso-mcp/connect-config.json, or ASC_ISSUER_ID / ASC_KEY_ID /
// ASC_PRIVATE_KEY_PATH). The key never leaves this Mac; only the signed token goes to Apple.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

const API = 'https://api.appstoreconnect.apple.com';
const REPORTS = {
  eng: 'App Store Discovery and Engagement Standard',
  dl: 'App Downloads Standard',
};

function credentials() {
  let config = {};
  try { config = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.aso-mcp', 'connect-config.json'), 'utf8')); } catch { /* env only */ }
  const issuerId = process.env.ASC_ISSUER_ID || config.issuerId;
  const keyId = process.env.ASC_KEY_ID || config.apiKeyId;
  const keyPath = (process.env.ASC_PRIVATE_KEY_PATH || config.privateKeyPath || '').replace(/^~(?=\/)/, os.homedir());
  if (!issuerId || !keyId || !keyPath) throw new Error('App Store Connect anahtarı bulunamadı (~/.aso-mcp/connect-config.json).');
  return { issuerId, keyId, key: fs.readFileSync(keyPath, 'utf8') };
}

const b64url = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url');
let cachedToken = null;
function token() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.exp - now > 120) return cachedToken.value;
  const { issuerId, keyId, key } = credentials();
  const exp = now + 1200;
  const body = `${b64url({ alg: 'ES256', kid: keyId, typ: 'JWT' })}.${b64url({ iss: issuerId, iat: now, exp, aud: 'appstoreconnect-v1' })}`;
  const signature = crypto.sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' });
  cachedToken = { value: `${body}.${signature.toString('base64url')}`, exp };
  return cachedToken.value;
}

async function get(pathOrUrl) {
  const url = pathOrUrl.startsWith(API) ? pathOrUrl : API + pathOrUrl;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`App Store Connect ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function getAll(pathname) {
  const out = [];
  let next = pathname;
  while (next) {
    const page = await get(next);
    out.push(...(page.data || []));
    next = page.links && page.links.next;
  }
  return out;
}

// Report files are gzip'd tab-separated text on Apple's download host; the URL is pre-signed.
async function downloadTsv(url) {
  if (!/^https:\/\//.test(url)) throw new Error('Unexpected report URL');
  const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`Report download ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = (buf[0] === 0x1f && buf[1] === 0x8b ? zlib.gunzipSync(buf) : buf).toString('utf8');
  const [head, ...lines] = text.split('\n').filter(Boolean);
  const cols = head.split('\t');
  return lines.map((line) => Object.fromEntries(line.split('\t').map((v, i) => [cols[i], v])));
}

const num = (v) => Number(v) || 0;

// One report file -> { date: { cc: counters } }
function digest(kind, rows) {
  const out = {};
  for (const r of rows) {
    const date = r.Date;
    const cc = String(r.Territory || '').toLowerCase();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[a-z]{2}$/.test(cc)) continue;
    const day = (out[date] ||= {});
    const c = (day[cc] ||= kind === 'eng' ? { imp: 0, impU: 0, impSearch: 0, impBrowse: 0, pv: 0, pvU: 0, tap: 0 } : { dl: 0, dlSearch: 0, dlBrowse: 0, redl: 0 });
    const n = num(r.Counts);
    if (kind === 'eng') {
      if (r.Event === 'Impression') {
        c.imp += n;
        c.impU += num(r['Unique Counts']);
        if (r['Source Type'] === 'App Store search') c.impSearch += n;
        else if (r['Source Type'] === 'App Store browse') c.impBrowse += n;
      } else if (r.Event === 'Page view') {
        c.pv += n;
        c.pvU += num(r['Unique Counts']);
      } else if (r.Event === 'Tap') c.tap += n;
    } else if (r['Download Type'] === 'First-time download') {
      c.dl += n;
      if (r['Source Type'] === 'App Store search') c.dlSearch += n;
      else if (r['Source Type'] === 'App Store browse') c.dlBrowse += n;
    } else if (r['Download Type'] === 'Redownload' || r['Download Type'] === 'Restore') c.redl += n;
  }
  return out;
}

// Downloads every daily report file not seen before and merges it into data/traffic.json.
export async function syncTraffic(dataDir, appId, log = () => {}) {
  const file = path.join(dataDir, 'traffic.json');
  const seenFile = path.join(dataDir, 'traffic-seen.json');
  const read = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
  const write = (f, v) => { fs.writeFileSync(`${f}.tmp`, JSON.stringify(v)); fs.renameSync(`${f}.tmp`, f); };
  const all = read(file, {});
  const seen = new Set(read(seenFile, []));
  const store = (all[appId] ||= { eng: {}, dl: {} });

  const requests = await getAll(`/v1/apps/${appId}/analyticsReportRequests`);
  if (!requests.length) throw new Error('Bu uygulama için analiz raporu isteği yok.');
  // The one-time snapshot first, the ongoing daily files after it, so newer files win.
  requests.sort((a, b) => (a.attributes.accessType === 'ONGOING') - (b.attributes.accessType === 'ONGOING'));
  let files = 0;
  for (const request of requests) {
    for (const [kind, name] of Object.entries(REPORTS)) {
      const reports = await getAll(`/v1/analyticsReportRequests/${request.id}/reports?filter[name]=${encodeURIComponent(name)}`);
      for (const report of reports) {
        const instances = (await getAll(`/v1/analyticsReports/${report.id}/instances?filter[granularity]=DAILY&limit=200`))
          .sort((a, b) => a.attributes.processingDate.localeCompare(b.attributes.processingDate));
        for (const instance of instances) {
          if (seen.has(instance.id)) continue;
          const segments = await getAll(`/v1/analyticsReportInstances/${instance.id}/segments`);
          const merged = {};
          for (const segment of segments) {
            for (const [date, day] of Object.entries(digest(kind, await downloadTsv(segment.attributes.url)))) {
              const target = (merged[date] ||= {});
              for (const [cc, c] of Object.entries(day)) {
                const t = (target[cc] ||= Object.fromEntries(Object.keys(c).map((k) => [k, 0])));
                for (const k of Object.keys(c)) t[k] += c[k];
              }
            }
          }
          Object.assign(store[kind], merged);
          seen.add(instance.id);
          files++;
          log(`${name}: ${instance.attributes.processingDate} (${Object.keys(merged).length} gün)`);
        }
      }
    }
  }
  write(file, all);
  write(seenFile, [...seen]);
  const dates = Object.keys(store.eng).sort();
  return { files, lastDate: dates[dates.length - 1] || null, days: dates.length };
}

const ZERO = { imp: 0, impU: 0, impSearch: 0, impBrowse: 0, pv: 0, pvU: 0, tap: 0, dl: 0, dlSearch: 0, dlBrowse: 0, redl: 0 };

// Per-country totals for the last `days` days of data (and the same span before it, for the change column).
export function summarizeTraffic(dataDir, appId, days) {
  let all = {};
  try { all = JSON.parse(fs.readFileSync(path.join(dataDir, 'traffic.json'), 'utf8')); } catch { /* no data yet */ }
  const store = all[appId];
  if (!store) return { ready: false };
  const dates = [...new Set([...Object.keys(store.eng), ...Object.keys(store.dl)])].sort();
  const lastDate = dates[dates.length - 1];
  const dayMs = 86400000;
  const end = Date.parse(lastDate);
  const start = days ? end - (days - 1) * dayMs : Date.parse(dates[0]);
  const prevStart = days ? start - days * dayMs : null;
  const countries = {};
  const previous = {};
  const series = {};
  for (const date of dates) {
    const t = Date.parse(date);
    const bucket = t >= start ? countries : prevStart !== null && t >= prevStart ? previous : null;
    if (!bucket) continue;
    const point = bucket === countries ? (series[date] ||= { imp: 0, pv: 0, dl: 0 }) : null;
    for (const kind of ['eng', 'dl']) {
      for (const [cc, c] of Object.entries(store[kind][date] || {})) {
        const sum = (bucket[cc] ||= { ...ZERO });
        for (const [k, v] of Object.entries(c)) sum[k] += v;
        if (point) { point.imp += c.imp || 0; point.pv += c.pv || 0; point.dl += c.dl || 0; }
      }
    }
  }
  return {
    ready: true, firstDate: dates[0], lastDate, from: new Date(start).toISOString().slice(0, 10),
    countries, previous, series: Object.entries(series).map(([date, v]) => ({ date, ...v })),
  };
}
