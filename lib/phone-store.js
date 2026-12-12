// Results read from a real iPhone's App Store by the phone probe. Used by the server, and by the probe runner
// directly when the server is not running.
import fs from 'node:fs';
import path from 'node:path';

const HISTORY_KEEP = 40;

const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
};
const writeJson = (file, value) => {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
};

export const phoneKey = (appId, cc, kw) => `${appId}|${cc}|${kw.toLowerCase()}`;
export const phoneHistoryKey = (appId, cc, kw) => `${appId}|phone|${cc}|${kw.toLowerCase()}`;

/** Checks one probe result line and keeps only the fields we use. */
export function cleanResult(r) {
  if (!r || typeof r.keyword !== 'string' || !r.keyword.trim()) return null;
  const num = (v) => (Number.isInteger(v) && v > 0 && v < 1000 ? v : null);
  return {
    keyword: r.keyword.trim().slice(0, 100),
    pos: num(r.position),
    screen: num(r.screenPosition),
    ads: Number.isInteger(r.ads) ? r.ads : 0,
    read: Number.isInteger(r.read) ? r.read : 0,
    error: typeof r.error === 'string' ? r.error.slice(0, 120) : null,
    top: Array.isArray(r.top)
      ? r.top.slice(0, 10).filter((a) => a && /^\d{5,12}$/.test(String(a.id))).map((a) => ({ id: Number(a.id), name: String(a.name || '').slice(0, 120) }))
      : [],
  };
}

/**
 * Saves probe results: the latest per keyword (phone.json), the history (history.json, source "phone"), and adds
 * the country to each keyword's scope so the site shows it. `icons` maps app id to icon URL.
 */
export function recordPhoneResults(dataDir, { appId, cc, results, at = Date.now(), icons = {}, phone, history, state }) {
  const phoneFile = path.join(dataDir, 'phone.json');
  const historyFile = path.join(dataDir, 'history.json');
  const stateFile = path.join(dataDir, 'state.json');
  phone = phone || new Map(Object.entries(readJson(phoneFile, {})));
  history = history || new Map(Object.entries(readJson(historyFile, {})));
  state = state || readJson(stateFile, { apps: [], keywords: {}, ui: {} });

  let saved = 0;
  for (const raw of results) {
    const r = cleanResult(raw);
    if (!r || r.error) continue;
    const top = r.top.map((a) => ({ ...a, icon: icons[a.id] || '' }));
    phone.set(phoneKey(appId, cc, r.keyword), { pos: r.pos, screen: r.screen, ads: r.ads, total: r.read, top, at });
    const hkey = phoneHistoryKey(appId, cc, r.keyword);
    const list = history.get(hkey) || [];
    list.push([at, r.pos]);
    history.set(hkey, list.slice(-HISTORY_KEEP));
    const entries = (state.keywords[appId] ||= []);
    const entry = entries.find((e) => e.kw.toLowerCase() === r.keyword.toLowerCase());
    if (!entry) entries.push({ kw: r.keyword, scope: [cc], note: '', phone: {} });
    else if (Array.isArray(entry.scope) && !entry.scope.includes(cc)) entry.scope.push(cc);
    saved++;
  }
  return { saved, phone, history, state, files: { phoneFile, historyFile, stateFile }, writeJson };
}

export function loadPhone(dataDir) {
  return new Map(Object.entries(readJson(path.join(dataDir, 'phone.json'), {})));
}
