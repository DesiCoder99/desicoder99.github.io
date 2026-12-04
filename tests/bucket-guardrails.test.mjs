import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../investing/bucket_guardrails.html', import.meta.url), 'utf8');
const source = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];

function createDom(search = '') {
  const elements = new Map();
  const makeEl = (id, defaults = {}) => {
    const classes = new Set();
    const el = {
      id,
      value: '',
      checked: false,
      disabled: false,
      textContent: '',
      innerHTML: '',
      className: '',
      clientWidth: 600,
      width: 0,
      height: 0,
      listeners: {},
      classList: { toggle(name, force) { force ? classes.add(name) : classes.delete(name); }, has: name => classes.has(name) },
      closest() { return { classList: el.classList }; },
      addEventListener(type, fn) { (el.listeners[type] ||= []).push(fn); },
      getContext() {
        return {
          scale() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
          stroke() {}, fillText() {}, setLineDash() {}, arc() {}, fill() {},
        };
      },
      ...defaults,
    };
    elements.set(id, el);
    return el;
  };

  const defaults = {
    curAge: '50', endAge: '95', corpus: '2000000', spendEarly: '120000',
    stepAge: '67', spendLate: '100000', ss: '43200', ssAge: '67',
    mort: '0', mortEndAge: '65', b1Years: '5', b1Ret: '2', b2Eq: '60', b2Disc: '4',
    gr1Thresh: '70', gr1Cut: '12.5', gr2Thresh: '50', gr2Cut: '25',
    targetFail: '10', mcPaths: '1000', expRet: '6.5', vol: '18', autocorr: '0',
    blockSize: '10', retModel: 'bootstrap', seed: '42',
  };
  for (const [id, value] of Object.entries(defaults)) makeEl(id, { value });
  makeEl('mortNominal', { checked: true });
  for (const id of [
    'saveUrl', 'chart', 'failRate', 'failSub', 'stFail', 'reqCorpus', 'reqSub',
    'stReq', 'initWr', 'bSplit', 'bSplitSub', 'medEstate', 'estateSub',
    'medCut', 'verdict', 'failListTitle', 'failChips',
  ]) makeEl(id);

  let copiedUrl = null;
  const windowListeners = {};
  const ctx = vm.createContext({
    URLSearchParams,
    setTimeout,
    clearTimeout,
    document: { getElementById: id => elements.get(id) },
    window: {
      location: { origin: 'https://example.test', pathname: '/investing/bucket_guardrails.html', search },
      devicePixelRatio: 1,
      addEventListener(type, fn) { (windowListeners[type] ||= []).push(fn); },
    },
    navigator: {
      clipboard: { writeText: async text => { copiedUrl = text; } },
    },
    alert() {},
    prompt() {},
  });
  vm.runInContext(source, ctx);
  return { ctx, elements, windowListeners, getCopiedUrl: () => copiedUrl };
}

test('solveCorpus expands above 1.5x PV when needed and returns 0 when 0 suffices', () => {
  const { ctx } = createDom();
  const res = vm.runInContext(`(() => {
    const v = getInputs();
    v.retModel = 'hist';
    v.b1Ret = 8; // lowers PV so 1.5x PV would be too small for 0% failure
    const paths = buildPaths(v);
    const reqStrict = solveCorpus(v, 0, paths);

    const vFree = { ...v, spendEarly: 20000, spendLate: 20000, ss: 50000, ssAge: 50 };
    const reqZero = solveCorpus(vFree, 0, paths);
    return { reqStrict, reqZero, passesStrict: reqStrict !== null && evaluate(v, reqStrict, paths).fails === 0 };
  })()`, ctx);
  assert.notEqual(res.reqStrict, null);
  assert.equal(res.passesStrict, true);
  assert.equal(res.reqZero, 0);
});

test('AR(1) normal mode initializes year 0 with stationary variance', () => {
  const { ctx } = createDom();
  const stats = vm.runInContext(`(() => {
    const v = getInputs();
    v.retModel = 'normal';
    v.mcPaths = 4000;
    v.expRet = 6.5;
    v.vol = 18;
    v.autocorr = 0.8;
    v.seed = 123;
    const paths = buildPaths(v);
    const std = arr => {
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
    };
    return {
      s0: std(paths.map(p => p[0])),
      s10: std(paths.map(p => p[10])),
    };
  })()`, ctx);
  // With rho=0.8 and sigma=0.18, non-stationary init gives ~0.108; stationary gives ~0.18.
  assert(stats.s0 > 0.16 && stats.s0 < 0.20, `expected year-0 std near 0.18, got ${stats.s0}`);
  assert(Math.abs(stats.s0 - stats.s10) < 0.025, `expected s0 (${stats.s0}) close to s10 (${stats.s10})`);
});

test('blank seed round-trips through saveToURL / loadFromURL and resize does not re-roll', () => {
  const first = createDom();
  first.elements.get('seed').value = '';
  vm.runInContext('update(); saveToURL();', first.ctx);
  const url = new URL(first.getCopiedUrl());
  assert.equal(url.searchParams.get('seed'), '');

  const second = createDom(url.search);
  assert.equal(second.elements.get('seed').value, '');
  const before = second.elements.get('failRate').textContent;
  const beforeEstate = second.elements.get('medEstate').textContent;
  for (const fn of second.windowListeners.resize || []) fn();
  assert.equal(second.elements.get('failRate').textContent, before);
  assert.equal(second.elements.get('medEstate').textContent, beforeEstate);
});

test('fmtPct keeps verdict and stat card aligned', () => {
  const { ctx } = createDom();
  assert.equal(vm.runInContext('fmtPct(0)', ctx), '0%');
  assert.equal(vm.runInContext('fmtPct(0.04)', ctx), '<0.1%');
  assert.equal(vm.runInContext('fmtPct(5.4)', ctx), '5.4%');
  assert.equal(vm.runInContext('fmtPct(10)', ctx), '10%');
});
