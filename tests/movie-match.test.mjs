import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../fun/find_duplicate_game.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function makeEl(tag = 'div', props = {}) {
  const classes = new Set();
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const styleProps = new Map();
  let _innerHTML = '';
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { _innerHTML = String(v); if (_innerHTML === '') children.length = 0; },
    disabled: false,
    dataset: {},
    offsetWidth: 100,
    style: {
      setProperty: (k, v) => styleProps.set(k, v),
      getPropertyValue: k => styleProps.get(k) || '',
    },
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: c => classes.has(c),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: k => attrs.get(k) ?? null,
    appendChild: c => { children.push(c); return c; },
    querySelector: sel => sel === '.pair-badge' ? children.find(c => c.className === 'pair-badge') || null : null,
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    focus() {},
    children,
    ...props,
  };
  return el;
}

function loadMovieMatchContext() {
  const els = new Map();
  const getById = id => {
    if (!els.has(id)) els.set(id, makeEl('div', { id }));
    return els.get(id);
  };
  const gridSegBtns = [3, 4, 5, 6, 7].map(g => makeEl('button', { dataset: { grid: String(g) } }));
  const dupSegBtns = [1, 2, 3, 4, 5].map(d => makeEl('button', { dataset: { dups: String(d) } }));
  const grid = getById('grid');

  let timers = [];
  let nextId = 1;
  const storage = new Map();

  const ctx = vm.createContext({
    console,
    Date,
    localStorage: {
      getItem: k => storage.has(k) ? storage.get(k) : null,
      setItem: (k, v) => storage.set(k, String(v)),
    },
    setInterval: () => nextId++,
    clearInterval() {},
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timers.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: id => {
      const t = timers.find(x => x.id === id);
      if (t) t.cleared = true;
    },
    document: {
      activeElement: null,
      getElementById: getById,
      createElement: tag => makeEl(tag),
      addEventListener() {},
      querySelector: sel => {
        const m = sel.match(/^\.poster\[data-pos="(\d+)"\]$/);
        if (m) return grid.children.find(c => c.dataset.pos === m[1]) || null;
        return null;
      },
      querySelectorAll: sel => {
        if (sel === '#gridSeg button') return gridSegBtns;
        if (sel === '#dupSeg button') return dupSegBtns;
        if (sel === '.poster') return grid.children;
        return [];
      },
    },
  });
  vm.runInContext(script, ctx);
  return { ctx, grid, gridSegBtns, dupSegBtns, els, flushTimers: () => {
    const active = timers.filter(t => !t.cleared);
    timers = [];
    active.forEach(t => t.fn());
  }};
}

test('Movie Match preserves all 80 unique embedded PNG posters and clamps 3x3 max duplicates to 4', () => {
  const { ctx, dupSegBtns } = loadMovieMatchContext();
  const count = vm.runInContext('posters.length', ctx);
  const unique = vm.runInContext('new Set(posters).size', ctx);
  assert.equal(count, 80);
  assert.equal(unique, 80);

  vm.runInContext('state.gridSize = 3; state.totalDups = 5; newGame();', ctx);
  assert.equal(vm.runInContext('state.totalDups', ctx), 4);
  assert.equal(dupSegBtns[4].disabled, true, '5-pair button should be disabled on 3x3 grid');
});

test('Movie Match locks clicks during 420ms wrong-guess shake and cancels stale timers on New Deal', () => {
  const { ctx, grid, flushTimers } = loadMovieMatchContext();
  vm.runInContext('state.gridSize = 4; state.totalDups = 1; newGame();', ctx);

  const nonDupPositions = vm.runInContext(`(() => {
    const dupSet = new Set(state.dupIndices);
    const out = [];
    for (let i = 0; i < 16; i++) {
      const el = document.querySelector('.poster[data-pos="' + i + '"]');
      if (!dupSet.has(Number(el.dataset.p))) out.push({ pos: i, p: Number(el.dataset.p) });
    }
    return out;
  })()`, ctx);

  // Pick 2 non-matching posters -> locks board
  vm.runInContext(`handleClick(${nonDupPositions[0].pos}, ${nonDupPositions[0].p})`, ctx);
  vm.runInContext(`handleClick(${nonDupPositions[1].pos}, ${nonDupPositions[1].p})`, ctx);
  assert.equal(vm.runInContext('state.locked', ctx), true);
  assert.equal(vm.runInContext('state.selected.length', ctx), 2);

  // 3rd rapid click during shake must be ignored
  vm.runInContext(`handleClick(${nonDupPositions[2].pos}, ${nonDupPositions[2].p})`, ctx);
  assert.equal(vm.runInContext('state.selected.length', ctx), 2);

  // Starting a New Deal cancels the pending wrong-guess timer
  vm.runInContext('newGame();', ctx);
  const firstP = Number(grid.children[0].dataset.p);
  vm.runInContext(`handleClick(0, ${firstP})`, ctx);
  flushTimers(); // old timer was cleared, so new selection stays intact!
  assert.equal(vm.runInContext('state.selected.length', ctx), 1);
  assert.equal(grid.children[0].classList.contains('selected'), true);
});

test('Movie Match assigns distinct pair badges/colors, dims non-duplicates on win/reveal, and tracks best time', () => {
  const { ctx, grid, els } = loadMovieMatchContext();
  vm.runInContext('state.gridSize = 4; state.totalDups = 2; newGame();', ctx);

  const pairs = vm.runInContext('state.dupIndices.map(d => ({ p: d, pos: state.dupPositions[d] }))', ctx);
  assert.equal(pairs.length, 2);

  // Match pair 1 and pair 2
  vm.runInContext(`handleClick(${pairs[0].pos[0]}, ${pairs[0].p}); handleClick(${pairs[0].pos[1]}, ${pairs[0].p});`, ctx);
  vm.runInContext(`handleClick(${pairs[1].pos[0]}, ${pairs[1].p}); handleClick(${pairs[1].pos[1]}, ${pairs[1].p});`, ctx);

  const el0 = grid.children[pairs[0].pos[0]];
  const el1 = grid.children[pairs[1].pos[0]];
  assert.equal(el0.querySelector('.pair-badge')?.textContent, '1');
  assert.equal(el1.querySelector('.pair-badge')?.textContent, '2');
  assert.notEqual(el0.style.getPropertyValue('--pair-color'), el1.style.getPropertyValue('--pair-color'));

  const dimmedCount = grid.children.filter(c => c.classList.contains('dimmed')).length;
  assert.equal(dimmedCount, 12, '12 non-duplicate posters should dim on 4x4 with 2 pairs');
  assert.match(els.get('messageText').innerHTML, /New Best/);
  assert.notEqual(els.get('bestTime').textContent, '—');

  // Verify Reveal clears dangling selection and disables Hint/Reveal
  vm.runInContext('newGame();', ctx);
  const firstP = Number(grid.children[0].dataset.p);
  vm.runInContext(`handleClick(0, ${firstP}); showAnswer();`, ctx);
  assert.equal(grid.children.filter(c => c.classList.contains('selected')).length, 0);
  assert.equal(els.get('hintBtn').disabled, true);
  assert.equal(els.get('showAnswerBtn').disabled, true);
});
