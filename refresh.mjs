#!/usr/bin/env node
// Re-measures every tracked keyword in every country it is tracked in, with the iTunes source (or --source).
// Needs the Rank Explorer server running. Used by the daily job.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SERVER = `http://127.0.0.1:${process.env.PORT || 8787}`;
const LOG = path.join(ROOT, 'data', 'refresh-runs.log');
const MAIN = ['us', 'gb', 'ca', 'au', 'nz', 'ie', 'de', 'at', 'ch', 'fr', 'be', 'nl', 'es', 'it', 'pt', 'br', 'mx', 'ar', 'cl', 'co',
  'jp', 'kr', 'cn', 'hk', 'tw', 'in', 'id', 'th', 'vn', 'ph', 'my', 'sg', 'tr', 'ru', 'ua', 'pl', 'cz', 'se', 'no', 'dk', 'fi', 'gr', 'il', 'ae', 'sa', 'za', 'eg'];

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const log = (line) => {
  const text = `[${new Date().toISOString()}] ${line}`;
  console.log(text);
  fs.appendFileSync(LOG, text + '\n');
};
const post = async (body) => {
  const res = await fetch(`${SERVER}/api/ranks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ASO': '1' }, body: JSON.stringify(body),
  });
  return res.json();
};

const state = await (await fetch(`${SERVER}/api/state`)).json();
const source = arg('source', 'itunes');
const countries = state.ui?.matrixAll ? null : MAIN;
let done = 0;
let failed = 0;
for (const app of state.apps) {
  const pairs = [];
  for (const e of state.keywords[app.id] || []) {
    const ccs = e.scope === 'all' ? (countries || []) : e.scope;
    for (const cc of ccs) pairs.push([e.kw, cc]);
  }
  log(`Refresh: ${app.name}, ${pairs.length} keyword-country pairs, source ${source}`);
  for (const pair of pairs) {
    const data = await post({ appId: app.id, source, fetch: true, fresh: true, pairs: [pair] });
    const r = (data.results || [])[0];
    if (!r || r.error) failed++; else done++;
  }
}
log(`Done: ${done} measured, ${failed} failed.`);
