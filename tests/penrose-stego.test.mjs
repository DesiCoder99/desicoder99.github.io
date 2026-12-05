import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const html = await readFile(new URL('../fun/penrose_stego.html', import.meta.url), 'utf8');
const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1].replace(/const app = new App[\s\S]*$/, '');

function loadPenroseContext() {
  const ctx = vm.createContext({
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    console,
    document: { getElementById: () => ({ addEventListener() {} }), querySelectorAll: () => [], addEventListener() {} },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    navigator: {},
    requestAnimationFrame() {},
    fetch: async () => ({ ok: false }),
  });
  vm.runInContext(script, ctx);
  return ctx;
}

test('Penrose P3 generator produces exact equal-edge thick and thin rhombi at L5 and L6', () => {
  const ctx = loadPenroseContext();
  const res = vm.runInContext(`(() => {
    const check = (lvl) => {
      const r = new PenroseGenerator(lvl, 1.0).generate();
      const s0 = r[0].edgeLen;
      let maxErr = 0;
      for (const tile of r) {
        for (let i = 0; i < 4; i++) {
          const a = tile.vertices[i], b = tile.vertices[(i + 1) % 4];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          maxErr = Math.max(maxErr, Math.abs(len - s0));
        }
      }
      return { count: r.length, maxErr };
    };
    return { l5: check(5), l6: check(6) };
  })()`, ctx);
  assert.equal(res.l5.count, 350);
  assert.equal(res.l6.count, 960);
  assert(res.l5.maxErr < 1e-6);
  assert(res.l6.maxErr < 1e-6);
});

test('StegoPipeline corrects bit errors in BOTH header and interleaved payload (including burst errors)', () => {
  const ctx = loadPenroseContext();
  const res = vm.runInContext(`(() => {
    const rhombi = new PenroseGenerator(5, 1.0).generate();
    const worms = new WormDetector(rhombi).detect();
    const pipe = new StegoPipeline(worms, rhombi);
    const msg = 'Penrose P3 ECC test';
    const raw = TextSource.encode(msg);
    pipe.encode(TextSource.typeCode, 1, raw, false);

    // Flip 1 bit in header block 0, 1 bit in header block 4, AND a 5-bit consecutive burst in payload!
    const noisy = pipe.slotBits.slice();
    noisy[24 + 2] ^= 1;        // header codeword 0
    noisy[24 + 28 + 5] ^= 1;   // header codeword 4
    for (let i = 0; i < 5; i++) noisy[80 + 10 + i] ^= 1; // 5-bit burst in interleaved payload

    const dec = pipe.decodeSlotBits(noisy);
    return {
      crcOk: dec.header.crcOk,
      headerFix: dec.header.headerCorrections,
      payloadFix: dec.header.payloadCorrections,
      text: TextSource.decode(dec.payloadBits).text,
    };
  })()`, ctx);
  assert.equal(res.crcOk, true);
  assert.equal(res.headerFix, 2);
  assert.equal(res.payloadFix, 5);
  assert.equal(res.text, 'Penrose P3 ECC test');
});

test('AES-256-GCM passphrase encryption round-trips cleanly and rejects wrong passphrases', async () => {
  const ctx = loadPenroseContext();
  const res = await vm.runInContext(`(async () => {
    const rhombi = new PenroseGenerator(6, 1.0).generate();
    const worms = new WormDetector(rhombi).detect();
    const pipe = new StegoPipeline(worms, rhombi);
    const secret = TextSource.encode('Top secret Penrose seed!');
    const enc = await PassphraseCrypto.encryptBits(secret, 'correct horse battery staple');
    pipe.encode(TextSource.typeCode, 1, enc, true);

    const dec = pipe.decode();
    const plain = await PassphraseCrypto.decryptBits(dec.payloadBits, 'correct horse battery staple');
    let wrongErr = null;
    try {
      await PassphraseCrypto.decryptBits(dec.payloadBits, 'wrong passphrase');
    } catch (e) {
      wrongErr = e.message;
    }
    return {
      crcOk: dec.header.crcOk,
      encrypted: dec.header.encrypted,
      text: TextSource.decode(plain).text,
      wrongErr,
    };
  })()`, ctx);
  assert.equal(res.crcOk, true);
  assert.equal(res.encrypted, true);
  assert.equal(res.text, 'Top secret Penrose seed!');
  assert.match(res.wrongErr, /wrong passphrase/i);
});

test('TileXOR 2-of-2 split/combine and 42-bit Timecode round-trip accurately', () => {
  const ctx = loadPenroseContext();
  const res = vm.runInContext(`(() => {
    const raw = TextSource.encode('split-me-safely');
    const { frameA, frameB } = TileXOR.split(raw);
    const recovered = TileXOR.combine(frameA, frameB);

    const tcBits = TimecodeSource.encode();
    const tcDec = TimecodeSource.decode(tcBits);
    const nowSec = Math.floor(Date.now() / 1000);
    return {
      xorText: TextSource.decode(recovered).text,
      tcDelta: Math.abs(tcDec.timestamp - nowSec),
    };
  })()`, ctx);
  assert.equal(res.xorText, 'split-me-safely');
  assert(res.tcDelta <= 2, `Expected timecode within 2s, got delta ${res.tcDelta}`);
});
