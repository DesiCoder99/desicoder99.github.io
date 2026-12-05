#!/usr/bin/env node
/**
 * Build compact IRS SOI Tax Year 2023 ZIP-code & state tax-return files for US Income Atlas.
 *
 * Input:  Official IRS SOI ZIP Code Data CSV (`23zpallagi.csv`) from:
 *         https://www.irs.gov/pub/irs-soi/23zpallagi.csv
 * Output: - misc/national/data/irs/<USPS>.json (51 files: 50 states + DC)
 *         - Updates `irsMeta` and `irs` (US + 51 states) inside misc/national/index.html
 *
 * Tuple format per geography (12 integers, strictly excluding capital gains):
 *   [0] n1    - Total Form 1040 returns filed (N1)
 *   [1] mars2 - Joint returns, married filing jointly (MARS2)
 *   [2] agiK  - Adjusted Gross Income, in $1,000s (A00100)
 *   [3] n002  - Returns reporting W-2 salaries & wages (N00200)
 *   [4] w2K   - W-2 salaries & wages, in $1,000s (A00200)
 *   [5] taxK  - Federal income tax after credits, in $1,000s (A06500)
 *   [6..11] s1..s6 - Return counts across IRS AGI brackets:
 *       s1: <$25k, s2: $25k-$50k, s3: $50k-$75k, s4: $75k-$100k, s5: $100k-$200k, s6: $200k+
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NATIONAL_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(NATIONAL_DIR, 'data');
const IRS_DIR = path.join(DATA_DIR, 'irs');
const INDEX_HTML = path.join(NATIONAL_DIR, 'index.html');
const CSV_PATH = process.argv[2] || '/tmp/23zpallagi.csv';

function emptyRec() {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function addRow(rec, n1, mars2, agiK, n002, w2K, taxK, stub) {
  rec[0] += n1;
  rec[1] += mars2;
  rec[2] += agiK;
  rec[3] += n002;
  rec[4] += w2K;
  rec[5] += taxK;
  if (stub >= 1 && stub <= 6) rec[5 + stub] += n1;
}

function roundRec(rec) {
  return rec.map(v => Math.round(v));
}

async function main() {
  if (!fs.existsSync(CSV_PATH)) {
    throw new Error(`IRS SOI CSV not found at ${CSV_PATH}`);
  }

  const rl = readline.createInterface({
    input: fs.createReadStream(CSV_PATH),
    crlfDelay: Infinity,
  });

  let idx = null;
  const statesByFips = new Map();
  const zipsByCode = new Map();

  for await (const line of rl) {
    if (!idx) {
      const hdr = line.split(',');
      idx = Object.fromEntries(hdr.map((h, i) => [h.trim(), i]));
      continue;
    }
    if (!line) continue;
    const p = line.split(',');
    const fips = p[idx.STATEFIPS].trim().padStart(2, '0');
    const zip = p[idx.zipcode].trim().padStart(5, '0');
    if (zip === '99999') continue;

    const stub = Number(p[idx.agi_stub]);
    const n1 = Number(p[idx.N1]) || 0;
    const mars2 = Number(p[idx.MARS2]) || 0;
    const agiK = Number(p[idx.A00100]) || 0;
    const n002 = Number(p[idx.N00200]) || 0;
    const w2K = Number(p[idx.A00200]) || 0;
    const taxK = Number(p[idx.A06500]) || 0;

    const map = zip === '00000' ? statesByFips : zipsByCode;
    const key = zip === '00000' ? fips : zip;
    let rec = map.get(key);
    if (!rec) {
      rec = emptyRec();
      map.set(key, rec);
    }
    addRow(rec, n1, mars2, agiK, n002, w2K, taxK, stub);
  }

  // Compute exact US total from all 50 states + DC
  const usRec = emptyRec();
  const baseIrs = {};
  for (const [fips, rec] of [...statesByFips.entries()].sort()) {
    for (let i = 0; i < 12; i++) usRec[i] += rec[i];
    baseIrs['0400000US' + fips] = roundRec(rec);
  }
  baseIrs['0100000US'] = roundRec(usRec);

  // Sanity assertions
  for (const [k, r] of Object.entries(baseIrs)) {
    if (r[0] <= 0 || r[2] <= 0 || r[3] <= 0) {
      throw new Error(`Unexpected zero total for ${k}: ${JSON.stringify(r)}`);
    }
    const stubSum = r[6] + r[7] + r[8] + r[9] + r[10] + r[11];
    if (stubSum !== r[0]) {
      throw new Error(`Bracket sum mismatch for ${k}: ${stubSum} !== ${r[0]}`);
    }
  }

  // Write per-state IRS ZIP files aligned strictly to each state JSON's ZCTAs
  fs.mkdirSync(IRS_DIR, { recursive: true });
  const stateFiles = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('.json')).sort();
  let totalMatched = 0;
  let totalBytes = 0;
  let filesWritten = 0;

  for (const file of stateFiles) {
    const usps = file.replace(/\.json$/, '');
    const stateJson = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
    const zips = {};
    let count = 0;
    for (const g of stateJson.geos) {
      if (g.sl !== '860') continue;
      const z = g.id.slice(-5);
      const rec = zipsByCode.get(z);
      if (rec && rec[0] > 0) {
        const rounded = roundRec(rec);
        const stubSum = rounded[6] + rounded[7] + rounded[8] + rounded[9] + rounded[10] + rounded[11];
        if (stubSum !== rounded[0]) {
          throw new Error(`ZIP ${z} bracket sum mismatch: ${stubSum} !== ${rounded[0]}`);
        }
        zips[z] = rounded;
        count++;
      }
    }
    if (count > 0) {
      const outPath = path.join(IRS_DIR, `${usps}.json`);
      const body = JSON.stringify({ zips });
      fs.writeFileSync(outPath, body);
      totalMatched += count;
      totalBytes += Buffer.byteLength(body);
      filesWritten++;
    }
  }

  // Embed US + 51-state IRS SOI totals into index.html payload
  const html = fs.readFileSync(INDEX_HTML, 'utf8');
  const tagRe = /(<script id="payload" type="application\/json">)([\s\S]*?)(<\/script>)/;
  const match = html.match(tagRe);
  if (!match) throw new Error('Could not locate #payload script in index.html');
  const payload = JSON.parse(match[2]);
  payload.irsMeta = {
    vintage: 'IRS SOI TY 2023',
    released: 'June 2026',
    fields: ['n1', 'mars2', 'agiK', 'n002', 'w2K', 'taxK', 's1', 's2', 's3', 's4', 's5', 's6'],
  };
  payload.irs = baseIrs;
  const updatedHtml = html.replace(tagRe, (_, open, _old, close) => open + JSON.stringify(payload) + close);
  fs.writeFileSync(INDEX_HTML, updatedHtml);

  console.log(JSON.stringify({
    statesInBase: Object.keys(baseIrs).length,
    irsZipFilesWritten: filesWritten,
    matchedZctas: totalMatched,
    totalIrsJsonKB: Math.round(totalBytes / 1024),
    usReturns: baseIrs['0100000US'][0],
    usMeanAGI: Math.round(baseIrs['0100000US'][2] * 1000 / baseIrs['0100000US'][0]),
    usMeanW2: Math.round(baseIrs['0100000US'][4] * 1000 / baseIrs['0100000US'][3]),
  }, null, 2));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
