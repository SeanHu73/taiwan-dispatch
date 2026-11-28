/* Vercel serverless function: the reader's watchlist choices and questions.
   GET  /api/state  -> { configured, overrides }
   POST /api/state  -> one change, committed to this repository through the GitHub contents API.
   Environment: GITHUB_TOKEN, GITHUB_REPO ("owner/name"), WRITE_KEY. No dependencies. */
"use strict";

const crypto = require("crypto");

const OVERRIDES = "data/reader/watchlist-overrides.json";
const QUEUE = "data/reader/queue.json";
const MAX_BODY = 4096;
const MAX_ISSUES = 300;
const MAX_OPEN = 100;
const MAX_QUEUE = 300;
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]{5,12}Z$/;

function config() {
  const token = process.env.GITHUB_TOKEN, repo = process.env.GITHUB_REPO, key = process.env.WRITE_KEY;
  if (!token || !key || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo || "")) return null;
  return { token, repo, key };
}

function reply(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.end(JSON.stringify(body));
}

function sameKey(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function text(v, max) {
  return String(v == null ? "" : v).replace(/[\x00-\x1f\x7f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function readBody(req) {
  if (req.body !== undefined && req.body !== null) { /* already parsed by the platform */
    const b = req.body;
    if (Buffer.isBuffer(b)) return Promise.resolve(b.toString("utf8"));
    return Promise.resolve(typeof b === "string" ? b : JSON.stringify(b));
  }
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function github(cfg, method, path, body) {
  const r = await fetch("https://api.github.com/repos/" + cfg.repo + "/contents/" + path, {
    method,
    headers: {
      "Authorization": "Bearer " + cfg.token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "dispatch-reader-state",
      "Content-Type": "application/json"
    },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await r.json(); } catch (e) {}
  return { status: r.status, json };
}

async function readFile(cfg, path, fallback) {
  const r = await github(cfg, "GET", path);
  if (r.status === 404) return { data: fallback, sha: null };
  if (r.status !== 200 || !r.json || typeof r.json.content !== "string") throw new Error("read failed");
  let data = fallback;
  try { data = JSON.parse(Buffer.from(r.json.content, "base64").toString("utf8")); } catch (e) {}
  return { data, sha: r.json.sha };
}

function overridesShape(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) d = {};
  if (!d.issues || typeof d.issues !== "object" || Array.isArray(d.issues)) d.issues = {};
  return d;
}
function queueShape(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) d = {};
  if (!Array.isArray(d.questions)) d.questions = [];
  return d;
}

/* Validate one change. Returns { path, message, apply(data) } or null. apply returns false when there is nothing to do. */
function plan(op) {
  if (!op || typeof op !== "object" || Array.isArray(op)) return null;
  const now = new Date().toISOString();
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  if (op.op === "watch.set") {
    if (typeof op.id !== "string" || !ID.test(op.id) || !op.patch || typeof op.patch !== "object") return null;
    const patch = {};
    for (const f of ["active", "priority", "ask"]) if (typeof op.patch[f] === "boolean") patch[f] = op.patch[f];
    if (!Object.keys(patch).length) return null;
    return { path: OVERRIDES, message: "Reader: update watchlist choice", apply(d) {
      d = overridesShape(d);
      if (!has(d.issues, op.id) && Object.keys(d.issues).length >= MAX_ISSUES) return "full";
      const cur = has(d.issues, op.id) && d.issues[op.id] && typeof d.issues[op.id] === "object" ? d.issues[op.id] : {};
      d.issues[op.id] = Object.assign({}, cur, patch, { updated: now });
      return d;
    } };
  }

  if (op.op === "watch.add") {
    const name = text(op.name, 120);
    if (typeof op.id !== "string" || !ID.test(op.id) || !name) return null;
    return { path: OVERRIDES, message: "Reader: add watchlist issue", apply(d) {
      d = overridesShape(d);
      if (has(d.issues, op.id)) return false;
      if (Object.keys(d.issues).length >= MAX_ISSUES) return "full";
      d.issues[op.id] = { name, added_by: "reader", active: true, priority: true, created: now, updated: now };
      return d;
    } };
  }

  if (op.op === "queue.add") {
    const id = typeof op.id === "string" && ID.test(op.id) ? op.id : null;
    const kind = op.kind === "background" ? "background" : "story";
    const storyId = typeof op.story_id === "string" && ID.test(op.story_id) ? op.story_id : null;
    const date = typeof op.date === "string" && DATE.test(op.date) ? op.date : null;
    const question = text(op.question, 500);
    if (!id) return null;
    if (kind === "story" ? (!storyId || !date) : !question) return null; /* a guide request needs a topic; a story question needs its story */
    const entry = { id, kind, date: date || "", story_id: storyId || "", headline: text(op.headline, 300), question, status: "open",
      created: typeof op.created === "string" && STAMP.test(op.created) ? op.created : now };
    return { path: QUEUE, message: "Reader: queue a question", apply(d) {
      d = queueShape(d);
      if (d.questions.some((q) => q && q.id === id)) return false;
      if (d.questions.filter((q) => q && q.status === "open").length >= MAX_OPEN) return "full";
      d.questions.push(entry);
      while (d.questions.length > MAX_QUEUE) { /* drop the oldest answered question */
        const i = d.questions.findIndex((q) => !q || q.status !== "open");
        if (i < 0) break;
        d.questions.splice(i, 1);
      }
      return d;
    } };
  }
  return null;
}

async function commit(cfg, p) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const file = await readFile(cfg, p.path, {});
    const next = p.apply(file.data);
    if (next === "full") return "full";
    if (next === false) return "ok";
    const body = { message: p.message, content: Buffer.from(JSON.stringify(next, null, 2) + "\n", "utf8").toString("base64") };
    if (file.sha) body.sha = file.sha;
    const r = await github(cfg, "PUT", p.path, body);
    if (r.status === 200 || r.status === 201) return "ok";
    if (r.status !== 409 && r.status !== 422) throw new Error("write failed");
  }
  throw new Error("write conflict");
}

module.exports = async function handler(req, res) {
  try {
    const cfg = config();
    if (req.method === "GET") {
      if (!cfg) return reply(res, 200, { configured: false });
      const [f, q] = await Promise.all([readFile(cfg, OVERRIDES, {}), readFile(cfg, QUEUE, {})]);
      const open = queueShape(q.data).questions.filter((x) => x && typeof x.id === "string" && x.status === "open").slice(-MAX_OPEN)
        .map((x) => ({ id: x.id, kind: x.kind === "background" ? "background" : "story", question: text(x.question, 500), status: "open", created: x.created }));
      return reply(res, 200, { configured: true, overrides: overridesShape(f.data), queue: open });
    }
    if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return reply(res, 405, { error: "method" }); }
    if (!cfg) return reply(res, 503, { error: "not configured" });
    const key = req.headers["x-write-key"];
    if (typeof key !== "string" || !key || key.length > 200 || !sameKey(key, cfg.key)) return reply(res, 401, { error: "key" });
    if (Number(req.headers["content-length"] || 0) > MAX_BODY) return reply(res, 413, { error: "too large" });
    let raw;
    try { raw = await readBody(req); } catch (e) { return reply(res, 413, { error: "too large" }); }
    if (Buffer.byteLength(raw, "utf8") > MAX_BODY) return reply(res, 413, { error: "too large" });
    let op = null;
    try { op = JSON.parse(raw); } catch (e) {}
    const p = plan(op);
    if (!p) return reply(res, 400, { error: "invalid" });
    const result = await commit(cfg, p);
    if (result === "full") return reply(res, 400, { error: "full" });
    const out = { ok: true };
    if (p.path === OVERRIDES) out.overrides = overridesShape((await readFile(cfg, OVERRIDES, {})).data);
    return reply(res, 200, out);
  } catch (e) {
    /* Never include upstream details: they could reveal configuration. */
    return reply(res, 502, { error: "unavailable" });
  }
};
