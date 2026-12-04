import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const html = await readFile(new URL('../investing/rolling.html', import.meta.url), 'utf8');
const source = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
for (const hostname of ['desicoder99.github.io', 'voidstar99.netlify.app', 'localhost']) {
  test(`price endpoint selection for ${hostname}`, async () => {
    let requested;
    const context = vm.createContext({
      location: { hostname }, URLSearchParams, AbortSignal,
      document: { addEventListener() {} },
      fetch: async (url, options) => { requested = { url, options }; return Response.json({ prices: [{ date: '2020-01-01', close: 100 }] }); },
    });
    vm.runInContext(source, context);
    const prices = await vm.runInContext("fetchYahooFinanceData('^GSPC', '2000-01-01', '2026-01-01')", context);
    const prefix = hostname === 'desicoder99.github.io' ? 'https://voidstar99.netlify.app' : '';
    assert(requested.url.startsWith(`${prefix}/.netlify/functions/rolling-prices?`));
    assert.equal(new URL(requested.url, 'https://example.test').searchParams.get('ticker'), '^GSPC');
    assert.equal(requested.options.credentials, 'omit');
    assert.equal(prices[0].close, 100);
  });
}

function loadRollingContext(fetchImpl = async () => Response.json({ prices: [] })) {
  const context = vm.createContext({
    location: { hostname: 'voidstar99.netlify.app' }, URLSearchParams, AbortSignal,
    document: { addEventListener() {} },
    fetch: fetchImpl,
  });
  vm.runInContext(source, context);
  return context;
}

test('fetchYahooFinanceData handles non-JSON, malformed JSON, API errors, and timeouts', async () => {
  const nonJson = loadRollingContext(async () => new Response('<html>502</html>', {
    status: 502, headers: { 'content-type': 'text/html' },
  }));
  await assert.rejects(
    vm.runInContext("fetchYahooFinanceData('SPY', '2000-01-01', '2026-01-01')", nonJson),
    /temporarily unavailable/
  );

  const badJson = loadRollingContext(async () => new Response('{broken', {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  await assert.rejects(
    vm.runInContext("fetchYahooFinanceData('SPY', '2000-01-01', '2026-01-01')", badJson),
    /invalid response/
  );

  const apiErr = loadRollingContext(async () => Response.json({ error: 'Unknown ticker' }, { status: 404 }));
  await assert.rejects(
    vm.runInContext("fetchYahooFinanceData('NOPE', '2000-01-01', '2026-01-01')", apiErr),
    /Unknown ticker/
  );

  for (const name of ['TimeoutError', 'AbortError']) {
    const timedOut = loadRollingContext(async () => { throw new DOMException('timed out', name); });
    await assert.rejects(
      vm.runInContext("fetchYahooFinanceData('SPY', '2000-01-01', '2026-01-01')", timedOut),
      /timed out/
    );
  }
});

test('calculateCAGR uses UTC start year and matches anniversary dates without 52-week drift', () => {
  const context = loadRollingContext();
  // Jan 1 observations should stay in their UTC year even in UTC- timezones.
  const series = [
    { date: '2000-01-01', close: 100 },
    { date: '2001-01-01', close: 110 },
    { date: '2005-01-01', close: 200 },
  ];
  const results = vm.runInContext(`calculateCAGR(${JSON.stringify(series)}, 5)`, context);
  assert.equal(results.length, 1);
  assert.equal(results[0].startYear, 2000);
  const expected = Math.pow(2, 1 / ((Date.parse('2005-01-01T00:00:00Z') - Date.parse('2000-01-01T00:00:00Z')) / (365.25 * 86400000))) - 1;
  assert(Math.abs(results[0].cagr - expected) < 1e-12);

  // Large gaps (>31 days past target anniversary) are skipped instead of producing bogus windows.
  const gapped = [
    { date: '2000-01-01', close: 100 },
    { date: '2005-06-01', close: 200 },
  ];
  assert.equal(vm.runInContext(`calculateCAGR(${JSON.stringify(gapped)}, 5)`, context).length, 0);
});
