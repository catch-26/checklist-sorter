(() => {
  "use strict";
  const t = /^(\s*(?:[-*+]|\d+\.)\s+\[)([ xX])(\].*)/;
  function e(e) {
    return t.test(e);
  }
  function i(e) {
    const i = e.match(t);
    return !!i && ("x" === i[2] || "X" === i[2]);
  }
  function n(t) {
    return t.replace(/^\s*(?:[-*+]|\d+\.)\s+\[.\]\s*/i, "").toLowerCase();
  }
  function o(t) {
    const e = t.match(/^[ \t]*/);
    return e ? e[0].length : 0;
  }
  function s(t) {
    const a = t.filter(e).map(o);
    if (0 === a.length) return t;
    const r = Math.min(...a),
      l = [];
    let d = 0;
    for (; d < t.length && (!e(t[d]) || o(t[d]) !== r);) (l.push(t[d]), d++);
    const u = [];
    let h = null;
    for (; d < t.length; d++) {
      const s = t[d];
      e(s) && o(s) === r
        ? ((h = { head: s, checked: i(s), text: n(s), body: [] }), u.push(h))
        : h
          ? h.body.push(s)
          : l.push(s);
    }
    const p = [],
      f = [];
    for (const t of u) (t.checked ? f : p).push(t);
    c && f.sort((t, e) => t.text.localeCompare(e.text));
    const m = [...l];
    for (const t of [...p, ...f])
      (m.push(t.head), m.push(...(t.body.some(e) ? s(t.body) : t.body)));
    return m;
  }
  function a(t) {
    const i = t.split("\n"),
      n = [];
    let a = [],
      r = 0;
    const l = () => {
      a.length && (n.push(...s(a)), (a = []));
    };
    for (const t of i)
      e(t)
        ? (0 === a.length && (r = o(t)), a.push(t))
        : a.length > 0 && "" !== t.trim() && o(t) > r
          ? a.push(t)
          : (l(), n.push(t));
    return (l(), n.join("\n"));
  }
  let r = 0,
    l = 1e4,
    c = !0,
    d = [],
    u = [];
  function h(t) {
    return String(t || "")
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }
  async function p() {
    var t, e, i;
    const n = await joplin.settings.values([
      "sortDelay",
      "editDelay",
      "sortCheckedAlpha",
      "titleFilter",
      "tagFilter",
    ]);
    ((r = Math.max(
      0,
      Math.min(6e4, null !== (t = n.sortDelay) && void 0 !== t ? t : 0),
    )),
      (l = Math.max(
        0,
        Math.min(6e5, null !== (e = n.editDelay) && void 0 !== e ? e : 1e4),
      )),
      (c = null === (i = n.sortCheckedAlpha) || void 0 === i || i),
      (d = h(n.titleFilter)),
      (u = h(n.tagFilter)));
    console.info("[CS] " + JSON.stringify({ t: Date.now(), ev: "settings", sortDelay: r, editDelay: l, titleTerms: d.length, tagTerms: u.length }));
  }
  function f(e) {
    return e
      .split("\n")
      .map((e) => {
        const i = e.match(t);
        return i ? i[1] + "_" + i[3] : e;
      })
      .join("\n");
  }
  function F(e) {
    return f(e).split("\n").map((e) => e.replace(/\s+$/, "")).filter((e) => "" !== e).join("\n");
  }
  function K(e) {
    return e.split("\n").filter((e) => t.test(e)).map((e) => (i(e) ? "1" : "0")).join("");
  }
  async function m(t) {
    if (0 === d.length && 0 === u.length) return !1;
    const e = (t.title || "").toLowerCase();
    if (
      d.some((t) => {
        const i = t.match(/^["\u201c\u201d](.*)["\u201c\u201d]$/);
        return i ? e.trim() === i[1].trim() : e.includes(t);
      })
    )
      return !0;
    if (u.length > 0) {
      const e = await joplin.data.get(["notes", t.id, "tags"], {
          fields: ["title"],
        }),
        i = Array.isArray(e.items)
          ? e.items.map((t) => String(t.title).toLowerCase())
          : [];
      if (u.some((t) => i.includes(t))) return !0;
    }
    return !1;
  }
  joplin.plugins.register({
    onStart: async function () {
      (await joplin.settings.registerSection("checklistSorter", {
        label: "Checklist Sorter",
        iconName: "fas fa-check-square",
        description:
          "Automatic sorting is applied to notes matched by the title terms and tags below.",
      }),
        await joplin.settings.registerSettings({
          titleFilter: {
            value: "",
            type: 2,
            section: "checklistSorter",
            public: !0,
            label: "Note titles containing",
            description:
              'Comma-separated, case-insensitive. Sorts notes whose title contains any term. Put a term in double quotes to match the whole title exactly. Example: groceries, "shopping list"',
          },
          tagFilter: {
            value: "",
            type: 2,
            section: "checklistSorter",
            public: !0,
            label: "Notes tagged with",
            description:
              "Comma-separated tag names. A note is sorted if it carries any one of them. Example: list, todo",
          },
          sortCheckedAlpha: {
            value: !0,
            type: 3,
            section: "checklistSorter",
            public: !0,
            label: "Sort checked items alphabetically",
            description:
              "On: checked items are sorted A to Z at the bottom. Off: checked items keep their manual order at the bottom.",
          },
          sortDelay: {
            value: 0,
            type: 1,
            section: "checklistSorter",
            public: !0,
            label: "Checkbox sort delay (ms)",
            description:
              "Delay before sorting after a checkbox is toggled. 0 = immediate (default).",
          },
          editDelay: {
            value: 1e4,
            type: 1,
            section: "checklistSorter",
            public: !0,
            label: "Editing sort delay (ms)",
            description:
              "While editing item text, sorting waits this long after the last change (the timer resets on every keystroke). Leaving the note sorts immediately. Default 10000 (10s).",
          },
        }),
        await p(),
        await joplin.settings.onChange(p));
      const CSLOG = (ev, o) => {
        try {
          console.info("[CS] " + JSON.stringify(Object.assign({ t: Date.now(), ev }, o || {})));
        } catch (_) {}
      };
      const sid = (x) => String(x || "").slice(0, 6);
      CSLOG("plugin-start", { sortDelay: r, editDelay: l, titleTerms: d.length, tagTerms: u.length });
      const t = new Map(),
        e = new Map(),
        i = new Map(),
        n = new Set(),
        o = new Set(),
        s = new Set();
      let P = null,
        R = null,
        G = !1;
      try {
        (await joplin.contentScripts.register(
          "codeMirrorPlugin",
          "checklistSorterEditor",
          "./editorSort.js",
        ),
          await joplin.contentScripts.onMessage(
            "checklistSorterEditor",
            async (m) => {
              CSLOG("cs-message", { msg: "pending" === m ? "pending" : String(m), hasJob: !!P });
              return "pending" === m ? P : ((R = m), null);
            },
          ),
          (G = !0));
      } catch (x) {
        CSLOG("cs-register-failed", { err: String(x && x.message) });
      }
      CSLOG("cs-registered", { ok: G });
      async function w(i, b, s, op) {
        if (G)
          try {
            const t0 = Date.now();
            const k = await joplin.workspace.selectedNote();
            CSLOG("selected-note", { op, id: sid(i), match: !!(k && k.id === i), ms: Date.now() - t0 });
            if (k && k.id === i) {
              ((P = { old: b, new: s }), (R = null));
              const t1 = Date.now();
              CSLOG("editor-command-start", { op, id: sid(i) });
              try {
                await joplin.commands.execute("editor.execCommand", {
                  name: "checklistSorter.apply",
                });
              } finally {
                P = null;
              }
              CSLOG("editor-command", { op, id: sid(i), result: R === null ? "no-reply" : R, ms: Date.now() - t1 });
              if ("applied" === R || "skip" === R) return;
            }
          } catch (x) {
            CSLOG("editor-command-error", { op, id: sid(i), err: String(x && x.message) });
          }
        const t2 = Date.now();
        await joplin.data.put(["notes", i], null, { body: s });
        CSLOG("data-put", { op, id: sid(i), ms: Date.now() - t2 });
      }
      let opSeq = 0;
      async function c(i, why) {
        const op = ++opSeq;
        if (!n.has(i)) {
          n.add(i);
          const t0 = Date.now();
          CSLOG("sort-start", { op, id: sid(i), why });
          let outcome = "error";
          try {
            const n = await joplin.data.get(["notes", i], {
              fields: ["id", "title", "body"],
            });
            if (!(null == n ? void 0 : n.body)) return void (outcome = "empty");
            if (!(await m(n))) return void (outcome = "filtered-out");
            const s = a(n.body);
            if ((e.set(i, s), s === n.body)) return void (outcome = "already-sorted");
            await w(i, n.body, s, op);
            outcome = "written";
          } finally {
            n.delete(i);
            CSLOG("sort-end", { op, id: sid(i), outcome, ms: Date.now() - t0 });
          }
        } else CSLOG("sort-dropped-busy", { op, id: sid(i), why });
      }
      function d(t) {
        const e = i.get(t);
        e && (clearTimeout(e), i.delete(t), CSLOG("timer-cleared", { id: sid(t) }));
      }
      function u(t) {
        i.has(t) && (d(t), s.delete(t), c(t, "selection-flush"));
      }
      (await joplin.workspace.onNoteChange(async (n) => {
        const a = n.id;
        const t0 = Date.now();
        CSLOG("note-change", { id: sid(a), event: n.event });
        let u;
        try {
          u = await joplin.data.get(["notes", a], {
            fields: ["id", "title", "body"],
          });
        } catch (t) {
          return void CSLOG("note-read-failed", { id: sid(a) });
        }
        CSLOG("note-read", { id: sid(a), ms: Date.now() - t0, len: u && u.body ? u.body.length : 0 });
        if (!(null == u ? void 0 : u.body)) return;
        const h = u.body,
          p = e.get(a);
        if (p === h) return void CSLOG("classify", { id: sid(a), kind: "unchanged" });
        e.set(a, h);
        if (!(await m(u))) return void CSLOG("classify", { id: sid(a), kind: "filtered-out" });
        if (
          void 0 !== p &&
          (function (t, e) {
            return t !== e && (f(t) === f(e) || (F(t) === F(e) && K(t) !== K(e)));
          })(p, h)
        ) {
          CSLOG("classify", { id: sid(a), kind: "checkbox", reformatted: f(p) !== f(h), pendingEdit: s.has(a), timer: i.has(a) });
          if (s.has(a)) return void CSLOG("tick-ignored-pending-edit", { id: sid(a) });
          !(function (t) {
            (d(t),
              CSLOG("schedule", { id: sid(t), kind: "checkbox", delay: r }),
              r <= 0
                ? c(t, "checkbox")
                : i.set(
                    t,
                    setTimeout(() => {
                      (i.delete(t), CSLOG("timer-fired", { id: sid(t), kind: "checkbox" }), c(t, "checkbox-timer"));
                    }, r),
                  ));
          })(a);
        } else {
          CSLOG("classify", { id: sid(a), kind: void 0 === p ? "no-snapshot" : "text", normEqual: void 0 !== p && F(p) === F(h), boxesChanged: void 0 !== p && K(p) !== K(h), pendingEdit: s.has(a), timer: i.has(a), lineDelta: h.split("\n").length - (p || "").split("\n").length });
          !(function (t) {
            (s.add(t),
              d(t),
              CSLOG("schedule", { id: sid(t), kind: "edit", delay: l }),
              i.set(
                t,
                setTimeout(() => {
                  (i.delete(t), s.delete(t), CSLOG("timer-fired", { id: sid(t), kind: "edit" }), c(t, "edit-timer"));
                }, l),
              ));
          })(a);
        }
      }),
        await joplin.workspace.onNoteSelectionChange(async (ev) => {
          CSLOG("selection-change", { pending: Array.from(i.keys()).map(sid) });
          for (const t of Array.from(i.keys())) u(t);
          try {
            const t = await joplin.workspace.selectedNote();
            (null == t ? void 0 : t.id) && e.set(t.id, t.body || "");
            CSLOG("snapshot-set", { id: sid(t && t.id) });
          } catch (t) {}
        }));
      CSLOG("plugin-ready", {});
    },
  });
})();
