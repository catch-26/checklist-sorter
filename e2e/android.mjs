import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OUT, log, sleep, fixtureBody, summary, isSorted, record, pluginLine, waitFor, writeSummary } from './common.mjs';

const PKG = 'net.cozic.joplin';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).toString();
const sh = (cmd) => { try { return adb('shell', cmd); } catch (e) { return String(e.stdout || '') + String(e.stderr || ''); } };

function nodes() {
  for (let k = 0; k < 4; k++) {
    const out = sh('uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; cat /sdcard/ui.xml');
    if (out.includes('<hierarchy')) {
      const list = [];
      for (const m of out.matchAll(/<node ([^>]*?)\/?>/g)) {
        const a = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
        const b = (a.bounds || '').match(/\[(\d+),(\d+)\]\[(\d+),(\d+)\]/);
        if (b) a.box = { x1: +b[1], y1: +b[2], x2: +b[3], y2: +b[4], cx: (+b[1] + +b[3]) >> 1, cy: (+b[2] + +b[4]) >> 1 };
        list.push(a);
      }
      return { list, xml: out };
    }
  }
  return { list: [], xml: '' };
}
let dumpN = 0;
function saveUi(tag) {
  const { xml } = nodes();
  fs.writeFileSync(path.join(OUT, `ui-${String(++dumpN).padStart(2, '0')}-${tag}.xml`), xml);
  try { fs.writeFileSync(path.join(OUT, `screen-${String(dumpN).padStart(2, '0')}-${tag}.png`), execFileSync('adb', ['exec-out', 'screencap', '-p'])); } catch {}
}
function tap(x, y) { sh(`input tap ${x} ${y}`); }
function findNode(re, opts = {}) {
  const { list } = nodes();
  return list.find((n) => (re.test(n.text || '') || re.test(n['content-desc'] || '')) && (!opts.cls || opts.cls.test(n.class || '')));
}
async function tapText(re, opts = {}) {
  const r = await waitFor(async () => findNode(re, opts), { timeout: opts.timeout || 8000, interval: 500 });
  if (!r.ok) throw new Error(`ui node ${re} not found`);
  tap(r.value.box.cx, r.value.box.cy);
  return r.value;
}
function viewerCheckbox(label) {
  const { list } = nodes();
  const textNode = list.find((n) => (n.text || '').includes(label) || (n['content-desc'] || '').includes(label));
  if (!textNode) return null;
  const boxes = list.filter((n) => /CheckBox/.test(n.class || '') && n.box && Math.abs(n.box.cy - textNode.box.cy) < 40);
  if (boxes.length) return boxes[0].box;
  return { cx: Math.max(5, textNode.box.x1 - 35), cy: textNode.box.cy, guess: true };
}
async function uiTick(label) {
  const r = await waitFor(async () => viewerCheckbox(label), { timeout: 8000, interval: 500 });
  if (!r.ok) throw new Error(`checkbox for ${label} not found in UI tree`);
  tap(r.value.cx, r.value.cy);
  return r.value.guess ? 'tap-guess' : 'tap-checkbox';
}

const pid = sh(`pidof ${PKG}`).trim();
log('setup', `joplin pid ${pid}`);
const unix = sh('cat /proc/net/unix');
const sockets = [...new Set([...unix.matchAll(/@(webview_devtools_remote_\d+|chrome_devtools_remote\S*)/g)].map((m) => m[1]))];
log('setup', `devtools sockets: ${sockets.join(', ') || 'none'}`);
const sock = sockets.find((s) => s.endsWith(`_${pid}`)) || sockets[0];
if (!sock) {
  saveUi('no-devtools');
  log('setup', 'no WebView devtools socket; WebView debugging not enabled');
  process.exit(2);
}
adb('forward', 'tcp:9333', `localabstract:${sock}`);
log('setup', `forwarded ${sock}`);
try {
  const list = execFileSync('curl', ['-s', 'http://127.0.0.1:9333/json/list'], { encoding: 'utf8' });
  log('setup', `targets: ${JSON.stringify(JSON.parse(list).map((t) => ({ type: t.type, url: (t.url || '').slice(0, 80), title: (t.title || '').slice(0, 40) })))}`);
} catch (e) { log('setup', `json/list failed ${e.message}`); }

const browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
const ctx = browser.contexts()[0];
const watched = new WeakSet();
function watch(page) {
  if (watched.has(page)) return;
  watched.add(page);
  page.on('console', (m) => {
    const t = m.text();
    if (!pluginLine('webview', t) && /checklist|sorter/i.test(t)) log('webview-console', `${m.type()}: ${t.slice(0, 300)}`);
  });
}
ctx.pages().forEach(watch);
ctx.on('page', watch);

async function findFrame(pred, timeout = 60000) {
  const r = await waitFor(async () => {
    for (const p of ctx.pages()) {
      watch(p);
      for (const f of p.frames()) {
        try { if (await f.evaluate(pred)) return f; } catch {}
      }
    }
    return null;
  }, { timeout, interval: 1000 });
  return r.ok ? r.value : null;
}

const pluginFrame = await findFrame(() => typeof joplin !== 'undefined' && !!joplin.data);
if (!pluginFrame) {
  log('setup', `plugin frame not found; pages: ${ctx.pages().map((p) => p.url().slice(0, 80)).join(' | ')}`);
  saveUi('no-plugin-frame');
  process.exit(3);
}
log('setup', `plugin frame ${pluginFrame.url().slice(0, 80)}`);
const J = (fn, arg) => pluginFrame.evaluate(fn, arg);

await J(async () => {
  await joplin.settings.setValue('titleFilter', 'e2e');
  await joplin.settings.setValue('editDelay', 10000);
  await joplin.settings.setValue('sortDelay', 0);
});
const folder = await J(async () => (await joplin.data.post(['folders'], null, { title: 'e2e' })).id);
log('setup', `folder ${folder.slice(0, 6)}`);
const getBody = (id) => J(async (id) => (await joplin.data.get(['notes', id], { fields: ['body'] })).body, id);
const exec = (cmd, ...args) => J(async ({ cmd, args }) => joplin.commands.execute(cmd, ...args), { cmd, args });

async function mode() {
  const { list } = nodes();
  const descs = list.map((n) => n['content-desc'] || '').filter(Boolean);
  return descs;
}

async function newNote(name) {
  const id = await J(async ({ name, body, folder }) => (await joplin.data.post(['notes'], null, { title: `e2e ${name}`, body, parent_id: folder })).id, { name, body: fixtureBody(8), folder });
  await exec('openNote', id);
  await sleep(3000);
  log(name, `note ${id.slice(0, 6)} opened: ${summary(await getBody(id))}`);
  return id;
}

async function editorFrame(timeout = 15000) {
  return findFrame(() => typeof window.cm !== 'undefined' && !!window.cm && !!window.cm.editor, timeout);
}
async function setEditing(on) {
  const ed = await editorFrame(1500);
  if (!!ed === on) return;
  await exec('toggleVisiblePanes');
  await sleep(2500);
}
async function cmTick(label) {
  const ed = await editorFrame();
  if (!ed) throw new Error('markdown editor frame not found');
  await ed.evaluate((label) => {
    const v = window.cm.editor;
    const doc = v.state.doc.toString();
    const lineStart = doc.lastIndexOf('\n', doc.indexOf(label)) + 1;
    const pos = doc.indexOf('[ ]', lineStart) + 1;
    v.focus();
    v.dispatch({ selection: { anchor: pos, head: pos + 1 } });
  }, label);
  await ed.page().keyboard.insertText('x');
}
async function cmType(label, text) {
  const ed = await editorFrame();
  if (!ed) throw new Error('markdown editor frame not found');
  await ed.evaluate((label) => {
    const v = window.cm.editor;
    const doc = v.state.doc.toString();
    const end = doc.indexOf('\n', doc.indexOf(label));
    v.focus();
    v.dispatch({ selection: { anchor: end < 0 ? doc.length : end } });
  }, label);
  for (const ch of text) {
    await ed.page().keyboard.insertText(ch);
    await sleep(80);
  }
}
async function switchEditorType(target) {
  const menu = findNode(/^(Actions|More options|Note actions|More)$/i) || findNode(/actions|more/i);
  if (!menu) { saveUi('no-menu'); throw new Error('note menu button not found'); }
  tap(menu.box.cx, menu.box.cy);
  await sleep(1200);
  await tapText(target === 'rich' ? /Edit as Rich Text/i : /Edit as Markdown/i);
  await sleep(3000);
}

async function scenario(name, fn) {
  log(name, '=== start');
  try {
    await fn();
  } catch (e) {
    log(name, `ERROR ${e.message.split('\n')[0]}`);
    record({ scenario: name, ok: false, note: `harness error: ${e.message.split('\n')[0]}` });
    saveUi(`${name}-error`);
  }
  await sleep(1500);
}

async function waitSorted(id, since, timeout = 30000) {
  const r = await waitFor(async () => isSorted(await getBody(id)), { timeout, interval: 150 });
  return { ok: r.ok, ms: r.ok ? Date.now() - since : null, final: summary(await getBody(id)) };
}

saveUi('start');

await scenario('A1-viewer-tick', async () => {
  const id = await newNote('A1');
  await setEditing(false);
  saveUi('A1-open');
  const t = Date.now();
  const how = await uiTick('item 03');
  log('A1', `tapped item 03 in viewer (${how})`);
  const r = await waitSorted(id, t);
  record({ scenario: 'A1-viewer-tick', ...r, note: how });
});

await scenario('A2-md-editor-tick', async () => {
  const id = await newNote('A2');
  await setEditing(true);
  const t = Date.now();
  await cmTick('item 04');
  log('A2', 'ticked item 04 in markdown editor');
  const r = await waitSorted(id, t);
  record({ scenario: 'A2-md-editor-tick', ...r });
});

await scenario('A3-md-edit-then-view-tick', async () => {
  const id = await newNote('A3');
  await setEditing(true);
  await cmType('item 02', ' milk');
  log('A3', 'typed into item 02');
  await sleep(1000);
  await setEditing(false);
  log('A3', 'switched to viewer');
  await sleep(1000);
  const t = Date.now();
  const how = await uiTick('item 05');
  log('A3', `tapped item 05 in viewer (${how})`);
  const r = await waitSorted(id, t, 40000);
  record({ scenario: 'A3-md-edit-view-tick', ...r, note: how });
});

await scenario('A4-md-edit-then-switch-rich-tick', async () => {
  const id = await newNote('A4');
  await setEditing(true);
  await cmType('item 01', ' bread');
  log('A4', 'typed into item 01');
  await sleep(800);
  await switchEditorType('rich');
  log('A4', 'switched editor to rich text');
  saveUi('A4-rich');
  const t = Date.now();
  const how = await uiTick('item 06');
  log('A4', `tapped item 06 in rich text (${how})`);
  const r = await waitSorted(id, t, 40000);
  record({ scenario: 'A4-md-edit-rich-tick', ...r, note: how });
});

await scenario('A5-rich-tick', async () => {
  const id = await newNote('A5');
  await setEditing(true);
  saveUi('A5-open');
  const t = Date.now();
  const how = await uiTick('item 07');
  log('A5', `tapped item 07 in rich text (${how})`);
  const r = await waitSorted(id, t, 40000);
  record({ scenario: 'A5-rich-tick', ...r, note: how });
});

await scenario('A6-rich-to-md-switch-tick', async () => {
  const id = await newNote('A6');
  await setEditing(true);
  await switchEditorType('md');
  log('A6', 'switched editor back to markdown');
  const t = Date.now();
  await cmTick('item 03');
  log('A6', 'ticked item 03 in markdown editor right after switch');
  const r = await waitSorted(id, t, 40000);
  record({ scenario: 'A6-switch-md-tick', ...r });
});

await scenario('A7-edit-then-background', async () => {
  const id = await newNote('A7');
  await setEditing(true);
  await cmTick('item 05');
  await waitSorted(id, Date.now(), 8000);
  await cmType('item 01', ' tea');
  await sleep(500);
  await cmTick('item 02');
  log('A7', 'typed then ticked item 02; sending app to background');
  sh('input keyevent KEYCODE_HOME');
  const t = Date.now();
  await sleep(25000);
  const bodyBg = await getBody(id).catch(() => null);
  log('A7', `after 25s in background: ${bodyBg ? summary(bodyBg) : 'plugin frame unreachable'}`);
  sh(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  log('A7', 'brought app back to foreground');
  const r = await waitSorted(id, t, 40000);
  record({ scenario: 'A7-edit-background', ...r, note: `in background 25s: ${bodyBg ? (isSorted(bodyBg) ? 'sorted' : 'unsorted') : 'n/a'}` });
});

await scenario('A8-rapid-ticks', async () => {
  const id = await newNote('A8');
  await setEditing(true);
  const t = Date.now();
  await cmTick('item 02');
  await sleep(150);
  await cmTick('item 06');
  await sleep(150);
  await cmTick('item 08');
  log('A8', 'three editor ticks 150ms apart');
  const r = await waitSorted(id, t, 30000);
  const b = await getBody(id);
  record({ scenario: 'A8-rapid-ticks', ...r, note: `checked=${(b.match(/\[x\]/g) || []).length}/3` });
});

writeSummary('Android');
saveUi('end');
await browser.close().catch(() => {});
process.exit(0);
