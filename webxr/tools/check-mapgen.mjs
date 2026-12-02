// Checks the map generator over many seeds, without a browser:
//   node webxr/tools/check-mapgen.mjs [count]
// For every seed it verifies the rules of docs/MapGen-Design.md from the generated data alone.
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/mapgen.js', import.meta.url), 'utf8');
const { generateBoard } = await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`);

const count = Number(process.argv[2]) || 1000;
const range = {};
const note = (k, v) => {
  const r = (range[k] ??= { min: Infinity, max: -Infinity, sum: 0, n: 0 });
  r.min = Math.min(r.min, v); r.max = Math.max(r.max, v); r.sum += v; r.n++;
};
const failed = [];
const broken = {};
const bad = (rule, seed) => (broken[rule] ??= []).push(seed);
const dist = (a, b, flat) => Math.hypot(a.p[0] - b.p[0], flat ? 0 : a.p[1] - b.p[1], a.p[2] - b.p[2]);
const times = [];

for (let seed = 1000; seed < 1000 + count; seed++) {
  const t0 = performance.now();
  const m = generateBoard(seed);
  times.push(performance.now() - t0);
  if (m.problems.length) failed.push(`${seed}: ${m.problems.join(', ')}`);
  for (const [k, v] of Object.entries(m.stats)) note(k, v);
  note('tries', m.tries);
  const of = (t) => m.resources.filter((r) => r.type === t);
  const { heights, nx, nz, x0, z0, step } = m.heightfield;
  const near = (p) => heights[Math.round((p[2] - z0) / step) * nx + Math.round((p[0] - x0) / step)];
  const minGap = (list, flat) => {
    let d = Infinity;
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => { d = Math.min(d, dist(a, b, flat)); }));
    return d;
  };
  if (of('OreNode').length < 20 || of('OreNode').length > 28) bad('ore count', seed);
  if (minGap(of('OreNode'), true) < 0.0449) bad('ore spacing', seed);
  if (of('GasNode').length < 8 || of('GasNode').length > 10) bad('gas count', seed);
  if (minGap(of('GasNode'), true) < 0.0799) bad('gas spacing', seed);
  if (of('GasNode').some((g) => g.p[1] - near(g.p) < 0.02 || g.p[1] - near(g.p) > 0.1)) bad('gas height', seed);
  if (of('CrystalVein').length < 6 || of('CrystalVein').length > 10) bad('vein count', seed);
  if (minGap(of('CrystalVein'), false) < 0.1) bad('vein spacing', seed);
  if (of('CrystalVein').some((v) => v.p[1] < 0.1499)) bad('vein height', seed);
  if (of('IceCloud').length < 5 || of('IceCloud').length > 7) bad('cloud count', seed);
  if (minGap(of('IceCloud'), false) < 0.2499) bad('cloud spacing', seed);
  if (of('IceCloud').some((c) => c.p[1] < 0.2999 || c.p[1] > 0.5801)) bad('cloud height', seed);
  if (m.resources.some((r) => Math.abs(r.p[0]) > m.width / 2 || Math.abs(r.p[2]) > m.depth / 2)) bad('off board', seed);
  if (m.resources.some((r) => ![...r.p, ...r.q].every(Number.isFinite))) bad('not a number', seed);
  if (heights.some((h) => !(h >= 0.03 && h <= 0.43))) bad('height range', seed);
  if (nx !== 73 || nz !== 67) bad('grid', seed);
  const again = generateBoard(seed);
  if (JSON.stringify(again.resources) !== JSON.stringify(m.resources) || again.heightfield.heights.some((h, k) => h !== heights[k])) bad('not repeatable', seed);
  note('valley steep (slope > 0.5, below 0.14)', (() => {
    let n = 0;
    for (let j = 1; j < nz - 1; j++) for (let i = 1; i < nx - 1; i++) {
      const k = j * nx + i;
      if (Math.max(Math.abs(heights[k + 1] - heights[k - 1]), Math.abs(heights[k + nx] - heights[k - nx])) / (2 * step) > 0.5 && heights[k] < 0.1) n++;
    }
    return n / (nx * nz);
  })());
}
times.sort((a, b) => a - b);
for (const [k, r] of Object.entries(range)) console.log(`${k.padEnd(40)} ${r.min.toFixed(3)} .. ${r.max.toFixed(3)}  avg ${(r.sum / r.n).toFixed(3)}`);
console.log(`time per map: median ${times[times.length >> 1].toFixed(1)} ms, worst ${times[times.length - 1].toFixed(1)} ms`);
console.log(`maps that still fail the fairness check: ${failed.length} of ${count}`, failed.slice(0, 5));
console.log('broken rules:', Object.fromEntries(Object.entries(broken).map(([k, v]) => [k, `${v.length} (${v.slice(0, 4)})`])));
if (failed.length || Object.keys(broken).length) process.exitCode = 1;
