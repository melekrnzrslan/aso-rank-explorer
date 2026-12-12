#!/usr/bin/env node
// Reads real App Store positions on a connected iPhone and saves them for Rank Explorer.
//
//   node phone-probe/run.mjs                      every keyword of the selected app that is tracked in --from
//   node phone-probe/run.mjs --from us,ca,gb,au   keywords tracked in any of these countries
//   node phone-probe/run.mjs --keywords "a|b"     just these
//
// Options: --app <id> (default: the app selected on the site), --country <cc> (the iPhone's App Store country,
// default ca), --device <udid> (default: the first available iPhone), --batch 15, --depth 30.
// The iPhone must be unlocked while it runs. Results are posted to the site (or written to data/ if it is off).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordPhoneResults } from '../lib/phone-store.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const DATA = path.join(ROOT, 'data');
const SERVER = `http://127.0.0.1:${process.env.PORT || 8787}`;
const LOG = path.join(DATA, 'phone-runs.log');

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, i, all) => {
  if (arg.startsWith('--')) pairs.push([arg.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']);
  return pairs;
}, []));

const log = (line) => {
  const text = `[${new Date().toISOString()}] ${line}`;
  console.log(text);
  fs.appendFileSync(LOG, text + '\n');
};

async function loadState() {
  try {
    const res = await fetch(`${SERVER}/api/state`, { signal: AbortSignal.timeout(3000) });
    if (res.ok) return { state: await res.json(), viaServer: true };
  } catch { /* server is off */ }
  return { state: JSON.parse(fs.readFileSync(path.join(DATA, 'state.json'), 'utf8')), viaServer: false };
}

function findDevice() {
  if (args.device) return args.device;
  const out = execFileSync('xcrun', ['devicectl', 'list', 'devices'], { encoding: 'utf8' });
  for (const line of out.split('\n')) {
    const m = line.match(/([0-9A-F]{8}-[0-9A-F]{16}) \(UDID\)\s+(available \(paired\)|connected)\s+.*physical/i);
    if (m) return m[1];
  }
  throw new Error('No iPhone is available. Unlock it, keep it near the Mac (same Wi-Fi) or connect the cable.');
}

function runBatch(device, keywords, appId, depth) {
  return new Promise((resolve) => {
    const env = {
      ...process.env,
      TEST_RUNNER_KEYWORDS: keywords.join('|'),
      TEST_RUNNER_APP_ID: appId,
      TEST_RUNNER_DEPTH: String(depth),
    };
    const child = spawn('xcodebuild', [
      'test', '-project', path.join(HERE, 'RankProbe.xcodeproj'), '-scheme', 'RankProbe',
      '-destination', `id=${device}`, '-allowProvisioningUpdates',
      '-only-testing:RankProbeUITests/RankProbeUITests/testRanks',
    ], { env });
    const results = [];
    let tail = '';
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const at = line.indexOf('RANKPROBE|');
        if (at !== -1) {
          try { results.push(JSON.parse(line.slice(at + 'RANKPROBE|'.length))); } catch { /* partial line */ }
        }
        tail = (tail + line + '\n').slice(-4000);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    const timer = setTimeout(() => child.kill('SIGTERM'), 25 * 60 * 1000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, results, tail });
    });
  });
}

async function save(appId, cc, results) {
  try {
    const res = await fetch(`${SERVER}/api/phone-results`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-ASO': '1' },
      body: JSON.stringify({ appId, cc, results }), signal: AbortSignal.timeout(60000),
    });
    if (res.ok) return (await res.json()).saved;
  } catch { /* fall through and write the files */ }
  const out = recordPhoneResults(DATA, { appId, cc, results });
  out.writeJson(out.files.phoneFile, Object.fromEntries(out.phone));
  out.writeJson(out.files.historyFile, Object.fromEntries(out.history));
  out.writeJson(out.files.stateFile, out.state);
  return out.saved;
}

async function main() {
  const { state } = await loadState();
  const appId = String(args.app || state.ui?.appId || (state.apps[0] && state.apps[0].id) || '');
  if (!/^\d{5,12}$/.test(appId)) throw new Error('No app. Add one on the site or pass --app <id>.');
  const cc = String(args.country || 'ca').toLowerCase();
  const from = String(args.from || cc).toLowerCase().split(',').map((c) => c.trim()).filter(Boolean);
  const depth = Number(args.depth || 30);
  const batchSize = Number(args.batch || 15);

  let keywords;
  if (args.keywords) keywords = String(args.keywords).split('|').map((k) => k.trim()).filter(Boolean);
  else {
    keywords = (state.keywords[appId] || [])
      .filter((e) => e.scope === 'all' || (Array.isArray(e.scope) && e.scope.some((c) => from.includes(c))))
      .map((e) => e.kw);
  }
  keywords = [...new Set(keywords)];
  if (!keywords.length) throw new Error(`No keywords tracked in ${from.join(', ')}.`);

  const device = findDevice();
  log(`Phone run: app ${appId}, store ${cc.toUpperCase()}, ${keywords.length} keywords, device ${device}`);
  let saved = 0;
  let failed = 0;
  for (let i = 0; i < keywords.length; i += batchSize) {
    const batch = keywords.slice(i, i + batchSize);
    const { code, results, tail } = await runBatch(device, batch, appId, depth);
    const ok = results.filter((r) => !r.error);
    failed += batch.length - ok.length;
    if (ok.length) saved += await save(appId, cc, ok);
    log(`Batch ${i / batchSize + 1}: ${ok.length}/${batch.length} read${code === 0 ? '' : ` (xcodebuild exit ${code})`}`);
    if (!results.length) {
      const hint = /locked/i.test(tail) ? 'The iPhone is locked. Unlock it and run again.' : tail.split('\n').filter((l) => /error|failed/i.test(l)).slice(-3).join(' | ');
      log(`Nothing read in this batch. ${hint}`);
      if (/locked|No iPhone|not available|Unable to find a destination/i.test(tail)) break;
    }
  }
  log(`Done: ${saved} saved, ${failed} not read.`);
  process.exitCode = failed && !saved ? 1 : 0;
}

main().catch((error) => {
  log(`Stopped: ${error.message}`);
  process.exitCode = 1;
});
