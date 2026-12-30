// km-portal: read-only adapter exposing /home/mk/gh-hook as a noodle snapshot.
// Node standard library only, zero dependencies. Never writes to the data root.
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";

const HOST = process.env.KM_PORTAL_HOST || "127.0.0.1";
const PORT = Number(process.env.KM_PORTAL_PORT || 8080);
const GH_ROOT = process.env.KM_GH_ROOT || "/data/gh-hook";
const DIST_DIR = process.env.KM_PORTAL_DIST || "/app/dist/client";
const OUTBOX = path.join(GH_ROOT, "outbox");
const NEEDS_CTO = path.join(OUTBOX, "needs-cto");
const CONSUMED = path.join(OUTBOX, "consumed");
const ARCHIVED = path.join(OUTBOX, "archived");
const RESULTS = path.join(GH_ROOT, "state", "results.jsonl");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function isoFrom(v, fallbackMs) {
  if (typeof v === "string" && v) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  if (typeof fallbackMs === "number") return new Date(fallbackMs).toISOString();
  return new Date(0).toISOString();
}

function mapFailureReason(raw) {
  switch (raw) {
    case "execute_disabled":
      return "execute_disabled";
    case "gate_blocked":
      return "gate_blocked";
    default:
      // check_failed (CI check failure) or unknown -> runner failure bucket
      return "runner_failed";
  }
}

async function listJson(dir) {
  let names;
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  return names.filter((n) => n.endsWith(".json"));
}

async function readJson(file) {
  try {
    const txt = await fs.readFile(file, "utf8");
    const d = JSON.parse(txt);
    return d && typeof d === "object" && !Array.isArray(d) ? d : null;
  } catch {
    return null;
  }
}

async function countNeedsCto() {
  return (await listJson(NEEDS_CTO)).length;
}

function summarizeEvent(rec, fallbackKey) {
  const ev = rec && typeof rec.event === "object" && rec.event ? rec.event : {};
  const repo = rec.repo || ev.repo || "";
  const project = rec.project || ev.project || "";
  const kind = rec.kind || rec.decision?.kind || ev.event || "event";
  const key = rec.key || fallbackKey || "";
  const parts = [repo || project, kind];
  if (rec.issue ?? ev.issue) parts.push(`#${rec.issue ?? ev.issue}`);
  if (rec.pr ?? ev.pr) parts.push(`PR#${rec.pr ?? ev.pr}`);
  if (rec.check ?? ev.check) parts.push(String(rec.check ?? ev.check));
  if (rec.head ?? ev.head) parts.push(String(rec.head ?? ev.head).slice(0, 12));
  return { repo, project, kind, key, summary: parts.filter(Boolean).join(" · ") };
}

async function buildSnapshot() {
  let maxMs = 0;
  const orders = [];
  const feedEvents = [];

  // 1) needs-cto -> one failed order per key, with completed stage from consumed actionFile.
  const needsNames = await listJson(NEEDS_CTO);
  for (const name of needsNames) {
    const file = path.join(NEEDS_CTO, name);
    let st;
    try {
      st = await fs.stat(file);
    } catch {
      continue;
    }
    const d = await readJson(file);
    if (!d) continue;
    maxMs = Math.max(maxMs, st.mtimeMs);
    const key = d.key || name.replace(/\.json$/, "");
    const reasonRaw = d.reason || "";
    const failureReason = mapFailureReason(reasonRaw);
    const at = isoFrom(d.eventT || d.createdAt, st.mtimeMs);
    maxMs = Math.max(maxMs, new Date(at).getTime() || 0);

    const stages = [];
    // completed stage from the consumed action record paired with this needs-cto item
    const actionFile = d.actionFile || "";
    if (actionFile && actionFile.endsWith(".json")) {
      const consumed = await readJson(path.join(CONSUMED, actionFile));
      if (consumed) {
        const dec = consumed.decision || {};
        const ev = consumed.event || {};
        const cAt = isoFrom(consumed.createdAt || ev.t || d.createdAt, st.mtimeMs);
        stages.push({
          task_key: key,
          prompt: `${dec.kind || ev.event || "event"} ${dec.action || ""}`.trim(),
          provider: "km-development",
          model: "km-consumer",
          runtime: "node",
          status: "completed",
          extra: {
            source: "consumed",
            action_file: actionFile,
            decision: dec,
            event_action: ev.action ?? null,
            event_t: ev.t ?? null,
            route: consumed.route ?? null,
            at: cAt,
          },
        });
      }
    }
    stages.push({
      task_key: key,
      prompt: `${d.kind || "needs-cto"}: ${failureReason}`,
      provider: "km-development",
      model: "read-only-adapter",
      runtime: "node",
      status: "failed",
      extra: {
        source: "needs-cto",
        failure_reason: failureReason,
        reason: reasonRaw || null,
        kind: d.kind ?? null,
        repo: d.repo ?? null,
        project: d.project ?? null,
        issue: d.issue ?? null,
        check: d.check ?? null,
        check_id: d.check_id ?? null,
        conclusion: d.conclusion ?? null,
        head: d.head ?? null,
        eventT: d.eventT ?? null,
        createdAt: d.createdAt ?? null,
        action_file: actionFile || null,
        at,
      },
      session_id: null,
    });

    const titleBits = [];
    if (d.repo) titleBits.push(d.repo);
    if (d.project && d.project !== d.repo) titleBits.push(d.project);
    if (d.issue != null) titleBits.push(`issue#${d.issue}`);
    if (d.check) titleBits.push(String(d.check));
    if (d.head) titleBits.push(String(d.head).slice(0, 12));
    if (titleBits.length === 0) titleBits.push(d.kind || key);

    orders.push({
      id: key,
      title: titleBits.join(" · "),
      plan: stages.map((s) => s.status),
      rationale: `needs-cto reason=${reasonRaw || "unknown"} (mapped: ${failureReason})`,
      stages,
      status: "failed",
    });

    feedEvents.push({
      session_id: key,
      agent_name: d.project || d.repo || "km-development",
      task_type: d.kind || "needs-cto",
      at,
      label: `${d.kind || "needs-cto"} · ${failureReason}`,
      body: key,
      category: "failure",
    });
  }

  // 2) results.jsonl -> feed events (historical record actions). Read-only.
  let resultLines = [];
  try {
    const raw = await fs.readFile(RESULTS, "utf8");
    const rst = await fs.stat(RESULTS);
    maxMs = Math.max(maxMs, rst.mtimeMs);
    resultLines = raw.split("\n").filter((l) => l.trim().length > 0);
  } catch {
    resultLines = [];
  }
  for (const line of resultLines) {
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    const at = isoFrom(rec.t || rec.eventT, undefined);
    const s = summarizeEvent(rec, null);
    const action = rec.action || "";
    const label = action ? `${s.kind} · ${action}` : s.kind;
    feedEvents.push({
      session_id: s.key,
      agent_name: rec.project || rec.repo || "km-development",
      task_type: s.kind,
      at,
      label,
      body: s.summary,
      category: action === "record" ? "record" : action || "event",
    });
  }

  // 3) archived -> feed events (older records), scanned read-only.
  const archivedNames = await listJson(ARCHIVED);
  for (const name of archivedNames) {
    const file = path.join(ARCHIVED, name);
    const d = await readJson(file);
    if (!d) continue;
    const ev = d.event || {};
    const at = isoFrom(d.createdAt || ev.t, undefined);
    const s = summarizeEvent({ ...d, event: ev }, name.replace(/\.action\.json$/, ""));
    const action = d.decision?.action || "";
    feedEvents.push({
      session_id: s.key,
      agent_name: d.route?.project || ev.project || ev.repo || "km-development",
      task_type: s.kind,
      at,
      label: action ? `${s.kind} · ${action}` : s.kind,
      body: s.summary,
      category: "archived",
    });
  }

  // sort orders newest first by first stage at
  const orderAt = (o) => {
    const extras = o.stages.flatMap((s) => [s.extra?.at, s.extra?.createdAt, s.extra?.event_t]);
    let best = 0;
    for (const v of extras) {
      if (typeof v === "string") {
        const t = new Date(v).getTime();
        if (!Number.isNaN(t)) best = Math.max(best, t);
      }
    }
    return best;
  };
  orders.sort((a, b) => orderAt(b) - orderAt(a) || String(a.id).localeCompare(String(b.id)));

  feedEvents.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
  const feedCap = 500;
  const feedOut = feedEvents.slice(0, feedCap);

  return {
    updated_at: new Date(maxMs || 0).toISOString(),
    loop_state: "idle",
    sessions: [],
    active: [],
    recent: [],
    orders,
    active_order_ids: [],
    action_needed: orders.map((o) => o.id),
    events_by_session: {},
    feed_events: feedOut,
    total_cost_usd: 0,
    pending_reviews: [],
    pending_review_count: 0,
    mode: "read-only",
    max_concurrency: 1,
    warnings: [
      "Read-only adapter over /home/mk/gh-hook: outbox/needs-cto + consumed + archived + state/results.jsonl. Control actions are disabled.",
      `Feed shows latest ${feedOut.length} of ${feedEvents.length} events. Cost data is unavailable; total_cost_usd is reported as 0.`,
    ],
  };
}

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

async function serveStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    res.end("method not allowed");
    return;
  }
  let rel = decodeURIComponent(pathname);
  if (rel === "/" || rel === "") rel = "/index.html";
  let target = path.normalize(path.join(DIST_DIR, rel));
  if (!target.startsWith(DIST_DIR + path.sep) && target !== DIST_DIR) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("forbidden");
    return;
  }
  let data;
  let st;
  try {
    st = await fs.stat(target);
    if (st.isDirectory()) {
      target = path.join(target, "index.html");
      st = await fs.stat(target);
    }
    data = await fs.readFile(target);
  } catch {
    // SPA fallback: non-API, non-asset paths -> index.html
    if (!path.extname(rel)) {
      try {
        target = path.join(DIST_DIR, "index.html");
        data = await fs.readFile(target);
        st = await fs.stat(target);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("not found");
        return;
      }
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
  }
  const ext = path.extname(target).toLowerCase();
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": data.length,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
  };
  res.writeHead(200, headers);
  res.end(req.method === "HEAD" ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const method = req.method || "GET";

    if (pathname === "/healthz") {
      const orders = await countNeedsCto();
      sendJson(res, 200, { ok: true, orders });
      return;
    }
    if (pathname === "/api/snapshot") {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "method not allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      const snap = await buildSnapshot();
      sendJson(res, 200, snap);
      return;
    }
    if (pathname === "/api/config") {
      if (method !== "GET" && method !== "HEAD") {
        sendJson(res, 405, { error: "method not allowed" }, { Allow: "GET, HEAD" });
        return;
      }
      sendJson(res, 200, {
        provider: "km-development",
        model: "read-only",
        mode: "read-only",
        task_types: ["check-failure", "issue-ready", "gate-blocked"],
      });
      return;
    }
    if (pathname === "/api/control") {
      sendJson(res, 405, { error: "read-only portal: control is disabled" }, { Allow: "GET" });
      return;
    }
    if (pathname === "/api/ws") {
      sendJson(res, 404, { error: "websocket not implemented; use HTTP polling" });
      return;
    }
    if (pathname.startsWith("/api/sessions/") && pathname.endsWith("/events")) {
      sendJson(res, 200, []);
      return;
    }
    if (pathname.startsWith("/api/reviews/") && pathname.endsWith("/diff")) {
      sendJson(res, 404, { error: "reviews not available in read-only adapter" });
      return;
    }
    if (pathname.startsWith("/api/")) {
      sendJson(res, 404, { error: "not found" });
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (err) {
    try {
      sendJson(res, 500, { error: "internal error", message: String(err && err.message ? err.message : err) });
    } catch {}
  }
});

server.listen(PORT, HOST, () => {
  console.log(`km-portal listening on http://${HOST}:${PORT} (root=${GH_ROOT}, dist=${DIST_DIR})`);
});
