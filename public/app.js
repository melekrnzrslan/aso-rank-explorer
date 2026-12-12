// Rank Explorer front end. Every piece of text from Apple is put on the page as text, never as HTML.
const MAIN_COUNTRIES = ['us', 'gb', 'ca', 'au', 'nz', 'ie', 'de', 'at', 'ch', 'fr', 'be', 'nl', 'es', 'it', 'pt', 'br', 'mx', 'ar', 'cl', 'co',
  'jp', 'kr', 'cn', 'hk', 'tw', 'in', 'id', 'th', 'vn', 'ph', 'my', 'sg', 'tr', 'ru', 'ua', 'pl', 'cz', 'se', 'no', 'dk', 'fi', 'gr', 'il', 'ae', 'sa', 'za', 'eg'];

const $ = (selector) => document.querySelector(selector);
const names = new Intl.DisplayNames(['tr'], { type: 'region' });

function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'data') for (const [k, v] of Object.entries(value)) node.dataset[k] = v;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

const api = {
  async get(path) { return (await fetch(path)).json(); },
  async send(path, body, method = 'POST') {
    const response = await fetch(path, { method, headers: { 'Content-Type': 'application/json', 'X-ASO': '1' }, body: JSON.stringify(body) });
    return response.json();
  },
};

let META;
let S;                       // saved state: apps, keywords, ui
const R = new Map();         // measured positions, key: app|source|keyword|country
let busy = false;
let cancel = false;
let sort = { key: 'pos', dir: 1 };
let toastTimer;

const STORE_LANGS = ['en-us', 'en-gb', 'en-ca', 'en-au', 'fr-ca', 'fr-fr', 'es-mx', 'es-es', 'de-de', 'it-it', 'nl-nl', 'pt-br', 'pt-pt',
  'ja-jp', 'ko-kr', 'zh-cn', 'zh-tw', 'tr-tr', 'ru-ru', 'pl-pl', 'sv-se', 'da-dk', 'nb-no', 'fi-fi', 'ar-sa', 'he-il', 'hi-in', 'id-id', 'th-th', 'vi-vn'];
const langNames = new Intl.DisplayNames(['tr'], { type: 'language' });
const usesLang = (source) => Boolean(META && META.langSources && META.langSources.includes(source));
const langOf = (source) => (usesLang(source) ? S.ui.lang || '' : '');
const rkey = (appId, source, kw, cc) => `${appId}|${source}|${kw.toLowerCase()}|${cc}|${langOf(source)}`;
const flag = (cc) => String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1a5 + c.charCodeAt(0)));
const countryName = (cc) => { try { return names.of(cc.toUpperCase()) || cc.toUpperCase(); } catch { return cc.toUpperCase(); } };
const activeApp = () => S.apps.find((a) => a.id === S.ui.appId) || null;
const keywordsOf = (app) => (S.keywords[app.id] ||= []);
const inScope = (entry, cc) => entry.scope === 'all' || (Array.isArray(entry.scope) && entry.scope.includes(cc));
const matrixCountries = () => (S.ui.matrixAll ? META.countries : MAIN_COUNTRIES.filter((c) => META.countries.includes(c)));
const result = (app, kw, cc) => R.get(rkey(app.id, S.ui.source, kw, cc));

function toast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => api.send('/api/state', S, 'PUT').catch(() => toast('Kaydedilemedi')), 400);
}

function ago(ts) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  const rtf = new Intl.RelativeTimeFormat('tr', { numeric: 'auto' });
  if (s < 60) return 'az önce';
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  return rtf.format(-Math.round(s / 86400), 'day');
}

function badge(res) {
  if (!res) return h('span', { class: 'pos', data: { p: 'u' }, title: 'Henüz ölçülmedi' }, '·');
  if (res.pos === null) return h('span', { class: 'pos', data: { p: 'n' }, title: `İlk ${res.total} sonuçta yok` }, '—');
  const p = res.pos <= 3 ? 'g' : res.pos <= 10 ? 'o' : res.pos <= 50 ? 'm' : 'l';
  const title = res.screen ? `Reklamsız ${res.pos}. sıra, ekranda ${res.screen}. (${res.ads || 0} reklam)` : null;
  return h('span', { class: 'pos', data: { p }, title }, res.pos);
}

function trend(res) {
  const hist = (res && res.hist) || [];
  if (hist.length < 2) return h('span', { class: 'muted' }, hist.length ? 'tek ölçüm' : '—');
  const values = hist.map(([, p]) => p);
  const ranked = values.filter((v) => v !== null);
  const wide = ranked.length < values.length || (ranked.length > 1 && Math.max(...ranked) - Math.min(...ranked) >= 10);
  const when = new Intl.DateTimeFormat('tr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return h('span', { class: wide ? 'trend wide' : 'trend', title: hist.map(([t, p]) => `${when.format(t)}: ${p === null ? 'listede yok' : '#' + p}`).join('\n') },
    values.slice(-5).map((v) => (v === null ? '–' : String(v))).join(' → '), wide ? h('em', null, ' dalgalı') : null);
}

function icons(app, res) {
  if (!res || !res.top) return h('span', { class: 'muted' }, '—');
  const shown = res.top.slice(0, 5);
  return h('span', { class: 'icons' },
    shown.map((a) => (a.icon
      ? h('img', { src: a.icon, alt: '', title: a.name, loading: 'lazy', class: a.id === Number(app.id) ? 'me' : null })
      : h('span', { class: a.id === Number(app.id) ? 'tile me' : 'tile', title: a.name }, (a.name || '?').slice(0, 1)))),
    res.total > shown.length ? h('span', { class: 'more' }, `+${res.total - shown.length}`) : null);
}

// ---- loading and measuring
async function loadCached(app, pairs) {
  const need = pairs.filter(([kw, cc]) => !R.has(rkey(app.id, S.ui.source, kw, cc)));
  for (let i = 0; i < need.length; i += 400) {
    const chunk = need.slice(i, i + 400);
    const data = await api.send('/api/ranks', { appId: app.id, source: S.ui.source, lang: langOf(S.ui.source), fetch: false, pairs: chunk });
    for (const r of data.results || []) R.set(rkey(app.id, S.ui.source, r.kw, r.cc), r);
  }
}

function showProgress(done, total, errors) {
  $('#progress').hidden = false;
  $('#progressFill').style.width = `${total ? (done / total) * 100 : 0}%`;
  $('#progressText').textContent = `${done} / ${total} ölçüldü${errors ? `, ${errors} hata` : ''}`;
}

let renderTimer;
const renderSoon = () => { clearTimeout(renderTimer); renderTimer = setTimeout(render, 250); };

async function measure(app, pairs, fresh = false) {
  if (busy) { toast('Bir ölçüm sürüyor. Bitmesini bekle ya da Durdur\'a bas.'); return; }
  if (S.ui.source === 'phone') { toast('Telefon ölçümü Mac’te çalışır: terminalde “node phone-probe/run.mjs”. Sonuçlar buraya gelir.'); return; }
  if (!pairs.length) { toast('Ölçülecek bir şey yok'); return; }
  busy = true;
  cancel = false;
  const source = S.ui.source;
  const queue = pairs.slice();
  let done = 0;
  let errors = 0;
  showProgress(0, pairs.length, 0);
  const worker = async () => {
    while (queue.length && !cancel) {
      const [kw, cc] = queue.shift();
      try {
        const data = await api.send('/api/ranks', { appId: app.id, source, lang: langOf(source), fetch: true, fresh, pairs: [[kw, cc]] });
        const r = (data.results || [])[0];
        if (r && !r.error) R.set(rkey(app.id, source, kw, cc), r); else errors++;
      } catch { errors++; }
      done++;
      showProgress(done, pairs.length, errors);
      renderSoon();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  busy = false;
  $('#progress').hidden = true;
  if (cancel) toast(`Durduruldu: ${done} ölçüm tamamlandı`);
  render();
}

// ---- views
function pairsForView(app) {
  const list = keywordsOf(app);
  if (S.ui.view === 'keywords' && S.ui.country !== 'all') return list.filter((e) => inScope(e, S.ui.country)).map((e) => [e.kw, S.ui.country]);
  const out = [];
  for (const e of list) for (const cc of matrixCountries()) if (inScope(e, cc)) out.push([e.kw, cc]);
  return out;
}

function sortHead(label, key) {
  return h('th', null, h('button', {
    type: 'button', data: { on: sort.key === key ? '1' : '0', dir: String(sort.dir) },
    onclick: () => { sort = { key, dir: sort.key === key ? -sort.dir : 1 }; render(); },
  }, label));
}

const PALETTE = ['#4f8cff', '#ff5d5d', '#30c48d', '#c77dff', '#ff9f43', '#2ec4d6', '#f15bb5', '#a3e635'];
const SVG_NS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) node.setAttribute(k, v);
  for (const c of children.flat()) if (c) node.append(c.nodeType ? c : document.createTextNode(String(c)));
  return node;
}
const PERIODS = { '7': 7, '30': 30, '90': 90, all: null };
const periodStart = () => (PERIODS[S.ui.period || '30'] ? Date.now() - PERIODS[S.ui.period || '30'] * 86400000 : 0);
const pairKey = (kw, cc) => `${kw.toLowerCase()}|${cc}`;
const shortDate = new Intl.DateTimeFormat('tr', { day: 'numeric', month: 'short' });
const shortTime = new Intl.DateTimeFormat('tr', { hour: '2-digit', minute: '2-digit' });

function histOf(res) {
  const since = periodStart();
  return ((res && res.hist) || []).filter(([t]) => t >= since);
}
// Change since the previous measurement: positive = moved up.
function deltaOf(res) {
  const hist = (res && res.hist) || [];
  if (hist.length < 2) return null;
  const prev = hist[hist.length - 2][1];
  const last = hist[hist.length - 1][1];
  if (prev === null && last === null) return 0;
  if (prev === null) return 'new';
  if (last === null) return 'lost';
  return prev - last;
}

function sparkline(res) {
  const pts = ((res && res.hist) || []).slice(-8);
  if (pts.length < 2) return h('span', { class: 'muted' }, '—');
  const ranks = pts.map(([, p]) => p).filter((p) => p !== null);
  const max = Math.max(10, ...ranks);
  const w = 56, hgt = 22;
  const x = (i) => 2 + (i / (pts.length - 1)) * (w - 4);
  const y = (p) => 2 + ((p - 1) / (max - 1)) * (hgt - 4);
  const d = pts.map(([, p], i) => (p === null ? null : `${x(i).toFixed(1)},${y(p).toFixed(1)}`)).filter(Boolean).join(' ');
  const delta = deltaOf(res);
  const tone = delta === 'lost' || (typeof delta === 'number' && delta < 0) ? 'down' : delta === 'new' || (typeof delta === 'number' && delta > 0) ? 'up' : 'flat';
  return svg('svg', { class: `spark ${tone}`, width: w, height: hgt, viewBox: `0 0 ${w} ${hgt}` }, svg('polyline', { points: d, fill: 'none' }));
}

function deltaText(res) {
  const d = deltaOf(res);
  if (d === null) return h('span', { class: 'delta-n muted' }, '—');
  if (d === 'new') return h('span', { class: 'delta-n up' }, 'yeni');
  if (d === 'lost') return h('span', { class: 'delta-n down' }, 'düştü');
  if (d === 0) return h('span', { class: 'delta-n muted' }, '±0');
  return h('span', { class: `delta-n ${d > 0 ? 'up' : 'down'}` }, d > 0 ? `+${d}` : String(d));
}

function renderChart(series) {
  const W = 720, H = 230, L = 10, R = 44, T = 12, B = 26;
  const all = series.flatMap((s) => s.pts);
  if (!all.length) return h('div', { class: 'chart-empty muted' }, 'Bu dönemde grafik için ölçüm yok. Tablodan kelime seç ya da yeniden ölç.');
  let t0 = Math.min(...all.map((p) => p[0]));
  let t1 = Math.max(...all.map((p) => p[0]));
  if (t1 - t0 < 3600000) { t0 -= 43200000; t1 += 43200000; }
  const ranks = all.map((p) => p[1]).filter((p) => p !== null);
  const maxR = Math.max(10, ...(ranks.length ? ranks : [10]));
  const x = (t) => L + ((t - t0) / (t1 - t0)) * (W - L - R);
  const y = (r) => T + ((r - 1) / (maxR - 1)) * (H - T - B);
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: '100%', preserveAspectRatio: 'none' });
  const ticks = [...new Set([1, Math.round(maxR / 4), Math.round(maxR / 2), Math.round((3 * maxR) / 4), maxR])].filter((v) => v >= 1);
  for (const r of ticks) {
    root.append(svg('line', { x1: L, x2: W - R, y1: y(r), y2: y(r), class: 'grid' }));
    root.append(svg('text', { x: W - R + 6, y: y(r) + 4, class: 'axis' }, `#${r}`));
  }
  for (let i = 0; i < 4; i++) {
    const t = t0 + ((t1 - t0) * i) / 3;
    root.append(svg('line', { x1: x(t), x2: x(t), y1: T, y2: H - B, class: 'grid v' }));
    root.append(svg('text', { x: x(t), y: H - 8, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === 3 ? 'end' : 'middle' }, (t1 - t0 < 2 * 86400000 ? shortTime : shortDate).format(t)));
  }
  for (const s of series) {
    let run = [];
    const flushRun = () => {
      if (run.length > 1) root.append(svg('polyline', { points: run.join(' '), fill: 'none', stroke: s.color, class: 'line' }));
      run = [];
    };
    for (const [t, p] of s.pts) {
      if (p === null) { flushRun(); continue; }
      run.push(`${x(t).toFixed(1)},${y(p).toFixed(1)}`);
      root.append(svg('circle', { cx: x(t), cy: y(p), r: 3, fill: s.color }, svg('title', null, `${s.label}: #${p} · ${shortDate.format(t)}`)));
    }
    flushRun();
  }
  return root;
}

function card(label, value, sub) {
  return h('div', { class: 'card' }, h('span', { class: 'card-l' }, label), h('span', { class: 'card-v' }, value), sub ? h('span', { class: 'card-s' }, sub) : null);
}

function renderKeywords(app) {
  const ccs = S.ui.country === 'all' ? matrixCountries() : [S.ui.country];
  const rows = [];
  for (const e of keywordsOf(app)) for (const cc of ccs) if (inScope(e, cc)) rows.push({ e, cc, res: result(app, e.kw, cc) });
  if (!rows.length) return h('div', { class: 'empty' }, 'Bu seçim için kelime yok. “Kelime ekle” ile başla.');

  // charted rows: the user's picks, else the six best
  const picked = new Set(S.ui.chart || []);
  let charted = rows.filter((r) => picked.has(pairKey(r.e.kw, r.cc)));
  if (!picked.size) {
    charted = rows.filter((r) => r.res && r.res.pos !== null).sort((a, b) => a.res.pos - b.res.pos).slice(0, 6);
  }
  const series = charted.slice(0, 8).map((r, i) => ({ label: `${r.e.kw} ${flag(r.cc)}`, color: PALETTE[i % PALETTE.length], pts: histOf(r.res), row: r }));

  // summary
  const measured = rows.filter((r) => r.res && !r.res.error);
  const ranked = measured.filter((r) => r.res.pos !== null).sort((a, b) => a.res.pos - b.res.pos);
  const best = ranked[0];
  const median = ranked.length ? ranked[Math.floor((ranked.length - 1) / 2)].res.pos : null;
  const withPrev = measured.filter((r) => (r.res.hist || []).length >= 2);
  const deltas = withPrev.map((r) => deltaOf(r.res));
  const up = deltas.filter((d) => d === 'new' || (typeof d === 'number' && d > 0)).length;
  const down = deltas.filter((d) => d === 'lost' || (typeof d === 'number' && d < 0)).length;
  const flat = deltas.length - up - down;
  const depth = S.ui.source === 'phone' ? 30 : 200;
  const dist = [
    ['İlk 5', measured.filter((r) => r.res.pos !== null && r.res.pos <= 5).length],
    ['İlk 25', measured.filter((r) => r.res.pos !== null && r.res.pos > 5 && r.res.pos <= 25).length],
    ['İlk 100', measured.filter((r) => r.res.pos !== null && r.res.pos > 25 && r.res.pos <= 100).length],
    [S.ui.source === 'phone' ? `${depth}+` : '100+', measured.filter((r) => r.res.pos === null || r.res.pos > 100).length],
  ];
  const distMax = Math.max(1, ...dist.map((d) => d[1]));
  const moveTotal = Math.max(1, up + down + flat);

  const legend = h('ul', { class: 'legend' }, series.map((s) => h('li', null,
    h('i', { style: `background:${s.color}` }), h('span', { class: 'lg-kw' }, s.label), h('span', { class: 'lg-pos' }, s.row.res && s.row.res.pos ? `#${s.row.res.pos}` : '—'))));

  const periodSel = h('select', { 'aria-label': 'Dönem', class: 'period', onchange: (ev) => { S.ui.period = ev.target.value; save(); render(); } },
    [['7', 'Son 7 gün'], ['30', 'Son 30 gün'], ['90', 'Son 90 gün'], ['all', 'Tümü']].map(([v, l]) => h('option', { value: v, selected: (S.ui.period || '30') === v || null }, l)));

  const panel = h('section', { class: 'panel' },
    h('div', { class: 'chart-box' },
      h('div', { class: 'chart-head' }, h('span', { class: 'muted' }, picked.size ? 'Seçtiğin kelimeler' : 'En iyi altı kelime'), periodSel,
        picked.size ? h('button', { class: 'ghost small', onclick: () => { S.ui.chart = []; save(); render(); } }, 'Seçimi temizle') : null),
      h('div', { class: 'chart-row' }, legend, renderChart(series))),
    h('div', { class: 'cards' },
      h('div', { class: 'card-row' },
        card('En iyi sıra', best ? `#${best.res.pos}` : '—', best ? `${best.e.kw} ${flag(best.cc)}` : null),
        card('Medyan sıra', median ? `#${median}` : '—', `${ranked.length} sıralamada`),
        card('Hareket eden', `${up + down} / ${withPrev.length}`, 'son iki ölçüm arasında')),
      h('div', { class: 'card wide' }, h('span', { class: 'card-l' }, 'Dağılım'),
        h('div', { class: 'dist' }, dist.map(([l, n]) => h('div', { class: 'dist-i' },
          h('span', null, h('b', null, n), ` ${l}`), h('span', { class: 'dist-bar' }, h('i', { style: `width:${(n / distMax) * 100}%` })))))),
      h('div', { class: 'card wide' },
        h('div', { class: 'move-head' }, h('span', { class: 'card-l' }, 'Hareket'),
          h('span', null, h('span', { class: 'up' }, `↑${up} `), h('span', { class: 'down' }, `↓${down} `), h('span', { class: 'muted' }, `${flat} sabit`))),
        h('div', { class: 'move-bar' },
          h('i', { class: 'up', style: `width:${(up / moveTotal) * 100}%` }),
          h('i', { class: 'down', style: `width:${(down / moveTotal) * 100}%` }),
          h('i', { class: 'flat', style: `width:${(flat / moveTotal) * 100}%` })))));

  // table
  const value = (r) => {
    if (sort.key === 'kw') return r.e.kw.toLowerCase();
    if (sort.key === 'cc') return countryName(r.cc);
    if (sort.key === 'last') return r.res ? -r.res.at : null;
    if (sort.key === 'trend') { const d = deltaOf(r.res); return typeof d === 'number' ? -d : d === 'new' ? -1000 : d === 'lost' ? 1000 : null; }
    return r.res ? r.res.pos : null;
  };
  rows.sort((a, b) => {
    const x = value(a), y = value(b);
    if (x === null && y === null) return a.e.kw.localeCompare(b.e.kw);
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir || a.e.kw.localeCompare(b.e.kw);
  });
  const colorOf = new Map(series.map((s) => [pairKey(s.row.e.kw, s.row.cc), s.color]));
  const body = rows.map(({ e, cc, res }) => {
    const key = pairKey(e.kw, cc);
    const color = colorOf.get(key);
    return h('tr', null,
      h('td', { class: 'kw' }, color ? h('i', { class: 'dot', style: `background:${color}` }) : null, e.kw),
      h('td', { class: 'muted' }, ago(res && res.at)),
      h('td', { class: 'country' }, `${flag(cc)} ${countryName(cc)}`),
      h('td', null, badge(res)),
      h('td', null, h('span', { class: 'trend-cell' }, deltaText(res), sparkline(res))),
      h('td', null, icons(app, res)),
      h('td', null, h('input', { type: 'text', class: 'cell-input', value: e.note || '', placeholder: 'Not', 'aria-label': `${e.kw} notu`,
        onchange: (ev) => { e.note = ev.target.value.slice(0, 200); save(); } })),
      h('td', { class: 'chk' }, h('input', { type: 'checkbox', 'aria-label': `${e.kw} grafikte göster`, checked: picked.has(key) || null,
        onchange: (ev) => {
          const set = new Set(S.ui.chart || []);
          if (ev.target.checked) set.add(key); else set.delete(key);
          S.ui.chart = [...set].slice(-8);
          save(); render();
        } })),
      h('td', null, h('button', { class: 'del', title: 'Kelimeyi sil', 'aria-label': `${e.kw} kelimesini sil`, onclick: () => removeKeyword(app, e) }, '×')));
  });
  const table = h('table', { class: 'kw-table' },
    h('thead', null, h('tr', null, sortHead('Kelime', 'kw'), sortHead('Son ölçüm', 'last'), sortHead('Ülke', 'cc'), sortHead('Sıra', 'pos'),
      sortHead('Trend', 'trend'), h('th', null, 'Sıralamadaki uygulamalar'), h('th', null, 'Not'), h('th', null, 'Grafik'), h('th'))),
    h('tbody', null, body));
  return h('div', null, panel, table);
}

function bestPos(app, e) {
  let best = null;
  for (const cc of matrixCountries()) {
    const r = result(app, e.kw, cc);
    if (r && r.pos !== null && (best === null || r.pos < best)) best = r.pos;
  }
  return best;
}

function renderMatrix(app) {
  const countries = matrixCountries();
  const list = keywordsOf(app).slice().sort((a, b) => {
    const x = bestPos(app, a), y = bestPos(app, b);
    if (x === null && y === null) return a.kw.localeCompare(b.kw);
    if (x === null) return 1;
    if (y === null) return -1;
    return x - y || a.kw.localeCompare(b.kw);
  });
  const tools = h('div', { class: 'tools' },
    h('label', null, h('input', { type: 'checkbox', checked: S.ui.matrixAll || null, onchange: (ev) => { S.ui.matrixAll = ev.target.checked; save(); render(); } }), `Tüm ${META.countries.length} ülke`),
    h('span', null, `${list.length} kelime, ${countries.length} ülke. “·” henüz ölçülmedi, “—” ilk sonuçlarda yok, boş hücre bu kelimenin o ülkede ölçülmeyeceği anlamına gelir.`));
  if (!list.length) return h('div', null, tools, h('div', { class: 'empty' }, 'Henüz kelime yok.'));
  const head = h('tr', null, h('th', null, 'Kelime'), countries.map((cc) => h('th', { title: countryName(cc) }, h('span', { class: 'flag' }, flag(cc)), h('span', { class: 'cc' }, cc.toUpperCase()))));
  const body = list.map((e) => h('tr', null, h('td', { class: 'kw' }, e.kw), countries.map((cc) => h('td', { title: countryName(cc) }, inScope(e, cc) ? badge(result(app, e.kw, cc)) : ''))));
  return h('div', null, tools, h('table', { class: 'matrix' }, h('thead', null, head), h('tbody', null, body)));
}

function foundRows(app) {
  const out = [];
  for (const e of keywordsOf(app)) {
    for (const cc of matrixCountries()) {
      const r = result(app, e.kw, cc);
      if (r && r.pos !== null) out.push({ kw: e.kw, cc, pos: r.pos, top: r.top && r.top[0] ? r.top[0].name : '', at: r.at });
    }
  }
  return out;
}

function renderFound(app) {
  const limit = Number(S.ui.foundLimit || 100);
  const rows = foundRows(app).filter((r) => r.pos <= limit).sort((a, b) => a.pos - b.pos || a.kw.localeCompare(b.kw));
  const select = h('select', { 'aria-label': 'Sıra sınırı', onchange: (ev) => { S.ui.foundLimit = Number(ev.target.value); save(); render(); } },
    [10, 20, 50, 100, 200].map((n) => h('option', { value: n, selected: n === limit || null }, `İlk ${n}`)));
  const tools = h('div', { class: 'tools' }, h('label', null, 'Göster', select), h('span', null, `${rows.length} kelime-ülke çifti sıralamada`));
  if (!rows.length) return h('div', null, tools, h('div', { class: 'empty' }, 'Bu sınırda sıralamada olduğun bir kelime yok ya da henüz ölçülmedi.'));
  return h('div', null, tools, h('table', null,
    h('thead', null, h('tr', null, h('th', null, 'Kelime'), h('th', null, 'Ülke'), h('th', null, 'Sıra'), h('th', null, 'Aramada birinci'), h('th', null, 'Son'))),
    h('tbody', null, rows.map((r) => h('tr', null,
      h('td', { class: 'kw' }, r.kw),
      h('td', null, `${flag(r.cc)} ${countryName(r.cc)}`),
      h('td', null, badge({ pos: r.pos, total: 0 })),
      h('td', { class: 'muted' }, r.top),
      h('td', { class: 'muted' }, ago(r.at)))))));
}

// ---- traffic (App Store Connect analytics)
let tsort = { key: 'imp', dir: -1 };
let trafficSyncing = false;
const fmt = new Intl.NumberFormat('tr');
const pct = (a, b) => (b ? (100 * a) / b : null);

function change(now, before) {
  if (!before && !now) return h('span', { class: 'delta-n muted' }, '—');
  if (!before) return h('span', { class: 'delta-n up' }, 'yeni');
  const d = Math.round(((now - before) / before) * 100);
  return h('span', { class: `delta-n ${d > 0 ? 'up' : d < 0 ? 'down' : 'muted'}` }, d > 0 ? `+%${d}` : d < 0 ? `−%${-d}` : '±0');
}

function trafficChart(series) {
  const W = 720, H = 200, L = 40, R = 40, T = 12, B = 26;
  if (!series.length) return h('div', { class: 'chart-empty muted' }, 'Bu dönemde veri yok.');
  const maxI = Math.max(1, ...series.map((p) => p.imp));
  const maxD = Math.max(1, ...series.map((p) => p.dl));
  const step = (W - L - R) / series.length;
  const yI = (v) => H - B - (v / maxI) * (H - T - B);
  const yD = (v) => H - B - (v / maxD) * (H - T - B);
  const root = svg('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, width: '100%', preserveAspectRatio: 'none' });
  for (const f of [0, 0.5, 1]) {
    root.append(svg('line', { x1: L, x2: W - R, y1: yI(maxI * f), y2: yI(maxI * f), class: 'grid' }));
    root.append(svg('text', { x: L - 6, y: yI(maxI * f) + 4, class: 'axis', 'text-anchor': 'end' }, fmt.format(Math.round(maxI * f))));
    root.append(svg('text', { x: W - R + 6, y: yD(maxD * f) + 4, class: 'axis dl' }, fmt.format(Math.round(maxD * f))));
  }
  series.forEach((p, i) => {
    const hgt = H - B - yI(p.imp);
    root.append(svg('rect', { x: L + i * step + step * 0.15, y: yI(p.imp), width: Math.max(1, step * 0.7), height: hgt, class: 'tbar' },
      svg('title', null, `${p.date}: ${fmt.format(p.imp)} gösterim, ${fmt.format(p.pv)} sayfa görüntüleme, ${fmt.format(p.dl)} indirme`)));
  });
  root.append(svg('polyline', { class: 'line dl', fill: 'none', points: series.map((p, i) => `${(L + (i + 0.5) * step).toFixed(1)},${yD(p.dl).toFixed(1)}`).join(' ') }));
  const labels = [0, Math.floor(series.length / 2), series.length - 1];
  for (const i of [...new Set(labels)]) {
    root.append(svg('text', { x: L + (i + 0.5) * step, y: H - 8, class: 'axis', 'text-anchor': i === 0 ? 'start' : i === series.length - 1 ? 'end' : 'middle' },
      shortDate.format(new Date(series[i].date))));
  }
  return root;
}

async function syncTrafficNow(app) {
  if (trafficSyncing) return;
  trafficSyncing = true;
  render();
  try {
    const out = await api.send('/api/traffic-sync', { appId: app.id });
    toast(out.error ? `Güncellenemedi: ${out.error}` : out.files ? `${out.files} yeni rapor indirildi (veri ${out.lastDate} tarihine kadar)` : `Yeni rapor yok (veri ${out.lastDate} tarihine kadar)`);
  } catch { toast('Güncellenemedi'); }
  trafficSyncing = false;
  render();
}

async function renderTraffic(app) {
  const days = S.ui.tdays || '30';
  const data = await api.get(`/api/traffic?appId=${app.id}&days=${days}`);
  const periodSel = h('select', { 'aria-label': 'Dönem', onchange: (ev) => { S.ui.tdays = ev.target.value; save(); render(); } },
    [['7', 'Son 7 gün'], ['30', 'Son 30 gün'], ['90', 'Son 90 gün'], ['365', 'Son 1 yıl'], ['all', 'Tümü']].map(([v, l]) => h('option', { value: v, selected: days === v || null }, l)));
  const syncBtn = h('button', { class: 'ghost small', disabled: trafficSyncing || data.syncing || null, onclick: () => syncTrafficNow(app) },
    trafficSyncing || data.syncing ? 'İndiriliyor…' : 'App Store Connect’ten güncelle');
  const tools = h('div', { class: 'tools' }, h('label', null, 'Dönem', periodSel), syncBtn,
    h('span', null, data.ready ? `Veri ${data.firstDate} – ${data.lastDate}. Apple raporları 1-2 gün gecikmeli gelir.` : 'Henüz veri yok. “App Store Connect’ten güncelle”ye bas.'));
  if (!data.ready) return h('div', null, tools);

  const rows = Object.entries(data.countries).map(([cc, c]) => ({ cc, c, p: data.previous[cc] || null }));
  const total = rows.reduce((t, r) => { for (const [k, v] of Object.entries(r.c)) t[k] = (t[k] || 0) + v; return t; }, {});
  const prevTotal = Object.values(data.previous).reduce((t, c) => { for (const [k, v] of Object.entries(c)) t[k] = (t[k] || 0) + v; return t; }, {});
  const hasPrev = days !== 'all' && Object.keys(data.previous).length > 0;
  const conv = pct(total.dl || 0, total.impU || 0);
  const prevConv = pct(prevTotal.dl || 0, prevTotal.impU || 0);
  const sub = (now, before) => (hasPrev ? h('span', null, change(now, before), ' önceki döneme göre') : null);

  const cards = h('div', { class: 'card-row t-cards' },
    card('Gösterim', fmt.format(total.imp || 0), sub(total.imp || 0, prevTotal.imp || 0)),
    card('Ürün sayfası görüntüleme', fmt.format(total.pv || 0), sub(total.pv || 0, prevTotal.pv || 0)),
    card('İlk indirme', fmt.format(total.dl || 0), sub(total.dl || 0, prevTotal.dl || 0)),
    card('Dönüşüm', conv === null ? '—' : `%${conv.toFixed(1)}`, hasPrev && prevConv !== null ? `önceki dönem %${prevConv.toFixed(1)}` : 'indirme / tekil gösterim'),
    card('Aramadan gelen', total.imp ? `%${Math.round(pct(total.impSearch, total.imp))}` : '—', `${rows.length} ülkeden gösterim`));

  const panel = h('section', { class: 'panel traffic' },
    h('div', { class: 'chart-box' },
      h('div', { class: 'chart-head' }, h('span', { class: 'muted' }, 'Günlük gösterim (çubuk) ve ilk indirme (çizgi)')),
      trafficChart(data.series)),
    cards);

  const value = (r) => {
    const c = r.c;
    if (tsort.key === 'cc') return countryName(r.cc);
    if (tsort.key === 'search') return pct(c.impSearch, c.imp);
    if (tsort.key === 'conv') return pct(c.dl, c.impU);
    if (tsort.key === 'chg') return r.p && r.p.imp ? (c.imp - r.p.imp) / r.p.imp : null;
    if (tsort.key === 'dlchg') return r.p && r.p.dl ? (c.dl - r.p.dl) / r.p.dl : null;
    return c[tsort.key] ?? 0;
  };
  rows.sort((a, b) => {
    const x = value(a), y = value(b);
    if (x === null && y === null) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return (x < y ? -1 : x > y ? 1 : 0) * tsort.dir || b.c.imp - a.c.imp;
  });
  const head = (label, key, title) => h('th', { title }, h('button', {
    type: 'button', data: { on: tsort.key === key ? '1' : '0', dir: String(tsort.dir) },
    onclick: () => { tsort = { key, dir: tsort.key === key ? -tsort.dir : key === 'cc' ? 1 : -1 }; render(); },
  }, label));
  const table = h('table', { class: 'kw-table t-table' },
    h('thead', null, h('tr', null, head('Ülke', 'cc'), head('Gösterim', 'imp'), head('Değişim', 'chg', 'Önceki aynı uzunluktaki döneme göre gösterim'),
      head('Aramadan', 'search', 'Gösterimlerin App Store aramasından gelen payı'), head('Sayfa görüntüleme', 'pv'), head('İlk indirme', 'dl'),
      head('İndirme değişimi', 'dlchg'), head('Dönüşüm', 'conv', 'İlk indirme / tekil gösterim'), head('Yeniden indirme', 'redl'))),
    h('tbody', null, rows.map(({ cc, c, p }) => {
      const cv = pct(c.dl, c.impU);
      return h('tr', null,
        h('td', { class: 'country' }, `${flag(cc)} ${countryName(cc)}`),
        h('td', { class: 'num' }, fmt.format(c.imp)),
        h('td', null, hasPrev ? change(c.imp, p ? p.imp : 0) : h('span', { class: 'muted' }, '—')),
        h('td', { class: 'num muted' }, c.imp ? `%${Math.round(pct(c.impSearch, c.imp))}` : '—'),
        h('td', { class: 'num' }, fmt.format(c.pv)),
        h('td', { class: 'num' }, h('b', null, fmt.format(c.dl))),
        h('td', null, hasPrev ? change(c.dl, p ? p.dl : 0) : h('span', { class: 'muted' }, '—')),
        h('td', { class: 'num' }, cv === null ? '—' : `%${cv.toFixed(1)}`),
        h('td', { class: 'num muted' }, fmt.format(c.redl)));
    })));
  return h('div', null, tools, panel, table);
}

function renderApps() {
  const list = $('#apps');
  list.replaceChildren(...S.apps.map((a) => h('li', null,
    h('button', { class: 'app', 'aria-current': a.id === S.ui.appId ? 'true' : null, onclick: () => { S.ui.appId = a.id; save(); render(); } },
      a.icon ? h('img', { src: a.icon, alt: '' }) : h('span', { class: 'ph' }),
      h('span', null, h('span', { class: 'name' }, a.name), h('span', { class: 'sub' }, `${flag(a.country)} ${a.seller || a.id}`))))));
}

async function render() {
  renderApps();
  for (const b of document.querySelectorAll('#views button')) b.setAttribute('aria-selected', b.dataset.view === S.ui.view ? 'true' : 'false');
  $('#country').value = S.ui.country;
  $('#source').value = S.ui.source;
  $('#lang').value = S.ui.lang || '';
  $('#langPick').hidden = !usesLang(S.ui.source);
  const traffic = S.ui.view === 'traffic';
  $('#country').disabled = S.ui.view !== 'keywords';
  for (const id of ['#source', '#lang', '#refresh', '#runAll', '#csv', '#addKw']) $(id).disabled = traffic;
  const app = activeApp();
  const content = $('#content');
  if (!app) { content.replaceChildren(h('div', { class: 'empty' }, 'Soldaki + ile bir uygulama ekle.')); return; }
  const scroll = { top: content.scrollTop, left: content.scrollLeft };
  if (traffic) content.replaceChildren(await renderTraffic(app));
  else {
    await loadCached(app, pairsForView(app));
    const views = { keywords: renderKeywords, matrix: renderMatrix, found: renderFound };
    content.replaceChildren(views[S.ui.view](app));
  }
  content.scrollTop = scroll.top;
  content.scrollLeft = scroll.left;
}

// ---- actions
function removeKeyword(app, entry) {
  if (!confirm(`“${entry.kw}” kelimesi listeden silinsin mi?`)) return;
  S.keywords[app.id] = keywordsOf(app).filter((e) => e !== entry);
  save();
  render();
}

function missingPairs(app) {
  return pairsForView(app).filter(([kw, cc]) => !R.has(rkey(app.id, S.ui.source, kw, cc)) || R.get(rkey(app.id, S.ui.source, kw, cc)).error);
}

function csvCell(v) { return `"${String(v ?? '').replace(/"/g, '""')}"`; }
function exportCsv() {
  const app = activeApp();
  if (!app) return;
  const lines = [['Kelime', 'Ülke', 'Kaynak', 'Sıra', 'İlk sonuç sayısı', 'Ölçüm zamanı'].map(csvCell).join(',')];
  for (const e of keywordsOf(app)) {
    for (const cc of META.countries) {
      const r = result(app, e.kw, cc);
      if (r) lines.push([e.kw, cc.toUpperCase(), S.ui.source, r.pos ?? '', r.total, new Date(r.at).toISOString()].map(csvCell).join(','));
    }
  }
  const url = URL.createObjectURL(new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' }));
  const a = h('a', { href: url, download: `rank-${app.id}-${S.ui.source}.csv` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function parseAppId(input) {
  const text = input.trim();
  const fromUrl = text.match(/id(\d{5,12})/);
  if (fromUrl) return { id: fromUrl[1], cc: (text.match(/apps\.apple\.com\/([a-z]{2})\//) || [])[1] };
  return /^\d{5,12}$/.test(text) ? { id: text } : null;
}

function wire() {
  for (const b of document.querySelectorAll('#views button')) b.addEventListener('click', () => { S.ui.view = b.dataset.view; save(); render(); });
  $('#country').addEventListener('change', (ev) => { S.ui.country = ev.target.value; save(); render(); });
  $('#source').addEventListener('change', (ev) => { S.ui.source = ev.target.value; save(); render(); });
  $('#lang').addEventListener('change', (ev) => { S.ui.lang = ev.target.value; save(); render(); });
  $('#stop').addEventListener('click', () => { cancel = true; });
  $('#csv').addEventListener('click', exportCsv);

  $('#refresh').addEventListener('click', () => {
    const app = activeApp();
    if (!app) return;
    if (S.ui.view === 'keywords') measure(app, pairsForView(app), true);
    else measure(app, missingPairs(app), false);
  });
  $('#runAll').addEventListener('click', () => {
    const app = activeApp();
    if (!app) return;
    const out = [];
    for (const e of keywordsOf(app)) for (const cc of matrixCountries()) {
      if (inScope(e, cc) && !R.has(rkey(app.id, S.ui.source, e.kw, cc))) out.push([e.kw, cc]);
    }
    measure(app, out, false);
  });

  for (const d of document.querySelectorAll('dialog')) d.querySelector('[data-close]').addEventListener('click', () => d.close());

  $('#addApp').addEventListener('click', () => { $('#appError').hidden = true; $('#appInput').value = ''; $('#dlgApp').showModal(); $('#appInput').focus(); });
  $('#formApp').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const parsed = parseAppId($('#appInput').value);
    const err = $('#appError');
    if (!parsed) { err.textContent = 'Bağlantıdan ya da sayıdan bir uygulama numarası çıkaramadım.'; err.hidden = false; return; }
    const cc = parsed.cc && META.countries.includes(parsed.cc) ? parsed.cc : $('#appCountry').value;
    const info = await api.get(`/api/app?id=${parsed.id}&country=${cc}`);
    if (info.error) { err.textContent = info.error; err.hidden = false; return; }
    if (!S.apps.some((a) => a.id === String(info.id))) S.apps.push({ id: String(info.id), name: info.name, icon: info.icon, seller: info.seller, country: cc });
    S.ui.appId = String(info.id);
    save();
    $('#dlgApp').close();
    render();
  });

  $('#addKw').addEventListener('click', () => {
    if (!activeApp()) { toast('Önce bir uygulama ekle'); return; }
    $('#kwInput').value = '';
    $('#dlgKw').showModal();
    $('#kwInput').focus();
  });
  $('#formKw').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const app = activeApp();
    const scope = document.querySelector('input[name="scope"]:checked').value;
    const words = $('#kwInput').value.split(/[\n,]/).map((w) => w.trim().replace(/\s+/g, ' ').slice(0, 100)).filter(Boolean);
    const list = keywordsOf(app);
    const added = [];
    for (const kw of words) {
      const existing = list.find((e) => e.kw.toLowerCase() === kw.toLowerCase());
      if (existing) {
        if (scope === 'all') existing.scope = 'all';
        else if (S.ui.country === 'all') existing.scope = 'all';
        else if (Array.isArray(existing.scope) && !existing.scope.includes(S.ui.country)) existing.scope.push(S.ui.country);
        added.push(existing);
      } else {
        const entry = { kw, scope: scope === 'all' || S.ui.country === 'all' ? 'all' : [S.ui.country], note: '', phone: {} };
        list.push(entry);
        added.push(entry);
      }
    }
    save();
    $('#dlgKw').close();
    const pairs = [];
    for (const e of added) {
      const ccs = e.scope === 'all' ? [...(S.ui.country === 'all' ? [] : [S.ui.country]), ...matrixCountries().filter((c) => c !== S.ui.country)] : e.scope;
      for (const cc of ccs) pairs.push([e.kw, cc]);
    }
    render();
    measure(app, pairs.filter(([kw, cc]) => !R.has(rkey(app.id, S.ui.source, kw, cc))), false);
  });
}

async function init() {
  META = await api.get('/api/meta');
  S = await api.get('/api/state');
  S.ui = { appId: null, country: 'us', source: 'itunes', view: 'keywords', ...S.ui };
  if (!META.sources[S.ui.source]) S.ui.source = 'itunes';
  if (S.ui.country !== 'all' && !META.countries.includes(S.ui.country)) S.ui.country = 'us';
  if (!activeApp() && S.apps[0]) S.ui.appId = S.apps[0].id;

  const options = (select) => select.replaceChildren(...META.countries
    .map((cc) => ({ cc, label: `${flag(cc)} ${countryName(cc)}` }))
    .sort((a, b) => a.label.localeCompare(b.label, 'tr'))
    .map((o) => h('option', { value: o.cc }, o.label)));
  options($('#country'));
  $('#country').prepend(h('option', { value: 'all' }, '🌐 Tüm ülkeler'));
  options($('#appCountry'));
  $('#appCountry').value = 'us';
  $('#source').replaceChildren(...Object.entries(META.sources).map(([key, label]) => h('option', { value: key }, label)));
  const langLabel = (code) => { try { return `${langNames.of(code)} (${code})`; } catch { return code; } };
  $('#lang').replaceChildren(h('option', { value: '' }, 'Mağazanın varsayılanı'), ...STORE_LANGS.map((code) => h('option', { value: code }, langLabel(code))));

  wire();
  await render();

  // Apps seeded without an icon get one from Apple.
  for (const a of S.apps.filter((x) => !x.icon)) {
    const info = await api.get(`/api/app?id=${a.id}&country=${a.country}`);
    if (!info.error) { a.icon = info.icon; a.name = info.name; a.seller = info.seller; save(); renderApps(); }
  }
}

init().catch((error) => { $('#content').replaceChildren(h('div', { class: 'empty' }, `Başlatılamadı: ${error.message}`)); });
