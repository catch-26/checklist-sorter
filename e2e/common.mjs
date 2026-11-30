import fs from 'node:fs';
import path from 'node:path';

export const OUT = process.env.OUT_DIR || path.resolve('e2e-out');
fs.mkdirSync(OUT, { recursive: true });
const runLog = fs.createWriteStream(path.join(OUT, 'run.log'), { flags: 'a' });
export const T0 = Date.now();

export function log(src, msg) {
  const now = Date.now();
  const line = `${new Date(now).toISOString()} +${String(now - T0).padStart(7)}ms [${src}] ${msg}`;
  console.log(line);
  runLog.write(line + '\n');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CB = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\].*)/;

export function fixtureBody(n = 20) {
  const lines = ['Shopping', ''];
  for (let k = 1; k <= n; k++) lines.push(`- [ ] item ${String(k).padStart(2, '0')}`);
  lines.push('');
  return lines.join('\n');
}

export function checkboxState(body) {
  return body.split('\n').filter((l) => CB.test(l)).map((l) => {
    const m = l.match(CB);
    return { checked: m[2] !== ' ', text: l.replace(/^\s*(?:[-*+]|\d+\.)\s+\[.\]\s*/i, '') };
  });
}

export function isSorted(body) {
  const items = checkboxState(body);
  let seenChecked = false;
  const checked = [];
  for (const it of items) {
    if (it.checked) { seenChecked = true; checked.push(it.text.toLowerCase()); } else if (seenChecked) return false;
  }
  for (let k = 1; k < checked.length; k++) if (checked[k - 1].localeCompare(checked[k]) > 0) return false;
  return true;
}

export function summary(body) {
  const items = checkboxState(body);
  return items.map((i) => (i.checked ? 'x' : '.')).join('') + (isSorted(body) ? ' sorted' : ' UNSORTED');
}

export const results = [];
export function record(r) {
  results.push(r);
  log('result', JSON.stringify(r));
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
}

export function pluginLine(src, text) {
  const m = text.match(/\[(CS|CS-EDITOR)\] (\{.*\})/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[2]);
    log(src, `${m[1]} ${o.ev} ${JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => k !== 't' && k !== 'ev')))} (plugin t=${new Date(o.t).toISOString().slice(11, 23)})`);
    return o;
  } catch {
    return null;
  }
}

export async function waitFor(fn, { timeout = 30000, interval = 100 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = await fn();
    if (v) return { ok: true, ms: Date.now() - start, value: v };
    await sleep(interval);
  }
  return { ok: false, ms: Date.now() - start };
}

export function writeSummary(title) {
  const lines = [`## ${title}`, '', '| scenario | outcome | ms to sorted in DB | notes |', '|---|---|---|---|'];
  for (const r of results) lines.push(`| ${r.scenario} | ${r.ok ? 'sorted' : 'NOT SORTED'} | ${r.ms ?? ''} | ${r.note ?? ''} |`);
  const s = lines.join('\n') + '\n';
  fs.writeFileSync(path.join(OUT, 'summary.md'), s);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, s);
  console.log(s);
}

export async function measure(getBody, before, since, timeout = 30000) {
  let savedMs = null;
  const r = await waitFor(async () => {
    const b = await getBody();
    const cnt = (x) => checkboxState(x).filter((i) => i.checked).length;
    if (b === before || cnt(b) === cnt(before)) return false;
    if (savedMs === null) savedMs = Date.now() - since;
    return isSorted(b);
  }, { timeout, interval: 100 });
  const body = await getBody();
  return { ok: r.ok, savedMs, ms: r.ok ? Date.now() - since : null, final: summary(body) };
}
