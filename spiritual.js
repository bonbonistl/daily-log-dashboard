const TIMES_OF_DAY = ["Morning", "Mid Morning", "Noon", "After Work", "Night"];
const TIME_KEY = { Morning: "morning", "Mid Morning": "mid_morning", Noon: "noon", "After Work": "after_work", Night: "night" };
// Index = JS Date.getDay() (0=Sun..6=Sat), matching rule_of_life_practices.days.
const DAYS_OF_WEEK = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ROL_RANGE_DAYS = 14;

// Weekly / monthly habits (rule_of_life_practices.cadence) have no time slot. They're due
// `target` times any time in the period, and are logged with time_of_day = PERIOD_SLOT.
const PERIOD_SLOT = "Anytime";
const PERIOD_CADENCES = {
  weekly: { heading: "This Week", unit: "week", history: 8 },
  monthly: { heading: "This Month", unit: "month", history: 6 },
};

let rolRows = []; // daily habits only
let rolPeriodRows = []; // weekly/monthly check-offs, going back far enough for their history
let rolPractices = []; // active (non-archived) [{id, name, emoji, morning, mid_morning, noon, after_work, night, days, sort_order, archived_at}], ordered by sort_order
let rolArchivedPractices = []; // archived ones — only shown in the Manage Practices drawer, for restoring
let rolDisruptions = [];
let spiritualLoadedOnce = false;
let checkinDateOffset = 0; // 0 = today, 1 = yesterday, 2 = day before
// Manual expand/collapse overrides for the check-in accordion, keyed by time-of-day.
// Groups collapse automatically once fully checked off; this only tracks the user
// clicking a header to fight that default. Cleared whenever the viewed date changes,
// since "collapsed" only makes sense relative to that day's completion state.
let checkinManualCollapse = {};

async function loadSpiritualData() {
  // Only blank the page on the first load — background refreshes update in place.
  if (!spiritualLoadedOnce) {
    document.getElementById("rolLoading").classList.remove("hidden");
    document.getElementById("rolLoading").textContent = "Loading data…";
    document.querySelectorAll("#gsdHabits .cards, #gsdHabits .panel").forEach((el) => el.classList.add("hidden"));
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - ROL_RANGE_DAYS + 1);

  const fetchPromise = Promise.all([
    sb.from("rule_of_life_log").select("*").neq("time_of_day", PERIOD_SLOT).gte("log_date", toLocalDateStr(cutoff))
      .order("log_date", { ascending: true }).order("id", { ascending: true }),
    sb.from("rule_of_life_practices").select("*").order("sort_order", { ascending: true }),
    sb.from("rule_of_life_disruptions").select("*").gte("log_date", toLocalDateStr(cutoff))
      .order("log_date", { ascending: true }).order("id", { ascending: true }),
    sb.from("rule_of_life_log").select("*").eq("time_of_day", PERIOD_SLOT).gte("log_date", periodHistoryStart(todayLocalStr()))
      .order("log_date", { ascending: true }).order("id", { ascending: true }),
  ]);

  let logRes, practicesRes, disruptionsRes, periodRes;
  try {
    [logRes, practicesRes, disruptionsRes, periodRes] = await withTimeout(fetchPromise, 15000, "Loading spiritual data");
  } catch (e) {
    document.getElementById("rolLoading").textContent = e.message;
    document.getElementById("rolLoading").classList.remove("hidden");
    return;
  }

  document.getElementById("rolLoading").classList.add("hidden");
  const error = logRes.error || practicesRes.error || disruptionsRes.error || periodRes.error;
  if (error) {
    document.getElementById("rolLoading").textContent = "Error loading data: " + error.message;
    document.getElementById("rolLoading").classList.remove("hidden");
    return;
  }
  markUpdated("spiritualUpdatedAt");
  spiritualLoadedOnce = true;
  rolPractices = practicesRes.data.filter((p) => !p.archived_at);
  // A habit moved from daily to weekly keeps its old daily log rows; leave them out of the daily stats.
  const periodNames = new Set(rolPractices.filter(isPeriodPractice).map((p) => p.name));
  rolRows = logRes.data.filter((r) => !periodNames.has(r.practice));
  rolPeriodRows = periodRes.data;
  rolArchivedPractices = practicesRes.data.filter((p) => p.archived_at);
  rolDisruptions = disruptionsRes.data;
  renderSpiritual();
}

function renderSpiritual() {
  const todayStr = todayLocalStr();
  renderCheckin();
  renderRolCards(todayStr);
  renderRolGrid(todayStr);
  renderRolBreakdown(todayStr);
  renderPeriodHistory(todayStr);
  renderPracticesList();
  renderDisruptionBreakdown();
  renderDisruptionList();
  document.querySelectorAll("#gsdHabits .cards, #gsdHabits .panel").forEach((el) => el.classList.remove("hidden"));
  document.getElementById("rolPeriodPanel").classList.toggle("hidden", !rolPractices.some(isPeriodPractice));
}

function getCheckinViewDate() {
  const d = new Date();
  d.setDate(d.getDate() - checkinDateOffset);
  return toLocalDateStr(d);
}

function rolDayRange(todayStr) {
  // Always show the full trailing window (even with no data yet), so the grid/stats
  // reflect the declared "last 14 days" rather than collapsing to just today.
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - ROL_RANGE_DAYS + 1);
  const windowStart = toLocalDateStr(cutoff);
  const earliestRow = rolRows.length ? rolRows[0].log_date : todayStr;
  const min = earliestRow < windowStart ? earliestRow : windowStart;
  return dateRangeArray(min, todayStr);
}

function findRolRow(date, time, practice) {
  return rolRows.find((r) => r.log_date === date && r.time_of_day === time && r.practice === practice);
}

function practiceLabel(p) {
  return p.emoji ? `${p.emoji} ${p.name}` : p.name;
}

function isPeriodPractice(p) {
  return p.cadence === "weekly" || p.cadence === "monthly";
}

// First and last day of the week (Mon–Sun) or month that dateStr falls in.
function periodRange(cadence, dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  const start = cadence === "monthly"
    ? new Date(d.getFullYear(), d.getMonth(), 1)
    : new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
  const end = cadence === "monthly"
    ? new Date(start.getFullYear(), start.getMonth() + 1, 0)
    : new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
  return { start: toLocalDateStr(start), end: toLocalDateStr(end) };
}

// The last n periods up to and including the one containing dateStr, oldest first.
function recentPeriods(cadence, dateStr, n) {
  const out = [periodRange(cadence, dateStr)];
  while (out.length < n) {
    const before = new Date(out[0].start + "T00:00:00");
    before.setDate(before.getDate() - 1);
    out.unshift(periodRange(cadence, toLocalDateStr(before)));
  }
  return out;
}

function periodHistoryStart(todayStr) {
  return Object.entries(PERIOD_CADENCES)
    .map(([cadence, c]) => recentPeriods(cadence, todayStr, c.history)[0].start)
    .sort()[0];
}

// Where a weekly/monthly habit stands in the period containing dateStr. `row` is the log
// row its check-in box stands for: the skip, the check-off made on dateStr, or (once the
// target is met) the latest one — so unchecking always undoes something visible.
function periodStatus(p, rows, dateStr) {
  const { start, end } = periodRange(p.cadence, dateStr);
  const mine = rows.filter((r) => r.practice === p.name && r.log_date >= start && r.log_date <= end)
    .sort((a, b) => a.log_date.localeCompare(b.log_date));
  const done = mine.filter((r) => !r.skipped);
  const count = done.length;
  const met = count >= p.target;
  const skip = met ? null : mine.find((r) => r.skipped) || null;
  const row = skip || done.find((r) => r.log_date === dateStr) || (met ? done[done.length - 1] : null);
  return { count, met, skipped: !!skip, settled: met || !!skip, row };
}

function periodItemHtml(p, status, dateStr) {
  const tags = [];
  if (p.cadence === "weekly" && p.days.length && p.days.length < 7) tags.push(p.days.map((i) => DAYS_OF_WEEK[i]).join(", "));
  if (p.target > 1) tags.push(`${status.count}/${p.target}`);
  if (status.met && status.row.log_date !== dateStr) tags.push(`done ${fmtShort(status.row.log_date)}`);
  return habitItemHtml(p, PERIOD_SLOT, status.row, tags.join(" · "), `Skip this ${PERIOD_CADENCES[p.cadence].unit}`);
}

// Is this practice due on this particular day? Never true for weekly/monthly habits, which
// keeps them out of the time slots and every per-day stat (here, Today and Insights).
function practiceAppliesOnDate(p, dateStr) {
  if (isPeriodPractice(p)) return false;
  return p.days.includes(new Date(dateStr + "T00:00:00").getDay());
}

// A rule_of_life_log row is either a check-off or (skipped = true) an intentional skip.
// Skips are excused: they don't count as done, but they also drop out of the
// "scheduled" denominator so they don't count against streaks/adherence.
function rolDoneSet(rows) {
  return new Set(rows.filter((r) => !r.skipped).map((r) => `${r.log_date}|${r.practice}`));
}
function rolSkippedSet(rows) {
  const done = rolDoneSet(rows);
  return new Set(rows.filter((r) => r.skipped).map((r) => `${r.log_date}|${r.practice}`).filter((k) => !done.has(k)));
}

// Shared check-in row used by the Habits tab and the Today dashboard.
// Clicking the row toggles done; the Skip button toggles skipped.
function habitItemHtml(p, time, row, extraLabel, skipTitle = "Skip this today") {
  const state = !row ? "" : row.skipped ? "skipped" : "done";
  return `
    <label class="rol-item ${state}" data-time="${escHtml(time)}" data-practice="${escHtml(p.name)}" data-id="${row ? row.id : ""}" data-state="${state}">
      <input type="checkbox" ${state === "done" ? "checked" : ""} />
      <span class="rol-item-name">${escHtml(practiceLabel(p))}</span>
      ${extraLabel ? `<span class="today-item-tag">${escHtml(extraLabel)}</span>` : ""}
      <button type="button" class="rol-skip-btn" title="${state === "skipped" ? "Undo skip" : skipTitle}">${state === "skipped" ? "Skipped" : "Skip"}</button>
    </label>
  `;
}

// Wires click handlers on every .rol-item in `container`. `getDate()` returns the
// log_date to write; `onChange()` reloads whatever needs reloading afterward.
function wireHabitItems(container, getDate, onChange) {
  container.querySelectorAll(".rol-item").forEach((label) => {
    label.addEventListener("click", async (e) => {
      e.preventDefault();
      if (label.dataset.busy) return;
      const wantSkip = !!e.target.closest(".rol-skip-btn");
      const cur = label.dataset.state; // "", "done", "skipped"
      const target = wantSkip ? (cur === "skipped" ? "" : "skipped") : (cur === "done" ? "" : "done");
      label.dataset.busy = "1";
      const ok = await setHabitState(getDate(), label.dataset.time, label.dataset.practice, label.dataset.id, target);
      if (!ok) { delete label.dataset.busy; return; }
      await onChange();
    });
  });
}

async function setHabitState(date, time, practice, id, target) {
  let res;
  if (!target) res = await sb.from("rule_of_life_log").delete().eq("id", id);
  else if (id) res = await sb.from("rule_of_life_log").update({ skipped: target === "skipped", log_date: date }).eq("id", id);
  else res = await sb.from("rule_of_life_log").insert({ log_date: date, time_of_day: time, practice, skipped: target === "skipped" });
  if (res.error) { alert("Failed to update: " + res.error.message); return false; }
  return true;
}

function renderCheckin() {
  const viewDate = getCheckinViewDate();
  const isToday = checkinDateOffset === 0;
  const dateLabel = new Date(viewDate + "T00:00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  document.getElementById("checkinHeading").textContent = isToday ? `Today's Check-In — ${dateLabel}` : `Check-In — ${dateLabel}`;

  document.getElementById("checkinPrevBtn").disabled = checkinDateOffset >= 2;
  document.getElementById("checkinNextBtn").disabled = checkinDateOffset <= 0;

  const html = TIMES_OF_DAY.map((time) => {
    const applicable = rolPractices.filter((p) => p[TIME_KEY[time]] && practiceAppliesOnDate(p, viewDate));
    const rows = applicable.map((p) => findRolRow(viewDate, time, p.name));
    const doneCount = rows.filter((r) => r && !r.skipped).length;
    const skippedCount = rows.filter((r) => r && r.skipped).length;
    const dueCount = applicable.length - skippedCount;
    const allDone = applicable.length > 0 && rows.every((r) => r);
    const collapsed = checkinManualCollapse.hasOwnProperty(time) ? checkinManualCollapse[time] : allDone;

    const items = applicable.map((p, i) => habitItemHtml(p, time, rows[i])).join("");
    return `
      <div class="checkin-group ${collapsed ? "collapsed" : ""} ${allDone ? "all-done" : ""}" data-time="${time}">
        <button type="button" class="checkin-group-header">
          <span class="checkin-group-chevron">▾</span>
          <h3>${time}</h3>
          ${applicable.length ? `<span class="checkin-group-count">${doneCount}/${dueCount}${skippedCount ? ` · ${skippedCount} skipped` : ""}</span>` : ""}
        </button>
        <div class="rol-checklist">${applicable.length ? items : `<div class="journal-empty">No practices assigned to ${time.toLowerCase()}.</div>`}</div>
      </div>
    `;
  }).join("") + Object.entries(PERIOD_CADENCES).map(([cadence, { heading, unit }]) => {
    const items = rolPractices.filter((p) => p.cadence === cadence)
      .map((p) => ({ p, status: periodStatus(p, rolPeriodRows, viewDate) }));
    if (!items.length) return "";
    const due = items.filter((it) => !it.status.skipped);
    const skippedCount = items.length - due.length;
    const allDone = items.every((it) => it.status.settled);
    const collapsed = checkinManualCollapse.hasOwnProperty(cadence) ? checkinManualCollapse[cadence] : allDone;
    const thisPeriod = periodRange(cadence, viewDate).start === periodRange(cadence, todayLocalStr()).start;
    return `
      <div class="checkin-group ${collapsed ? "collapsed" : ""} ${allDone ? "all-done" : ""}" data-time="${cadence}">
        <button type="button" class="checkin-group-header">
          <span class="checkin-group-chevron">▾</span>
          <h3>${thisPeriod ? heading : `Last ${unit}`}</h3>
          <span class="checkin-group-count">${due.filter((it) => it.status.met).length}/${due.length}${skippedCount ? ` · ${skippedCount} skipped` : ""}</span>
        </button>
        <div class="rol-checklist">${items.map((it) => periodItemHtml(it.p, it.status, viewDate)).join("")}</div>
      </div>
    `;
  }).join("");

  document.getElementById("checkinGroups").innerHTML = html;

  document.querySelectorAll("#checkinGroups .checkin-group-header").forEach((btn) => {
    btn.addEventListener("click", () => {
      const group = btn.closest(".checkin-group");
      const time = group.dataset.time;
      checkinManualCollapse[time] = !group.classList.contains("collapsed");
      group.classList.toggle("collapsed");
    });
  });

  wireHabitItems(document.getElementById("checkinGroups"), getCheckinViewDate, async () => {
    await loadSpiritualData();
    // Keep the Today dashboard in sync if it's been opened.
    if (typeof todayData !== "undefined" && todayData) loadTodayData();
  });
}

document.getElementById("checkinPrevBtn").addEventListener("click", () => {
  if (checkinDateOffset >= 2) return;
  checkinDateOffset++;
  checkinManualCollapse = {};
  renderCheckin();
});
document.getElementById("checkinNextBtn").addEventListener("click", () => {
  if (checkinDateOffset <= 0) return;
  checkinDateOffset--;
  checkinManualCollapse = {};
  renderCheckin();
});

function renderRolCards(todayStr) {
  const days = rolDayRange(todayStr);
  const completeDays = days.filter((d) => d !== todayStr);
  // Practices can be scoped to specific days of the week, so "how many are due" varies by day.
  const scheduledCount = {};
  const skippedSet = rolSkippedSet(rolRows);
  days.forEach((d) => {
    scheduledCount[d] = rolPractices.filter((p) => practiceAppliesOnDate(p, d) && !skippedSet.has(`${d}|${p.name}`)).length;
  });

  const perDayPractices = {};
  days.forEach((d) => { perDayPractices[d] = new Set(); });
  rolRows.forEach((r) => { if (!r.skipped && perDayPractices[r.log_date]) perDayPractices[r.log_date].add(r.practice); });

  const anyDay = (d) => perDayPractices[d] && perDayPractices[d].size > 0;
  const fullDay = (d) => scheduledCount[d] > 0 && perDayPractices[d] && perDayPractices[d].size === scheduledCount[d];

  let currentStreak = 0;
  for (let i = completeDays.length - 1; i >= 0; i--) {
    if (anyDay(completeDays[i])) currentStreak++;
    else break;
  }

  let longestStreak = 0, run = 0;
  completeDays.forEach((d) => {
    if (anyDay(d)) { run++; longestStreak = Math.max(longestStreak, run); }
    else run = 0;
  });

  const perfectDays = completeDays.filter(fullDay).length;
  const totalPossible = completeDays.reduce((s, d) => s + scheduledCount[d], 0);
  const totalDone = completeDays.reduce((s, d) => s + perDayPractices[d].size, 0);
  const adherencePct = totalPossible ? Math.round((totalDone / totalPossible) * 100) : 0;
  const todaySet = perDayPractices[todayStr] || new Set();

  const cards = [
    { label: "Today", value: `${todaySet.size}/${scheduledCount[todayStr] || 0}`, sub: "practices done so far" },
    { label: "Current streak", value: `${currentStreak} day${currentStreak === 1 ? "" : "s"}`, sub: "at least one practice", cls: "streak" },
    { label: "Longest streak", value: `${longestStreak} day${longestStreak === 1 ? "" : "s"}`, sub: `out of ${completeDays.length} days`, cls: "streak" },
    { label: "Perfect days", value: `${perfectDays}`, sub: "all scheduled practices done (skips excused)" },
    { label: "Adherence", value: `${adherencePct}%`, sub: `last ${completeDays.length} days`, cls: adherencePct < 50 ? "warn" : "" },
  ];

  document.getElementById("rolCards").innerHTML = cards.map((c) => `
    <div class="card ${c.cls || ""}">
      <div class="label">${c.label}</div>
      <div class="value">${c.value}</div>
      <div class="sub">${c.sub}</div>
    </div>
  `).join("");
}

function renderRolGrid(todayStr) {
  const days = rolDayRange(todayStr);
  const grid = document.getElementById("rolGrid");
  grid.classList.add("rol");
  grid.style.setProperty("--days", days.length);

  const doneSet = rolDoneSet(rolRows);
  const skippedSet = rolSkippedSet(rolRows);

  let html = `<div class="row-label"></div>`;
  days.forEach((d) => { html += `<div class="date-label">${fmtShort(d)}</div>`; });

  rolPractices.filter((p) => !isPeriodPractice(p)).forEach((p) => {
    html += `<div class="row-label">${escHtml(practiceLabel(p))}</div>`;
    days.forEach((d) => {
      if (!practiceAppliesOnDate(p, d)) {
        html += `<div class="cell not-scheduled" title="${escHtml(p.name)} on ${d}: not scheduled"></div>`;
        return;
      }
      if (skippedSet.has(`${d}|${p.name}`)) {
        html += `<div class="cell skipped" title="${escHtml(p.name)} on ${d}: skipped"></div>`;
        return;
      }
      const logged = doneSet.has(`${d}|${p.name}`);
      html += `<div class="cell ${logged ? "logged" : "missing"}" title="${escHtml(p.name)} on ${d}: ${logged ? "done" : "not done"}"></div>`;
    });
  });

  grid.innerHTML = html;
}

function renderRolBreakdown(todayStr) {
  const days = rolDayRange(todayStr).filter((d) => d !== todayStr);
  const doneSet = rolDoneSet(rolRows);
  const skippedSet = rolSkippedSet(rolRows);

  const rows = rolPractices.filter((p) => !isPeriodPractice(p)).map((p) => {
    const scheduledDays = days.filter((d) => practiceAppliesOnDate(p, d) && !skippedSet.has(`${d}|${p.name}`));
    const doneDays = scheduledDays.filter((d) => doneSet.has(`${d}|${p.name}`)).length;
    const pct = scheduledDays.length ? Math.round((doneDays / scheduledDays.length) * 100) : 0;
    return { practice: practiceLabel(p), pct, doneDays, total: scheduledDays.length };
  });

  document.getElementById("rolBreakdown").innerHTML = rows.map((r) => `
    <div class="rol-breakdown-row">
      <div class="rol-breakdown-label">${escHtml(r.practice)}</div>
      <div class="rol-breakdown-bar-track"><div class="rol-breakdown-bar" style="width:${r.pct}%"></div></div>
      <div class="rol-breakdown-pct">${r.pct}% <span class="rol-breakdown-days">(${r.doneDays}/${r.total})</span></div>
    </div>
  `).join("");
}

// One strip per weekly/monthly habit: a square per week or month, newest on the right.
function renderPeriodHistory(todayStr) {
  document.getElementById("rolPeriodHistory").innerHTML = Object.entries(PERIOD_CADENCES).map(([cadence, c]) => {
    const practices = rolPractices.filter((p) => p.cadence === cadence);
    if (!practices.length) return "";
    const periods = recentPeriods(cadence, todayStr, c.history);
    return `
      <h3 class="period-history-heading">${cadence === "weekly" ? "Weekly" : "Monthly"} <span class="hint">last ${c.history} ${c.unit}s</span></h3>
      ${practices.map((p) => `
        <div class="period-history-row">
          <div>${escHtml(practiceLabel(p))}</div>
          <div class="period-history-cells">
            ${periods.map((r) => {
              const s = periodStatus(p, rolPeriodRows, r.start);
              const isCurrent = r.end >= todayStr;
              const existed = toLocalDateStr(new Date(p.created_at)) <= r.end;
              const cls = s.met ? "logged" : s.skipped ? "skipped" : s.count ? "partial" : isCurrent || !existed ? "not-scheduled" : "missing";
              const when = cadence === "weekly"
                ? `Week of ${fmtShort(r.start)}`
                : new Date(r.start + "T00:00:00").toLocaleDateString(undefined, { month: "long", year: "numeric" });
              const state = s.skipped ? "skipped" : !existed && !s.count ? "not tracked yet" : `${s.count}/${p.target}${isCurrent && !s.met ? " so far" : ""}`;
              return `<span class="cell ${cls}" title="${when}: ${state}"></span>`;
            }).join("")}
          </div>
        </div>
      `).join("")}
    `;
  }).join("");
}

// ---------- disruption tracking ----------
// Logging lives on the Today dashboard (today.js); this tab only shows the trends.

// Groups causes by trimmed/lowercased text so similar entries ("Community group" vs
// "community group") count together, while surfacing the most common original casing
// and how many times each has been logged (most-used first).
function groupCauses(rows) {
  const groups = {};
  rows.forEach((d) => {
    const key = d.cause.trim().toLowerCase();
    if (!groups[key]) groups[key] = { count: 0, labelCounts: {} };
    groups[key].count++;
    groups[key].labelCounts[d.cause] = (groups[key].labelCounts[d.cause] || 0) + 1;
  });
  return Object.values(groups)
    .map((g) => ({ count: g.count, label: Object.keys(g.labelCounts).sort((a, b) => g.labelCounts[b] - g.labelCounts[a])[0] }))
    .sort((a, b) => b.count - a.count);
}

function renderDisruptionBreakdown() {
  const entries = groupCauses(rolDisruptions);

  document.getElementById("disruptionTrendsPanel").classList.toggle("hidden", entries.length === 0);
  if (!entries.length) return;

  const maxCount = Math.max(...entries.map((e) => e.count));

  document.getElementById("disruptionBreakdown").innerHTML = entries.map((e) => {
    const pct = Math.round((e.count / maxCount) * 100);
    return `
      <div class="rol-breakdown-row">
        <div class="rol-breakdown-label">${escHtml(e.label)}</div>
        <div class="rol-breakdown-bar-track"><div class="rol-breakdown-bar" style="width:${pct}%; background: ${CHART_COLORS.cal}"></div></div>
        <div class="rol-breakdown-pct">${e.count} time${e.count === 1 ? "" : "s"}</div>
      </div>
    `;
  }).join("");
}

function renderDisruptionList() {
  document.getElementById("disruptionList").innerHTML = [...rolDisruptions].reverse().map((d) => `
    <div class="disruption-item">
      <span class="cause">${escHtml(d.cause)}</span>
      <span class="date">${fmtShort(d.log_date)}</span>
    </div>
  `).join("");
}

// ---------- emoji picker ----------
// One shared popover (lazily created, reused for both the new-practice form and every
// existing-practice row) rather than one per input, since only one can be open at a time.
// Backed by the <emoji-picker> web component (full emoji set, categories, search) rather
// than a hand-picked list — loaded via CDN script tag in index.html, no build step needed.
let emojiPickerPopover = null;
let emojiPickerTargetInput = null;

function closeEmojiPicker() {
  if (emojiPickerPopover) emojiPickerPopover.classList.add("hidden");
  emojiPickerTargetInput = null;
}

function openEmojiPicker(targetInput) {
  if (!emojiPickerPopover) {
    emojiPickerPopover = document.createElement("div");
    emojiPickerPopover.className = "emoji-picker-popover hidden";
    const picker = document.createElement("emoji-picker");
    emojiPickerPopover.appendChild(picker);
    document.body.appendChild(emojiPickerPopover);
    picker.addEventListener("emoji-click", (e) => {
      if (!emojiPickerTargetInput) return;
      emojiPickerTargetInput.value = e.detail.unicode;
      emojiPickerTargetInput.dispatchEvent(new Event("change", { bubbles: true }));
      closeEmojiPicker();
    });
  }
  emojiPickerTargetInput = targetInput;
  emojiPickerPopover.classList.remove("hidden");
  // Position after unhiding so the popover has real dimensions to clamp against —
  // it's much taller/wider than the old button grid and can otherwise run off-screen.
  const rect = targetInput.getBoundingClientRect();
  const popRect = emojiPickerPopover.getBoundingClientRect();
  let top = rect.bottom + 4;
  if (top + popRect.height > window.innerHeight) top = Math.max(4, rect.top - popRect.height - 4);
  let left = rect.left;
  if (left + popRect.width > window.innerWidth) left = Math.max(4, window.innerWidth - popRect.width - 4);
  emojiPickerPopover.style.top = `${top}px`;
  emojiPickerPopover.style.left = `${left}px`;
}

document.addEventListener("click", (e) => {
  const input = e.target.closest(".practice-emoji-input");
  if (input) {
    const alreadyOpenForThis = emojiPickerTargetInput === input && emojiPickerPopover && !emojiPickerPopover.classList.contains("hidden");
    alreadyOpenForThis ? closeEmojiPicker() : openEmojiPicker(input);
    return;
  }
  if (emojiPickerPopover && !emojiPickerPopover.contains(e.target)) closeEmojiPicker();
});

document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeEmojiPicker(); });

// ---------- manage practices drawer ----------
function renderPracticesList() {
  document.getElementById("practicesList").innerHTML = rolPractices.map((p) => `
    <div class="practice-row">
      <div class="name-row">
        <input type="text" class="practice-emoji-input" data-id="${p.id}" value="${escHtml(p.emoji)}" placeholder="🙂" maxlength="8" autocomplete="off" readonly />
        <input type="text" class="practice-name-input" data-id="${p.id}" value="${escHtml(p.name)}" maxlength="80" autocomplete="off" aria-label="Practice name" />
        <button type="button" class="practice-archive-btn" data-id="${p.id}" title="Hide this practice everywhere; its history is kept">Archive</button>
      </div>
      <div class="cadence-row">
        <select data-cadence-id="${p.id}" aria-label="How often">
          ${["daily", "weekly", "monthly"].map((c) => `<option value="${c}" ${p.cadence === c ? "selected" : ""}>${c[0].toUpperCase()}${c.slice(1)}</option>`).join("")}
        </select>
        ${isPeriodPractice(p) ? `<label><input type="number" data-target-id="${p.id}" min="1" max="31" value="${p.target}" /> time${p.target === 1 ? "" : "s"} a ${PERIOD_CADENCES[p.cadence].unit}</label>` : ""}
      </div>
      ${isPeriodPractice(p) ? "" : `<div class="time-toggles">
        ${TIMES_OF_DAY.map((time) => {
          const key = TIME_KEY[time];
          return `
            <label class="time-toggle">
              <input type="checkbox" data-id="${p.id}" data-field="${key}" ${p[key] ? "checked" : ""} />
              ${time}
            </label>
          `;
        }).join("")}
      </div>`}
      ${p.cadence === "monthly" ? "" : `<div class="day-toggles">
        ${p.cadence === "weekly" ? `<span class="hint">Usually on</span>` : ""}
        ${DAYS_OF_WEEK.map((day, i) => `
          <label class="day-toggle">
            <input type="checkbox" data-id="${p.id}" data-day="${i}" ${p.days.includes(i) ? "checked" : ""} />
            ${day}
          </label>
        `).join("")}
      </div>`}
    </div>
  `).join("") + (rolArchivedPractices.length ? `
    <details class="archived-practices">
      <summary>Archived (${rolArchivedPractices.length})</summary>
      ${rolArchivedPractices.map((p) => `
        <div class="practice-row archived">
          <div class="name-row">
            <span class="name">${escHtml(practiceLabel(p))}</span>
            <button type="button" class="practice-restore-btn" data-id="${p.id}">Restore</button>
          </div>
        </div>
      `).join("")}
    </details>
  ` : "");

  document.querySelectorAll("#practicesList .practice-name-input").forEach((input) => {
    const save = async () => {
      const practice = rolPractices.find((p) => String(p.id) === input.dataset.id);
      const name = input.value.trim();
      if (!practice || name === practice.name) return;
      if (!name) { input.value = practice.name; return; }
      input.disabled = true;
      // Log rows reference the practice by name; the FK is ON UPDATE CASCADE, so history follows the rename.
      const { error } = await sb.from("rule_of_life_practices").update({ name }).eq("id", practice.id);
      if (error) {
        alert(error.code === "23505" ? `You already have a practice called "${name}" (it may be archived).` : "Failed to rename: " + error.message);
      }
      await loadSpiritualData();
    };
    input.addEventListener("change", save);
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); input.blur(); }
      if (e.key === "Escape") {
        const practice = rolPractices.find((p) => String(p.id) === input.dataset.id);
        if (practice) input.value = practice.name;
        e.stopPropagation();
        input.blur();
      }
    });
  });

  document.querySelectorAll("#practicesList .practice-archive-btn, #practicesList .practice-restore-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const archiving = btn.classList.contains("practice-archive-btn");
      btn.disabled = true;
      const { error } = await sb.from("rule_of_life_practices")
        .update({ archived_at: archiving ? new Date().toISOString() : null }).eq("id", btn.dataset.id);
      if (error) alert(`Failed to ${archiving ? "archive" : "restore"}: ` + error.message);
      await loadSpiritualData();
    });
  });

  document.querySelectorAll("#practicesList [data-cadence-id], #practicesList [data-target-id]").forEach((input) => {
    input.addEventListener("change", async () => {
      const id = input.dataset.cadenceId || input.dataset.targetId;
      const patch = input.dataset.cadenceId
        ? { cadence: input.value }
        : { target: Math.min(31, Math.max(1, Math.round(Number(input.value)) || 1)) };
      input.disabled = true;
      const { error } = await sb.from("rule_of_life_practices").update(patch).eq("id", id);
      if (error) { alert("Failed to update: " + error.message); }
      await loadSpiritualData();
    });
  });

  document.querySelectorAll("#practicesList input[data-field]").forEach((input) => {
    input.addEventListener("change", async () => {
      const id = input.dataset.id;
      const field = input.dataset.field;
      input.disabled = true;
      const { error } = await sb.from("rule_of_life_practices").update({ [field]: input.checked }).eq("id", id);
      if (error) { alert("Failed to update: " + error.message); }
      await loadSpiritualData();
    });
  });

  document.querySelectorAll("#practicesList input[data-day]").forEach((input) => {
    input.addEventListener("change", async () => {
      const id = input.dataset.id;
      const day = Number(input.dataset.day);
      const practice = rolPractices.find((p) => String(p.id) === id);
      const days = input.checked
        ? [...practice.days, day].sort((a, b) => a - b)
        : practice.days.filter((d) => d !== day);
      input.disabled = true;
      const { error } = await sb.from("rule_of_life_practices").update({ days }).eq("id", id);
      if (error) { alert("Failed to update: " + error.message); }
      await loadSpiritualData();
    });
  });

  document.querySelectorAll("#practicesList .practice-emoji-input").forEach((input) => {
    input.addEventListener("change", async () => {
      const id = input.dataset.id;
      const emoji = input.value.trim() || null;
      input.disabled = true;
      const { error } = await sb.from("rule_of_life_practices").update({ emoji }).eq("id", id);
      if (error) { alert("Failed to update: " + error.message); }
      await loadSpiritualData();
    });
  });
}

function openPracticesDrawer() {
  document.getElementById("practicesDrawer").classList.add("open");
  document.getElementById("practicesBackdrop").classList.add("open");
}
function closePracticesDrawer() {
  document.getElementById("practicesDrawer").classList.remove("open");
  document.getElementById("practicesBackdrop").classList.remove("open");
}

document.getElementById("managePracticesBtn").addEventListener("click", openPracticesDrawer);
document.getElementById("practicesCloseBtn").addEventListener("click", closePracticesDrawer);
document.getElementById("practicesBackdrop").addEventListener("click", closePracticesDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePracticesDrawer(); });

document.getElementById("addPracticeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const emojiInput = document.getElementById("newPracticeEmoji");
  const input = document.getElementById("newPracticeName");
  const name = input.value.trim();
  const emoji = emojiInput.value.trim() || null;
  if (!name) return;
  try {
    // New practices sort first (lowest sort_order) so they show up at the top of the
    // list, checkin groups, and breakdown chart instead of getting buried at the bottom.
    const sortOrder = rolPractices.length ? Math.min(...rolPractices.map((p) => p.sort_order)) - 1 : 1;
    // New practices start opted out of every time slot — the person adding it picks
    // where it belongs afterward via the checkboxes, rather than it defaulting into all four.
    const { error } = await sb.from("rule_of_life_practices").insert({
      name, emoji, sort_order: sortOrder,
      cadence: document.getElementById("newPracticeCadence").value,
      morning: false, mid_morning: false, noon: false, after_work: false, night: false,
    });
    if (error) throw error;
    emojiInput.value = "";
    input.value = "";
    await loadSpiritualData();
  } catch (err) {
    alert("Failed to add practice: " + (err && err.message ? err.message : String(err)));
  }
});
