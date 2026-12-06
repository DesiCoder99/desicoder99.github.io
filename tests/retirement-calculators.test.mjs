import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

function makeMockCanvasCtx() {
  const calls = [];
  return {
    calls,
    scale() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo(x, y) { calls.push(['moveTo', x, y]); },
    lineTo(x, y) { calls.push(['lineTo', x, y]); },
    stroke() {},
    fill() {},
    fillRect(x, y, w, h) { calls.push(['fillRect', x, y, w, h]); },
    fillText() {},
    setLineDash() {},
    arc() {},
  };
}

function makeEl(id, defaults = {}) {
  const classes = new Set();
  const canvasCtx = makeMockCanvasCtx();
  return {
    id,
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    innerHTML: '',
    className: '',
    clientWidth: 800,
    width: 0,
    height: 0,
    dataset: {},
    style: {},
    canvasCtx,
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: c => classes.has(c),
    },
    addEventListener() {},
    appendChild() {},
    querySelector: () => ({ textContent: '', innerHTML: '' }),
    getContext: () => canvasCtx,
    ...defaults,
  };
}

async function loadRmdContext(overrides = {}) {
  const html = await readFile(new URL('../investing/rmd_threshold.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = new Map();
  const defaults = {
    currentAge: '60', preTax: '1500000', postTax: '500000', realGrowth: '4',
    rmdAge: '75', spending: '100000', otherIncome: '40000', filing: 'joint',
    convStart: '60', convEnd: '74', targetBracket: '0.24', otherTaxableWindow: '20000',
    ...overrides,
  };
  for (const [k, v] of Object.entries(defaults)) els.set(k, makeEl(k, { value: String(v) }));
  const get = id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const ctx = vm.createContext({
    console,
    document: { getElementById: get, querySelectorAll: () => [] },
    window: { devicePixelRatio: 1, addEventListener() {} },
  });
  vm.runInContext(script, ctx);
  return { ctx, els };
}

async function loadAnalyzerContext(search = '') {
  const html = await readFile(new URL('../investing/retirement_analyzer_real.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const els = new Map();
  const defaults = {
    portfolio: '1000000', startAge: '50', years: '40', strategy: 'gr_commonsense',
    withdrawal: '60000', floor: '40000', portTrigger: '20', spendAdjust: '10',
    gkUpper: '20', gkLower: '15', gkCprFinalYears: '15',
    returnModel: 'montecarlo', expReturn: '5.0', volatility: '10', autocorr: '-0.1',
    blockSize: '7', numPaths: '100', income: '20000', incomeStartAge: '65',
    debt: '10000', debtEndAge: '70', inflationRate: '3.0', spendingCeiling: '500000',
    panicThreshold: '10', rngSeed: '42',
  };
  for (const [k, v] of Object.entries(defaults)) els.set(k, makeEl(k, { value: v }));
  els.set('grAbsFloor', makeEl('grAbsFloor', { checked: true }));
  els.set('grCutPriority', makeEl('grCutPriority', { checked: true }));
  els.set('incomeInflationAdjusted', makeEl('incomeInflationAdjusted', { checked: true }));
  els.set('debtInflationAdjusted', makeEl('debtInflationAdjusted', { checked: false }));
  els.set('panicFloorRelease', makeEl('panicFloorRelease', { checked: true }));
  for (let i = 0; i < 6; i++) {
    els.set(`ev${i}on`, makeEl(`ev${i}on`, { checked: false }));
    els.set(`ev${i}label`, makeEl(`ev${i}label`, { value: '' }));
    els.set(`ev${i}age`, makeEl(`ev${i}age`, { value: '70' }));
    els.set(`ev${i}amt`, makeEl(`ev${i}amt`, { value: '0' }));
    els.set(`ev${i}real`, makeEl(`ev${i}real`, { checked: true }));
  }
  const get = id => { if (!els.has(id)) els.set(id, makeEl(id)); return els.get(id); };
  const ctx = vm.createContext({
    console,
    URLSearchParams,
    document: {
      getElementById: get,
      createElement: () => makeEl('div'),
      querySelectorAll: () => [],
      addEventListener() {},
      body: { appendChild() {}, removeChild() {} },
    },
    window: {
      devicePixelRatio: 1,
      location: { origin: 'https://example.test', pathname: '/investing/retirement_analyzer_real.html', search },
      addEventListener() {},
    },
    navigator: { clipboard: { writeText: async () => {} } },
    alert() {},
    prompt() {},
  });
  vm.runInContext(script, ctx);
  return { ctx, els };
}

test('RMD Threshold uses post-tax balance for conversion taxes and applies RMDs to no-conversion baseline', async () => {
  const { ctx } = await loadRmdContext({ postTax: '500000', preTax: '1500000', realGrowth: '4', convStart: '60', convEnd: '64', targetBracket: '0.24' });
  const res = vm.runInContext(`(() => {
    const withPost = simulateSchedule({
      currentAge: 60, preTaxStart: 1500000, postTaxStart: 500000, realGrowth: 0.04,
      rmdAge: 75, rpi: 60000, filing: 'joint', convStart: 60, convEnd: 64,
      grossCeiling: bracketTopGross(0.24, 'joint'), otherTaxWin: 20000
    });
    const noPost = simulateSchedule({
      currentAge: 60, preTaxStart: 1500000, postTaxStart: 0, realGrowth: 0.04,
      rmdAge: 75, rpi: 60000, filing: 'joint', convStart: 60, convEnd: 64,
      grossCeiling: bracketTopGross(0.24, 'joint'), otherTaxWin: 20000
    });
    const row75 = withPost.rows.find(r => r.age === 75);
    const row95 = withPost.rows.find(r => r.age === 95);
    const unwithdrawn95 = 1500000 * Math.pow(1.04, 35);
    return {
      withPostRoth75: row75.roth,
      noPostRoth75: noPost.rows.find(r => r.age === 75).roth,
      taxFromPost: withPost.totalTaxFromPost,
      taxFromPreNoPost: noPost.totalTaxFromPre,
      noConv95: row95.noConvBal,
      unwithdrawn95
    };
  })()`, ctx);

  assert(res.taxFromPost > 0, 'post-tax account should pay conversion tax when funded');
  assert(res.taxFromPreNoPost > 0, 'IRA fallback should pay conversion tax when post-tax is 0');
  assert(res.withPostRoth75 > res.noPostRoth75, 'paying tax from post-tax must leave a larger Roth balance');
  assert(res.noConv95 < res.unwithdrawn95 * 0.5, 'no-conversion baseline must take RMDs after age 75 instead of compounding undisturbed');
});

test('RMD Threshold verdict warns when RMD starts below threshold at 75 but crosses over later', async () => {
  // Choose preTax so age-75 RMD is below $60k RPI (<$1.476M) yet 6% growth drives 80s RMDs well over $60k
  const { els } = await loadRmdContext({
    currentAge: '70', preTax: '950000', postTax: '0', realGrowth: '6',
    rmdAge: '75', spending: '100000', otherIncome: '40000', convStart: '76', convEnd: '74'
  });
  const verdict = els.get('verdict').innerHTML;
  assert.match(verdict, /crosses over at age/i);
  assert.equal(els.get('verdict').className, 'verdict near');
});

test('Retirement Analyzer discounts nominal future income/events from today and uses net WR for panic cuts', async () => {
  const { ctx } = await loadAnalyzerContext();
  const res = vm.runInContext(`(() => {
    const base = getInputs();
    // 1) Nominal income of $20k starting at age 65 (year 16 when startAge=50) at 3% inflation
    const nomFlows = cashFlowsAtYear({ ...base, income: 20000, incomeStartAge: 65, incomeInflationAdjusted: false, inflationRate: 0.03 }, 16);
    const expectedNom = 20000 / Math.pow(1.03, 15);

    // 2) Net WR panic check: $400k portfolio, $60k spending, $35k SS -> $25k net draw (6.25% < 10% panic)
    const savedGen = generateReturns;
    generateReturns = () => new Array(30).fill(0.03);
    const p = simulatePath({
      ...base, portfolio: 400000, startAge: 65, years: 30, strategy: 'gr_commonsense',
      withdrawal: 60000, floor: 40000, income: 35000, incomeStartAge: 65,
      incomeInflationAdjusted: true, debt: 0, panicThreshold: 0.10
    }, 0);
    generateReturns = savedGen;
    const anyPanic = p.history.meta.some(m => m.panicTriggered);

    // 3) Constant Dollar histogram does not produce NaN coordinates
    const constInputs = { ...base, strategy: 'constant', numPaths: 10, seed: 7 };
    rand = mulberry32(7);
    const paths = Array.from({ length: 10 }, (_, i) => simulatePath(constInputs, i));
    simulationResults = { inputs: constInputs, paths };
    selectedPaths = new Set(paths.map((_, i) => i));
    drawHistogramChart();
    const histCalls = document.getElementById('histogramChart').canvasCtx.calls;
    const anyNaN = histCalls.some(c => c.slice(1).some(v => Number.isNaN(v)));

    // 4) Stationary Year-0 AR(1) variance check
    rand = mulberry32(99);
    const draws = Array.from({ length: 2000 }, () => generateReturns({
      years: 12, returnModel: 'montecarlo', expReturn: 0.05, volatility: 0.15, autocorr: 0.8, blockSize: 7
    }));
    const std = arr => {
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
    };

    return {
      nomIncome: nomFlows.annualIncome,
      expectedNom,
      anyPanic,
      yr1Rate: p.history.rates[1],
      anyNaN,
      s0: std(draws.map(d => d[0])),
      s10: std(draws.map(d => d[10]))
    };
  })()`, ctx);

  assert(Math.abs(res.nomIncome - res.expectedNom) < 1e-6, `expected ${res.expectedNom}, got ${res.nomIncome}`);
  assert.equal(res.anyPanic, false, 'SS covering most spending must prevent false panic cuts');
  assert(Math.abs(res.yr1Rate - 25000 / 400000) < 0.001, `expected net WR ~0.0625, got ${res.yr1Rate}`);
  assert.equal(res.anyNaN, false, 'Constant Dollar histogram must never emit NaN coordinates');
  assert(res.s0 > 0.13 && res.s0 < 0.17, `expected stationary year-0 std near 0.15, got ${res.s0}`);
  assert(Math.abs(res.s0 - res.s10) < 0.025);
});
