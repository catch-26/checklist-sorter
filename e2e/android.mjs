import { Cdp } from './cdp.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OUT, log, sleep, fixtureBody, summary, isSorted, measure, record, pluginLine, waitFor, writeSummary } from './common.mjs';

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
let lastTapAt = 0;
function tap(x, y) { lastTapAt = Date.now(); sh(`input tap ${x} ${y}`); }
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
  const r = await waitFor(async () => viewerCheckbox(label), { timeout: 20000, interval: 700 });
  if (!r.ok) saveUi(`no-checkbox-${label.replace(/ /g, '')}`);
  if (!r.ok) { const { list } = nodes(); log('diag', `ui nodes=${list.length}: ${list.filter((n) => n.text || n['content-desc']).slice(0, 40).map((n) => `${(n.class || '').split('.').pop()}:${(n.text || n['content-desc']).slice(0, 30)}`).join(' | ')}`); }
  if (!r.ok) throw new Error(`checkbox for ${label} not found in UI tree`);
  tap(r.value.cx, r.value.cy);
  return r.value.guess ? 'tap-guess' : 'tap-checkbox';
}

const pid = sh(`pidof ${PKG}`).trim();
import { spawn } from 'node:child_process';
const lc = spawn('adb', ['logcat', '-T', '1', '-s', 'ReactNativeJS:I']);
let lcBuf = '';
lc.stdout.on('data', (d) => {
  lcBuf += d.toString();
  const lines = lcBuf.split('\n');
  lcBuf = lines.pop();
  for (const l of lines) {
    if (l.includes('[CS')) pluginLine('android-plugin', l.replace(/\\"/g, '"').replace(/'/g, ''));
    else if (/checklist|sorter|Error/i.test(l)) log('rn', l.slice(0, 300));
  }
});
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

const cdp = new Cdp('http://127.0.0.1:9333');
async function findFrame(pred, timeout = 60000) {
  return cdp.find(pred, timeout);
}

let pluginFrame = await findFrame(() => typeof joplin !== 'undefined' && !!joplin.data);
if (!pluginFrame) {
  log('setup', 'plugin context not found');
  saveUi('no-plugin-frame');
  process.exit(3);
}
log('setup', `plugin context found in ${pluginFrame.target.info.url.slice(0, 80)}`);
const J = async (fn, arg) => {
  try {
    return await pluginFrame.eval(fn, arg);
  } catch (e) {
    if (!/timeout|closed|context/i.test(e.message)) throw e;
    log('cdp', `plugin eval failed (${e.message}); re-attaching`);
    const f = await findFrame(() => typeof joplin !== 'undefined' && !!joplin.data, 30000);
    if (!f) throw e;
    pluginFrame = f;
    return pluginFrame.eval(fn, arg);
  }
};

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
async function panes() {
  return J(async () => joplin.settings.globalValue('noteVisiblePanes')).catch((e) => `err ${e.message}`);
}
async function editorUrls() {
  try {
    const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
    return list.map((t) => t.url.split('/').pop().split('?')[0]);
  } catch (e) {
    return [`err ${e.message}`];
  }
}
async function isEditing() {
  return (await editorUrls()).some((u) => /Editor\.html$/.test(u));
}
async function setEditing(on) {
  for (let k = 0; k < 3; k++) {
    if ((await isEditing()) === on) break;
    await exec('toggleVisiblePanes');
    await sleep(2500);
  }
  log('mode', `wanted ${on ? 'edit' : 'view'}; webviews ${JSON.stringify(await editorUrls())}; panes ${JSON.stringify(await panes())}`);
}

async function cmTick(label) {
  const ed = await editorFrame();
  if (!ed) throw new Error('markdown editor frame not found');
  await ed.eval((label) => {
    const v = window.cm.editor;
    const doc = v.state.doc.toString();
    const lineStart = doc.lastIndexOf('\n', doc.indexOf(label)) + 1;
    const pos = doc.indexOf('[ ]', lineStart) + 1;
    v.focus();
    v.dispatch({ selection: { anchor: pos, head: pos + 1 } });
  }, label);
  await ed.insertText('x');
}
async function cmType(label, text) {
  const ed = await editorFrame();
  if (!ed) throw new Error('markdown editor frame not found');
  await ed.eval((label) => {
    const v = window.cm.editor;
    const doc = v.state.doc.toString();
    const end = doc.indexOf('\n', doc.indexOf(label));
    v.focus();
    v.dispatch({ selection: { anchor: end < 0 ? doc.length : end } });
  }, label);
  for (const ch of text) {
    await ed.insertText(ch);
    await sleep(80);
  }
}
async function switchEditorType(target) {
  const menu = findNode(/^(Actions|More options|Note actions|More)$/i) || findNode(/actions|more/i);
  if (!menu) { const { list } = nodes(); log('diag', `menu missing; nodes: ${list.filter((n) => n.text || n['content-desc']).slice(0, 40).map((n) => `${(n.class || '').split('.').pop()}:${(n.text || n['content-desc']).slice(0, 30)}`).join(' | ')}`); saveUi('no-menu'); throw new Error('note menu button not found'); }
  tap(menu.box.cx, menu.box.cy);
  await sleep(1200);
  await tapText(target === 'rich' ? /Edit as Rich Text/i : /Edit as Markdown/i);
  await sleep(3000);
}

async function scenario(name, fn) {
  sh(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  await sleep(1000);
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

saveUi('start');

await scenario('A1-viewer-tick', async () => {
  const id = await newNote('A1');
  await setEditing(false);
  saveUi('A1-open');
  const before = await getBody(id);
  let t = Date.now();
  const how = await uiTick('item 03');
  t = lastTapAt;
  log('A1', `tapped item 03 in viewer (${how})`);
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'A1-viewer-tick', ...r, note: how });
});

await scenario('A2-md-editor-tick', async () => {
  const id = await newNote('A2');
  await setEditing(true);
  const before = await getBody(id);
  let t = Date.now();
  await cmTick('item 04');
  log('A2', 'ticked item 04 in markdown editor');
  const r = await measure(() => getBody(id), before, t, 30000);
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
  const before = await getBody(id);
  let t = Date.now();
  const how = await uiTick('item 05');
  t = lastTapAt;
  log('A3', `tapped item 05 in viewer (${how})`);
  const r = await measure(() => getBody(id), before, t, 40000);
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
  const before = await getBody(id);
  let t = Date.now();
  const how = await uiTick('item 06');
  t = lastTapAt;
  log('A4', `tapped item 06 in rich text (${how})`);
  const r = await measure(() => getBody(id), before, t, 40000);
  record({ scenario: 'A4-md-edit-rich-tick', ...r, note: how });
});

await scenario('A5-rich-tick', async () => {
  const id = await newNote('A5');
  await setEditing(true);
  saveUi('A5-open');
  const before = await getBody(id);
  let t = Date.now();
  const how = await uiTick('item 07');
  t = lastTapAt;
  log('A5', `tapped item 07 in rich text (${how})`);
  const r = await measure(() => getBody(id), before, t, 40000);
  record({ scenario: 'A5-rich-tick', ...r, note: how });
});

await scenario('A6-rich-to-md-switch-tick', async () => {
  const id = await newNote('A6');
  await setEditing(true);
  await switchEditorType('md');
  log('A6', 'switched editor back to markdown');
  const before = await getBody(id);
  let t = Date.now();
  await cmTick('item 03');
  log('A6', 'ticked item 03 in markdown editor right after switch');
  const r = await measure(() => getBody(id), before, t, 40000);
  record({ scenario: 'A6-switch-md-tick', ...r });
});

await scenario('A7-edit-then-background', async () => {
  const id = await newNote('A7');
  await setEditing(true);
  await cmTick('item 05');
  await sleep(3000);
  await cmType('item 01', ' tea');
  await sleep(500);
  await cmTick('item 02');
  log('A7', 'typed then ticked item 02; sending app to background');
  sh('input keyevent KEYCODE_HOME');
  const before = await getBody(id);
  let t = Date.now();
  await sleep(25000);
  sh(`monkey -p ${PKG} -c android.intent.category.LAUNCHER 1`);
  await sleep(1000);
  const bodyBg = await getBody(id).catch(() => null);
  log('A7', `right after returning: ${bodyBg ? summary(bodyBg) : 'plugin frame unreachable'}`);
  log('A7', 'brought app back to foreground');
  const r = await measure(() => getBody(id), before, t, 40000);
  record({ scenario: 'A7-edit-background', ...r, note: `on return: ${bodyBg ? summary(bodyBg) : 'n/a'}` });
});

await scenario('A8-rapid-ticks', async () => {
  const id = await newNote('A8');
  await setEditing(true);
  const before = await getBody(id);
  let t = Date.now();
  await cmTick('item 02');
  await sleep(150);
  await cmTick('item 06');
  await sleep(150);
  await cmTick('item 08');
  log('A8', 'three editor ticks 150ms apart');
  const r = await measure(() => getBody(id), before, t, 30000);
  const b = await getBody(id);
  record({ scenario: 'A8-rapid-ticks', ...r, note: `checked=${(b.match(/\[x\]/g) || []).length}/3` });
});

await scenario('A9-edit-leave-return-tick', async () => {
  const id = await newNote('A9');
  await setEditing(true);
  await cmType('item 01', ' tea');
  await sleep(800);
  await cmTick('item 03');
  log('A9', 'typed then ticked item 03; leaving via back button');
  await sleep(500);
  sh('input keyevent KEYCODE_BACK');
  await sleep(800);
  sh('input keyevent KEYCODE_BACK');
  await sleep(4000);
  log('A9', `after leaving: ${summary(await getBody(id))}`);
  await exec('openNote', id);
  await sleep(3000);
  await setEditing(true);
  const before = await getBody(id);
  let t = Date.now();
  await cmTick('item 05');
  log('A9', 'ticked item 05 after returning');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'A9-leave-return-tick', ...r });
});

writeSummary('Android');
saveUi('end');
lc.kill();
process.exit(0);
