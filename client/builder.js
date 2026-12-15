"use strict";
/* Scenario builder: "bring your own project". Uses h(), api(), act(), render() and app from app.js.
   The builder edits a scenario object directly; the server checks it, previews the plan and
   can generate events from the user's risks. */

const B_TABS = [["basics", "1. Basics"], ["team", "2. Team"], ["tasks", "3. Tasks"], ["resources", "4. Equipment & materials"],
  ["risks", "5. Risks"], ["events", "6. Events & decisions"], ["review", "7. Check & save"]];
const RISK_CATEGORIES = ["supplier", "technical", "budget", "staff", "regulatory", "scope", "quality", "other"];
const PROJECT_TYPES = [["software", "Software"], ["hardware", "Hardware / manufacturing"], ["infrastructure", "Infrastructure / construction"], ["other", "Other"]];

// ---------- open / close ----------
function openBuilder(data, mode, editId) {
  const d = JSON.parse(JSON.stringify(data));
  d.project = d.project || { type: "other", currency: "EUR", budget: 50000, qualityTarget: 70, team: [], tasks: [], resources: [], risks: [] };
  for (const k of ["team", "tasks", "resources", "risks"]) d.project[k] = d.project[k] || [];
  d.events = d.events || []; d.decisions = d.decisions || []; d.milestones = d.milestones || [];
  app.builder = { data: d, mode, editId: editId || null, tab: "basics", plan: null, check: null, genCount: 5, genSeed: 1, saved: null };
  app.error = null;
  if (location.hash !== "#/build") location.hash = "#/build";   // route() shows the builder
  else { app.route = { name: "build" }; render(); window.scrollTo(0, 0); }
}
const newScenario = () => act(async () => { openBuilder((await api("GET", "/scenario-tools/new-draft")).scenario, "new"); });
const editScenario = (id) => act(async () => { openBuilder((await api("GET", `/scenarios/${id}/source`)).scenario, "edit", id); });
const templateScenario = (id) => act(async () => {
  const s = (await api("GET", `/scenarios/${id}/source`)).scenario;
  s.title = ("My version of " + s.title).slice(0, 120);
  openBuilder(s, "new");
});
const deleteScenario = (id, title) => {
  if (!confirm(`Delete the scenario "${title}"? Runs of it can no longer be opened.`)) return;
  act(async () => { await api("DELETE", "/custom-scenarios/" + id); app.scenarios = (await api("GET", "/scenarios")).scenarios; });
};
const exportScenario = (id) => act(async () => { downloadJson((await api("GET", `/scenarios/${id}/source`)).scenario); });

function downloadJson(s) {
  const blob = new Blob([JSON.stringify(s, null, 2)], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: (s.id || "scenario") + ".json" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function importScenario() {
  const input = h("input", { type: "file", accept: ".json,application/json" });
  input.addEventListener("change", () => {
    const f = input.files && input.files[0];
    if (!f) return;
    if (f.size > 400000) { app.error = "That file is too big for a scenario (400 KB maximum)."; render(); return; }
    const reader = new FileReader();
    reader.onload = () => {
      try { openBuilder(JSON.parse(String(reader.result)), "new"); }
      catch (_) { app.error = "That file is not valid JSON."; render(); }
    };
    reader.readAsText(f);
  });
  input.click();
}

// ---------- small helpers ----------
const B = () => app.builder;
const P = () => app.builder.data.project;
const rerender = () => render();
function uid(prefix, list) {
  let n = list.length + 1;
  const used = new Set(list.map((x) => x.id));
  while (used.has(prefix + "-" + n)) n++;
  return prefix + "-" + n;
}
function txt(obj, key, attrs) {
  return h("input", { type: "text", value: obj[key] ?? "", ...(attrs || {}), oninput: (e) => { obj[key] = e.target.value; } });
}
function area(obj, key, attrs) {
  const t = h("textarea", { rows: 2, ...(attrs || {}), oninput: (e) => { obj[key] = e.target.value; } });
  t.value = obj[key] ?? "";
  return t;
}
function num(obj, key, attrs, opts) {
  const o = opts || {};
  return h("input", { type: "number", value: obj[key] ?? "", ...(attrs || {}),
    oninput: (e) => {
      const raw = e.target.value;
      if (raw === "") { if (o.optional) delete obj[key]; else obj[key] = 0; return; }
      obj[key] = o.int ? parseInt(raw, 10) : Number(raw);
    } });
}
function sel(obj, key, options, attrs, onchange) {
  const s = h("select", { ...(attrs || {}), onchange: (e) => { obj[key] = e.target.value; if (onchange) onchange(e.target.value); } },
    options.map(([v, label]) => h("option", { value: v, selected: String(obj[key] ?? "") === String(v) }, label)));
  return s;
}
const F = (label, input, hint) => h("label", { class: "field" }, h("span", { class: "mlabel" }, label), input,
  hint ? h("span", { class: "muted small" }, hint) : null);
const delBtn = (fn, what) => h("button", { class: "danger small-btn", title: "Remove " + what, "aria-label": "Remove " + what, onclick: () => { fn(); rerender(); } }, "Remove");
const addBtn = (label, fn) => h("button", { class: "secondary small-btn", onclick: () => { fn(); rerender(); } }, "+ " + label);
const memberOpts = () => P().team.map((m) => [m.id, `${m.name || m.id} (${m.role || "no role"})`]);
const taskOpts = () => P().tasks.map((t) => [t.id, t.title || t.id]);
const resourceOpts = () => P().resources.map((r) => [r.id, r.label || r.id]);
const measures = () => B().data.measures || [];

// ---------- tabs ----------
function bBasicsTab() {
  const d = B().data, p = P();
  if (!d._assumptionsText) d._assumptionsText = (d.assumptions || []).join("\n");
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "About the project"),
      h("div", { class: "form" },
        F("Project name", txt(d, "title", { maxlength: 120 })),
        F("Type", sel(p, "type", PROJECT_TYPES)),
        F("Deadline (days)", h("input", { type: "number", min: 1, max: 365, value: d.durationDays ?? "", oninput: (e) => {
          const old = d.durationDays, v = parseInt(e.target.value, 10);
          if (!(v >= 1)) return;
          d.durationDays = v;
          for (const m of d.milestones) if (m.day === old || m.day > v) m.day = v;   // the deadline milestone follows
        } }), "The simulation covers at least this many days. Milestones on the old deadline move with it."),
        F("Budget", num(p, "budget", { min: 0, step: 500 })),
        F("Currency", sel(p, "currency", [["EUR", "EUR"], ["USD", "USD"], ["GBP", "GBP"], ["NGN", "NGN"], ["INR", "INR"]])),
        F("Quality target (0–100)", num(p, "qualityTarget", { min: 0, max: 100 }))),
      F("Short description", area(d, "description", { maxlength: 600, rows: 3 })),
      F("Assumptions (one per line)", (() => {
        const t = h("textarea", { rows: 4, oninput: (e) => { d._assumptionsText = e.target.value; } });
        t.value = d._assumptionsText; return t;
      })(), "What the simulation takes for granted, e.g. 'The team works full-time on this project.'")),
    h("div", { class: "card" }, h("h2", null, "Milestones"),
      h("p", { class: "muted" }, "Shown on the timeline. Give each a day within the deadline."),
      d.milestones.map((m, i) => h("div", { class: "brow" },
        F("Milestone", txt(m, "label", { maxlength: 120 })), F("Day", num(m, "day", { min: 0, max: 365 }, { int: true })),
        delBtn(() => d.milestones.splice(i, 1), "milestone"))),
      addBtn("Add milestone", () => d.milestones.push({ id: uid("milestone", d.milestones), label: "", day: d.durationDays }))));
}

function bTeamTab() {
  const p = P();
  return h("div", { class: "card" }, h("h2", null, "Team"),
    h("p", { class: "muted" }, "Everyone is paid their daily cost every day until the last task is done. People in the same role can cover for each other; the role 'Generalist' can help anyone."),
    p.team.map((m, i) => h("div", { class: "brow" },
      F("Name", txt(m, "name", { maxlength: 120 })),
      F("Role", txt(m, "role", { maxlength: 120, list: "role-list" })),
      F("Daily cost", num(m, "dailyCost", { min: 0, step: 10 })),
      F("Tasks at once", num(m, "capacity", { min: 1, max: 5 }, { int: true, optional: true })),
      delBtn(() => p.team.splice(i, 1), "person"))),
    h("datalist", { id: "role-list" }, [...new Set(p.team.map((m) => m.role).filter(Boolean).concat(["Generalist"]))].map((r) => h("option", { value: r }))),
    addBtn("Add person", () => p.team.push({ id: uid("person", p.team), name: "", role: "", dailyCost: 400 })));
}

function bTasksTab() {
  const p = P();
  if (!p.team.length) return h("div", { class: "card" }, h("p", null, "Add at least one person in the Team step first."));
  return h("div", { class: "card" }, h("h2", null, "Tasks"),
    h("p", { class: "muted" }, "Effort is in work days for one person. A task starts when every task it depends on is finished."),
    p.tasks.map((t, i) => h("div", { class: "subcard" },
      h("div", { class: "brow" },
        F("Task", txt(t, "title", { maxlength: 120 })),
        F("Effort (days)", num(t, "effortDays", { min: 0.5, max: 365, step: 0.5 })),
        F("Owner", sel(t, "assignee", [["", "Choose..."], ...memberOpts()])),
        delBtn(() => { p.tasks.splice(i, 1); p.tasks.forEach((x) => { x.dependsOn = (x.dependsOn || []).filter((dep) => dep !== t.id); }); }, "task")),
      i > 0 ? h("div", { class: "deps" }, h("span", { class: "mlabel" }, "Depends on"),
        p.tasks.filter((o) => o.id !== t.id).map((o) => {
          const cb = h("input", { type: "checkbox", checked: (t.dependsOn || []).includes(o.id),
            onchange: (e) => {
              t.dependsOn = (t.dependsOn || []).filter((x) => x !== o.id);
              if (e.target.checked) t.dependsOn.push(o.id);
              if (!t.dependsOn.length) delete t.dependsOn;
            } });
          return h("label", { class: "check" }, cb, " ", o.title || o.id);
        })) : null,
      p.resources.length ? h("div", null, (t.needs || []).map((n, k) => h("div", { class: "brow" },
        F("Needs", sel(n, "resource", resourceOpts())), F("Quantity", num(n, "quantity", { min: 1 }, { int: true })),
        delBtn(() => { t.needs.splice(k, 1); if (!t.needs.length) delete t.needs; }, "need"))),
        addBtn("Needs equipment or material", () => { (t.needs = t.needs || []).push({ resource: p.resources[0].id, quantity: 1 }); })) : null)),
    addBtn("Add task", () => p.tasks.push({ id: uid("task", p.tasks), title: "", effortDays: 3, assignee: p.team[0].id,
      ...(p.tasks.length ? { dependsOn: [p.tasks[p.tasks.length - 1].id] } : {}) })));
}

function bResourcesTab() {
  const p = P();
  return h("div", { class: "card" }, h("h2", null, "Equipment and materials (optional)"),
    h("p", { class: "muted" }, "Equipment is shared while a task runs (too little slows it down). Material is used up when a task starts (too little stops it). Link them to tasks in the Tasks step."),
    p.resources.map((r, i) => h("div", { class: "brow" },
      F("Name", txt(r, "label", { maxlength: 120 })),
      F("Kind", sel(r, "kind", [["equipment", "Equipment"], ["material", "Material"]])),
      F("Quantity", num(r, "quantity", { min: 0 }, { int: true })),
      F("Unit", txt(r, "unit", { maxlength: 12 })),
      delBtn(() => { p.resources.splice(i, 1); p.tasks.forEach((t) => { if (t.needs) { t.needs = t.needs.filter((n) => n.resource !== r.id); if (!t.needs.length) delete t.needs; } }); }, "resource"))),
    addBtn("Add equipment or material", () => p.resources.push({ id: uid("resource", p.resources), label: "", kind: "equipment", quantity: 1, unit: "" })));
}

function bRisksTab() {
  const p = P();
  return h("div", { class: "card" }, h("h2", null, "Risks"),
    h("p", { class: "muted" }, "What could go wrong? Likelihood and impact go from 1 (low) to 5 (high). UPS can turn these into events in the next step."),
    p.risks.map((r, i) => h("div", { class: "subcard" },
      h("div", { class: "brow" },
        F("Risk", txt(r, "title", { maxlength: 120 })),
        F("Category", sel(r, "category", RISK_CATEGORIES.map((c) => [c, c[0].toUpperCase() + c.slice(1)]))),
        F("Likelihood", num(r, "likelihood", { min: 1, max: 5 }, { int: true })),
        F("Impact", num(r, "impact", { min: 1, max: 5 }, { int: true })),
        delBtn(() => { p.risks.splice(i, 1); B().data.events.forEach((e) => { if (e.risk === r.id) delete e.risk; }); }, "risk")),
      F("How to reduce it", txt(r, "mitigation", { maxlength: 600 })))),
    addBtn("Add risk", () => p.risks.push({ id: uid("risk", p.risks), title: "", category: "supplier", likelihood: 3, impact: 3, mitigation: "" })));
}

function effectsEditor(obj) {
  const byMeasure = Object.fromEntries((obj.effects || []).map((e) => [e.measure, e.delta]));
  const set = (mid, v) => {
    const list = (obj.effects || []).filter((e) => e.measure !== mid);
    if (v !== "" && Number(v) !== 0) list.push({ measure: mid, delta: Number(v) });
    obj.effects = list;
  };
  return h("div", { class: "brow" }, measures().map((m) => F(m.label + " ±",
    h("input", { type: "number", value: byMeasure[m.id] ?? "", min: -100, max: 100, oninput: (e) => set(m.id, e.target.value) }))));
}

function impactsEditor(obj) {
  const imp = obj.impacts = obj.impacts || {};
  const p = P();
  const list = (k) => (imp[k] = imp[k] || []);
  return h("div", { class: "impacts" },
    h("div", { class: "brow" },
      F("Extra cost", num(imp, "cost", { step: 100 }, { optional: true }), "Negative = a saving"),
      F("Budget change", num(imp, "budgetChange", { step: 500 }, { optional: true }), "Negative = a cut")),
    (imp.delays || []).map((x, k) => h("div", { class: "brow" }, F("Task", sel(x, "task", taskOpts())), F("Extra work days", num(x, "days", { min: -60, max: 60, step: 0.5 })),
      delBtn(() => imp.delays.splice(k, 1), "delay"))),
    (imp.absences || []).map((x, k) => h("div", { class: "brow" }, F("Person away", sel(x, "member", memberOpts())), F("Days", num(x, "days", { min: 1, max: 60 }, { int: true })),
      delBtn(() => imp.absences.splice(k, 1), "absence"))),
    (imp.resources || []).map((x, k) => h("div", { class: "brow" }, F("Equipment / material", sel(x, "resource", resourceOpts())), F("Change", num(x, "delta", {}, { int: true })),
      delBtn(() => imp.resources.splice(k, 1), "resource change"))),
    (imp.addStaff || []).map((x, k) => h("div", { class: "brow" }, F("Temporary person", txt(x, "name", { maxlength: 120 })), F("Role", txt(x, "role", { list: "role-list2" })),
      F("Daily cost", num(x, "dailyCost", { min: 0 })), F("Days", num(x, "days", { min: 1, max: 60 }, { int: true })), delBtn(() => imp.addStaff.splice(k, 1), "temporary person"))),
    h("datalist", { id: "role-list2" }, [...new Set(p.team.map((m) => m.role).filter(Boolean))].map((r) => h("option", { value: r }))),
    h("div", { class: "row" },
      p.tasks.length ? addBtn("Delay / speed up a task", () => list("delays").push({ task: p.tasks[0].id, days: 2 })) : null,
      p.team.length ? addBtn("Someone away", () => list("absences").push({ member: p.team[0].id, days: 2 })) : null,
      p.resources.length ? addBtn("Change equipment / material", () => list("resources").push({ resource: p.resources[0].id, delta: -1 })) : null,
      addBtn("Temporary person", () => list("addStaff").push({ name: "Contractor", role: (p.team[0] || {}).role || "Generalist", dailyCost: 500, days: 5 }))));
}

function bEventsTab() {
  const b = B(), d = b.data, p = P();
  const decisionOf = (e) => d.decisions.find((x) => x.id === e.decisionId);
  const generate = () => act(async () => {
    const res = await api("POST", "/scenario-tools/generate-events", { scenario: cleanScenario(d), count: b.genCount, seed: b.genSeed });
    if (!res.ok) { app.error = "Fix these first: " + res.issues.map((i) => `${where(i.path)}: ${i.message}`).join("; "); return; }
    d.events = d.events.filter((e) => !e.id.startsWith("gen-")).concat(res.events).sort((x, y) => x.day - y.day);
    d.decisions = d.decisions.filter((x) => !x.id.startsWith("gen-")).concat(res.decisions);
    app.error = null;
  });
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Let UPS create the surprises"),
      h("p", null, "UPS can generate realistic events from your risks, aimed at the tasks that are running on that day of your plan. Each one comes with a decision and three options. You can edit them afterwards."),
      h("div", { class: "brow" },
        F("Number of events", num(b, "genCount", { min: 1, max: 12 }, { int: true })),
        F("Variation", num(b, "genSeed", { min: 0, max: 1000000 }, { int: true }), "Change it for a different set"),
        h("button", { onclick: generate, disabled: !p.tasks.length }, d.events.some((e) => e.id.startsWith("gen-")) ? "Regenerate events" : "Generate events from my risks"))),
    h("div", { class: "card" }, h("h2", null, `Your events (${d.events.length})`),
      h("p", { class: "muted" }, "Write your own too: what happens, on which day, what it changes, and the decision you want the player to face."),
      d.events.map((e, i) => {
        const dec = decisionOf(e);
        return h("details", { class: "subcard", open: e._open || false, ontoggle: (ev) => { e._open = ev.target.open; } },
          h("summary", null, e.conditional ? `Follow-up · ${e.title || "(untitled event)"}` : `Day ${e.day} · ${e.title || "(untitled event)"}`,
            dec ? h("span", { class: "badge tiny" }, "decision") : null,
            e.conditional ? h("span", { class: "badge tiny warning" }, "follow-up") : null,
            e.id.startsWith("gen-") ? h("span", { class: "badge tiny" }, "generated") : null),
          h("div", { class: "brow" },
            F("Day", num(e, "day", { min: 0, max: 365 }, { int: true })),
            F("Title", txt(e, "title", { maxlength: 120 })),
            F("Linked risk", sel(e, "risk", [["", "None"], ...p.risks.map((r) => [r.id, r.title || r.id])], null, (v) => { if (!v) delete e.risk; })),
            delBtn(() => { d.events.splice(i, 1); if (dec) d.decisions = d.decisions.filter((x) => x !== dec); }, "event")),
          F("What happens", area(e, "description", { maxlength: 600 })),
          h("h3", null, "Effect on the four measures"), effectsEditor(e),
          h("h3", null, "Real impact on the project"), impactsEditor(e),
          F("Bottleneck it creates (optional)", txt(e, "bottleneck", { maxlength: 120, placeholder: "e.g. Late delivery" })),
          h("label", { class: "check" }, h("input", { type: "checkbox", checked: !!e.conditional,
            onchange: (ev) => { if (ev.target.checked) e.conditional = true; else delete e.conditional; rerender(); } }),
            " Follow-up event: only happens if a decision option triggers it"),
          e.conditional ? h("p", { class: "muted small" }, "The option that triggers it decides when it happens. Link it from a decision option below (\"Leads to\").") : null,
          dec ? decisionEditor(e, dec) : h("button", { class: "secondary", onclick: () => {
            e.decisionId = e.id + "-decision";
            d.decisions.push({ id: e.decisionId, prompt: "What do you do?", options: [
              { id: "option-1", label: "", tradeoff: "", effects: [{ measure: measures()[0].id, delta: 2 }] },
              { id: "option-2", label: "", tradeoff: "", effects: [{ measure: measures()[0].id, delta: -2 }] }] });
            e._open = true; rerender();
          } }, "+ Add a decision for the player"));
      }),
      addBtn("Add event", () => d.events.push({ id: uid("event", d.events), day: Math.max(1, Math.round(d.durationDays / 2)), title: "", description: "", effects: [], _open: true }))));
}

function decisionEditor(e, dec) {
  const d = B().data;
  return h("div", { class: "decision-edit" },
    h("h3", null, "Decision"),
    F("Question for the player", txt(dec, "prompt", { maxlength: 600 })),
    dec.options.map((o, k) => h("div", { class: "subcard" },
      h("div", { class: "brow" },
        F(`Option ${k + 1}`, txt(o, "label", { maxlength: 120 })),
        F("Trade-off", txt(o, "tradeoff", { maxlength: 600 })),
        dec.options.length > 2 ? delBtn(() => dec.options.splice(k, 1), "option") : null),
      effectsEditor(o), impactsEditor(o), consequencesEditor(e, o),
      e.bottleneck ? h("label", { class: "check" }, h("input", { type: "checkbox", checked: (o.resolves || []).includes(e.id),
        onchange: (ev) => { o.resolves = ev.target.checked ? [e.id] : []; if (!o.resolves.length) delete o.resolves; } }), " This option solves the bottleneck") : null)),
    h("div", { class: "row" },
      dec.options.length < 5 ? addBtn("Add option", () => dec.options.push({ id: uid("option", dec.options), label: "", tradeoff: "", effects: [] })) : null,
      h("button", { class: "danger small-btn", onclick: () => { d.decisions = d.decisions.filter((x) => x !== dec); delete e.decisionId; rerender(); } }, "Remove decision")));
}

function consequencesEditor(e, o) {
  const d = B().data;
  const followUps = d.events.filter((x) => x.conditional && x.id !== e.id);
  const later = d.events.filter((x) => !x.conditional && x.id !== e.id && x.day > e.day);
  return h("div", { class: "consequences" },
    h("h3", null, "Consequences for later"),
    (o.triggers || []).map((t, k) => h("div", { class: "brow" },
      F("Leads to follow-up event", sel(t, "event", followUps.map((x) => [x.id, x.title || x.id]))),
      F("After how many days", num(t, "afterDays", { min: 1, max: 120 }, { int: true })),
      delBtn(() => { o.triggers.splice(k, 1); if (!o.triggers.length) delete o.triggers; }, "follow-up"))),
    followUps.length ? addBtn("Leads to a follow-up event", () => { (o.triggers = o.triggers || []).push({ event: followUps[0].id, afterDays: 3 }); })
      : h("p", { class: "muted small" }, "To make this choice cause something later, add an event and tick \"Follow-up event\"."),
    later.length ? h("div", { class: "deps" }, h("span", { class: "mlabel" }, "Prevents later event"),
      later.map((x) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: (o.cancels || []).includes(x.id),
        onchange: (ev) => { o.cancels = (o.cancels || []).filter((c) => c !== x.id); if (ev.target.checked) o.cancels.push(x.id); if (!o.cancels.length) delete o.cancels; } }),
        ` Day ${x.day}: ${x.title || x.id}`))) : null);
}

function where(path) {
  const m = /^project\.(team|tasks|resources|risks)\[(\d+)\]/.exec(path);
  if (m) return { team: "Team", tasks: "Tasks", resources: "Equipment & materials", risks: "Risks" }[m[1]] + ", row " + (Number(m[2]) + 1);
  const e = /^events\[(\d+)\]/.exec(path);
  if (e) return "Event " + (Number(e[1]) + 1);
  if (/^decisions/.test(path)) return "Decisions";
  const ms = /^milestones\[(\d+)\]/.exec(path);
  if (ms) return "Milestone " + (Number(ms[1]) + 1) + " (step 1)";
  if (/^project/.test(path)) return "Basics";
  return path || "Scenario";
}

function bReviewTab() {
  const b = B(), plan = b.plan, check = b.check;
  const cur2 = P().currency || "EUR";
  return h("div", null,
    h("div", { class: "card" }, h("h2", null, "Check your project"),
      h("button", { onclick: runCheck }, "Check now"),
      plan && plan.ok ? h("div", { class: "stats" },
        stat("Plan finishes", "Day " + plan.finishDay, "Deadline day " + plan.deadlineDay, plan.finishDay > plan.deadlineDay ? "critical" : "ok"),
        stat("Plan costs", money(plan.cost, cur2), "Budget " + money(plan.budget, cur2), plan.cost > plan.budget ? "critical" : "ok"),
        stat("Daily burn", money(plan.dailyBurn, cur2), "Salaries per day"),
        stat("Critical path", String(plan.tasks.filter((t) => t.critical).length) + " tasks", plan.tasks.filter((t) => t.critical).map((t) => t.title).join(" → "))) : null,
      plan && plan.warnings && plan.warnings.length ? h("ul", { class: "bullets bad" }, plan.warnings.map((w) => h("li", null, w))) : null,
      check ? (check.valid ? h("p", { class: "notice" }, "No problems found. Your project is ready to simulate.")
        : h("div", null, h("h3", null, `${check.issues.length} problem(s) to fix`),
            check.needsEvents ? h("p", null, "Your project needs at least one event with a decision. Go to step 6 and generate or write some.") : null,
            h("ul", { class: "bullets bad" }, check.issues.slice(0, 30).map((i) => h("li", null, h("strong", null, where(i.path) + ": "), i.message))))) : null),
    h("div", { class: "card" }, h("h2", null, "Save"),
      h("div", { class: "row" },
        h("button", { onclick: () => saveScenario(false) }, b.mode === "edit" ? "Save changes" : "Save scenario"),
        h("button", { onclick: () => saveScenario(true) }, "Save and play"),
        h("button", { class: "secondary", onclick: () => downloadJson(cleanScenario(b.data)) }, "Download as JSON")),
      h("p", { class: "muted" }, "Saved scenarios appear on the first screen for everyone using this server. Anyone can play, edit or delete them.")));
}

// ---------- check / save ----------
function cleanScenario(d0) {
  const d = JSON.parse(JSON.stringify(d0, (k, v) => (k.startsWith("_") ? undefined : v)));
  d.assumptions = (d0._assumptionsText != null ? d0._assumptionsText : (d0.assumptions || []).join("\n"))
    .split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 20);
  if (!d.assumptions.length) d.assumptions = ["Effects of decisions are simplified training models, not statistical forecasts."];
  const cleanImpacts = (o) => {
    if (!o.impacts) return;
    const imp = o.impacts;
    for (const k of ["delays", "absences", "resources", "addStaff"]) if (imp[k] && !imp[k].length) delete imp[k];
    for (const k of ["cost", "budgetChange"]) if (imp[k] === 0 || imp[k] == null) delete imp[k];
    if (!Object.keys(imp).length) delete o.impacts;
  };
  for (const e of d.events) {
    cleanImpacts(e);
    if (!e.bottleneck) delete e.bottleneck;
    if (!e.risk) delete e.risk;
    e.effects = e.effects || [];
  }
  for (const dec of d.decisions) for (const o of dec.options) {
    cleanImpacts(o);
    if (o.resolves && !o.resolves.length) delete o.resolves;
    if (o.triggers && !o.triggers.length) delete o.triggers;
    if (o.cancels && !o.cancels.length) delete o.cancels;
  }
  for (const e of d.events) if (!e.conditional) delete e.conditional;
  for (const t of d.project.tasks) if (t.dependsOn && !t.dependsOn.length) delete t.dependsOn;
  for (const r of d.project.resources) if (!r.unit) delete r.unit;
  return d;
}
const runCheck = () => act(async () => {
  const s = cleanScenario(B().data);
  const [plan, check] = await Promise.all([api("POST", "/scenario-tools/plan", { scenario: s }), api("POST", "/scenario-tools/check", { scenario: s })]);
  B().plan = plan; B().check = check;
});
function saveScenario(play) {
  act(async () => {
    const b = B(), s = cleanScenario(b.data);
    let res;
    try {
      res = b.mode === "edit" ? await api("PUT", "/custom-scenarios/" + b.editId, { scenario: s })
                              : await api("POST", "/custom-scenarios", { scenario: s });
    } catch (e) {
      b.tab = "review";
      b.check = await api("POST", "/scenario-tools/check", { scenario: s });
      throw e;
    }
    b.mode = "edit"; b.editId = res.scenarioId; b.data.id = res.scenarioId;
    app.scenarios = (await api("GET", "/scenarios")).scenarios;
    if (play) { app.builder = null; await enterRun(await api("POST", "/runs", { scenarioId: res.scenarioId })); }
    else { b.saved = `Saved as "${res.title}".`; }
  });
}

// ---------- screen ----------
function builderScreen() {
  const b = B();
  const body = { basics: bBasicsTab, team: bTeamTab, tasks: bTasksTab, resources: bResourcesTab, risks: bRisksTab, events: bEventsTab, review: bReviewTab }[b.tab]();
  const idx = B_TABS.findIndex(([id]) => id === b.tab);
  const go = (t) => { b.tab = t; if (t === "review") runCheck(); else render(); window.scrollTo(0, 0); };
  return h("div", null,
    h("div", { class: "bar" },
      h("h2", { class: "grow" }, (b.mode === "edit" ? "Edit project: " : "Bring your own project: ") + (b.data.title || "untitled")),
      h("button", { class: "secondary", onclick: () => { if (confirm("Leave the builder? Unsaved changes are lost.")) { app.builder = null; backToPicker(); } } }, "Exit")),
    b.saved ? h("div", { class: "notice" }, b.saved) : null,
    h("div", { class: "tabs", role: "tablist" }, B_TABS.map(([id, label]) =>
      h("button", { role: "tab", "aria-selected": String(b.tab === id), class: "tab" + (b.tab === id ? " on" : ""), onclick: () => go(id) }, label))),
    body,
    h("div", { class: "bar" },
      idx > 0 ? h("button", { class: "secondary", onclick: () => go(B_TABS[idx - 1][0]) }, "Back") : null,
      idx < B_TABS.length - 1 ? h("button", { onclick: () => go(B_TABS[idx + 1][0]) }, "Next: " + B_TABS[idx + 1][1].replace(/^\d+\. /, "")) : null));
}
