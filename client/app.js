"use strict";
/* UPS client. No inline scripts or styles (strict CSP); all text goes in via textContent. */

const app = { scenarios: [], projects: [], myRuns: [], info: null, run: null, history: [], summary: null,
              frames: [], mode: "picker", tab: "overview", prev: null, notice: null, error: null,
              replayStep: 0, timer: null, setup: null, preview: null, advice: null, meta: null };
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
  try { localStorage.setItem("upsRuns", JSON.stringify(rememberedIds().filter((x) => x !== runId))); } catch (_) { /* ignore */ }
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
  if (parts[0] === "setup" && parts[1]) return { name: "setup", id: parts[1] };
  if (parts[0] === "run" && /^[0-9a-f]{32}$/.test(parts[1] || "")) return { name: "run", id: parts[1], page: parts[2] || "play" };
  return { name: "home" };
}
async function ensureRun(id) {
  if (app.run && app.run.runId === id) return;
  const run = await api("GET", "/runs/" + id);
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
      if (r.page === "log") app.history = (await api("GET", `/runs/${id}/history`)).entries;
      if (r.page === "advisor" && !app.advice) app.advice = await api("GET", `/runs/${id}/advice`);
      if (r.page === "report") {
        if (app.run.status === "complete") {
          app.summary = await api("GET", `/runs/${id}/summary`);
          if (!app.advice) app.advice = await api("GET", `/runs/${id}/advice`);
        }
      }
      if (r.page === "replay") { app.frames = (await api("GET", `/runs/${id}/replay`)).frames; app.replayStep = 0; playReplay(); }
    }
  } catch (e) {
    app.error = e.message;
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
    if (e.code === "run_not_found") { if (app.run) forget(app.run.runId); app.run = null; go("#/my"); return; }
  }
  render();
}
function setRun(run) {
  app.prev = app.run ? Object.fromEntries(app.run.measures.map((m) => [m.id, m.value])) : null;
  app.run = run;
  app.preview = null;
}
async function enterRun(run) {
  app.info = await api("GET", "/scenarios/" + run.scenarioId);
  app.prev = null; app.run = null; app.advice = null; app.summary = null; app.notice = null;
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
  if (app.run.status === "complete") go(runHash("report"));
}
const resetRun = () => {
  if (!confirm("Reset this run? Your progress and log will be cleared.")) return;
  act(async () => { setRun(await api("POST", `/runs/${app.run.runId}/reset`)); app.prev = null; app.notice = null; app.advice = null; app.summary = null; go(runHash("play")); });
};
const showLog = () => go(runHash("log"));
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
  const [projects, runs] = await Promise.all([api("GET", "/projects"),
    ids.length ? api("GET", "/runs?ids=" + ids.join(",")) : Promise.resolve({ runs: [] })]);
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
  return track;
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
  return h("div", null,
    lineChart(run.series, span, run.measures.map((m) => ({ min: m.min, max: m.max, get: (p) => p.values[m.id] })), "Measures over time"),
    h("div", { class: "legend" }, run.measures.map((m, i) => h("span", { class: "k" + i }, m.label))));
}

function assumptions() {
  if (!app.info) return null;
  return h("details", null, h("summary", null, "Scenario assumptions"),
    h("ul", null, app.info.assumptions.map((a) => h("li", null, a))));
}

function previewTable(pd) {
  if (!app.preview) return null;
  const rows = app.preview;
  const best = (key, low) => rows.reduce((b, r) => (low ? r.forecast[key] < b.forecast[key] : r.forecast[key] > b.forecast[key]) ? r : b, rows[0]).optionId;
  const fast = best("finishDay", true), cheap = best("finalCost", true);
  return h("div", { class: "preview" },
    h("h3", null, "Compare strategies: what the simulator expects after each option"),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Option", "Finish day", "Final cost", "Quality", "Health", "Chance of success"].map((c) => h("th", null, c)))),
      h("tbody", null, rows.map((r) => {
        const f = r.forecast;
        return h("tr", null,
          h("td", null, h("strong", null, r.label)),
          h("td", { class: r.optionId === fast ? "good" : "" }, `${f.finishDay}`, f.daysLate ? h("small", { class: "down" }, ` (${f.daysLate} late)`) : null),
          h("td", { class: r.optionId === cheap ? "good" : "" }, money(f.finalCost), f.costOverrun ? h("small", { class: "down" }, " over") : null),
          h("td", null, f.quality == null ? "–" : `${f.quality} / ${f.qualityTarget}`),
          h("td", null, r.score),
          h("td", null, h("strong", null, f.chances.success + "%")));
      })))),
    h("p", { class: "muted" }, "Forecasts assume nothing else goes wrong. Chances include the risks still open."));
}

function decisionPanel(pd) {
  return h("div", { class: "card decision" },
    h("h2", null, "Decision needed: ", pd.eventTitle),
    h("p", null, pd.eventDescription),
    h("p", null, h("strong", null, pd.prompt)),
    h("div", { class: "options" }, pd.options.map((o) => h("div", { class: "option" },
      h("strong", null, o.label), h("p", null, o.tradeoff),
      h("button", { onclick: () => decide(pd, o.id) }, "Choose this")))),
    app.run.project ? (app.preview ? previewTable(pd)
      : h("p", null, h("button", { class: "secondary", onclick: compare }, "Compare strategies"),
          h("span", { class: "muted" }, "  See the forecast for each option before you choose."))) : null,
    pd.queued ? h("p", { class: "muted" }, `${pd.queued} more decision(s) waiting after this one.`) : null);
}

function entryView(e) {
  if (e.type === "event") {
    return h("li", null, h("span", { class: "day" }, "Day " + e.day), h("strong", null, e.title),
      h("div", null, e.description),
      (e.effects.length || (e.impacts || []).length) ? h("div", null, effectChips(e.effects, e.impacts)) : null,
      e.bottleneck ? h("div", { class: "muted" }, "New bottleneck: " + e.bottleneck) : null,
      e.decisionRequired ? h("div", { class: "muted" }, "This needed a decision.") : null);
  }
  return h("li", null, h("span", { class: "day" }, "Day " + e.day), h("strong", null, "You decided: " + e.optionLabel),
    h("div", { class: "muted" }, e.prompt),
    h("div", null, "Why it mattered: " + e.tradeoff),
    h("div", null, effectChips(e.effects, e.impacts)),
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
function tasksTab(p) {
  const order = { active: 0, slowed: 1, blocked: 2, waiting: 3, ready: 4, pending: 5, done: 6 };
  const label = { active: "In progress", slowed: "Slowed", blocked: "Blocked", waiting: "Waiting for people", ready: "Ready", pending: "Waiting on others", done: "Done" };
  const lvl = { active: "ok", slowed: "warning", blocked: "critical", waiting: "warning", ready: "", pending: "", done: "ok" };
  const names = Object.fromEntries(p.tasks.map((t) => [t.id, t.title]));
  const tasks = [...p.tasks].sort((a, b) => order[a.status] - order[b.status]);
  return h("div", { class: "card" }, h("h2", null, "Tasks and dependencies"),
    h("div", { class: "scroll" }, h("table", { class: "data" },
      h("thead", null, h("tr", null, ["Task", "Owner", "Progress", "Status", "Depends on", "Planned finish", "Finished"].map((c) => h("th", null, c)))),
      h("tbody", null, tasks.map((t) => h("tr", { class: t.critical ? "crit" : "" },
        h("td", null, h("strong", null, t.title), t.critical ? h("span", { class: "badge warning tiny" }, "critical path") : null,
          t.effort > t.plannedEffort + 0.01 ? h("div", { class: "muted small" }, `Grew from ${t.plannedEffort} to ${t.effort} days`) : null),
        h("td", null, t.assigneeName, t.reassigned ? h("div", { class: "muted small" }, "reassigned") : null),
        h("td", { class: "w-progress" }, bar(t.progress, t.status === "blocked" ? "critical" : "ok"), h("small", null, `${t.done} / ${t.effort} days`)),
        h("td", null, h("span", { class: "badge " + lvl[t.status] }, label[t.status])),
        h("td", null, t.dependsOn.length ? t.dependsOn.map((d) => names[d]).join(", ") : "–"),
        h("td", null, t.plannedFinish ? "Day " + t.plannedFinish : "–"),
        h("td", null, t.finish ? h("span", { class: t.plannedFinish && t.finish > t.plannedFinish ? "down" : "up" }, "Day " + t.finish) : "–")))))),
    h("p", { class: "muted" }, "Critical path: the chain of remaining work that decides the finish date. Delays here delay the project."));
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
    p.resources.length ? h("div", { class: "card" }, h("h2", null, "Equipment and materials"),
      h("div", { class: "scroll" }, h("table", { class: "data" },
        h("thead", null, h("tr", null, ["Resource", "Kind", "Available", "In use today", "Status", "Shortage days"].map((c) => h("th", null, c)))),
        h("tbody", null, p.resources.map((r) => h("tr", null,
          h("td", null, h("strong", null, r.label)), h("td", null, r.kind),
          h("td", null, `${r.available} ${r.unit}`), h("td", null, r.kind === "equipment" ? r.inUse : "–"),
          h("td", null, r.shortage ? h("span", { class: "badge critical" }, "Shortage") : h("span", { class: "badge ok" }, "OK")),
          h("td", null, r.shortageDays)))))),
      h("p", { class: "muted" }, "Too little equipment slows a task down; missing material stops it from starting.")) : null);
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

// ---------- site menu ----------
function navBar() {
  const r = app.route || { name: "home" };
  const items = [["#/", "Home", "home"], ["#/scenarios", "Scenarios", "scenarios"], ["#/build", "Build your own", "build"], ["#/my", "My runs", "my"]];
  return h("nav", { class: "mainnav", "aria-label": "Main" }, items.map(([href, label, name]) =>
    h("a", { href, class: "navlink" + (r.name === name || (name === "my" && r.name === "run") ? " on" : ""), "aria-current": r.name === name ? "page" : null }, label)));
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
    link(`#/run/${r.runId}` + (r.status === "complete" ? "/report" : ""), r.status === "complete" ? "View report" : "Continue", r.status === "complete" ? "secondary" : ""));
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
    sub = "Time is paused. Read the options below" + (p ? ", click Compare strategies to see each forecast," : "") + " then click Choose this.";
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
  pages.push(["timeline", "Timeline"], ["log", "Log"], ["advisor", "Advisor"]);
  if (r.status === "complete") pages.push(["report", "🏁 Report"]);
  return pages;
}
function runScreen() {
  const r = app.run, page = app.route.page, p = r.project, blocked = r.status !== "running";
  const pages = runPages(r);
  const bodies = {
    play: playPage, tasks: () => tasksTab(p), team: () => teamTab(p), budget: () => budgetTab(r), risks: () => risksTab(p),
    timeline: timelinePage, log: logPage, advisor: advisorPage, report: reportPage, replay: replayScreen,
  };
  const body = (p || !["tasks", "team", "budget", "risks"].includes(page)) && bodies[page] ? bodies[page](r) : playPage(r);
  return h("div", null,
    h("div", { class: "bar runbar" },
      h("h2", { class: "grow" }, p ? p.name : r.title),
      h("span", { class: "badge" }, p ? `Day ${r.day} · deadline ${p.settings.deadlineDays}` : `Day ${r.day} / ${r.durationDays}`),
      h("button", { disabled: blocked, onclick: () => advance({ untilNextEvent: true }), title: "Run time until the next event" }, "Next event ▸"),
      h("button", { class: "secondary", disabled: blocked, onclick: () => advance({ days: 1 }) }, "+1 day"),
      h("button", { class: "secondary", disabled: blocked, onclick: () => advance({ days: 7 }) }, "+7 days"),
      h("button", { class: "danger small-btn", onclick: resetRun }, "Reset")),
    page === "replay" ? null : h("nav", { class: "tabs", "aria-label": "Run pages" }, pages.map(([id, label]) =>
      h("a", { href: runHash(id), class: "tab" + (page === id ? " on" : ""), "aria-current": page === id ? "page" : null }, label))),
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
    latest && !r.pendingDecision ? h("div", { class: "card" }, h("h2", null, "Latest"),
      h("ul", { class: "plain" }, entryView(latest)), link(runHash("log"), "Full log →", "ghost")) : null);
}
function timelinePage(r) {
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Timeline"), timeline(r), chart(r)),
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
function logPage() {
  return h("div", { class: "card" }, h("h2", null, "Run log: what happened and why"),
    app.history.length ? h("ul", { class: "plain" }, app.history.map(entryView)) : h("p", { class: "muted" }, "No events or decisions yet."),
    app.history.length ? h("button", { class: "secondary", onclick: startReplay }, "Replay the run") : null);
}
function advisorPage() {
  return h("div", { class: "card" }, h("h2", null, "Advisor"), adviceView(app.advice),
    h("button", { class: "secondary", onclick: loadAdvice }, "Refresh advice"));
}
function reportPage(r) {
  if (r.status !== "complete" || !app.summary) {
    return h("div", { class: "card" }, h("h2", null, "Final report"),
      h("p", null, "The report appears when the project finishes."), link(runHash("play"), "Back to the game"));
  }
  const s = app.summary;
  return h("div", null,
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
    h("div", { class: "bar" },
      h("button", { class: "secondary", onclick: startReplay }, "Replay"),
      h("button", { class: "danger", onclick: resetRun }, "Reset and play again"),
      link("#/scenarios", "Choose another scenario", "secondary")));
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

// ---------- render ----------
function render() {
  const root = document.getElementById("app");
  const r = app.route || { name: "home" };
  const parts = [navBar()];
  if (app.error) parts.push(h("div", { class: "error", role: "alert" }, app.error));
  if (r.name === "build" && app.builder) parts.push(builderScreen());
  else if (r.name === "setup" && app.setup) parts.push(setupScreen());
  else if (r.name === "scenarios") parts.push(scenariosScreen());
  else if (r.name === "my") parts.push(myScreen());
  else if (r.name === "run" && app.run) parts.push(runScreen());
  else parts.push(homeScreen());
  root.replaceChildren(...parts);
}

async function init() {
  const logo = document.querySelector(".top h1");
  if (logo) { logo.title = "Home"; logo.addEventListener("click", () => go("#/")); }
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
