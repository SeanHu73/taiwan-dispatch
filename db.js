/* Data layer for the static site.
   Exposes the small database interface the page calls (claude.use("db")), backed by
   the JSON files under data/, localStorage for saved links, and api/state for the
   reader's watchlist choices and questions. No dependencies. */
(function () {
  "use strict";

  var DATA = "data/";
  var API = "api/state";
  var LS = "td.";
  var SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
  var NEW_WHY = "Added by you. Background will be filled in at the next run.";
  var LOCAL_NOTE = "Saved on this device only.";

  /* ---------- device storage (works without localStorage) ---------- */
  var mem = {};
  function lsGet(k, def) {
    if (Object.prototype.hasOwnProperty.call(mem, k)) return mem[k];
    try {
      var v = window.localStorage.getItem(LS + k);
      if (v != null) { mem[k] = JSON.parse(v); return mem[k]; }
    } catch (e) {}
    return def;
  }
  function lsSet(k, v) {
    mem[k] = v;
    try { window.localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) {}
  }
  function uid() {
    return Date.now().toString(36) + Math.floor(Math.random() * 1679616).toString(36);
  }

  /* ---------- files ---------- */
  function getJSON(path) {
    return fetch(path, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; }
      return r.json();
    });
  }
  var manifestP = null;
  function manifest() {
    if (!manifestP) {
      manifestP = getJSON(DATA + "index.json").then(function (m) {
        m = m && typeof m === "object" ? m : {};
        return { editions: names(m.editions), linkdays: names(m.linkdays || m.editions), weekly: names(m.weekly),
          context: (Array.isArray(m.context) ? m.context : []).filter(function (c) { return c && typeof c.id === "string" && SAFE.test(c.id); }) };
      });
      manifestP.catch(function () { manifestP = null; });
    }
    return manifestP;
  }
  function names(a) {
    return (Array.isArray(a) ? a : []).filter(function (x) { return typeof x === "string" && SAFE.test(x); });
  }
  /* Load data/{dir}/{id}.json for each id; files that fail to load are skipped. */
  function loadMany(dir, ids) {
    return Promise.all(ids.map(function (id) {
      return getJSON(DATA + dir + "/" + encodeURIComponent(id) + ".json").then(
        function (d) { return d && typeof d === "object" ? { id: id, data: d } : null; },
        function () { return null; });
    })).then(function (xs) {
      var ok = xs.filter(Boolean);
      if (ids.length && !ok.length) throw new Error("no " + dir + " could be loaded");
      return ok;
    });
  }
  function monday(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s));
    if (!m) return null;
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5).toISOString().slice(0, 10);
  }

  /* ---------- reader state shared with the daily editor ---------- */
  var remoteP = null;
  function emptyOverrides(o) {
    return o && typeof o === "object" && o.issues && typeof o.issues === "object" && !Array.isArray(o.issues) ? o : { issues: {} };
  }
  function remote() {
    if (!remoteP) {
      remoteP = getJSON(API).then(function (r) {
        if (!r || r.configured !== true) throw new Error("not configured");
        return { configured: true, overrides: emptyOverrides(r.overrides), queue: Array.isArray(r.queue) ? r.queue : [] };
      }).catch(function () {
        var file = function (name) { return getJSON(DATA + "reader/" + name).catch(function () { return null; }); };
        return Promise.all([file("watchlist-overrides.json"), file("queue.json")]).then(function (f) {
          return { configured: false, overrides: emptyOverrides(f[0]), queue: f[1] && Array.isArray(f[1].questions) ? f[1].questions : [] };
        });
      });
    }
    return remoteP;
  }

  var noteEl = null, noteTimer = null;
  function note(text) {
    if (!document.body) return;
    if (!noteEl) {
      noteEl = document.createElement("div");
      noteEl.setAttribute("role", "status");
      noteEl.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(64px + env(safe-area-inset-bottom,0px));z-index:30;" +
        "max-width:calc(100% - 32px);box-sizing:border-box;padding:9px 14px;border-radius:6px;background:#111110;color:#FAFAF6;" +
        "font-family:'Instrument Sans',system-ui,-apple-system,'Segoe UI',sans-serif;font-size:13.5px;line-height:1.35;text-align:center";
      document.body.appendChild(noteEl);
    }
    noteEl.textContent = text;
    noteEl.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(function () { noteEl.hidden = true; }, 6000);
  }

  function askKey() {
    var k = "";
    try {
      k = window.prompt("Enter the write key to send your changes to the daily editor. Leave it blank to keep them on this device only.") || "";
    } catch (e) {}
    k = k.trim().slice(0, 200);
    if (k) { lsSet("key", k); lsSet("nokey", false); } else lsSet("nokey", true);
    return k;
  }
  function getKey(interactive) {
    var k = lsGet("key", "");
    if (typeof k === "string" && k) return k;
    if (!interactive || lsGet("nokey", false)) return "";
    return askKey();
  }

  function post(op, key) {
    return fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Write-Key": key },
      body: JSON.stringify(op)
    }).then(function (r) {
      return r.json().then(function (j) { return { status: r.status, body: j }; }, function () { return { status: r.status, body: null }; });
    });
  }

  /* Changes not yet delivered wait in device storage and are retried. */
  var chain = Promise.resolve(), results = {};
  function flush(interactive) {
    chain = chain.then(function () { return doFlush(interactive); }, function () { return doFlush(interactive); });
    return chain;
  }
  function doFlush(interactive) {
    if (!lsGet("pending", []).length) return true;
    return remote().then(function (st) {
      if (!st.configured) return false;
      var key = getKey(interactive);
      if (!key) return false;
      function next() {
        var p = lsGet("pending", []);
        if (!p.length) return true;
        return post(p[0], key).then(function (r) {
          if (r.status === 200 || r.status === 400) { /* 400: the server will never accept it, so drop it */
            if (r.status === 200 && r.body && r.body.overrides) st.overrides = emptyOverrides(r.body.overrides);
            if (r.status === 200 && r.body && p[0].id) results[p[0].id] = r.body;
            var q = lsGet("pending", []); q.shift(); lsSet("pending", q);
            return next();
          }
          if (r.status === 401) { lsSet("key", ""); lsSet("nokey", false); }
          return false;
        });
      }
      return next();
    }).catch(function () { return false; });
  }
  function send(op) {
    var p = lsGet("pending", []);
    p.push(op);
    lsSet("pending", p.slice(-200));
    return flush(true).then(function (ok) { if (!ok) note(LOCAL_NOTE); return ok; });
  }

  function watchlist() {
    return Promise.all([getJSON(DATA + "watchlist.json").catch(function () { return null; }), remote()]).then(function (r) {
      var list = r[0] && Array.isArray(r[0].issues) ? r[0].issues : Array.isArray(r[0]) ? r[0] : [];
      var ov = JSON.parse(JSON.stringify(r[1].overrides.issues));
      lsGet("pending", []).forEach(function (op) { /* changes still waiting on this device */
        if (!op || typeof op.id !== "string") return;
        if (op.op === "watch.add") ov[op.id] = { name: op.name, added_by: "reader", created: op.created, active: true, priority: true };
        else if (op.op === "watch.set" && op.patch) { ov[op.id] = ov[op.id] || {}; for (var k in op.patch) ov[op.id][k] = op.patch[k]; }
      });
      var seen = {}, out = [];
      list.forEach(function (w) {
        if (!w || typeof w.id !== "string") return;
        var d = {}, o = ov[w.id], k;
        for (k in w) if (k !== "id") d[k] = w[k];
        if (o && typeof o === "object") ["active", "priority", "ask"].forEach(function (f) { if (typeof o[f] === "boolean") d[f] = o[f]; });
        seen[w.id] = 1;
        out.push({ id: w.id, data: d });
      });
      Object.keys(ov).forEach(function (id) { /* issues the reader added that the editor has not picked up yet */
        var o = ov[id];
        if (seen[id] || !o || o.added_by !== "reader" || typeof o.name !== "string" || !o.name) return;
        out.push({ id: id, data: { name: o.name, beat: "", why: NEW_WHY, status: "new", priority: o.priority !== false, active: o.active !== false, ask: false, added_by: "reader", created: o.created } });
      });
      return out;
    });
  }

  /* ---------- collections ---------- */
  function load(name, st) {
    if (name === "editions") return manifest().then(function (m) {
      var ids = m.editions.slice().sort().reverse();
      if (st.l && !st.w.length && st.o && st.o.f === "date" && st.o.d === "desc") ids = ids.slice(0, st.l);
      return loadMany("editions", ids);
    });
    if (name === "weekly") return manifest().then(function (m) {
      var ids = m.weekly.slice().sort().reverse();
      if (st.l && !st.w.length && st.o && st.o.f === "week" && st.o.d === "desc") ids = ids.slice(0, st.l);
      return loadMany("weekly", ids);
    });
    if (name === "linkdays") return manifest().then(function (m) {
      var ids = m.linkdays;
      st.w.forEach(function (w) { if (w.f === "week" && w.op === "==") ids = ids.filter(function (d) { return monday(d) === w.v; }); });
      return ids.length ? loadMany("linkdays", ids) : [];
    });
    if (name === "watchlist") return watchlist();
    if (name === "context") return manifest().then(function (m) {
      return m.context.map(function (c) { var d = {}; for (var k in c) if (k !== "id") d[k] = c[k]; return { id: c.id, data: d }; });
    }, function () { return []; });
    if (name === "queue") return remote().then(function (st) { /* questions the editor has not answered yet, plus any still waiting on this device */
      var seen = {}, out = [];
      st.queue.concat(lsGet("pending", []).filter(function (op) { return op && op.op === "queue.add"; })).forEach(function (q) {
        if (!q || typeof q.id !== "string" || seen[q.id]) return;
        seen[q.id] = 1;
        out.push({ id: q.id, data: { kind: q.kind === "background" ? "background" : "story", question: String(q.question || ""), status: q.status === "answered" ? "answered" : "open",
          date: String(q.date || ""), story_id: String(q.story_id || ""), answered_in: typeof q.answered_in === "string" && SAFE.test(q.answered_in) ? q.answered_in : "",
          run_requested: typeof q.run_requested === "string" ? q.run_requested : "", created: q.created } });
      });
      return out;
    });
    if (name === "saved") return Promise.resolve(lsGet("saved", []).filter(function (x) { return x && typeof x.id === "string"; }).map(function (x) {
      var d = {}; for (var k in x) if (k !== "id") d[k] = x[k];
      return { id: x.id, data: d };
    }));
    return Promise.resolve([]);
  }
  function test(a, op, b) {
    return op === "==" ? a === b : op === "!=" ? a !== b : op === "<" ? a < b : op === "<=" ? a <= b : op === ">" ? a > b : op === ">=" ? a >= b : false;
  }
  function snap(x) {
    return { id: x.id, exists: true, data: function () { return x.data; } };
  }
  function Query(name, st) { this.n = name; this.s = st || { w: [], o: null, l: 0 }; }
  Query.prototype.where = function (f, op, v) { return new Query(this.n, { w: this.s.w.concat([{ f: f, op: op, v: v }]), o: this.s.o, l: this.s.l }); };
  Query.prototype.orderBy = function (f, d) { return new Query(this.n, { w: this.s.w, o: { f: f, d: d === "desc" ? "desc" : "asc" }, l: this.s.l }); };
  Query.prototype.limit = function (n) { return new Query(this.n, { w: this.s.w, o: this.s.o, l: n > 0 ? Math.floor(n) : 0 }); };
  Query.prototype.get = function () {
    var st = this.s;
    return load(this.n, st).then(function (xs) {
      st.w.forEach(function (w) { xs = xs.filter(function (x) { return test(x.data[w.f], w.op, w.v); }); });
      if (st.o) xs = xs.slice().sort(function (a, b) {
        var p = a.data[st.o.f], q = b.data[st.o.f], c = p < q ? -1 : p > q ? 1 : 0;
        return st.o.d === "desc" ? -c : c;
      });
      if (st.l) xs = xs.slice(0, st.l);
      var docs = xs.map(snap);
      return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (fn) { docs.forEach(fn); } };
    });
  };
  Query.prototype.add = function (data) {
    var d = {}, k, id = uid();
    for (k in data) d[k] = data[k];
    if (this.n === "saved") {
      d.id = id;
      lsSet("saved", lsGet("saved", []).concat([d]));
      return Promise.resolve({ id: id });
    }
    if (this.n === "queue") {
      return send({ op: "queue.add", id: id, kind: d.kind === "background" ? "background" : "story", run: d.run === true, date: String(d.date || ""), story_id: String(d.story_id || ""), headline: String(d.headline || "").slice(0, 300), question: String(d.question || "").slice(0, 500), created: new Date().toISOString() })
        .then(function (ok) { return { id: id, synced: !!ok, fired: !!(results[id] && results[id].fired) }; });
    }
    return Promise.reject(new Error("read-only collection"));
  };
  Query.prototype.doc = function (id) { return new Doc(this.n, String(id)); };

  function Doc(coll, id) { this.c = coll; this.id = id; }
  Doc.prototype.get = function () {
    var c = this.c, id = this.id, miss = { id: id, exists: false, data: function () { return undefined; } };
    if (c === "watchlist" || c === "saved") return load(c, { w: [], o: null, l: 0 }).then(function (xs) {
      for (var i = 0; i < xs.length; i++) if (xs[i].id === id) return snap(xs[i]);
      return miss;
    });
    if (!/^(editions|stories|linkdays|weekly|context)$/.test(c) || !SAFE.test(id)) return Promise.resolve(miss);
    return getJSON(DATA + c + "/" + encodeURIComponent(id) + ".json").then(
      function (d) { return d && typeof d === "object" ? snap({ id: id, data: d }) : miss; },
      function (e) { if (e && e.status === 404) return miss; throw e; });
  };
  Doc.prototype.update = function (patch) {
    if (this.c !== "watchlist") return Promise.reject(new Error("read-only document"));
    var p = {}, n = 0;
    ["active", "priority", "ask"].forEach(function (f) { if (patch && typeof patch[f] === "boolean") { p[f] = patch[f]; n++; } });
    if (!n) return Promise.resolve();
    return send({ op: "watch.set", id: this.id, patch: p });
  };
  Doc.prototype.set = function (data) {
    if (this.c !== "watchlist") return Promise.reject(new Error("read-only document"));
    return send({ op: "watch.add", id: this.id, name: String((data && data.name) || "").slice(0, 120), created: new Date().toISOString() });
  };
  Doc.prototype.delete = function () {
    if (this.c !== "saved") return Promise.reject(new Error("read-only document"));
    var id = this.id;
    lsSet("saved", lsGet("saved", []).filter(function (x) { return !x || x.id !== id; }));
    return Promise.resolve();
  };

  var db = {
    collection: function (name) { return new Query(String(name)); },
    refresh: function () { manifestP = null; remoteP = null; }, /* read the manifest and reader state again next time */
    doc: function (path) {
      var s = String(path), i = s.indexOf("/");
      return new Doc(i < 0 ? s : s.slice(0, i), i < 0 ? "" : s.slice(i + 1));
    }
  };

  window.claude = {
    use: function (name) { return Promise.resolve(name === "db" ? db : null); }
  };

  /* Open the site once with #setkey to enter or replace the write key on this device. */
  if (location.hash === "#setkey") {
    lsSet("key", ""); lsSet("nokey", false);
    askKey();
    try { history.replaceState(null, "", location.pathname + location.search); } catch (e) {}
  }
  flush(false); /* quietly retry anything still waiting from an earlier visit */
})();
