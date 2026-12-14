"""Rule-based project advisor ("AI recommendations").

No machine-learning model and no network calls: a fixed set of readable rules looks at the
run (measures, KPIs, forecast, team, resources, risks and the decision log) and explains what
is going well, what is going badly, what to do next, and why the project succeeded or failed.
Every finding points at the evidence it came from, so students can check the reasoning.
"""
from __future__ import annotations

MEASURE_ADVICE = {
    "schedule": "Protect the critical path: move helpers onto the tasks that hold up the most other work, "
                "and say no to new scope until the schedule recovers.",
    "budget": "Freeze non-essential spending, prefer options that use the existing team over paid extras, "
              "and ask for a budget review early rather than late.",
    "quality": "Put time back into testing and fixing before adding features; rework later costs more than prevention now.",
    "morale": "Reduce overtime and pressure, recognise good work, and spread the load. Low morale slows "
              "the whole team down (productivity falls with morale).",
}

DELAY_POINTS_PER_DAY = 1.5
ABSENCE_POINTS_PER_DAY = 1.0


def _money(currency: str, x: float) -> str:
    return f"{currency} {x:,.0f}"


def option_score(sim, option) -> float:
    """A simple, documented yardstick for comparing options after the fact (higher is better).

    Measure points count as they are. Each 1% of the budget spent costs 1 point. Each work day of
    delay costs 1.5 points (a speed-up earns them). Each day someone is away costs 1 point.
    """
    score = 0.0
    for e in option.effects:
        m = sim.scenario.measure(e.measure)
        score += e.delta if m.higher_is_better else -e.delta
    p = sim.project
    if p is not None:
        imp = option.impacts
        pct = (p.original_budget or 1) / 100
        extra_staff_cost = sum(s["dailyCost"] * s["days"] for s in imp.add_staff)
        score -= (imp.cost * p.mult + extra_staff_cost) / pct
        score += imp.budget_change / pct
        score -= sum(d for _, d in imp.delays) * p.mult * DELAY_POINTS_PER_DAY
        score += sum(s["days"] for s in imp.add_staff) * 0.5 * DELAY_POINTS_PER_DAY
        score -= sum(d for _, d in imp.absences) * ABSENCE_POINTS_PER_DAY
    return round(score, 1)


def _decision_review(sim) -> list[dict]:
    out = []
    for e in sim.history:
        if e["type"] != "decision":
            continue
        dec = sim.scenario.decision(e["decisionId"])
        scored = [(option_score(sim, o), o) for o in dec.options]
        chosen = next(s for s, o in scored if o.id == e["optionId"])
        best_score, best = max(scored, key=lambda x: x[0])
        better = best.label if best.id != e["optionId"] and best_score - chosen >= 2 else None
        out.append({
            "day": e["day"], "event": e["eventTitle"], "chosen": e["optionLabel"], "chosenScore": chosen,
            "bestOption": best.label, "bestScore": best_score, "better": better,
            "comment": (f"'{better}' would probably have served the project better "
                        f"({best_score:+g} vs {chosen:+g} on the advisor's yardstick)." if better
                        else "A sound choice given the trade-offs."),
        })
    return out


def _sources(sim, kind: str) -> dict[str, float]:
    """Total impact of one kind (delay days or cost) by the event or decision that caused it."""
    totals: dict[str, float] = {}
    for e in sim.history:
        label = e["title"] if e["type"] == "event" else f"Decision: {e['optionLabel']}"
        for imp in e.get("impacts", []):
            if imp["kind"] == kind and imp["value"] > 0:
                totals[label] = totals.get(label, 0) + imp["value"]
    return dict(sorted(totals.items(), key=lambda kv: -kv[1]))


def advise(sim) -> dict:
    strengths: list[str] = []
    weaknesses: list[str] = []
    recs: list[dict] = []
    predictions: list[str] = []
    explanation: list[str] = []

    def rec(priority: str, title: str, detail: str) -> None:
        if all(r["title"] != title for r in recs):
            recs.append({"priority": priority, "title": title, "detail": detail})

    # ----- measures ---------------------------------------------------------
    for v in sim.measure_views():
        if v["level"] == "critical":
            weaknesses.append(f"{v['label']} is critical ({v['value']:g}).")
            rec("high", f"Recover {v['label'].lower()}", MEASURE_ADVICE.get(v["id"], "Focus your next decisions on this measure."))
        elif v["level"] == "warning":
            weaknesses.append(f"{v['label']} is under pressure ({v['value']:g}).")
            rec("medium", f"Watch {v['label'].lower()}", MEASURE_ADVICE.get(v["id"], "Favour options that improve this measure."))
        elif v["health"] >= 0.75:
            strengths.append(f"{v['label']} is strong ({v['value']:g}).")

    for label in [b["label"] for b in sim.bottlenecks() if b["source"] == "event"]:
        weaknesses.append(f"Unresolved bottleneck: {label}.")
        rec("medium", "Close open bottlenecks", "Some decisions resolve bottlenecks; choose one of those when the next chance comes, "
                                                "or the problem keeps weighing on the project.")

    p = sim.project
    forecast = sim.forecast()
    kpis = sim.kpis()
    if p is not None:
        cur = p.project.currency
        # ----- schedule and cost performance -----
        running = sim.status != "complete"   # SPI and CPI are trivially 1.0 once all work is done
        if kpis["spi"] is not None and sim.day > 0 and running:
            if kpis["spi"] < 0.9:
                weaknesses.append(f"Behind plan: {kpis['progress']}% done vs {kpis['plannedProgress']}% planned (SPI {kpis['spi']}).")
            elif kpis["spi"] >= 1.0:
                strengths.append(f"On or ahead of plan (SPI {kpis['spi']}).")
        if kpis["cpi"] is not None and sim.day > 0 and running:
            if kpis["cpi"] < 0.9:
                weaknesses.append(f"Getting less work per euro than planned (CPI {kpis['cpi']}).")
                rec("high", "Control costs", "Each euro is buying less progress than planned. Avoid paid extras unless they "
                                             "shorten the critical path, and remove idle temporary staff.")
            elif kpis["cpi"] >= 1.0:
                strengths.append(f"Cost efficiency is on target (CPI {kpis['cpi']}).")

        # ----- forecast -----
        if not forecast["final"]:
            if forecast["daysLate"] > 0:
                predictions.append(f"At the current pace the project finishes on day {forecast['finishDay']}, "
                                   f"{forecast['daysLate']} day(s) after the deadline (day {forecast['deadlineDay']}).")
            else:
                predictions.append(f"At the current pace the project finishes on day {forecast['finishDay']}, "
                                   f"{forecast['daysEarly']} day(s) before the deadline.")
            if forecast["costOverrun"] > 0:
                predictions.append(f"Expected final cost {_money(cur, forecast['finalCost'])}: "
                                   f"{_money(cur, forecast['costOverrun'])} over budget.")
            else:
                predictions.append(f"Expected final cost {_money(cur, forecast['finalCost'])}, "
                                   f"leaving {_money(cur, forecast['budget'] - forecast['finalCost'])}.")
            ch = forecast["chances"]
            predictions.append(f"Chance of full success: {ch['success']}% (on time {ch['onTime']}%, "
                               f"within budget {ch['withinBudget']}%, quality target {ch['quality']}%).")
            if ch["success"] < 50:
                weakest = min(("onTime", "withinBudget", "quality"), key=lambda k: ch[k])
                fix = {"onTime": "Speed up the critical path (helpers, fewer side tasks, resolve blockers).",
                       "withinBudget": "Cut spending: avoid paid options and finish sooner to stop the daily burn.",
                       "quality": "Choose options that raise quality, even if they cost a little time."}[weakest]
                rec("high", "Raise the chance of success", fix)
            late = [t for t in p.tasks.values() if not p._is_done(t) and t["effort"] > t["planned_effort"] + 0.01]
            for t in late[:3]:
                predictions.append(f"'{t['title']}' has grown from {t['planned_effort']:g} to {t['effort']:g} work days.")

        # ----- critical path -----
        from .project import critical_path
        cp = critical_path(p)
        if cp and not forecast["final"]:
            names = ", ".join(p.tasks[t]["title"] for t in cp)
            rec("medium", "Focus on the critical path",
                f"These tasks decide the finish date: {names}. Delays here delay the whole project; delays elsewhere may not.")

        # ----- team -----
        overloaded = [m for m in p.members.values() if m["overload_days"] >= 2]
        for m in overloaded:
            weaknesses.append(f"{m['name']} was overloaded on {m['overload_days']} day(s): too many ready tasks at once.")
        if overloaded:
            rec("medium", "Rebalance the workload", "Move tasks from overloaded people to colleagues in the same role, "
                                                     "or add a generalist so queued tasks are not waiting.")
        absent = sum(m["absent_days"] for m in p.members.values())
        if absent:
            weaknesses.append(f"{absent} person-day(s) were lost to absences.")
            rec("low", "Cross-train the team", "When one person is away their tasks stop. Pair people up so someone else can cover.")
        util = kpis["utilisation"]
        if util is not None and sim.day > 0:
            if util < 55:
                weaknesses.append(f"The team is only {util}% utilised: people are waiting for tasks to become ready.")
            elif util >= 80:
                strengths.append(f"The team is well utilised ({util}%).")
        if kpis["productivity"] < 0.95:
            weaknesses.append(f"Productivity has dropped to {kpis['productivity']:g} of normal because morale is low.")

        # ----- resources -----
        for rid, n in p.shortage_days.items():
            if n:
                label = p.resource_info[rid].label
                weaknesses.append(f"Shortage of {label} blocked work on {n} day(s).")
                rec("medium", f"Secure {label.lower()}", "Order or book scarce resources before the tasks that need them start, "
                                                        "and keep a small buffer.")

        # ----- risks -----
        open_high = [r for r in p.open_risks() if r.score >= 12]
        if open_high and not forecast["final"]:
            for r in open_high[:3]:
                rec("medium", f"Mitigate: {r.title}", r.mitigation)
        hit = [r for r in p.project.risks if p.risk_status[r.id]["status"] == "materialised"]
        if not hit and p.project.risks:
            strengths.append("No identified risk has materialised so far.")

    # ----- explanation (why it succeeded or failed) ------------------------------------
    review = _decision_review(sim)
    missed = [r for r in review if r["better"]]
    if sim.status == "complete" and p is not None:
        ev = sim.evaluation()
        cur = p.project.currency
        parts = [("on time" if ev["onTime"] else f"{ev['daysLate']} day(s) late"),
                 ("within budget" if ev["withinBudget"] else f"{_money(cur, ev['costOverrun'])} over budget"),
                 ("met the quality target" if ev["qualityMet"] else "missed the quality target")]
        ok = ev["onTime"] and ev["withinBudget"] and ev["qualityMet"]
        verdict = "success" if ok else "partial" if sum((ev["onTime"], ev["withinBudget"], ev["qualityMet"])) >= 2 else "failure"
        headline = f"The project finished on day {ev['finishDay']}: " + ", ".join(parts) + "."
        delays, costs = _sources(sim, "delay"), _sources(sim, "cost")
        if delays:
            top = list(delays.items())[:3]
            explanation.append("Most delay came from: " + "; ".join(f"{k} (+{v:g} work days)" for k, v in top) + ".")
        if costs:
            top = list(costs.items())[:3]
            explanation.append("Most unplanned cost came from: " + "; ".join(f"{k} ({_money(cur, v)})" for k, v in top) + ".")
        if ev["risksMaterialised"]:
            explanation.append("Risks that materialised: " + ", ".join(r["title"] for r in ev["risksMaterialised"]) + ".")
        labour_overrun = p.labour_spent - (sim.baseline["cost"] * p.budget / p.original_budget if p.original_budget else 0)
        if not ev["withinBudget"] and labour_overrun > 0:
            explanation.append(f"Every extra day costs about {_money(cur, sum(m['daily_cost'] for m in p.members.values() if not m['temp']))} "
                               "in salaries, so delays also pushed the cost up.")
        if missed:
            explanation.append(f"{len(missed)} decision(s) had a better alternative; see the decision review.")
        elif review:
            explanation.append("Your decisions were consistently sound; the outcome was driven mainly by events.")
        if not ev["qualityMet"]:
            explanation.append(f"Quality ended at {ev['quality']:g} against a target of {ev['qualityTarget']:g}.")
    elif sim.status == "complete":
        s = sim.health_summary()
        verdict = "success" if s["rating"] == "Healthy" else "partial" if s["rating"] == "At risk" else "failure"
        headline = f"Final health {s['overallScore']}/100 ({s['rating']}). Strongest: {s['best']}; weakest: {s['worst']}."
        if missed:
            explanation.append(f"{len(missed)} decision(s) had a better alternative; see the decision review.")
    else:
        verdict = "in progress"
        if forecast:
            headline = (f"Day {sim.day}: {forecast['chances']['success']}% chance of finishing on time, "
                        f"within budget and at the quality target.")
        else:
            s = sim.health_summary()
            headline = f"Day {sim.day}: health {s['overallScore']}/100 ({s['rating']})."

    order = {"high": 0, "medium": 1, "low": 2}
    recs.sort(key=lambda r: order[r["priority"]])
    return {
        "verdict": verdict, "headline": headline, "strengths": strengths, "weaknesses": weaknesses,
        "recommendations": recs[:8], "predictions": predictions, "explanation": explanation,
        "decisionReview": review,
        "method": "Rule-based advisor: fixed, readable rules over the run's data. No AI model or internet access is used.",
    }
