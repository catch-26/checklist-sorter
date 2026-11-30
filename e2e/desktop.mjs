import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { OUT, log, sleep, fixtureBody, summary, isSorted, measure, record, pluginLine, waitFor, writeSummary } from './common.mjs';

const PLUGIN_ID = 'io.github.catch-26.checklist-sorter';
const exe = process.env.JOPLIN_BIN;
const profile = process.env.JOPLIN_PROFILE;
const port = 9222;

const proc = spawn(exe, ['--no-sandbox', '--disable-gpu', '--profile', profile, '--log-level', 'debug', '--no-welcome', `--remote-debugging-port=${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
const appOut = fs.createWriteStream(path.join(OUT, 'joplin-stdout.log'));
proc.stdout.pipe(appOut);
proc.stderr.pipe(appOut);
proc.on('exit', (c) => log('app', `exited ${c}`));

async function connect() {
  for (let k = 0; k < 120; k++) {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch {
      await sleep(1000);
    }
  }
  throw new Error('CDP connect failed');
}

const browser = await connect();
log('setup', 'connected over CDP');
const ctx = browser.contexts()[0];
const watched = new WeakSet();
function watch(page) {
  if (watched.has(page)) return;
  watched.add(page);
  const name = page.url().includes('plugin_index') ? 'plugin' : 'main';
  page.on('console', (m) => {
    const t = m.text();
    if (!pluginLine(name, t) && /checklist|sorter|error/i.test(t)) log(`${name}-console`, `${m.type()}: ${t.slice(0, 300)}`);
  });
  page.on('pageerror', (e) => log(`${name}-pageerror`, String(e).slice(0, 300)));
}

async function pages() {
  const ps = ctx.pages();
  ps.forEach(watch);
  return ps;
}
ctx.on('page', (p) => watch(p));

let pluginPage, mainPage;
const found = await waitFor(async () => {
  const ps = await pages();
  pluginPage = ps.find((p) => p.url().includes('plugin_index') && p.url().includes(encodeURIComponent(PLUGIN_ID)) || p.url().includes('plugin_index') && p.url().includes(PLUGIN_ID));
  mainPage = ps.find((p) => p.url().includes('index.html') && !p.url().includes('plugin_index') && !p.url().includes('note-viewer'));
  return pluginPage && mainPage;
}, { timeout: 120000, interval: 1000 });
log('setup', `pages: ${(await pages()).map((p) => p.url().split('/').slice(-2).join('/').slice(0, 120)).join(' | ')}`);
if (!found.ok) {
  log('setup', 'plugin or main page not found');
  process.exit(2);
}
watch(pluginPage);
watch(mainPage);
await pluginPage.waitForFunction(() => typeof joplin !== 'undefined', null, { timeout: 60000 });
const J = (fn, arg) => pluginPage.evaluate(fn, arg);
await sleep(3000);
await mainPage.screenshot({ path: path.join(OUT, 'desktop-start.png') });

await J(async () => {
  await joplin.settings.setValue('titleFilter', 'e2e');
  await joplin.settings.setValue('editDelay', 10000);
  await joplin.settings.setValue('sortDelay', 0);
});
const folder = await J(async () => (await joplin.data.post(['folders'], null, { title: 'e2e' })).id);
log('setup', `folder ${folder.slice(0, 6)}`);

async function getBody(id) {
  return J(async (id) => (await joplin.data.get(['notes', id], { fields: ['body'] })).body, id);
}

async function newNote(name) {
  const id = await J(async ({ name, body, folder }) => (await joplin.data.post(['notes'], null, { title: `e2e ${name}`, body, parent_id: folder })).id, { name, body: fixtureBody(12), folder });
  await J(async (id) => joplin.commands.execute('openNote', id), id);
  await sleep(2500);
  await ensureBothPanes();
  log(name, `note ${id.slice(0, 6)} opened: ${summary(await getBody(id))}`);
  return id;
}

async function waitChange(id, before, timeout = 8000) {
  return waitFor(async () => (await getBody(id)) !== before, { timeout, interval: 50 });
}

function viewerFrame() {
  return mainPage.frames().find((f) => f.url().includes('note-viewer'));
}
async function richFrame() {
  for (const f of mainPage.frames()) {
    try {
      if (await f.evaluate(() => document.body && document.body.id === 'tinymce')) return f;
    } catch {}
  }
  return null;
}

async function viewerHasCheckboxes() {
  for (const fr of mainPage.frames()) {
    try { if (await fr.evaluate(() => !!document.querySelector('li input[type=checkbox]'))) return true; } catch {}
  }
  return false;
}
async function ensureBothPanes() {
  for (let k = 0; k < 4; k++) {
    const ed = await mainPage.locator('.cm-editor').first().isVisible().catch(() => false);
    const rich = !!(await richFrame());
    const vw = await viewerHasCheckboxes();
    log('layout', `editor=${ed} rich=${rich} viewer=${vw}`);
    if (rich || (ed && vw)) return;
    await J(async () => joplin.commands.execute('toggleVisiblePanes'));
    await sleep(1500);
  }
}

async function viewerTick(label, depth = 0) {
  let f = null;
  for (const fr of mainPage.frames()) {
    try { if (await fr.evaluate((label) => [...document.querySelectorAll('li')].some((l) => l.textContent.includes(label) && l.querySelector('input[type=checkbox]')), label)) { f = fr; break; } } catch {}
  }
  if (!f && depth < 2) {
    log('diag', `no frame shows a checkbox for ${label}`);
    await ensureBothPanes();
    return viewerTick(label, depth + 1);
  }
  if (!f) throw new Error('no viewer frame with checkboxes');
  const li = f.locator('li', { hasText: label }).first();
  const cb = li.locator('input[type=checkbox]').first();
  const box = (await cb.count()) ? await cb.boundingBox() : null;
  if (!box) {
    const html = await f.evaluate((label) => {
      const li = [...document.querySelectorAll('li')].find((l) => l.textContent.includes(label));
      return li ? li.outerHTML.slice(0, 400) : document.body.innerHTML.slice(0, 600);
    }, label).catch((e) => e.message);
    log('diag', `viewer checkbox has no box; html: ${html}`);
    throw new Error('viewer checkbox not visible');
  }
  await mainPage.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function editorLine(label) {
  return mainPage.locator('.cm-editor .cm-line', { hasText: label }).first();
}

async function editorTick(label) {
  const line = await editorLine(label);
  const widget = line.locator('input[type=checkbox], .cm-ext-checkbox-toggle, [role=checkbox]').first();
  if (await widget.count()) {
    await widget.click();
    return 'widget';
  }
  await line.click();
  await mainPage.keyboard.press('Home');
  const text = await line.innerText();
  const idx = text.indexOf('[ ]');
  for (let k = 0; k <= idx; k++) await mainPage.keyboard.press('ArrowRight');
  await mainPage.keyboard.press('Shift+ArrowRight');
  await mainPage.keyboard.type('x');
  return 'keyboard';
}

async function editorType(label, text) {
  const line = await editorLine(label);
  await line.click();
  await mainPage.keyboard.press('End');
  await mainPage.keyboard.type(text, { delay: 60 });
}

async function richTick(label, id) {
  const f = await richFrame();
  if (!f) throw new Error('rich text frame not found');
  const li = f.locator('li', { hasText: label }).first();
  const box = await li.boundingBox();
  const info = await f.evaluate((label) => {
    const li = [...document.querySelectorAll('li')].find((l) => l.textContent.includes(label));
    if (!li) return 'no li';
    const st = getComputedStyle(li, '::before');
    return `${li.parentElement.className}|${li.className}|before left=${st.left} width=${st.width} content=${st.content}`;
  }, label);
  log('diag', `rich li box ${JSON.stringify(box)} ${info}`);
  const before = await getBody(id);
  for (const dx of [-12, -18, -6, 4]) {
    await mainPage.mouse.click(box.x + dx, box.y + box.height / 2);
    const r = await waitFor(async () => (await getBody(id)) !== before, { timeout: 2500, interval: 100 });
    if (r.ok) return `dx=${dx}`;
  }
  return 'no-effect';
}

async function richType(label, text) {
  const f = await richFrame();
  const li = f.locator('li', { hasText: label }).first();
  await li.click();
  await mainPage.keyboard.press('End');
  await mainPage.keyboard.type(text, { delay: 60 });
}

async function toggleEditors() {
  await J(async () => joplin.commands.execute('toggleEditors'));
}

async function scenario(name, fn) {
  log(name, '=== start');
  try {
    await fn();
  } catch (e) {
    log(name, `ERROR ${e.message.split('\n')[0]}`);
    record({ scenario: name, ok: false, note: `harness error: ${e.message.split('\n')[0]}` });
    await mainPage.screenshot({ path: path.join(OUT, `desktop-${name}.png`) }).catch(() => {});
  }
  await sleep(1500);
}

await scenario('D1-viewer-tick', async () => {
  const id = await newNote('D1');
  const before = await getBody(id);
  const t = Date.now();
  await viewerTick('item 03');
  log('D1', 'ticked item 03 in viewer');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D1-viewer-tick', ...r });
});

await scenario('D2-editor-tick', async () => {
  const id = await newNote('D2');
  const before = await getBody(id);
  const t = Date.now();
  const how = await editorTick('item 04');
  log('D2', `ticked item 04 in markdown editor via ${how}`);
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D2-editor-tick', ...r, note: how });
});

await scenario('D3-edit-then-tick', async () => {
  const id = await newNote('D3');
  const t0 = Date.now();
  await editorType('item 02', ' milk');
  log('D3', 'typed into item 02');
  await sleep(2000);
  const before = await getBody(id);
  const t = Date.now();
  await viewerTick('item 05');
  log('D3', 'ticked item 05 in viewer 2s after typing');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D3-edit-then-tick', ...r, note: `edit at -${t - t0}ms` });
});

await scenario('D4-edit-then-switch-to-rich', async () => {
  const id = await newNote('D4');
  await viewerTick('item 06');
  await sleep(3000);
  await editorType('item 01', ' bread');
  log('D4', 'typed into item 01');
  await sleep(1000);
  await toggleEditors();
  log('D4', 'toggled to rich text');
  await sleep(1500);
  const before = await getBody(id);
  const t = Date.now();
  const how = await richTick('item 07', id);
  log('D4', 'ticked item 07 in rich text');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D4-edit-switch-rich-tick', ...r, note: how });
});

await scenario('D5-rich-tick', async () => {
  const id = await newNote('D5');
  if (!(await richFrame())) {
    await toggleEditors();
    await sleep(2000);
  }
  const before = await getBody(id);
  const t = Date.now();
  const how = await richTick('item 08', id);
  log('D5', 'ticked item 08 in rich text');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D5-rich-tick', ...r, note: how });
});

await scenario('D6-rich-edit-then-switch-back', async () => {
  const id = await newNote('D6');
  if (!(await richFrame())) {
    await toggleEditors();
    await sleep(2000);
  }
  const before = await getBody(id);
  const t = Date.now();
  await richTick('item 02', id);
  await sleep(300);
  await richType('item 05', ' eggs');
  log('D6', 'ticked item 02 and typed into item 05 in rich text');
  await sleep(800);
  await toggleEditors();
  log('D6', 'toggled back to markdown');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D6-rich-edit-switch-md', ...r });
});

await scenario('D7-rapid-ticks', async () => {
  const id = await newNote('D7');
  if (await richFrame()) {
    await toggleEditors();
    await sleep(2000);
  }
  const before = await getBody(id);
  const t = Date.now();
  await viewerTick('item 02');
  await viewerTick('item 05');
  await viewerTick('item 09');
  log('D7', 'three viewer ticks back to back');
  const r = await measure(() => getBody(id), before, t, 30000);
  const body = await getBody(id);
  record({ scenario: 'D7-rapid-ticks', ...r, note: `checked=${(body.match(/\[x\]/g) || []).length}/3` });
});

let d8id = null;
await scenario('D8-edit-then-leave-note', async () => {
  const id = await newNote('D8');
  d8id = id;
  await viewerTick('item 06');
  await sleep(3000);
  await editorType('item 01', ' tea');
  await sleep(1200);
  const before = await getBody(id);
  await viewerTick('item 03');
  log('D8', 'typed then ticked item 03');
  await sleep(500);
  const other = await J(async (folder) => (await joplin.data.post(['notes'], null, { title: 'other', body: 'x', parent_id: folder })).id, folder);
  const t = Date.now();
  await J(async (id) => joplin.commands.execute('openNote', id), other);
  log('D8', 'opened another note');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D8-edit-tick-leave', ...r, note: 'expect sort on leave' });
});

await scenario('D9-return-and-tick', async () => {
  const id = d8id;
  await J(async (id) => joplin.commands.execute('openNote', id), id);
  await sleep(2500);
  await ensureBothPanes();
  log('D9', `back on D8 note: ${summary(await getBody(id))}`);
  const before = await getBody(id);
  const t = Date.now();
  await viewerTick('item 08');
  log('D9', 'ticked item 08 after returning');
  const r = await measure(() => getBody(id), before, t, 30000);
  record({ scenario: 'D9-return-tick', ...r, note: 'first tick after a sort that ran while the note was not selected' });
});

writeSummary('Desktop');
await mainPage.screenshot({ path: path.join(OUT, 'desktop-end.png') }).catch(() => {});
try {
  fs.copyFileSync(path.join(profile, 'log.txt'), path.join(OUT, 'joplin-log.txt'));
} catch {}
await browser.close().catch(() => {});
proc.kill('SIGTERM');
process.exit(0);
