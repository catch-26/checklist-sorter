import { log, pluginLine, sleep } from './common.mjs';

class Target {
  constructor(info) {
    this.info = info;
    this.id = info.id;
    this.seq = 0;
    this.pending = new Map();
    this.contexts = new Map();
  }
  async open() {
    this.ws = new WebSocket(this.info.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = (e) => rej(new Error(`ws error ${this.info.url}`));
    });
    this.ws.onclose = () => { this.closed = true; for (const p of this.pending.values()) p.rej(new Error('target closed')); };
    this.ws.onmessage = (m) => this.onMessage(JSON.parse(m.data));
    await this.send('Runtime.enable');
    await sleep(300);
  }
  onMessage(msg) {
    if (msg.id && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) p.rej(new Error(msg.error.message)); else p.res(msg.result);
      return;
    }
    if (msg.method === 'Runtime.executionContextCreated') this.contexts.set(msg.params.context.id, msg.params.context);
    if (msg.method === 'Runtime.executionContextDestroyed') this.contexts.delete(msg.params.executionContextId);
    if (msg.method === 'Runtime.executionContextsCleared') this.contexts.clear();
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = msg.params.args.map((a) => (a.value !== undefined ? String(a.value) : a.description || '')).join(' ');
      if (!pluginLine('webview', text) && /checklist|sorter/i.test(text)) log('webview-console', `${msg.params.type}: ${text.slice(0, 300)}`);
    }
  }
  send(method, params = {}) {
    if (this.closed) return Promise.reject(new Error('target closed'));
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error(`${method} timeout`)); } }, 15000);
    });
  }
  async evaluate(contextId, fn, arg) {
    const r = await this.send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(arg ?? null)})`, contextId, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`eval: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`.slice(0, 300));
    return r.result.value;
  }
}

export class Cdp {
  constructor(base) {
    this.base = base;
    this.targets = new Map();
  }
  async refresh() {
    const list = await (await fetch(`${this.base}/json/list`)).json();
    for (const info of list) {
      if (this.targets.has(info.id) || !info.webSocketDebuggerUrl) continue;
      const t = new Target(info);
      try {
        await t.open();
        this.targets.set(info.id, t);
        log('cdp', `attached ${info.type} ${info.url.slice(0, 90)}`);
      } catch (e) {
        log('cdp', `attach failed ${info.url.slice(0, 90)}: ${e.message}`);
      }
    }
    for (const [id, t] of this.targets) if (t.closed) this.targets.delete(id);
  }
  async find(pred, timeout = 60000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      await this.refresh().catch(() => {});
      for (const t of this.targets.values()) {
        for (const c of t.contexts.values()) {
          try {
            if (await t.evaluate(c.id, pred)) return { target: t, ctx: c.id, eval: (fn, arg) => t.evaluate(c.id, fn, arg), insertText: (text) => t.send('Input.insertText', { text }) };
          } catch {}
        }
      }
      await sleep(1000);
    }
    return null;
  }
}
