import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../misc/national/index.html', import.meta.url), 'utf8');
const payloadText = html.match(/<script id="payload" type="application\/json">([\s\S]*?)<\/script>/)[1];
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
const mainScript = scripts[scripts.length - 1][1];

function makeEl(tag = 'div') {
  const listeners = new Map();
  const classes = new Set();
  const attrs = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    textContent: '',
    innerHTML: '',
    value: '',
    disabled: false,
    className: '',
    dataset: {},
    style: { setProperty() {}, display: '', opacity: '', left: '', top: '' },
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, force) => {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c); else classes.delete(c);
        return next;
      },
      contains: c => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k) ?? null,
    getBoundingClientRect: () => ({ width: 900, height: 460, left: 0, bottom: 20 }),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch: (ev, payload = {}) => (listeners.get(ev) || []).map(fn => fn(payload)),
    appendChild() {},
    scrollIntoView() {},
    querySelector: () => makeEl('span'),
    querySelectorAll: () => [],
  };
  return el;
}

function loadAtlasContext(fetchImpl) {
  const byId = new Map();
  const getEl = id => {
    if (!byId.has(id)) {
      const el = makeEl(id === 'map' ? 'svg' : 'div');
      if (id === 'payload') el.textContent = payloadText;
      byId.set(id, el);
    }
    return byId.get(id);
  };
  const ctx = vm.createContext({
    console,
    innerWidth: 1280,
    innerHeight: 800,
    document: {
      getElementById: getEl,
      createElement: tag => makeEl(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
    },
    fetch: fetchImpl || (async url => {
      const text = await readFile(new URL('../misc/national/' + url, import.meta.url), 'utf8');
      return { ok: true, status: 200, json: async () => JSON.parse(text) };
    }),
  });
  vm.runInContext(mainScript, ctx);
  return { ctx, byId, getEl };
}

test('usd, short, compact, and barChart handle negative values cleanly', () => {
  const { ctx } = loadAtlasContext();
  const res = vm.runInContext(`({
    uNeg: usd(-7352),
    uZero: usd(0),
    sNeg: short(-7352),
    sSmallNeg: short(-306),
    cNeg: compact(-1250000),
    barHtml: barChart([
      { label: 'Neg', value: -7352, compare: -500 },
      { label: 'Pos', value: 50000, compare: 40000 }
    ], { fmt: money })
  })`, ctx);
  assert.equal(res.uNeg, '-$7,352');
  assert.equal(res.uZero, '$0');
  assert.equal(res.sNeg, '-$7k');
  assert.equal(res.sSmallNeg, '-$306');
  assert.equal(res.cNeg, '-$1.3M');
  assert.match(res.barHtml, /-\$7,352/);
  assert.doesNotMatch(res.barHtml, /class="bar" style="width:0\.4%"/);
  assert.doesNotMatch(res.barHtml, /left:calc\(-/);
});

test('computeBins never emits degenerate [0, 0) bins', () => {
  const { ctx } = loadAtlasContext();
  const bins = vm.runInContext(`(() => {
    const fake = [0, 100, 200, 1000, 50000, 100000];
    const orig = METRICS.median.get;
    METRICS.median.get = i => fake[i];
    computeBins([0, 1, 2, 3, 4, 5]);
    METRICS.median.get = orig;
    return BINS;
  })()`, ctx);
  assert(bins.length >= 2);
  for (const b of bins) {
    assert(b.hi > b.lo, `expected hi > lo, got [${b.lo}, ${b.hi})`);
  }
});

test('syncMap does not throw when an SVG tract has no data-geo attribute (NY/NM unmapped polygons)', async () => {
  const { ctx, getEl } = loadAtlasContext();
  const mapEl = getEl('map');
  const unmappedPath = makeEl('path'); // dataset.geo is undefined
  const mappedPath = makeEl('path');
  mappedPath.dataset.geo = '0';
  mapEl.querySelectorAll = sel => (sel === '.tract' ? [unmappedPath, mappedPath] : []);

  await vm.runInContext(`(async () => {
    await enterState('36'); // NY
    state.city = '1600000US3651000'; // New York city
    syncMap();
  })()`, ctx);

  assert.equal(unmappedPath.classList.contains('out'), true);
  assert.equal(mappedPath.classList.contains('out'), true);
});

test('loadState remaps legacy Louisville & MA town plids and restores CT state fallback', async () => {
  const { ctx, getEl } = loadAtlasContext();
  const res = await vm.runInContext(`(async () => {
    await loadState('21'); // KY
    await loadState('25'); // MA
    await loadState('09'); // CT
    recountZips();
    const louZips = zipCount.get('1600000US2148006');
    const methuenZips = zipCount.get('1600000US2540675');
    const ctZip = idIndex.get('860Z200US06830'); // Greenwich CT
    state.sel = ctZip;
    const refs = refGeos().map(i => G[i].id);
    renderHead();
    return { louZips, methuenZips, refs, sub: document.getElementById('geo-sub').textContent };
  })()`, ctx);

  assert.equal(res.louZips, 35); // 18 original + 17 remapped core Louisville ZIPs
  assert(res.methuenZips >= 2);
  assert(res.refs.includes('0400000US09'), 'CT ZIP should include Connecticut state chip');
  assert.match(res.sub, /Connecticut/);
  assert.ok(getEl('geo-title').textContent.includes('06830'));
});

test('combined city ZIP footprint (CMB) omits false >= topcode when interpolated median >= $250,001, and 1-ZIP cities skip CMB', async () => {
  const { ctx } = loadAtlasContext();
  const res = await vm.runInContext(`(async () => {
    await enterState('06'); // CA
    const atherton = idIndex.get('1600000US0603092'); // 1-ZIP city
    const athertonCmb = comboFor(atherton);
    const athertonIrsCta = figureIrs(2, atherton, null)?.innerHTML || '';

    const sf = idIndex.get('1600000US0667000'); // multi-ZIP city
    state.city = '1600000US0667000';
    const cmb = comboFor(sf);
    VALS[cmb][VI.get('B19013_001')] = 285000;
    state.sel = cmb;
    renderHead();
    renderRail();
    return {
      athertonCmb,
      athertonIrsCta,
      hero: document.getElementById('hero-value').textContent,
      rail: document.getElementById('rail-list').innerHTML
    };
  })()`, ctx);

  assert.equal(res.athertonCmb, null);
  assert.match(res.athertonIrsCta, /Open ZIP 94027 for IRS Form 1040 totals/);
  assert.equal(res.hero, '$285,000');
  assert.doesNotMatch(res.hero, /\u2265/);
  assert.match(res.rail, /~\$285,000/);
  assert.doesNotMatch(res.rail, /~\u2265/);
});

test('loadState deduplicates concurrent requests, handles HTTP errors, and enterState guards against races', async () => {
  const urlCalls = new Map();
  const resolvers = new Map();
  const { ctx, getEl } = loadAtlasContext(url => {
    urlCalls.set(url, (urlCalls.get(url) || 0) + 1);
    if (url.includes('TX.json')) {
      return Promise.resolve({ ok: false, status: 503, json: async () => ({}) });
    }
    if (url.startsWith('data/irs/')) {
      return readFile(new URL('../misc/national/' + url, import.meta.url), 'utf8')
        .then(text => ({ ok: true, status: 200, json: async () => JSON.parse(text) }))
        .catch(() => ({ ok: false, status: 404, json: async () => ({}) }));
    }
    return new Promise(resolve => {
      resolvers.set(url, async () => {
        const text = await readFile(new URL('../misc/national/' + url, import.meta.url), 'utf8');
        resolve({ ok: true, status: 200, json: async () => JSON.parse(text) });
      });
    });
  });

  // 1) Deduplicate concurrent loads of the same state
  const p1 = vm.runInContext(`loadState('10')`, ctx); // DE
  const p2 = vm.runInContext(`loadState('10')`, ctx);
  assert.equal(urlCalls.get('data/DE.json'), 1);
  assert.equal(urlCalls.get('data/irs/DE.json'), 1);
  await resolvers.get('data/DE.json')();
  await Promise.all([p1, p2]);

  // 2) HTTP error surfaces cleanly and does not hang on "loading..."
  await vm.runInContext(`enterState('48')`, ctx); // TX -> 503
  assert.match(getEl('rail-count').textContent, /Could not load Texas/);

  // 3) Out-of-order race: start AK (02), then RI (44); resolve RI first, then AK
  const akP = vm.runInContext(`enterState('02')`, ctx);
  const riP = vm.runInContext(`enterState('44')`, ctx);
  await resolvers.get('data/RI.json')();
  await riP;
  assert.equal(vm.runInContext(`state.fips`, ctx), '44');
  await resolvers.get('data/AK.json')();
  await akP;
  assert.equal(vm.runInContext(`state.fips`, ctx), '44', 'stale AK response must not overwrite RI');
});

test('IRS SOI TY 2023 state & ZIP metrics integrate cleanly, exclude capital gains, and rank state ZIPs', async () => {
  const { ctx } = loadAtlasContext();
  const res = await vm.runInContext(`(async () => {
    const usAgi = Math.round(irsMeanAgi(US));
    const usW2 = Math.round(irsMeanW2(US));
    const usPct200 = Number(irsPct200k(US).toFixed(1));
    const usEffTax = Number(irsEffTax(US).toFixed(1));

    await enterState('06'); // CA
    const athertonZip = idIndex.get('860Z200US94027');
    const athW2 = Math.round(irsMeanW2(athertonZip));
    const athAgi = Math.round(irsMeanAgi(athertonZip));

    // Switching to IRS W-2 metric in state view (All cities) ranks state ZIP codes directly
    // and selecting a ZIP from that state-wide list keeps state.city empty
    state.city = '';
    state.metric = 'irs_w2';
    const units = railUnits();
    const allZips = units.length > 1000 && units.every(i => G[i].sl === '860');
    select(athertonZip);
    const cityAfterZipSelect = state.city;

    // Combined city ZIP footprint sums IRS totals across member ZIPs
    const sfCity = idIndex.get('1600000US0667000');
    const sfCmb = comboFor(sfCity);
    const sfReturns = irsOf(sfCmb)[0];
    const sfW2 = Math.round(irsMeanW2(sfCmb));

    // Render IRS figure for Atherton ZIP & verify no capital gains text or error
    const fig = figureIrs(2, athertonZip, idIndex.get('0400000US06'));

    // Puerto Rico skips IRS fetch cleanly
    await loadState('72');
    const prIrs = irsOf(idIndex.get('0400000US72'));

    return {
      fields: BASE.irsMeta.fields,
      usAgi, usW2, usPct200, usEffTax,
      athW2, athAgi, allZips, cityAfterZipSelect, sfReturns, sfW2,
      figHtml: fig ? fig.innerHTML : '',
      prIrs
    };
  })()`, ctx);

  assert.equal(res.fields.includes('capGains'), false);
  assert.equal(res.usAgi, 96717);
  assert.equal(res.usW2, 79282);
  assert.equal(res.usPct200, 8.5);
  assert.equal(res.usEffTax, 13.7);
  assert.equal(res.athW2, 1030088);
  assert.equal(res.athAgi, 1747457);
  assert.equal(res.allZips, true);
  assert.equal(res.cityAfterZipSelect, '');
  assert(res.sfReturns > 400000);
  assert(res.sfW2 > 140000);
  assert.match(res.figHtml, /IRS Form 1040 cross-check/);
  assert.match(res.figHtml, /\$1,030,088/);
  assert.equal(res.prIrs, null);
});
