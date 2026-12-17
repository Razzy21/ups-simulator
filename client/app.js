"use strict";
/* UPS client. No inline scripts or styles (strict CSP); all text goes in via textContent. */

const app = { scenarios: [], projects: [], myRuns: [], info: null, run: null, history: [], summary: null,
              frames: [], mode: "picker", tab: "overview", prev: null, notice: null, error: null,
              replayStep: 0, timer: null, setup: null, preview: null, advice: null, meta: null,
              selected: null, compareRuns: null };
let token = sessionStorage.getItem("upsToken") || "";

// ---------- helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else if (v === true) el.setAttribute(k, "");
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const svg = (tag, attrs) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  return el;
};
const sign = (n) => (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(Math.round(n * 100) / 100);
const cur = () => (app.run && app.run.project && app.run.project.currency) || "EUR";
const money = (x, c) => new Intl.NumberFormat("en-IE", { style: "currency", currency: c || cur(), maximumFractionDigits: 0 }).format(x);
const pct = (x) => (x == null ? "–" : x + "%");
const yesNo = (ok) => h("span", { class: "badge " + (ok ? "ok" : "critical") }, ok ? "✓ Yes" : "✗ No");
function bar(value, level) {
  const b = h("div", { class: "meter thin " + (level || "ok"), role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": value });
  const f = h("span"); f.style.width = Math.max(0, Math.min(100, value)) + "%"; b.append(f);
  return b;
}

// ---------- remembered runs (this browser only) ----------
function rememberedIds() {
  try { return JSON.parse(localStorage.getItem("upsRuns") || "[]").filter((x) => /^[0-9a-f]{32}$/.test(x)); }
  catch (_) { return []; }
}
function remember(runId) {
  try {
    const ids = [runId, ...rememberedIds().filter((x) => x !== runId)].slice(0, 20);
    localStorage.setItem("upsRuns", JSON.stringify(ids));
  } catch (_) { /* storage unavailable: the run still works, it just is not listed */ }
}
function forget(runId) {
  try {
    localStorage.setItem("upsRuns", JSON.stringify(rememberedIds().filter((x) => x !== runId)));
    localStorage.removeItem("upsRun:" + runId);
  } catch (_) { /* ignore */ }
}
// Backup of each run (scenario, settings and the actions taken). Free hosting can wipe the server's
// database when it sleeps or redeploys; runs are deterministic, so the backup rebuilds the same run.
function saveBackup(run) {
  if (!run || !run.actions) return;
  try {
    localStorage.setItem("upsRun:" + run.runId, JSON.stringify({ runId: run.runId, scenarioId: run.scenarioId,
      settings: run.settings, actions: run.actions, resetCount: run.resetCount }));
  } catch (_) { /* storage full or unavailable: the run still works */ }
}
function backupOf(runId) {
  try { return JSON.parse(localStorage.getItem("upsRun:" + runId) || "null"); } catch (_) { return null; }
}
async function restoreRun(runId) {
  const b = backupOf(runId);
  if (!b) return null;
  try { return await api("POST", "/runs/restore", b); } catch (_) { return null; }
}

async function api(method, path, body) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (token) headers["X-Access-Token"] = token;
  const res = await fetch("/api" + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch (_) { /* not JSON */ }
  if (res.status === 401) {
    const t = prompt("This server needs an access token:");
    if (t) { token = t; sessionStorage.setItem("upsToken", t); return api(method, path, body); }
  }
  if (!res.ok) {
    let msg = (data && data.error && data.error.message) || "Request failed (" + res.status + ")";
    const issues = data && data.error && data.error.details && data.error.details.issues;
    if (issues && issues.length) msg += " " + issues.map((i) => (i.path ? i.path + ": " : "") + i.message).join("; ");
    const err = new Error(msg);
    err.code = data && data.error && data.error.code;
    throw err;
  }
  return data;
}


// ---------- navigation (one page per job; the address bar holds the page) ----------
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
const runHash = (page) => `#/run/${app.run.runId}` + (page && page !== "play" ? "/" + page : "");
function parseHash() {
  const parts = (location.hash.replace(/^#\/?/, "") || "").split("/").filter(Boolean);
  if (!parts.length) return { name: "home" };
  if (parts[0] === "scenarios") return { name: "scenarios" };
  if (parts[0] === "my") return { name: "my" };
  if (parts[0] === "build") return { name: "build" };
  if (parts[0] === "privacy") return { name: "privacy" };
  if (parts[0] === "setup" && parts[1]) return { name: "setup", id: parts[1] };
  if (parts[0] === "run" && /^[0-9a-f]{32}$/.test(parts[1] || "")) return { name: "run", id: parts[1], page: parts[2] || "play" };
  return { name: "home" };
}
async function ensureRun(id) {
  if (app.run && app.run.runId === id) return;
  let run;
  try { run = await api("GET", "/runs/" + id); } catch (e) {
    if (e.code !== "run_not_found" || !(run = await restoreRun(id))) throw e;
  }
  app.info = await api("GET", "/scenarios/" + run.scenarioId);
  app.prev = null; app.run = null; app.advice = null; app.summary = null; app.history = []; app.notice = null;
  setRun(run);
  remember(id);
}
async function route() {
  const r = parseHash(), prev = app.route;
  if (prev && prev.name === "build" && r.name !== "build" && app.builder) {
    if (!confirm("Leave the builder? Unsaved changes are lost.")) { history.replaceState(null, "", "#/build"); return; }
    app.builder = null;
  }
  stopReplay();
  app.error = null;
  app.route = r;
  try {
    if (r.name === "home" || r.name === "my") await loadLists();
    if (r.name === "scenarios") app.scenarios = (await api("GET", "/scenarios")).scenarios;
    if (r.name === "build" && !app.builder) { openBuilder((await api("GET", "/scenario-tools/new-draft")).scenario, "new"); return; }
    if (r.name === "setup" && (!app.setup || app.setup.info.id !== r.id)) {
      const info = await api("GET", "/scenarios/" + r.id);
      app.setup = { info, values: { name: info.title, budget: info.project ? info.project.budget : null,
        deadlineDays: info.durationDays, qualityTarget: info.project ? info.project.qualityTarget : null,
        complexity: "medium", teamSize: info.project ? info.project.team.length : null } };
    }
    if (r.name === "run") {
      await ensureRun(r.id);
      const id = app.run.runId;
      if (r.page === "log" || r.page === "timeline") app.history = (await api("GET", `/runs/${id}/history`)).entries;
      if (r.page === "compare") await loadCompare();
      if (r.page === "play") await autoPreview();
      if (r.page === "advisor" && !app.advice) app.advice = await api("GET", `/runs/${id}/advice`);
      if (r.page === "report") {
        if (app.run.status === "complete") {
          app.summary = await api("GET", `/runs/${id}/summary`);
          if (!app.advice) app.advice = await api("GET", `/runs/${id}/advice`);
          app.history = (await api("GET", `/runs/${id}/history`)).entries;
        }
      }
      if (r.page === "replay") { app.frames = (await api("GET", `/runs/${id}/replay`)).frames; app.replayStep = 0; playReplay(); }
    }
  } catch (e) {
    app.error = e.message;
    if (e.code === "run_not_found" && r.id && !app.restoring) {
      // the server lost the run (e.g. it restarted): rebuild it from this browser's backup and try again
      app.restoring = true;
      const back = await restoreRun(r.id);
      if (back) { app.run = null; app.error = null; await route(); app.restoring = false; return; }
      app.restoring = false;
    }
    if (e.code === "run_not_found") { forget(r.id); app.run = null; app.route = { name: "my" }; try { await loadLists(); } catch (_) { /* ignore */ } }
  }
  render();
  window.scrollTo(0, 0);
}

// ---------- actions ----------
async function act(fn) {
  app.error = null;
  try { await fn(); } catch (e) {
    app.error = e.message;
    if (e.code === "run_not_found" && app.run) {
      const back = await restoreRun(app.run.runId);
      if (back) {
        app.error = null; app.run = back; saveBackup(back);
        app.notice = "The server had restarted, so your run was restored from this browser. Please try that again.";
        if (app.route && ["log", "timeline", "report"].includes(app.route.page)) { app.run = null; await route(); return; }
      } else { forget(app.run.runId); app.run = null; go("#/my"); return; }
    }
  }
  render();
}
function setRun(run) {
  app.prev = app.run ? Object.fromEntries(app.run.measures.map((m) => [m.id, m.value])) : null;
  app.run = run;
  app.preview = null;
  app.selected = null;
  saveBackup(run);
}
// Compare strategies automatically whenever a decision is waiting, so every option shows its forecast.
async function autoPreview() {
  const r = app.run;
  if (r && r.project && r.pendingDecision && !app.preview) {
    try { app.preview = (await api("GET", `/runs/${r.runId}/decisions/preview`)).options; } catch (_) { app.preview = null; }
  }
}
async function loadCompare() {
  const ids = rememberedIds();
  if (app.run && !ids.includes(app.run.runId)) ids.unshift(app.run.runId);
  const runs = (await api("GET", "/runs/compare?ids=" + ids.slice(0, 20).join(","))).runs;
  app.compareRuns = runs.filter((x) => x.scenarioId === app.run.scenarioId);
}
async function enterRun(run) {
  app.info = await api("GET", "/scenarios/" + run.scenarioId);
  app.prev = null; app.run = null; app.advice = null; app.summary = null; app.notice = null; app.compareRuns = null;
  setRun(run);
  remember(run.runId);
  go(runHash(run.status === "complete" ? "report" : "play"));
}
const start = (id) => act(async () => { await enterRun(await api("POST", "/runs", { scenarioId: id })); });
const startProject = (pid) => act(async () => { await enterRun(await api("POST", "/runs", { projectId: pid })); });
const resume = (rid) => go(`#/run/${rid}`);
const customise = (id) => go(`#/setup/${id}`);
function readSetup() {
  const v = {};
  const val = (id) => document.getElementById(id).value.trim();
  if (val("s-name")) v.name = val("s-name");
  for (const [id, key, int] of [["s-budget", "budget"], ["s-deadline", "deadlineDays", true], ["s-quality", "qualityTarget"], ["s-team", "teamSize", true]]) {
    const raw = val(id);
    if (raw !== "") v[key] = int ? parseInt(raw, 10) : Number(raw);
  }
  v.complexity = val("s-complexity");
  app.setup.values = { ...app.setup.values, ...v };
  return v;
}
const startCustom = () => act(async () => {
  const settings = readSetup();
  await enterRun(await api("POST", "/runs", { scenarioId: app.setup.info.id, settings }));
});
const saveProject = () => act(async () => {
  const settings = readSetup();
  const p = await api("POST", "/projects", { name: settings.name || app.setup.info.title, scenarioId: app.setup.info.id, settings });
  app.projects = (await api("GET", "/projects")).projects;
  await enterRun(await api("POST", "/runs", { projectId: p.projectId }));
});
const deleteProject = (pid) => {
  if (!confirm("Delete these saved settings? Runs already started are kept.")) return;
  act(async () => { await api("DELETE", "/projects/" + pid); app.projects = (await api("GET", "/projects")).projects; });
};
const advance = (body) => act(async () => {
  app.notice = null;
  setRun(await api("POST", `/runs/${app.run.runId}/advance`, body));
  await afterChange();
});
const rewind = (n, d) => {
  if (!confirm(`Go back to day ${d.day} and choose again for "${d.event}"?\n\nYou chose "${d.label}" last time. ` +
               "This run is kept, so you can compare both strategies afterwards.")) return;
  act(async () => {
    const run = await api("POST", `/runs/${app.run.runId}/rewind`, { decision: n });
    await enterRun(run);
    await autoPreview();
    app.notice = `You went back to day ${run.day}. Choose again: your earlier run is kept, and Compare strategies shows both.`;
  });
};
const decide = (pd, optionId) => act(async () => {
  setRun(await api("POST", `/runs/${app.run.runId}/decisions`, { eventId: pd.eventId, decisionId: pd.decisionId, optionId }));
  const last = app.run.feed[0];
  if (last && last.type === "decision") {
    const parts = last.effects.map((e) => `${e.label} ${sign(e.applied)}`).concat((last.impacts || []).map((i) => i.text));
    app.notice = `You chose "${last.optionLabel}": ` + parts.join(", ") + ".";
  }
  await afterChange();
});
const compare = () => act(async () => { app.preview = (await api("GET", `/runs/${app.run.runId}/decisions/preview`)).options; });
const loadAdvice = () => act(async () => { app.advice = await api("GET", `/runs/${app.run.runId}/advice`); });
async function afterChange() {
  app.advice = null; app.summary = null;
  await autoPreview();
  if (app.run.status === "complete") go(runHash("report"));
}
const resetRun = () => {
  if (!confirm("Reset this run? Your progress and log will be cleared.")) return;
  act(async () => { setRun(await api("POST", `/runs/${app.run.runId}/reset`)); app.prev = null; app.notice = null; app.advice = null; app.summary = null; go(runHash("play")); });
};
const showLog = () => go(runHash("log"));
const deleteRun = (rid, title) => {
  if (!confirm(`Delete the run "${title}"? This cannot be undone.`)) return;
  act(async () => {
    await api("DELETE", "/runs/" + rid);
    forget(rid);
    if (app.run && app.run.runId === rid) app.run = null;
    await loadLists();
  });
};
const startReplay = () => go(runHash("replay"));
function playReplay() {
  stopReplay();
  app.timer = setInterval(() => {
    if (app.replayStep >= app.frames.length - 1) { stopReplay(); render(); return; }
    app.replayStep++; render();
  }, 1600);
}
function stopReplay() { if (app.timer) { clearInterval(app.timer); app.timer = null; } }
function backToPicker() { app.builder = null; go("#/scenarios"); }
const setTab = (t) => go(runHash(t));

async function loadLists() {
  const ids = rememberedIds();
  const get = () => (ids.length ? api("GET", "/runs?ids=" + ids.join(",")) : Promise.resolve({ runs: [] }));
  let [projects, runs] = await Promise.all([api("GET", "/projects"), get()]);
  const known = new Set(runs.runs.map((r) => r.runId));
  const lost = ids.filter((id) => !known.has(id) && backupOf(id));
  if (lost.length) {
    for (const id of lost) await restoreRun(id);
    runs = await get();
  }
  app.projects = projects.projects;
  app.myRuns = runs.runs;
}

// ---------- components ----------
function measureCard(m, value, prevValue) {
  const frac = (value - m.min) / (m.max - m.min);
  const health = m.higherIsBetter ? frac : 1 - frac;
  const level = health >= 0.6 ? "ok" : health >= 0.35 ? "warning" : "critical";
  const diff = prevValue == null ? 0 : value - prevValue;
  const good = m.higherIsBetter ? diff > 0 : diff < 0;
  const meter = h("div", { class: "meter " + level, role: "progressbar", "aria-label": m.label,
                           "aria-valuemin": m.min, "aria-valuemax": m.max, "aria-valuenow": value });
  const fill = h("span"); fill.style.width = Math.round(health * 100) + "%"; meter.append(fill);
  return h("div", { class: "card" },
    h("div", { class: "mlabel" }, m.label),
    h("div", { class: "mvalue" }, Math.round(value * 10) / 10, " ",
      Math.abs(diff) >= 0.05 ? h("small", { class: good ? "up" : "down" }, (diff > 0 ? "▲ " : "▼ ") + sign(diff)) : null),
    meter,
    h("div", { class: "muted" }, level === "ok" ? "Healthy" : level === "warning" ? "Under pressure" : "Critical"));
}

function effectChips(effects, impacts) {
  return [
    ...effects.map((e) => h("span", { class: "chip " + (e.applied > 0 ? "pos" : e.applied < 0 ? "neg" : "") },
      `${e.label} ${sign(e.applied)}` + (e.applied !== e.delta ? ` (modeled ${sign(e.delta)}, limit reached)` : ""))),
    ...(impacts || []).map((i) => {
      const bad = (i.kind === "cost" && i.value > 0) || (i.kind === "delay" && i.value > 0) || i.kind === "absence" ||
                  (i.kind === "budget" && i.value < 0) || (i.kind === "resource" && i.value < 0);
      return h("span", { class: "chip real " + (bad ? "neg" : "pos") }, i.text);
    }),
  ];
}

function timeline(run) {
  const span = run.horizonDays || run.durationDays;
  const track = h("div", { class: "track" }, h("div", { class: "line" }));
  const nowEl = h("div", { class: "now", title: "Today" });
  nowEl.style.left = Math.min(100, (run.day / span) * 100) + "%";
  track.append(nowEl);
  if (run.project) {
    const dl = h("div", { class: "deadline", title: "Deadline" }, "Deadline");
    dl.style.left = (run.project.settings.deadlineDays / span) * 100 + "%";
    track.append(dl);
  }
  run.milestones.forEach((ms, i) => {
    const el = h("div", { class: "ms" + (ms.reached ? " reached" : "") + (i % 2 ? " alt" : "") }, h("i"), ms.label, h("br"), "Day " + ms.day);
    el.style.left = (ms.day / span) * 100 + "%";
    track.append(el);
  });
  decisionDays(run).forEach((d) => {
    const el = h("div", { class: "decmark", title: `Day ${d.day}: ${d.labels.join("; ")}` }, d.numbers.join(","));
    el.style.left = (d.day / span) * 100 + "%";
    track.append(el);
  });
  return track;
}
function decisionDays(run) {
  const byDay = {};
  for (const d of run.decisionDays || []) (byDay[d.day] = byDay[d.day] || []).push(d);
  return Object.entries(byDay).map(([day, ds]) => ({ day: Number(day), labels: ds.map((d) => d.label),
    numbers: ds.map((d) => d.number), items: ds }));
}

function lineChart(series, span, lines, label) {
  const W = 400, H = 120, pad = 6;
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": label });
  [0.25, 0.5, 0.75].forEach((f) => root.append(svg("line", { x1: 0, x2: W, y1: H * f, y2: H * f })));
  lines.forEach((ln, i) => {
    const pts = series.map((p, k) => {
      const v = ln.get(p, k);
      if (v == null) return null;
      const x = (ln.x ? ln.x(p, k) : p.day) / span * (W - 2 * pad) + pad;
      const y = H - pad - ((v - ln.min) / (ln.max - ln.min)) * (H - 2 * pad);
      return x.toFixed(1) + "," + Math.max(pad, y).toFixed(1);
    }).filter(Boolean).join(" ");
    root.append(svg("polyline", { points: pts, class: ln.cls || "l" + i }));
  });
  return root;
}

function chart(run) {
  const span = run.horizonDays || run.durationDays;
  const c = lineChart(run.series, span, run.measures.map((m) => ({ min: m.min, max: m.max, get: (p) => p.values[m.id] })), "Measures over time");
  c.setAttribute("viewBox", "0 -8 400 140");
  const step = span > 40 ? 10 : 5;
  for (let d = 0; d <= span; d += step) {
    const t = svg("text", { x: (d / span) * 388 + 6, y: 129, class: "ctick", "text-anchor": d === 0 ? "start" : "middle" }); t.textContent = "day " + d; c.append(t);
  }
  for (const d of decisionDays(run)) {
    const x = (d.day / span) * (400 - 12) + 6;
    c.append(svg("line", { x1: x, x2: x, y1: 0, y2: 120, class: "decline" }));
    const t = svg("text", { x, y: -2, class: "cdec", "text-anchor": "middle" }); t.textContent = "⚡" + d.numbers.join(","); c.append(t);
    const ti = svg("title"); ti.textContent = `Day ${d.day}: ${d.labels.join("; ")}`; t.append(ti);
  }
  return h("div", null, c,
    h("div", { class: "legend" }, run.measures.map((m, i) => h("span", { class: "k" + i }, m.label)), h("span", { class: "kd" }, "Your decisions")));
}

function timelineDetail(run) {
  const days = {};
  const add = (day, item) => (days[day] = days[day] || []).push(item);
  for (const ms of run.milestones) add(ms.day, { kind: "ms", ms });
  for (const e of app.history) add(e.day, { kind: e.type, e });
  const order = Object.keys(days).map(Number).sort((a, b) => a - b);
  const deadline = run.project ? run.project.settings.deadlineDays : null;
  const chips = (e) => {
    const out = [];
    for (const m of run.measures) {
      const a = e.measuresBefore && e.measuresBefore[m.id], b = e.measuresAfter && e.measuresAfter[m.id];
      if (a == null || b == null || Math.abs(b - a) < 0.05) continue;
      const good = m.higherIsBetter ? b > a : b < a;
      out.push(h("span", { class: "chip " + (good ? "pos" : "neg") }, `${m.label} ${Math.round(a)} → ${Math.round(b)}`));
    }
    for (const i of e.impacts || []) out.push(h("span", { class: "chip real" }, i.text));
    return out.length ? h("div", { class: "tchips" }, out) : null;
  };
  const item = (it) => {
    if (it.kind === "ms") {
      const reached = run.day >= it.ms.day;
      return h("div", { class: "titem ms" + (reached ? " reached" : "") }, h("span", { class: "ticon" }, "◆"),
        h("div", null, h("strong", null, "Milestone: " + it.ms.label), h("div", { class: "muted small" }, reached ? "Planned for this day" : "Planned, not reached yet")));
    }
    const e = it.e;
    if (e.type === "decision") {
      const dn = (run.decisionDays || []).find((x) => x.eventId === e.eventId && x.day === e.day);
      return h("div", { class: "titem dec" }, h("span", { class: "ticon" }, "⚡" + (dn ? dn.number : "")),
        h("div", { class: "grow" }, h("div", { class: "muted small" }, "Your decision · " + e.eventTitle),
          h("strong", { class: "tchoice" }, e.optionLabel), h("div", { class: "small" }, e.tradeoff), chips(e)),
        dn ? h("button", { class: "secondary small-btn", onclick: () => rewind(dn.number, dn) }, "↶ Choose again") : null);
    }
    return h("div", { class: "titem ev" + (e.causedBy ? " follow" : "") }, h("span", { class: "ticon" }, e.decisionRequired ? "!" : "●"),
      h("div", null, h("strong", null, e.title),
        e.causedBy ? h("span", { class: "badge warning tiny" }, `because of your day ${e.causedBy.day} choice`) : null,
        h("div", { class: "small muted" }, e.description), chips(e)));
  };
  return h("div", { class: "card" }, h("h2", null, "Day by day"),
    h("p", { class: "muted small" }, "Everything that happened, in order: events (●), events that needed a decision (!), your decisions (⚡) and the planned milestones (◆). Coloured chips show how each one moved the measures."),
    order.length ? h("div", { class: "tdetail" }, order.map((d) => h("div", { class: "tday" + (deadline && d > deadline ? " late" : "") },
      h("div", { class: "tdaynum" }, h("span", null, "DAY"), h("strong", null, d), deadline && d === deadline ? h("small", null, "deadline") : null),
      h("div", { class: "titems" }, days[d].map(item))))) : h("p", { class: "muted" }, "Nothing has happened yet."));
}

function assumptions() {
  if (!app.info) return null;
  return h("details", null, h("summary", null, "Scenario assumptions"),
    h("ul", null, app.info.assumptions.map((a) => h("li", null, a))));
}

function bestOptions(rows) {
  if (!rows || rows.length < 2) return {};
  const pick = (get, low) => rows.reduce((b, r) => ((low ? get(r) < get(b) : get(r) > get(b)) ? r : b), rows[0]).optionId;
  return { fast: pick((r) => r.forecast.finishDay, true), cheap: pick((r) => r.forecast.finalCost, true),
           chance: pick((r) => r.forecast.chances.success, false) };
}
function chanceLevel(x) { return x >= 60 ? "ok" : x >= 30 ? "warning" : "critical"; }
function previewTable() {
  if (!app.preview) return null;
  const rows = app.preview, best = bestOptions(rows);
  return h("div", { class: "preview" },
    h("h3", null, "Compare strategies side by side"),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Option", "Finish day", "Final cost", "Quality", "Health", "Chance of success"].map((c) => h("th", null, c)))),
      h("tbody", null, rows.map((r) => {
        const f = r.forecast;
        return h("tr", { class: r.optionId === app.selected ? "sel" : "" },
          h("td", null, h("strong", null, r.label)),
          h("td", { class: r.optionId === best.fast ? "good" : "" }, `Day ${f.finishDay}`, f.daysLate ? h("small", { class: "down" }, ` (${f.daysLate} late)`) : h("small", { class: "up" }, " on time")),
          h("td", { class: r.optionId === best.cheap ? "good" : "" }, money(f.finalCost), f.costOverrun ? h("small", { class: "down" }, ` (${money(f.costOverrun)} over)`) : null),
          h("td", null, f.quality == null ? "–" : `${f.quality} / ${f.qualityTarget}`),
          h("td", null, r.score + " / 100"),
          h("td", { class: r.optionId === best.chance ? "good" : "" }, h("span", { class: "chance " + chanceLevel(f.chances.success) }, f.chances.success + "%")));
      })))),
    h("p", { class: "muted small" }, "Chance of success = how often the project ends on time, within budget and at the quality target when the open risks are simulated many times. Forecasts assume nothing else goes wrong."));
}

function optionCard(pd, o, fc, best) {
  const on = app.selected === o.id;
  const f = fc && fc.forecast;
  const tags = [];
  if (best.chance === o.id) tags.push(h("span", { class: "otag ok" }, "Best chance"));
  if (best.fast === o.id) tags.push(h("span", { class: "otag" }, "Fastest"));
  if (best.cheap === o.id) tags.push(h("span", { class: "otag" }, "Cheapest"));
  const pickIt = () => { app.selected = o.id; render(); };
  return h("div", { class: "option" + (on ? " selected" : ""), role: "radio", "aria-checked": on ? "true" : "false", tabindex: 0,
                    onclick: pickIt, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickIt(); } } },
    h("div", { class: "ohead" }, h("span", { class: "radio", "aria-hidden": "true" }, on ? "✓" : ""), h("strong", null, o.label)),
    tags.length ? h("div", { class: "otags" }, tags) : null,
    h("p", null, o.tradeoff),
    f ? h("div", { class: "ostats" },
      h("div", { class: "ochance " + chanceLevel(f.chances.success) }, h("span", null, f.chances.success + "%"), h("small", null, "chance of success")),
      h("div", { class: "ofacts" },
        h("div", null, "Finish ", h("strong", { class: f.daysLate ? "down" : "up" }, "day " + f.finishDay), f.daysLate ? ` (${f.daysLate} late)` : " (on time)"),
        h("div", null, "Cost ", h("strong", { class: f.costOverrun ? "down" : "up" }, money(f.finalCost))),
        f.quality == null ? null : h("div", null, "Quality ", h("strong", { class: f.quality >= f.qualityTarget ? "up" : "down" }, f.quality), ` / ${f.qualityTarget}`)))
      : null);
}

function decisionPanel(pd) {
  const fc = app.preview ? Object.fromEntries(app.preview.map((x) => [x.optionId, x])) : {};
  const best = bestOptions(app.preview);
  const sel = pd.options.find((o) => o.id === app.selected);
  return h("div", { class: "card decision", id: "decision" },
    h("div", { class: "dhead" }, h("span", { class: "dday-big" }, "⚡ DAY " + app.run.day), h("h2", null, "Decision needed: ", pd.eventTitle)),
    h("p", null, pd.eventDescription),
    h("p", { class: "dprompt" }, pd.prompt),
    h("div", { class: "options", role: "radiogroup", "aria-label": pd.prompt }, pd.options.map((o) => optionCard(pd, o, fc[o.id], best))),
    h("div", { class: "confirmbar" + (sel ? " ready" : "") },
      sel ? [h("span", { class: "grow" }, "Your choice: ", h("strong", null, sel.label)),
             h("button", { class: "confirm", onclick: () => decide(pd, sel.id) }, "✔ Confirm this choice")]
          : h("span", { class: "muted" }, "Click an option to select it, then confirm.")),
    previewTable(),
    pd.queued ? h("p", { class: "muted" }, `${pd.queued} more decision(s) waiting after this one.`) : null);
}

// Decisions taken so far, each with a button to go back and choose again.
function decisionsSoFar(r, title) {
  const ds = r.decisionDays || [];
  if (!ds.length) return null;
  return h("div", { class: "card" }, h("h2", null, title || "Your decisions so far"),
    h("ol", { class: "dlist" }, ds.map((d) => h("li", null,
      h("span", { class: "day dday" }, "⚡ Day " + d.day),
      h("span", { class: "grow" }, h("span", { class: "muted small" }, d.event), h("br"), h("strong", null, d.label)),
      h("button", { class: "secondary small-btn", onclick: () => rewind(d.number, d), title: "Start a copy of this run from that day and choose again" }, "↶ Choose again")))),
    h("p", { class: "muted small" }, "Choose again starts a copy of this run from that day. This run stays as it is, so you can ",
      h("a", { href: runHash("compare") }, "compare the strategies"), "."));
}

function dominoChain(d) {
  if (!d) return null;
  const c = cur();
  const steps = [];
  if (d.tasks.length) {
    steps.push(h("div", { class: "dstep" }, h("span", { class: "mlabel" }, `${d.tasksMoved} task(s) moved`),
      d.tasks.slice(0, 3).map((t) => h("div", { class: "small" }, `${t.title}: day ${t.before} → ${t.after} `,
        h("span", { class: t.shift > 0 ? "down" : "up" }, `(${t.shift > 0 ? "+" : ""}${t.shift}d)`)))));
  }
  if (d.finishAfter !== d.finishBefore) {
    const late = d.finishAfter > d.deadline;
    steps.push(h("div", { class: "dstep " + (late ? "bad" : "") }, h("span", { class: "mlabel" }, "Finish"),
      h("div", null, `day ${d.finishBefore} → `, h("strong", { class: d.finishAfter > d.finishBefore ? "down" : "up" }, `day ${d.finishAfter}`)),
      h("div", { class: "small muted" }, late ? `after the deadline (day ${d.deadline})` : `deadline day ${d.deadline}`)));
  }
  const dc = d.costAfter - d.costBefore;
  if (Math.abs(dc) >= 1) {
    steps.push(h("div", { class: "dstep" }, h("span", { class: "mlabel" }, "Final cost"),
      h("div", null, h("strong", { class: dc > 0 ? "down" : "up" }, (dc > 0 ? "+" : "−") + money(Math.abs(dc), c))),
      h("div", { class: "small muted" }, `${money(d.costBefore, c)} → ${money(d.costAfter, c)}`)));
  }
  if (d.qualityBefore != null && d.qualityAfter != null && Math.abs(d.qualityAfter - d.qualityBefore) >= 0.5) {
    steps.push(h("div", { class: "dstep" }, h("span", { class: "mlabel" }, "Quality at the end"),
      h("div", null, `${d.qualityBefore} → `, h("strong", { class: d.qualityAfter < d.qualityBefore ? "down" : "up" }, d.qualityAfter))));
  }
  if (!steps.length) return null;
  const out = [];
  steps.forEach((st, i) => { if (i) out.push(h("span", { class: "darrow", "aria-hidden": "true" }, "→")); out.push(st); });
  return h("div", { class: "domino" }, h("div", { class: "dtitle" }, "Domino effect"), h("div", { class: "dchain" }, out));
}

function entryView(e) {
  if (e.type === "event") {
    return h("li", null, h("span", { class: "day" }, "Day " + e.day), h("strong", null, e.title),
      e.causedBy ? h("span", { class: "badge warning tiny" }, `because of your day ${e.causedBy.day} choice`) : null,
      h("div", null, e.description),
      e.causedBy ? h("div", { class: "muted small" }, `Follow-up of "${e.causedBy.optionLabel}" (${e.causedBy.eventTitle}).`) : null,
      dominoChain(e.domino),
      (e.effects.length || (e.impacts || []).length) ? h("div", null, effectChips(e.effects, e.impacts)) : null,
      e.bottleneck ? h("div", { class: "muted" }, "New bottleneck: " + e.bottleneck) : null,
      e.decisionRequired ? h("div", { class: "muted" }, "This needed a decision.") : null);
  }
  const dn = app.run && (app.run.decisionDays || []).find((x) => x.eventId === e.eventId && x.day === e.day);
  return h("li", { class: "decision-entry" }, h("span", { class: "day dday" }, "⚡ Day " + e.day + " · decision"), h("strong", null, "You decided: " + e.optionLabel),
    dn && app.route && app.route.page === "log" ? h("button", { class: "secondary small-btn noprint rewind-btn", onclick: () => rewind(dn.number, dn) }, "↶ Choose again") : null,
    h("div", { class: "muted" }, e.prompt),
    h("div", null, "Why it mattered: " + e.tradeoff),
    h("div", null, effectChips(e.effects, e.impacts)),
    dominoChain(e.domino),
    e.resolvedBottlenecks.length ? h("div", { class: "muted" }, "Resolved: " + e.resolvedBottlenecks.join(", ")) : null);
}

function stat(label, value, sub, level) {
  return h("div", { class: "stat " + (level || "") }, h("div", { class: "mlabel" }, label), h("div", { class: "svalue" }, value),
    sub ? h("div", { class: "muted small" }, sub) : null);
}

function forecastCard(p) {
  const f = p.forecast, k = p.kpis;
  const ch = f.chances;
  const lvl = (ok) => (ok ? "ok" : "critical");
  return h("div", { class: "card" }, h("h2", null, f.final ? "Outcome" : "Forecast if nothing else goes wrong"),
    h("div", { class: "stats" },
      stat("Finish", "Day " + f.finishDay, `Deadline day ${f.deadlineDay}` + (f.daysLate ? ` · ${f.daysLate} late` : "") + ` · plan day ${k.plannedFinishDay}`, lvl(!f.daysLate)),
      stat("Final cost", money(f.finalCost), `Budget ${money(f.budget)}`, lvl(!f.costOverrun)),
      f.quality == null ? null : stat("Quality", f.quality, `Target ${f.qualityTarget}`, lvl(f.quality >= f.qualityTarget)),
      stat("Chance of success", ch.success + "%", `On time ${ch.onTime}% · budget ${ch.withinBudget}% · quality ${ch.quality}%`,
        ch.success >= 60 ? "ok" : ch.success >= 30 ? "warning" : "critical"),
      stat("Progress", k.progress + "%", `Planned ${k.plannedProgress}% · ${k.tasksDone}/${k.tasksTotal} tasks`,
        k.progress + 5 >= k.plannedProgress ? "ok" : "warning")));
}

// ---------- tabs ----------
function gantt(r) {
  const p = r.project, tasks = p.tasks;
  const endOf = (t) => t.finish || t.forecastFinish || t.plannedFinish || r.day;
  const span = Math.max(p.settings.deadlineDays, r.day, ...tasks.map(endOf), ...tasks.map((t) => t.plannedFinish || 0)) + 1;
  const L = 250, W = 1000, RH = 40, top = 40, H = top + tasks.length * RH + 10;
  const x = (day) => L + (day / span) * (W - L - 10);
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, class: "gantt", role: "img", "aria-label": "Gantt chart of tasks" });
  for (let d = 0; d <= span; d += span > 40 ? 10 : 5) {
    root.append(svg("line", { x1: x(d), x2: x(d), y1: top - 8, y2: H, class: "grid" }));
    const t = svg("text", { x: x(d), y: top - 14, class: "tick", "text-anchor": "middle" }); t.textContent = "day " + d; root.append(t);
  }
  const row = Object.fromEntries(tasks.map((t, i) => [t.id, i]));
  const yOf = (i) => top + i * RH;
  tasks.forEach((t, i) => {                         // dependency lines first, so bars sit on top
    for (const dep of t.dependsOn) {
      const dt = tasks[row[dep]];
      const x1 = x(endOf(dt)), y1 = yOf(row[dep]) + RH / 2, s0 = t.start || t.forecastStart || t.plannedStart || 1;
      const x2 = x(s0 - 1), y2 = yOf(i) + RH / 2;
      root.append(svg("path", { d: `M${x1} ${y1} H${Math.max(x1 + 4, x2 - 6)} V${y2} H${x2}`, class: "dep" + (t.critical && dt.critical ? " crit" : "") }));
    }
  });
  tasks.forEach((t, i) => {
    const y = yOf(i);
    if (i % 2 === 0) root.append(svg("rect", { x: 0, y, width: W, height: RH, class: "stripe" }));
    const label = svg("text", { x: 8, y: y + 16, class: "tlabel" + (t.critical && t.status !== "done" ? " crit" : "") });
    label.textContent = (t.title.length > 32 ? t.title.slice(0, 31) + "…" : t.title);
    root.append(label);
    const who = svg("text", { x: 8, y: y + 31, class: "towner" });
    who.textContent = "👤 " + t.assigneeName + (t.reassigned ? " (reassigned)" : "");
    root.append(who);
    if (t.plannedStart && t.plannedFinish) {
      root.append(svg("rect", { x: x(t.plannedStart - 1), y: y + 6, width: Math.max(2, x(t.plannedFinish) - x(t.plannedStart - 1)), height: RH - 12, rx: 4, class: "planned" }));
    }
    const s0 = t.start || t.forecastStart, e0 = endOf(t);
    if (s0 && e0) {
      const bx = x(s0 - 1), bw = Math.max(3, x(e0) - bx);
      const cls = "bar" + (t.critical && t.status !== "done" ? " crit" : "") + (t.status === "done" ? " done" : "");
      root.append(svg("rect", { x: bx, y: y + 9, width: bw, height: RH - 18, rx: 3, class: cls + " future" }));
      root.append(svg("rect", { x: bx, y: y + 9, width: bw * Math.min(1, t.progress / 100), height: RH - 18, rx: 3, class: cls }));
      if (t.plannedFinish && e0 > t.plannedFinish) {
        const lt = svg("text", { x: x(e0) + 4, y: y + RH / 2 + 4, class: "late" }); lt.textContent = `+${e0 - t.plannedFinish}d`; root.append(lt);
      }
    }
  });
  const vline = (day, cls, text) => {
    root.append(svg("line", { x1: x(day), x2: x(day), y1: top - 6, y2: H, class: cls }));
    if (text) {
      const nearEnd = x(day) > W - 80;
      const tt = svg("text", { x: x(day) + (nearEnd ? -3 : 3), y: top - 2, class: cls + "-t", "text-anchor": nearEnd ? "end" : "start" });
      tt.textContent = text; root.append(tt);
    }
  };
  vline(p.settings.deadlineDays, "deadline", "DEADLINE");
  if (r.day) vline(r.day, "today", "TODAY");
  for (const d of decisionDays(r)) {
    root.append(svg("line", { x1: x(d.day), x2: x(d.day), y1: top - 6, y2: H, class: "decision" }));
    const m = svg("text", { x: x(d.day), y: top - 26, class: "decision-t", "text-anchor": "middle" }); m.textContent = "⚡" + d.numbers.join(","); root.append(m);
    const ti = svg("title"); ti.textContent = `Your decision on day ${d.day}: ${d.labels.join("; ")}`; m.append(ti);
  }
  const ds = r.decisionDays || [];
  return h("div", { class: "card" }, h("h2", null, "Gantt chart"),
    h("div", { class: "scroll" }, root),
    h("div", { class: "legend" },
      h("span", { class: "kplan" }, "Plan"), h("span", { class: "kdone" }, "Done"), h("span", { class: "kfut" }, "Forecast"),
      h("span", { class: "kcrit" }, "Critical path"), h("span", { class: "kd" }, "Your decisions"), h("span", { class: "kb" }, "Deadline")),
    ds.length ? h("div", { class: "gkey" }, h("div", { class: "mlabel" }, "Decisions on the chart"),
      h("ol", { class: "gkeylist" }, ds.map((d) => h("li", null, h("span", { class: "gnum" }, "⚡" + d.number),
        h("span", { class: "day dday" }, "Day " + d.day), h("span", { class: "muted" }, d.event + " → "), h("strong", null, d.label))))) : null,
    h("p", { class: "muted small" }, "Each row is a task, with the person responsible (👤) under its name. The dashed box is the original plan; the coloured bar is when the task really ran (green = done) or is now expected to run (faded). Thin lines show which task waits for which. Red +Nd = finished N days later than planned. A delay on the critical path (amber) pushes the finish day."));
}

function tasksTab(p) {
  const order = { active: 0, slowed: 1, blocked: 2, waiting: 3, ready: 4, pending: 5, done: 6 };
  const label = { active: "In progress", slowed: "Slowed", blocked: "Blocked", waiting: "Waiting for people", ready: "Ready", pending: "Waiting on others", done: "Done" };
  const lvl = { active: "ok", slowed: "warning", blocked: "critical", waiting: "warning", ready: "", pending: "", done: "ok" };
  const names = Object.fromEntries(p.tasks.map((t) => [t.id, t.title]));
  const tasks = [...p.tasks].sort((a, b) => order[a.status] - order[b.status]);
  const lateBy = (t) => {
    const end = t.finish || t.forecastFinish;
    if (!end || !t.plannedFinish) return h("span", { class: "muted" }, "–");
    const dl = end - t.plannedFinish;
    const txt = dl > 0 ? `${dl} day(s) late` : dl < 0 ? `${-dl} day(s) early` : "on time";
    return h("span", { class: dl > 0 ? "down" : "up" }, txt + (t.finish ? "" : " (expected)"));
  };
  return h("div", { class: "card" }, h("h2", null, "Tasks and dependencies"),
    h("p", { class: "lead small" }, "Every piece of work in the project, who does it, how far it is, and which tasks must finish before it can start."),
    h("details", { class: "howto" }, h("summary", null, "How to read this table"),
      h("ul", { class: "bullets" },
        h("li", null, h("strong", null, "Progress: "), "days of work done out of the days needed. If a task needs more work than planned, it says \"Grew from X to Y days\"."),
        h("li", null, h("strong", null, "Status: "), "Done; In progress; Slowed (not enough equipment); Blocked (material missing); Waiting for people (the owner is busy or away); Waiting on others (an earlier task is not finished); Ready (can start)."),
        h("li", null, h("strong", null, "Depends on: "), "the tasks that must be finished first. If one of them is late, this task starts late too: that is the domino effect."),
        h("li", null, h("strong", null, "Planned finish / Finished: "), "the day in the original plan, and the day it really finished (or is expected to). Red means later than planned, green means on time or early."),
        h("li", null, h("strong", null, "Critical path: "), "the chain of tasks that sets the finish date. A day lost there is a day lost for the whole project."))),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Task", "Owner", "Progress", "Status", "Depends on", "Planned finish", "Finished", "Vs plan"].map((c) => h("th", null, c)))),
      h("tbody", null, tasks.map((t) => h("tr", { class: t.critical ? "crit" : "" },
        h("td", null, h("strong", null, t.title), t.critical ? h("span", { class: "badge warning tiny" }, "critical path") : null,
          t.effort > t.plannedEffort + 0.01 ? h("div", { class: "muted small" }, `Grew from ${t.plannedEffort} to ${t.effort} days`) : null),
        h("td", null, t.assigneeName, t.reassigned ? h("div", { class: "muted small" }, "reassigned") : null),
        h("td", { class: "w-progress" }, bar(t.progress, t.status === "blocked" ? "critical" : "ok"), h("small", null, `${t.done} / ${t.effort} days`)),
        h("td", null, h("span", { class: "badge " + lvl[t.status] }, label[t.status])),
        h("td", null, t.dependsOn.length ? t.dependsOn.map((d) => names[d]).join(", ") : "–"),
        h("td", null, t.plannedFinish ? "Day " + t.plannedFinish : "–"),
        h("td", null, t.finish ? h("span", { class: t.plannedFinish && t.finish > t.plannedFinish ? "down" : "up" }, "Day " + t.finish)
          : t.forecastFinish ? h("span", { class: "muted" }, "~Day " + t.forecastFinish) : "–"),
        h("td", null, lateBy(t))))))),
    h("p", { class: "muted small" }, "~Day = expected finish if nothing else goes wrong."));
}

function teamTab(p) {
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Team"),
      h("div", { class: "scroll" }, h("table", { class: "data" },
        h("thead", null, h("tr", null, ["Name", "Role", "Daily cost", "Ready tasks", "Status", "Utilisation", "Days overloaded", "Days away"].map((c) => h("th", null, c)))),
        h("tbody", null, p.team.map((m) => h("tr", null,
          h("td", null, h("strong", null, m.name), m.temporary ? h("span", { class: "badge tiny" }, m.onPayroll ? `temporary to day ${m.until}` : "left") : null),
          h("td", null, m.role),
          h("td", null, money(m.dailyCost)),
          h("td", null, m.openTasks),
          h("td", null, m.absent ? h("span", { class: "badge critical" }, `Away to day ${m.absentUntil}`)
            : m.overloaded ? h("span", { class: "badge warning" }, "Overloaded") : h("span", { class: "badge ok" }, "Available")),
          h("td", null, pct(m.utilisation)),
          h("td", null, m.overloadDays),
          h("td", null, m.absentDays))))))),
    p.resources.length ? resourcesCard(p) : null);
}

function resourceStatus(r) {
  const waiting = r.usedBy.filter((u) => u.status === "not started");
  if (r.shortage) return [h("span", { class: "badge critical" }, "Shortage"), h("div", { class: "small down" }, `${r.waitingTasks.length} task(s) held up today`)];
  if (r.kind === "material") {
    const need = waiting.reduce((a, u) => a + u.quantity, 0);
    if (!waiting.length) return [h("span", { class: "badge ok" }, "All delivered"), h("div", { class: "small muted" }, r.available ? `${r.available} ${r.unit} spare` : "Everything needed is used up, as planned")];
    if (r.available < need) return [h("span", { class: "badge warning" }, "Not enough"), h("div", { class: "small muted" }, `${need} needed later, ${r.available} in stock`)];
    return [h("span", { class: "badge ok" }, "Enough"), h("div", { class: "small muted" }, `${need} of ${r.available} still to be used`)];
  }
  return [h("span", { class: "badge ok" }, r.inUse ? "In use" : "Free"), h("div", { class: "small muted" }, `${r.available - r.inUse} of ${r.available} free today`)];
}
function resourcesCard(p) {
  const st = { done: "done", started: "in progress", "not started": "not started" };
  return h("div", { class: "card" }, h("h2", null, "Equipment and materials"),
    h("p", { class: "lead small" }, "The things the tasks need besides people. There are two kinds:"),
    h("div", { class: "grid two kinds" },
      h("div", { class: "kind" }, h("strong", null, "🔧 Equipment (reused)"), h("p", { class: "small" }, "Cranes, scaffolding, test rigs… One unit can serve one task at a time and comes back afterwards. If two tasks need it on the same day, one of them is slowed down.")),
      h("div", { class: "kind" }, h("strong", null, "📦 Material (used up)"), h("p", { class: "small" }, "Beams, benches, parts… taken from the stock when a task starts and never returned. If there is not enough in stock, the task cannot start until a delivery arrives."))),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Resource", "Kind", "At the start", "Left now", "In use today", "Needed by", "Status", "Days short"].map((c) => h("th", null, c)))),
      h("tbody", null, p.resources.map((r) => h("tr", null,
        h("td", null, h("strong", null, r.label)),
        h("td", null, r.kind === "equipment" ? "🔧 equipment" : "📦 material"),
        h("td", null, `${r.initial} ${r.unit}`),
        h("td", null, `${r.available} ${r.unit}`),
        h("td", null, r.kind === "equipment" ? `${r.inUse} of ${r.available}` : h("span", { class: "muted" }, "not reused")),
        h("td", null, r.usedBy.length ? h("ul", { class: "plain compact usedby" }, r.usedBy.map((u) => h("li", null,
          `${u.task} (${u.quantity})`, " ", h("span", { class: "muted small" }, "· " + st[u.status])))) : "–"),
        h("td", null, resourceStatus(r)),
        h("td", null, r.shortageDays ? h("span", { class: "down" }, r.shortageDays) : "0")))))),
    h("p", { class: "muted small" }, "At the start = the stock on day 0. Left now = what is still in stock today (for material, 0 is normal once every task that needed it has started). Days short = days on which a task was slowed or stopped because this resource ran short."));
}

function budgetTab(run) {
  const p = run.project, f = p.finance, k = p.kpis;
  const span = run.horizonDays;
  const maxSpend = Math.max(f.budget, p.forecast.finalCost, ...p.plan.spent) * 1.05;
  const planSeries = p.plan.spent.map((v, d) => ({ day: d, v }));
  const root = lineChart(run.series, span, [
    { min: 0, max: maxSpend, get: (pt) => pt.spent, cls: "l0" },
  ], "Spending over time");
  const plan = lineChart(planSeries, span, [{ min: 0, max: maxSpend, get: (pt) => pt.v, cls: "l3" }], "Planned spending");
  for (const node of [...plan.querySelectorAll("polyline")]) root.append(node);
  const y = 120 - 6 - (f.budget / maxSpend) * (120 - 12);
  root.append(svg("line", { x1: 0, x2: 400, y1: y, y2: y, class: "budgetline" }));
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Budget"),
      h("div", { class: "stats" },
        stat("Budget", money(f.budget), f.budget !== f.originalBudget ? `Was ${money(f.originalBudget)}` : null),
        stat("Spent", money(f.spent), `Salaries ${money(f.labour)} · unplanned ${money(f.unplanned)}`, f.overBudget ? "critical" : ""),
        stat("Planned to date", money(k.plannedSpentToDate), "What the plan expected by today"),
        stat("Remaining", money(f.remaining), `Burn ${money(f.dailyBurn)} a day`, f.remaining < 0 ? "critical" : ""),
        stat("Forecast at completion", money(p.forecast.finalCost), p.forecast.costOverrun ? `${money(p.forecast.costOverrun)} over` : "Within budget",
          p.forecast.costOverrun ? "critical" : "ok")),
      root,
      h("div", { class: "legend" }, h("span", { class: "k0" }, "Actual spend"), h("span", { class: "k3" }, "Planned spend"), h("span", { class: "kb" }, "Budget"))),
    h("div", { class: "card" }, h("h2", null, "Performance (earned value)"),
      h("div", { class: "stats" },
        stat("Schedule index (SPI)", k.spi == null ? "–" : k.spi, "Above 1 = ahead of plan", k.spi == null ? "" : k.spi >= 1 ? "ok" : k.spi >= 0.9 ? "warning" : "critical"),
        stat("Cost index (CPI)", k.cpi == null ? "–" : k.cpi, "Above 1 = under cost", k.cpi == null ? "" : k.cpi >= 1 ? "ok" : k.cpi >= 0.9 ? "warning" : "critical"),
        stat("Earned value", money(k.earnedValue), "Budget × % of work done"),
        stat("Productivity", k.productivity, "1.0 = normal; falls when morale is low", k.productivity >= 1 ? "ok" : "warning"),
        stat("Team utilisation", pct(k.utilisation), "Share of paid time spent on tasks"))),
    h("div", { class: "card" }, h("h2", null, "Unplanned costs and budget changes"),
      f.ledger.length ? h("ul", { class: "plain" }, f.ledger.map((l) => h("li", null, h("span", { class: "day" }, "Day " + l.day),
        h("strong", { class: l.amount > 0 ? "down" : "up" }, money(l.amount)), " ", l.note)))
        : h("p", { class: "muted" }, "No unplanned costs yet.")));
}

function risksTab(p) {
  const statusLvl = { open: "warning", materialised: "critical", "did not occur": "ok" };
  return h("div", { class: "card" }, h("h2", null, "Risk register"),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Risk", "Category", "Likelihood", "Impact", "Score", "Status", "Mitigation"].map((c) => h("th", null, c)))),
      h("tbody", null, p.risks.map((r) => h("tr", null,
        h("td", null, h("strong", null, r.title), r.event ? h("div", { class: "muted small" }, `Day ${r.materialisedDay}: ${r.event}`) : null),
        h("td", null, r.category),
        h("td", null, r.likelihood + " / 5"), h("td", null, r.impact + " / 5"),
        h("td", null, h("span", { class: "badge " + (r.level === "high" ? "critical" : r.level === "medium" ? "warning" : "ok") }, `${r.score} ${r.level}`)),
        h("td", null, h("span", { class: "badge " + statusLvl[r.status] }, r.status)),
        h("td", { class: "small" }, r.mitigation)))))),
    h("p", { class: "muted" }, "Score = likelihood × impact (1–25). Open risks feed into the chance of success."));
}

function adviceView(a) {
  if (!a) return h("p", { class: "muted" }, "Loading advice...");
  const list = (title, items, cls) => items.length ? h("div", null, h("h3", null, title), h("ul", { class: "bullets " + (cls || "") }, items.map((x) => h("li", null, x)))) : null;
  return h("div", null,
    h("p", { class: "lead" }, a.headline),
    list("Why", a.explanation),
    list("Predictions", a.predictions),
    a.recommendations.length ? h("div", null, h("h3", null, "Recommendations"),
      h("ul", { class: "plain" }, a.recommendations.map((r) => h("li", null,
        h("span", { class: "badge " + (r.priority === "high" ? "critical" : r.priority === "medium" ? "warning" : "ok") }, r.priority), " ",
        h("strong", null, r.title), h("div", null, r.detail))))) : null,
    h("div", { class: "grid two" },
      h("div", null, list("Strengths", a.strengths, "good")),
      h("div", null, list("Weaknesses", a.weaknesses, "bad"))),
    a.decisionReview.length ? h("div", null, h("h3", null, "Decision review"),
      h("ul", { class: "plain" }, a.decisionReview.map((d) => h("li", null,
        h("span", { class: "day" }, "Day " + d.day), h("strong", null, d.event + ": " + d.chosen), " ",
        d.better ? h("span", { class: "badge warning" }, "Better option existed") : h("span", { class: "badge ok" }, "Good call"),
        h("div", { class: "muted" }, d.comment))))) : null,
    h("p", { class: "muted small" }, a.method));
}

// ---------- screens ----------
const TYPE_LABEL = { software: "Software", hardware: "Hardware", infrastructure: "Infrastructure", other: "Other" };
const link = (href, label, cls) => h("a", { class: "btnlink " + (cls || ""), href }, label);

// ---------- sidebar ----------
const RUN_ICONS = { play: "▶", tasks: "☰", team: "👥", budget: "€", risks: "⚠", timeline: "⏱", log: "≣", compare: "⇄", advisor: "✦", report: "🏁" };
function sideBar() {
  const r = app.route || { name: "home" };
  const item = (href, icon, label, on) => h("a", { href, class: "slink" + (on ? " on" : ""), "aria-current": on ? "page" : null },
    h("span", { class: "sicon", "aria-hidden": "true" }, icon), label);
  const inRun = r.name === "run" && app.run;
  return [
    h("a", { class: "brand", href: "#/", title: "Home" }, h("span", { class: "mark" }, "UPS"),
      h("span", { class: "bname" }, h("strong", null, "UPS"), h("small", null, "Universal Project Simulator"))),
    h("nav", { class: "snav", "aria-label": "Main" },
      item("#/", "◈", "Home", r.name === "home"),
      item("#/scenarios", "▦", "Scenarios", r.name === "scenarios" || r.name === "setup"),
      item("#/build", "✚", "Build your own", r.name === "build"),
      item("#/my", "⟲", "My runs", r.name === "my")),
    inRun ? h("div", { class: "sgroup" },
      h("div", { class: "slabel" }, "Current run"),
      h("div", { class: "srun" }, h("strong", null, app.run.project ? app.run.project.name : app.run.title),
        h("span", { class: "muted small" }, app.run.status === "complete" ? "Finished" : `Day ${app.run.day}`)),
      h("nav", { class: "snav sub", "aria-label": "Run pages" }, runPages(app.run).map(([id, label]) =>
        item(runHash(id), RUN_ICONS[id] || "•", label.replace(/^[^A-Za-z]+/, ""), r.page === id)))) :
      (app.run ? h("div", { class: "sgroup" }, h("div", { class: "slabel" }, "Current run"),
        item(runHash("play"), "▶", app.run.project ? app.run.project.name : app.run.title, false)) : null),
    h("div", { class: "sfoot" },
      h("a", { class: "btnlink newproj", href: "#/build" }, "+ New project"),
      item("#/privacy", "🔒", "Privacy & data", r.name === "privacy"),
      themeButton(),
      h("div", { class: "team" }, "ECE Team G5.1")),
  ];
}

function currentTheme() { return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"; }
function themeButton() {
  const light = currentTheme() === "light";
  return h("button", { class: "ghost slink themebtn", "aria-pressed": light ? "true" : "false",
    title: "Switch between the dark and the light colours. Light works better on projectors.",
    onclick: () => {
      const t = currentTheme() === "light" ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", t);
      try { localStorage.setItem("upsTheme", t); } catch (_) { /* not saved, still switched */ }
      render();
    } },
    h("span", { class: "sicon", "aria-hidden": "true" }, light ? "☾" : "☀"), light ? "Dark mode" : "Light mode");
}

// ---------- home ----------
function homeScreen() {
  const recent = app.myRuns.slice(0, 3);
  return h("div", null,
    h("section", { class: "hero" },
      h("div", { class: "kicker" }, "Universal Project Simulator"),
      h("h2", null, "Run any project ", h("span", { class: "grad" }, "before it runs you.")),
      h("p", null, "Pick a ready-made scenario or bring your own project. Move time forward, handle surprises, make decisions, and see how they change the schedule, budget, quality and team."),
      h("div", { class: "row" },
        link("#/scenarios", "Play a scenario", "big"),
        link("#/build", "Bring your own project", "secondary big"),
        h("button", { class: "ghost", onclick: importScenario }, "Import a JSON file")),
      h("div", { class: "steps" },
        [["1", "Choose a project", "A ready-made scenario, or build your own in 7 steps."],
         ["2", "Move time, make decisions", "Events happen. Compare the options, then choose."],
         ["3", "See the outcome", "On time? Within budget? The advisor explains why."]].map(([n, t, d]) =>
          h("div", { class: "step" }, h("span", { class: "num" }, n), h("div", null, h("strong", null, t), h("span", null, d)))))),
    recent.length ? h("div", { class: "card" }, h("h2", null, "Continue where you left off"),
      h("ul", { class: "plain" }, recent.map(runRow)),
      app.myRuns.length > 3 ? link("#/my", `See all ${app.myRuns.length} runs →`, "ghost") : null) : null);
}
function runRow(r) {
  return h("li", { class: "row" },
    h("span", { class: "grow" }, h("strong", null, r.title), " ",
      h("span", { class: "badge " + (r.status === "complete" ? "ok" : "") }, r.status === "complete" ? "finished" : "day " + r.day),
      h("span", { class: "muted small" }, `  health ${r.score}/100`)),
    link(`#/run/${r.runId}` + (r.status === "complete" ? "/report" : ""), r.status === "complete" ? "View report" : "Continue", r.status === "complete" ? "secondary" : ""),
    app.route && app.route.name === "my" ? h("button", { class: "danger small-btn", onclick: () => deleteRun(r.runId, r.title) }, "Delete") : null);
}

// ---------- scenarios ----------
function scenariosScreen() {
  return h("div", null,
    h("div", { class: "section-head" },
      h("h2", null, "Scenarios"),
      h("p", null, `${app.scenarios.length} projects ready to simulate · `, h("a", { href: "#/build" }, "or build your own"))),
    h("div", { class: "grid three" }, app.scenarios.map((s) => h("div", { class: "card scenario" },
      h("span", { class: "typechip " + (s.projectType || "other") }, (s.custom ? "Custom · " : "") + (TYPE_LABEL[s.projectType] || "Scenario")),
      h("h2", null, s.title), h("p", null, s.description),
      h("div", { class: "facts" },
        h("span", { class: "fact" }, s.durationDays + " days"),
        s.budget ? h("span", { class: "fact" }, money(s.budget, "EUR")) : null,
        s.teamSize ? h("span", { class: "fact" }, "team of " + s.teamSize) : null),
      h("div", { class: "card-actions" },
        h("button", { onclick: () => start(s.id) }, "Play"),
        s.budget ? link(`#/setup/${s.id}`, "Adjust settings", "secondary") : null,
        h("details", { class: "more" }, h("summary", null, "More"),
          h("div", { class: "more-menu" },
            s.custom ? h("button", { class: "ghost", onclick: () => editScenario(s.id) }, "Edit this project") : null,
            h("button", { class: "ghost", onclick: () => templateScenario(s.id) }, "Use as a template"),
            h("button", { class: "ghost", onclick: () => exportScenario(s.id) }, "Download JSON"),
            s.custom ? h("button", { class: "ghost danger", onclick: () => deleteScenario(s.id, s.title) }, "Delete") : null)))))));
}

// ---------- my runs ----------
function myScreen() {
  return h("div", null,
    h("div", { class: "section-head" }, h("h2", null, "My runs"), h("p", null, "Runs started in this browser")),
    h("div", { class: "card" }, app.myRuns.length ? h("ul", { class: "plain" }, app.myRuns.map(runRow))
      : h("p", { class: "muted" }, "No runs yet. ", h("a", { href: "#/scenarios" }, "Pick a scenario"), " to start one.")),
    app.projects.length ? h("div", { class: "card" }, h("h2", null, "Saved settings"),
      h("ul", { class: "plain" }, app.projects.map((p) => h("li", { class: "row" },
        h("span", { class: "grow" }, h("strong", null, p.name), h("span", { class: "muted small" },
          `  ${p.scenarioTitle || p.scenarioId}` + (p.settings.budget ? ` · ${money(p.settings.budget, "EUR")}` : "") +
          (p.settings.deadlineDays ? ` · ${p.settings.deadlineDays} days` : "") + ` · ${p.settings.complexity || "medium"} complexity`)),
        h("button", { onclick: () => startProject(p.projectId) }, "Start"),
        h("button", { class: "danger small-btn", onclick: () => deleteProject(p.projectId) }, "Delete"))))) : null);
}

function setupScreen() {
  const { info, values: v } = app.setup, p = info.project;
  const field = (id, label, input, hint) => h("label", { class: "field", for: id }, h("span", { class: "mlabel" }, label), input,
    hint ? h("span", { class: "muted small" }, hint) : null);
  const num = (id, value, min, max, step) => h("input", { id, type: "number", value: value ?? "", min, max, step: step || 1, inputmode: "numeric" });
  const roles = {};
  p.team.forEach((m) => { roles[m.role] = (roles[m.role] || 0) + 1; });
  return h("div", null,
    h("div", { class: "bar" }, h("h2", { class: "grow" }, "Create a project: " + info.title),
      h("a", { class: "btnlink secondary", href: "#/scenarios" }, "Back to scenarios")),
    h("div", { class: "card" }, h("h2", null, "Project settings"),
      h("p", null, info.description),
      h("div", { class: "form" },
        field("s-name", "Project name", h("input", { id: "s-name", type: "text", maxlength: 80, value: v.name || "" })),
        field("s-budget", "Budget (EUR)", num("s-budget", v.budget, 1000, 100000000, 500), `Scenario default ${money(p.budget, p.currency)}`),
        field("s-deadline", "Deadline (days)", num("s-deadline", v.deadlineDays, 1, 365), `Events happen over ${info.durationDays} days`),
        field("s-quality", "Quality target (0–100)", num("s-quality", v.qualityTarget, 0, 100), "Compared with the Quality measure at the end"),
        field("s-team", "Team size", num("s-team", v.teamSize, 1, 30), `Default ${p.team.length}. Fewer people: tasks are reassigned. More: generalists are added.`),
        field("s-complexity", "Complexity", h("select", { id: "s-complexity" },
          ["low", "medium", "high"].map((c) => h("option", { value: c, selected: c === (v.complexity || "medium") }, c[0].toUpperCase() + c.slice(1)))),
          "Low: 20% less work and unplanned cost. High: 25% more.")),
      h("div", { class: "bar" },
        h("button", { onclick: startCustom }, "Start project"),
        h("button", { class: "secondary", onclick: saveProject }, "Save project and start"))),
    h("div", { class: "grid two" },
      h("div", { class: "card" }, h("h2", null, `Plan: ${p.tasks.length} tasks`),
        h("ul", { class: "plain compact" }, p.tasks.map((t) => h("li", null, h("strong", null, t.title), h("span", { class: "muted" },
          `  ${t.effortDays} days` + (t.dependsOn.length ? ` · after ${t.dependsOn.map((d) => p.tasks.find((x) => x.id === d).title).join(", ")}` : "")))))),
      h("div", { class: "card" }, h("h2", null, `Team of ${p.team.length}`),
        h("ul", { class: "plain compact" }, p.team.map((m) => h("li", null, h("strong", null, m.name), h("span", { class: "muted" }, `  ${m.role} · ${money(m.dailyCost, p.currency)}/day`)))),
        p.resources.length ? h("p", { class: "muted" }, "Resources: " + p.resources.map((r) => `${r.label} (${r.quantity} ${r.unit})`).join(", ")) : null)),
    h("div", { class: "card" }, h("h2", null, "Known risks"),
      h("ul", { class: "plain compact" }, p.risks.map((r) => h("li", null, h("strong", null, r.title),
        h("span", { class: "muted" }, `  likelihood ${r.likelihood}/5, impact ${r.impact}/5 — ${r.mitigation}`))))));
}

function guideBanner(r) {
  const pd = r.pendingDecision, p = r.project;
  const f = p && p.forecast;
  const next = h("button", { onclick: () => advance({ untilNextEvent: true }) }, "Next event ▸");
  let cls = "guide", icon, title, sub, actions;
  if (pd) {
    cls += " alert"; icon = "⚡"; title = "Decision needed: " + pd.eventTitle;
    sub = "Time is paused. " + (p ? "Each option shows its forecast and chance of success. " : "") + "Select an option, then confirm it.";
    if (!app.route || app.route.page !== "play") { actions = [h("a", { class: "btnlink", href: runHash("play") }, "Go to decision")]; }
    actions = actions || [h("button", { onclick: () => { const el = document.querySelector(".card.decision"); if (el) el.scrollIntoView({ behavior: "smooth" }); } }, "Go to decision")];
  } else if (r.status === "complete") {
    cls += " done"; icon = "🏁"; title = "Project finished on day " + r.day;
    sub = "See the final evaluation and what could have been done better.";
    actions = [h("a", { class: "btnlink", href: runHash("report") }, "View final report")];
  } else if (r.day === 0) {
    icon = "▶"; title = "Your project is ready. The clock is stopped on day 0.";
    sub = "Click Next event to start: time runs until something happens and you have to react.";
    actions = [next];
  } else if (f && f.chances.success < 40) {
    cls += " alert"; icon = "⚠"; title = `Day ${r.day}: only ${f.chances.success}% chance of full success`;
    sub = "Open the Advisor page for what to do differently, then keep going.";
    actions = [h("a", { class: "btnlink secondary", href: runHash("advisor") }, "Ask the advisor"), next];
  } else {
    icon = "⏱"; title = `Day ${r.day}: keep going`;
    sub = f ? `Forecast: finish on day ${f.finishDay} (deadline ${f.deadlineDay}), ${f.chances.success}% chance of full success.` : "Next event jumps to the next surprise.";
    actions = [next];
  }
  return h("div", { class: cls, role: "status" }, h("span", { class: "gicon", "aria-hidden": "true" }, icon),
    h("div", { class: "gtext" }, h("div", { class: "gtitle" }, title), h("div", { class: "gsub" }, sub)), ...actions);
}


// ---------- inside a run ----------
function runPages(r) {
  const pages = [["play", "▶ Play"]];
  if (r.project) pages.push(["tasks", "Tasks"], ["team", "Team"], ["budget", "Budget"], ["risks", "Risks"]);
  pages.push(["timeline", "Timeline"], ["log", "Log"], ["compare", "Compare strategies"], ["advisor", "Advisor"]);
  if (r.status === "complete") pages.push(["report", "🏁 Report"]);
  return pages;
}
function runScreen() {
  const r = app.run, page = app.route.page, p = r.project, blocked = r.status !== "running";
  const bodies = {
    play: playPage, tasks: () => h("div", null, gantt(r), tasksTab(p)), team: () => teamTab(p), budget: () => budgetTab(r), risks: () => risksTab(p),
    timeline: timelinePage, log: logPage, compare: comparePage, advisor: advisorPage, report: reportPage, replay: replayScreen,
  };
  const body = (p || !["tasks", "team", "budget", "risks"].includes(page)) && bodies[page] ? bodies[page](r) : playPage(r);
  return h("div", null,
    h("div", { class: "bar runbar" },
      h("h2", { class: "grow" }, p ? p.name : r.title),
      h("div", { class: "daybox" + (p && r.day > p.settings.deadlineDays ? " over" : "") },
        h("span", { class: "dlabel" }, "DAY"), h("strong", null, r.day),
        h("span", { class: "dsub" }, p ? (r.day > p.settings.deadlineDays ? `${r.day - p.settings.deadlineDays} past deadline` : `deadline day ${p.settings.deadlineDays}`) : `of ${r.durationDays}`)),
      p ? h("div", { class: "chancebox " + chanceLevel(p.forecast.chances.success), title: "Chance of finishing on time, within budget and at the quality target" },
        h("strong", null, p.forecast.final ? (p.forecast.chances.success ? "✓" : "✗") : p.forecast.chances.success + "%"),
        h("span", { class: "dsub" }, p.forecast.final ? (p.forecast.chances.success ? "succeeded" : "missed a target") : "chance of success")) : null,
      h("button", { disabled: blocked, onclick: () => advance({ untilNextEvent: true }), title: "Run time until the next event" }, "Next event ▸"),
      h("button", { class: "secondary", disabled: blocked, onclick: () => advance({ days: 1 }) }, "+1 day"),
      h("button", { class: "secondary", disabled: blocked, onclick: () => advance({ days: 7 }) }, "+7 days"),
      h("button", { class: "danger small-btn", onclick: resetRun }, "Reset")),
    body);
}
function playPage(r) {
  const p = r.project, latest = r.feed[0];
  return h("div", null,
    app.notice ? h("div", { class: "notice" }, app.notice) : null,
    guideBanner(r),
    r.pendingDecision ? decisionPanel(r.pendingDecision) : null,
    p ? forecastCard(p) : h("div", { class: "card" }, h("h2", null, "Project status"),
      h("span", { class: "big" }, r.projectStatus.score), " ", h("span", { class: "badge " + r.projectStatus.rating.split(" ")[0] }, r.projectStatus.rating)),
    h("div", { class: "grid measures" }, r.measures.map((m) => measureCard(m, m.value, app.prev && app.prev[m.id]))),
    decisionsSoFar(r),
    latest && !r.pendingDecision ? h("div", { class: "card" }, h("h2", null, "Latest"),
      h("ul", { class: "plain" }, entryView(latest)), link(runHash("log"), "Full log →", "ghost")) : null);
}
function timelinePage(r) {
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Timeline"),
      h("p", { class: "muted small" }, "Top: the planned milestones, today and the deadline; the numbered ⚡ markers are your decisions. Bottom: how the four measures changed each day. Hover a ⚡ to see the choice."),
      timeline(r), chart(r)),
    timelineDetail(r),
    h("div", { class: "grid two" },
      h("div", { class: "card" }, h("h2", null, "Bottlenecks"),
        r.bottlenecks.length ? h("ul", { class: "plain" }, r.bottlenecks.map((b) => h("li", null,
          b.label, " ", h("span", { class: "badge " + (b.source === "measure" || b.source === "resource" ? "critical" : "warning") },
            b.source === "event" ? "since day " + b.sinceDay : b.source)))) : h("p", { class: "muted" }, "None right now.")),
      h("div", { class: "card" }, h("h2", null, "Health"),
        h("span", { class: "big" }, r.projectStatus.score), " ", h("span", { class: "badge " + r.projectStatus.rating.split(" ")[0] }, r.projectStatus.rating),
        h("p", { class: "muted" }, "Overall health from 0 to 100, the average of the four measures."))),
    h("div", { class: "card" }, assumptions()));
}
function comparePage(r) {
  const runs = app.compareRuns || [];
  const c = cur();
  const best = (get, low) => runs.length > 1 ? runs.reduce((b, x) => ((low ? get(x) < get(b) : get(x) > get(b)) ? x : b), runs[0]).runId : null;
  const fast = best((x) => x.forecast.finishDay, true), cheap = best((x) => x.forecast.finalCost, true),
        likely = best((x) => x.forecast.chances.success, false);
  const maxD = Math.max(0, ...runs.map((x) => x.decisions.length));
  const col = (x, i) => h("th", { class: x.runId === r.runId ? "thisrun" : "" },
    h("div", null, `Strategy ${i + 1}`), h("div", { class: "muted small" }, x.runId === r.runId ? "this run" : x.status === "complete" ? "finished" : "day " + x.day),
    x.runId === r.runId ? null : h("a", { class: "small", href: `#/run/${x.runId}` + (x.status === "complete" ? "/report" : "") }, "open"));
  const cell = (x, content, good) => h("td", { class: (x.runId === r.runId ? "thisrun " : "") + (good ? "good" : "") }, content);
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Compare strategies"),
      h("p", null, "Every run of ", h("strong", null, app.info ? app.info.title : r.title), " started in this browser, side by side: which option you chose at each decision, and where it led."),
      runs.length < 2 ? h("div", { class: "notice" }, "Only one strategy so far. Go back to a decision (",
        h("a", { href: runHash("log") }, "Log"), " or ", h("a", { href: runHash("play") }, "Play"),
        " page → ↶ Choose again) or play this scenario again, then come back here.") : null,
      runs.length ? h("div", { class: "scroll" }, h("table", { class: "data compare" },
        h("thead", null, h("tr", null, h("th", null, ""), runs.map(col))),
        h("tbody", null,
          Array.from({ length: maxD }, (_, k) => h("tr", null, h("th", { class: "rowh" }, `⚡ Decision ${k + 1}`,
            h("div", { class: "muted small" }, (runs.find((x) => x.decisions[k]) || { decisions: [] }).decisions[k].event)),
            runs.map((x) => cell(x, x.decisions[k] ? [h("strong", null, x.decisions[k].option), h("div", { class: "muted small" }, "day " + x.decisions[k].day)]
              : h("span", { class: "muted" }, "not reached"))))),
          h("tr", { class: "sep" }, h("th", { class: "rowh" }, "Finish day"), runs.map((x) => cell(x,
            [h("strong", null, "Day " + x.forecast.finishDay), x.forecast.daysLate ? h("span", { class: "down small" }, ` ${x.forecast.daysLate} late`) : h("span", { class: "up small" }, " on time")], x.runId === fast))),
          h("tr", null, h("th", { class: "rowh" }, "Final cost"), runs.map((x) => cell(x,
            [h("strong", null, money(x.forecast.finalCost, c)), x.forecast.costOverrun ? h("span", { class: "down small" }, ` ${money(x.forecast.costOverrun, c)} over`) : null], x.runId === cheap))),
          h("tr", null, h("th", { class: "rowh" }, "Quality"), runs.map((x) => cell(x,
            x.forecast.quality == null ? "–" : [h("strong", { class: x.forecast.quality >= x.forecast.qualityTarget ? "up" : "down" }, x.forecast.quality), ` / ${x.forecast.qualityTarget}`]))),
          h("tr", null, h("th", { class: "rowh" }, "Health"), runs.map((x) => cell(x, x.score + " / 100"))),
          h("tr", null, h("th", { class: "rowh" }, "Chance of success"), runs.map((x) => cell(x,
            h("span", { class: "chance " + chanceLevel(x.forecast.chances.success) }, x.forecast.final ? (x.forecast.chances.success ? "✓ succeeded" : "✗ missed") : x.forecast.chances.success + "%"), x.runId === likely)))))) : null,
      h("p", { class: "muted small" }, "Green = best among these strategies. For runs still in progress, the finish day, cost and chance are forecasts.")),
    decisionsSoFar(r, "Try another strategy from this run"));
}
function logPage() {
  return h("div", { class: "card" }, h("h2", null, "Run log: what happened and why"),
    app.history.length ? h("ul", { class: "plain" }, app.history.map(entryView)) : h("p", { class: "muted" }, "No events or decisions yet."),
    app.history.length ? h("button", { class: "secondary", onclick: startReplay }, "Replay the run") : null);
}
function advisorPage() {
  return h("div", { class: "card" }, h("h2", null, "Advisor"), adviceView(app.advice),
    h("button", { class: "secondary", onclick: loadAdvice }, "Refresh advice"));
}
function printHeader(r) {
  return h("div", { class: "printonly printhead" },
    h("div", null, h("strong", null, "UPS · Universal Project Simulator"), " · ECE Team G5.1"),
    h("h1", null, "Final report: " + (r.project ? r.project.name : r.title)),
    h("div", { class: "muted" }, `${app.info ? app.info.title : r.title} · generated ${new Date().toLocaleString()}`),
    h("div", { class: "muted small" }, "Training simulator, not a forecast. Outcomes illustrate trade-offs under the scenario's stated assumptions."));
}
function reportPage(r) {
  if (r.status !== "complete" || !app.summary) {
    return h("div", { class: "card" }, h("h2", null, "Final report"),
      h("p", null, "The report appears when the project finishes."), link(runHash("play"), "Back to the game"));
  }
  const s = app.summary;
  return h("div", { class: "report" },
    printHeader(r),
    s.evaluation ? evaluationCard(s.evaluation) : null,
    h("div", { class: "grid two" },
      h("div", { class: "card" }, h("h2", null, "Overall"),
        h("span", { class: "big" }, s.overallScore), " ", h("span", { class: "badge " + s.rating.split(" ")[0] }, s.rating),
        h("p", null, `Strongest: ${s.best}. Weakest: ${s.worst}.`),
        h("p", { class: "muted" }, `${s.daysElapsed} days, ${s.eventsFired} events, ${s.decisionsMade} decisions.`)),
      h("div", { class: "card" }, h("h2", null, "Why it turned out this way"),
        app.advice ? h("p", { class: "lead" }, app.advice.headline) : null,
        link(runHash("advisor"), "Read the advisor's full review →", "secondary"))),
    h("div", { class: "grid measures" }, s.measures.map((m) => h("div", { class: "card" },
      h("div", { class: "mlabel" }, m.label),
      h("div", { class: "mvalue" }, m.startValue, " → ", m.value),
      h("span", { class: "badge " + m.level }, m.level)))),
    h("div", { class: "bar noprint" },
      h("button", { onclick: () => window.print(), title: "Opens the print window: choose 'Save as PDF'" }, "⬇ Download PDF report"),
      h("button", { class: "secondary", onclick: startReplay }, "Replay"),
      h("button", { class: "danger", onclick: resetRun }, "Reset and play again"),
      link("#/scenarios", "Choose another scenario", "secondary")),
    h("div", { class: "printonly" },
      app.advice ? h("div", { class: "card" }, h("h2", null, "Advisor's review"), adviceView(app.advice)) : null,
      app.history.length ? h("div", { class: "card" }, h("h2", null, "What happened, day by day"), h("ul", { class: "plain" }, app.history.map(entryView))) : null));
}

function evaluationCard(ev) {
  const c = cur();
  return h("div", { class: "card" }, h("h2", null, "Final evaluation"),
    h("table", { class: "data eval" }, h("tbody", null,
      h("tr", null, h("td", null, "Did the project finish on time?"), h("td", null, yesNo(ev.onTime)),
        h("td", null, `Finished day ${ev.finishDay}, deadline day ${ev.deadlineDay}` + (ev.daysLate ? ` (${ev.daysLate} late)` : ""))),
      h("tr", null, h("td", null, "Did it stay within budget?"), h("td", null, yesNo(ev.withinBudget)),
        h("td", null, `${money(ev.finalCost, c)} of ${money(ev.budget, c)}` + (ev.costOverrun ? ` (${money(ev.costOverrun, c)} over)` : ""))),
      h("tr", null, h("td", null, "Was the expected quality achieved?"), h("td", null, yesNo(ev.qualityMet)),
        h("td", null, ev.quality == null ? "No quality measure" : `Quality ${ev.quality}, target ${ev.qualityTarget}`)),
      h("tr", null, h("td", null, "What risks materialised?"), h("td", null, h("span", { class: "badge " + (ev.risksMaterialised.length ? "warning" : "ok") }, ev.risksMaterialised.length)),
        h("td", null, ev.risksMaterialised.length ? ev.risksMaterialised.map((r) => `${r.title} (day ${r.day})`).join("; ") : "None")))));
}

function replayScreen() {
  const f = app.frames[app.replayStep], r = app.run, last = app.replayStep >= app.frames.length - 1;
  return h("div", null,
    h("div", { class: "bar" }, h("h2", { class: "grow" }, "Replay: " + r.title),
      h("span", { class: "badge" }, `Step ${app.replayStep} / ${app.frames.length - 1}`),
      h("button", { class: "secondary", disabled: app.replayStep === 0, onclick: () => { stopReplay(); app.replayStep--; render(); } }, "Back"),
      app.timer ? h("button", { onclick: () => { stopReplay(); render(); } }, "Pause")
                : h("button", { onclick: () => { if (last) app.replayStep = 0; playReplay(); render(); } }, last ? "Restart" : "Play"),
      h("button", { class: "secondary", disabled: last, onclick: () => { stopReplay(); app.replayStep++; render(); } }, "Next"),
      h("a", { class: "btnlink secondary", href: runHash(r.status === "complete" ? "report" : "play") }, "Exit replay")),
    h("div", { class: "card" }, h("h2", null, `Day ${f.day}: ${f.label}`),
      f.entry ? h("ul", { class: "plain" }, entryView(f.entry)) : h("p", { class: "muted" }, "Where the project began.")),
    h("div", { class: "grid measures" }, r.measures.map((m) => {
      const prevFrame = app.frames[Math.max(0, app.replayStep - 1)];
      return measureCard(m, f.measures[m.id], prevFrame.measures[m.id]);
    })));
}

// ---------- privacy & data ----------
function privacyScreen() {
  const r = (app.meta && app.meta.retention) || {};
  const days = r.runExpiresAfterMinutes ? Math.round(r.runExpiresAfterMinutes / 1440) : null;
  const sec = (title, items) => h("div", { class: "card" }, h("h2", null, title), h("ul", { class: "bullets" }, items.map((x) => h("li", null, x))));
  return h("div", null,
    h("div", { class: "section-head" }, h("h2", null, "Privacy & data"), h("p", null, "Plain-language summary for students and teachers")),
    h("div", { class: "notice" }, "UPS is a training simulator, not a forecast. Results show trade-offs under each scenario's assumptions; they do not predict real projects."),
    h("div", { class: "grid two" },
      sec("What we do not collect", [
        "No accounts, no names, no email addresses, no passwords.",
        "No advertising, analytics or tracking cookies.",
        "Runs are anonymous: each one is identified only by a long random code."]),
      sec("What the server stores", [
        `Your runs: the scenario, the settings you chose and the list of actions you took. ${r.persistent ? "They are saved in a database file on the server." : "They are kept in the server's memory only."}`,
        days ? `A run is deleted after ${days} day(s) without activity, when you delete it, or ${r.persistent ? "when you press Delete on My runs" : "when the server restarts"}.` : "Runs are deleted after a period without activity, or when you delete them.",
        `At most ${r.maxStoredRuns || 500} runs are kept; the oldest are removed first.`,
        "Saved settings and custom projects you build: kept until someone deletes them."]),
      sec("What stays in your browser", [
        "A list of the run codes started in this browser, so My runs can show them. Clearing your browser data removes this list.",
        "A backup of each of those runs (the scenario, your settings and the choices you made), so a run can be rebuilt if the server loses it after a restart.",
        "If the server needs an access code, it is kept only until you close the tab."]),
      sec("What is shared with other users", [
        "Custom projects and saved settings are visible to everyone using this server, and anyone can edit or delete them.",
        "Runs are private to whoever has their code (the link). Do not share a run link you want to keep private.",
        "Please do not type personal information (real names, phone numbers, health data) into project names or descriptions."])),
    h("div", { class: "card" }, h("h2", null, "Deleting your data"),
      h("p", null, "Go to ", h("a", { href: "#/my" }, "My runs"), " and press Delete on any run. Custom projects can be deleted from their card on the Scenarios page (More → Delete)."),
      h("p", { class: "muted small" }, "If UPS is hosted on a free plan, the server may also wipe saved runs and custom projects whenever it restarts. Full details: docs/DATA_RETENTION.md in the project repository.")));
}

// ---------- render ----------
function render() {
  const root = document.getElementById("app");
  const r = app.route || { name: "home" };
  const parts = [];
  if (app.error) parts.push(h("div", { class: "error", role: "alert" }, app.error));
  if (r.name === "build" && app.builder) parts.push(builderScreen());
  else if (r.name === "setup" && app.setup) parts.push(setupScreen());
  else if (r.name === "scenarios") parts.push(scenariosScreen());
  else if (r.name === "my") parts.push(myScreen());
  else if (r.name === "privacy") parts.push(privacyScreen());
  else if (r.name === "run" && app.run) parts.push(runScreen());
  else parts.push(homeScreen());
  root.replaceChildren(...parts);
  const side = document.getElementById("side");
  if (side) side.replaceChildren(...sideBar().filter(Boolean));
}

async function init() {
  window.addEventListener("hashchange", route);
  try {
    const [list, meta] = await Promise.all([api("GET", "/scenarios"), api("GET", "/meta")]);
    app.scenarios = list.scenarios;
    app.meta = meta;
    const r = meta.retention;
    const days = Math.round(r.runExpiresAfterMinutes / 1440);
    document.getElementById("foot").textContent = r.persistent
      ? `Data: runs are anonymous and saved in a database on the server; deleted after ${days >= 1 ? days + " day(s)" : r.runExpiresAfterMinutes + " minutes"} without activity, or when deleted. This browser remembers which runs are yours.`
      : `Data: runs are anonymous and kept in server memory only; deleted after ${r.runExpiresAfterMinutes} minutes of inactivity, on reset of the server, or when deleted.`;
  } catch (e) { app.error = e.message; }
  await route();
}
init();
