#!/usr/bin/env node
// Downloads the App Store Connect impressions / page views / downloads per country for every app on the site
// (or --app <id>) into data/traffic.json. Used by the daily job; the site's "Trafik" view reads the file.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { syncTraffic } from './lib/asc.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const LOG = path.join(DATA, 'traffic-runs.log');
fs.mkdirSync(DATA, { recursive: true });

const log = (line) => {
  const text = `[${new Date().toISOString()}] ${line}`;
  console.log(text);
  fs.appendFileSync(LOG, text + '\n');
};

const i = process.argv.indexOf('--app');
let ids = i === -1 ? [] : [process.argv[i + 1]];
if (!ids.length) {
  try { ids = JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')).apps.map((a) => a.id); } catch { /* no state */ }
}
ids = ids.filter((id) => /^\d{5,12}$/.test(String(id)));
if (!ids.length) { log('Traffic: no app.'); process.exit(1); }

let failed = 0;
for (const id of ids) {
  try {
    const out = await syncTraffic(DATA, id, (line) => log(`  ${line}`));
    log(`Traffic ${id}: ${out.files} new report files, data through ${out.lastDate || '—'} (${out.days} days)`);
  } catch (error) {
    failed++;
    log(`Traffic ${id}: ${error.message}`);
  }
}
process.exitCode = failed === ids.length ? 1 : 0;
