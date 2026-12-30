// GSD → Alerts: the full list of alerts (open, upcoming and done) as a table, plus a form to
// add your own reminders for a future date. An alert with a due date stays off Today until
// that date, then sits at the top of Today until marked done (see renderTodayAlerts in
// today.js). Alerts Claude writes land in the same table.
let alertsRows = [];
let alertsLoadedOnce = false;
let alertsEditingId = null;
// "active" = the list of alerts on Today or upcoming; "week" / "month" = calendar by
// pop-up date; "archive" = done (marked done alerts move here).
let alertsView = "active";

// Column sorting, kept separately per view and reset every time the tab is opened, so it
// always starts most recently added first (user's choice; sorting by pop-up date put
// reminders from years out on top). In the archive the Status column is "Done on", so
// its sort is by when it was finished.
const ALERTS_SORT_DEFAULTS = { active: { key: "added", dir: -1 }, archive: { key: "status", dir: -1 } };
const ALERT_STATUS_RANK = { open: 0, upcoming: 1, done: 2 };
let alertsSort = { ...ALERTS_SORT_DEFAULTS };

function alertSortValue(a, key, archive) {
  switch (key) {
    case "date": return a.due_date;
    case "added": return a.created_at;
    case "title": return a.title.toLowerCase();
    case "priority": return ALERT_PRIORITY_RANK[a.priority] ?? 2;
    case "category": return a.category ? a.category.toLowerCase() : null;
    case "status": return archive ? a.done_at : ALERT_STATUS_RANK[alertStatus(a).key];
  }
}

function compareAlerts(a, b, archive) {
  const { key, dir } = alertsSort[archive ? "archive" : "active"];
  // Priority reads "highest first" when descending, so flip its rank (urgent = 0).
  const d = key === "priority" ? -dir : dir;
  return compareNullsLast(alertSortValue(a, key, archive), alertSortValue(b, key, archive), d) ||
    new Date(b.created_at) - new Date(a.created_at);
}

// Opening the tab (tabs.js): back to the default sort, then fresh data.
function openAlertsTab() {
  alertsSort = { ...ALERTS_SORT_DEFAULTS };
  if (alertsLoadedOnce) renderAlertsTable();
  loadAlertsData();
}

async function loadAlertsData() {
  const loading = document.getElementById("alertsLoading");
  if (!alertsLoadedOnce) loading.classList.remove("hidden");
  const { data, error } = await sb.from("alerts").select("*");
  if (error) {
    loading.textContent = "Error loading alerts: " + error.message;
    loading.classList.remove("hidden");
    return;
  }
  loading.classList.add("hidden");
  alertsRows = data || [];
  alertsLoadedOnce = true;
  markUpdated("alertsUpdatedAt");
  renderAlertsTable();
}

function alertStatus(a) {
  if (a.done_at) return { key: "done", label: "Done" };
  if (a.due_date && a.due_date > todayLocalStr()) return { key: "upcoming", label: "Upcoming" };
  return { key: "open", label: "On Today" };
}

function renderAlertsTable() {
  const body = document.getElementById("alertsTableBody");
  const filterEl = document.getElementById("alertsStatusFilter");
  const filter = filterEl.value;
  const archive = alertsView === "archive";
  const calendar = alertsView === "week" || alertsView === "month";
  filterEl.classList.toggle("hidden", archive || calendar);
  document.getElementById("alertsTable").classList.toggle("hidden", calendar);
  document.getElementById("alertsCalendar").classList.toggle("hidden", !calendar);
  document.querySelectorAll("[data-alerts-view]").forEach((b) => b.classList.toggle("on", b.dataset.alertsView === alertsView));
  if (calendar) renderAlertsCalendar();
  const rows = alertsRows
    .filter((a) => (archive ? !!a.done_at : !a.done_at && (!filter || alertStatus(a).key === filter)))
    .sort((a, b) => compareAlerts(a, b, archive));

  const sort = alertsSort[archive ? "archive" : "active"];
  document.querySelectorAll("[data-alerts-sort]").forEach((th) => {
    th.querySelector(".sort-indicator").textContent =
      th.dataset.alertsSort === sort.key ? (sort.dir === 1 ? " ▲" : " ▼") : "";
  });
  document.getElementById("alertsStatusHeader").textContent = archive ? "Done on" : "Status";

  const counts = { open: 0, upcoming: 0, done: 0 };
  alertsRows.forEach((a) => counts[alertStatus(a).key]++);
  document.getElementById("alertsTableHeading").firstChild.textContent = archive ? "Archive " : "Alerts ";
  document.getElementById("alertsCount").textContent = archive
    ? `${counts.done} done`
    : `${counts.open} on Today · ${counts.upcoming} upcoming`;
  document.getElementById("alertsArchiveCount").textContent = counts.done ? `(${counts.done})` : "";

  const cats = [...new Set(alertsRows.map((a) => a.category).filter(Boolean))].sort();
  document.getElementById("alertCategoryList").innerHTML = cats.map((c) => `<option value="${escHtml(c)}">`).join("");

  if (!rows.length) {
    const msg = archive ? "Nothing archived yet — alerts you mark done land here."
      : filter ? "No alerts match this filter." : "No active alerts — add one above.";
    body.innerHTML = `<tr><td colspan="7" class="journal-empty hint">${msg}</td></tr>`;
    return;
  }

  body.innerHTML = rows.map((a) => {
    const st = alertStatus(a);
    const dateText = a.due_date
      ? new Date(a.due_date + "T00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" })
      : `<span class="hint">No date</span>`;
    const link = a.link ? ` <a class="alert-link" href="${escHtml(a.link)}" ${a.link.startsWith("#") ? "" : `target="_blank" rel="noopener"`}>Open ↗</a>` : "";
    return `<tr class="alerts-row alerts-${st.key}">
      <td class="alerts-date"><button type="button" class="link-btn alerts-date-btn" data-alert-date="${a.id}" title="Change the date">${dateText}</button></td>
      <td>
        <button type="button" class="link-btn alerts-title" data-alert-edit="${a.id}" title="Edit">${escHtml(a.title)}</button>
        ${a.detail ? `<div class="alert-detail">${escHtml(a.detail)}</div>` : ""}
        ${a.source === "claude" || link ? `<div class="alert-meta">${a.source === "claude" ? "from Claude" : ""}${link}</div>` : ""}
      </td>
      <td><span class="alerts-priority alerts-priority-${escHtml(a.priority)}">${escHtml(a.priority)}</span></td>
      <td>${a.category ? escHtml(a.category) : ""}</td>
      <td class="alerts-date">${new Date(a.created_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</td>
      <td>${a.done_at
        ? new Date(a.done_at).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })
        : `<span class="alerts-status alerts-status-${st.key}">${st.label}</span>`}</td>
      <td class="alerts-actions">
        ${a.done_at
          ? `<button type="button" data-alert-reopen="${a.id}" title="Move back to active">Restore</button>`
          : `<button type="button" data-alert-finish="${a.id}">✓ Done</button>`}
        <button type="button" class="alerts-delete" data-alert-delete="${a.id}" title="Delete">✕</button>
      </td>
    </tr>`;
  }).join("");

  bindAlertActions(body);
  body.querySelectorAll("[data-alert-date]").forEach((b) => b.addEventListener("click", () => editAlertDate(Number(b.dataset.alertDate), b)));
  body.querySelectorAll("[data-alert-delete]").forEach((b) => b.addEventListener("click", () => deleteAlertRow(Number(b.dataset.alertDelete))));
}

// Edit / done / restore buttons, shared by the table and the calendar.
function bindAlertActions(root) {
  root.querySelectorAll("[data-alert-edit]").forEach((b) => b.addEventListener("click", () => startAlertEdit(Number(b.dataset.alertEdit))));
  root.querySelectorAll("[data-alert-finish]").forEach((b) => b.addEventListener("click", () => updateAlertRow(Number(b.dataset.alertFinish), { done_at: new Date().toISOString() })));
  root.querySelectorAll("[data-alert-reopen]").forEach((b) => b.addEventListener("click", () => updateAlertRow(Number(b.dataset.alertReopen), { done_at: null })));
}

// ---------- week + month calendar ----------
// Alerts sit on their pop-up date. Done ones stay there, crossed out; undated ones are
// listed underneath. alertsCalDate is the selected day and decides which week/month shows.
let alertsCalDate = null; // "YYYY-MM-DD"

const alertsCalParse = (s) => new Date(s + "T00:00");
const alertsCalAdd = (s, n) => toLocalDateStr(addDaysLocal(alertsCalParse(s), n));
const alertsCalWeekStart = (s) => alertsCalAdd(s, -((alertsCalParse(s).getDay() + 6) % 7)); // Monday, like the rest of the app

function compareCalendarAlerts(a, b) {
  return !!a.done_at - !!b.done_at ||
    (ALERT_PRIORITY_RANK[a.priority] ?? 2) - (ALERT_PRIORITY_RANK[b.priority] ?? 2) ||
    a.title.localeCompare(b.title);
}

const alertsOnDay = (day) => alertsRows.filter((a) => a.due_date === day).sort(compareCalendarAlerts);

function alertCalClass(a) {
  if (a.done_at) return "is-done";
  return a.due_date && a.due_date < todayLocalStr() ? "is-late" : `is-${a.priority}`;
}

function alertCalItemHtml(a) {
  const late = !a.done_at && a.due_date && a.due_date < todayLocalStr();
  const link = a.link ? `<a class="alert-link" href="${escHtml(a.link)}" ${a.link.startsWith("#") ? "" : `target="_blank" rel="noopener"`}>Open ↗</a>` : "";
  const meta = [late ? `<span class="alert-late">Overdue</span>` : "", a.category ? escHtml(a.category) : "", link].filter(Boolean).join(" · ");
  return `<div class="alerts-cal-item ${escHtml(alertCalClass(a))}"${a.done_at ? "" : ` data-alert-drag="${a.id}"`}>
    <div class="alerts-cal-item-text">
      <button type="button" class="link-btn alerts-cal-item-title" data-alert-edit="${a.id}" title="Edit">${escHtml(a.title)}</button>
      ${meta ? `<div class="alert-meta">${meta}</div>` : ""}
    </div>
    ${a.done_at
      ? `<button type="button" data-alert-reopen="${a.id}" title="Move back to active">Restore</button>`
      : `<button type="button" data-alert-finish="${a.id}">✓ Done</button>`}
  </div>`;
}

function alertsWeekHtml(start) {
  const days = Array.from({ length: 7 }, (_, i) => alertsCalAdd(start, i));
  return `<div class="alerts-week">${days.map((day) => {
    const items = alertsOnDay(day);
    const d = alertsCalParse(day);
    return `<section class="alerts-week-day${day === todayLocalStr() ? " is-today" : ""}" data-alerts-drop="${day}">
      <h4>${d.toLocaleDateString([], { weekday: "short" })} <span>${d.toLocaleDateString([], { month: "short", day: "numeric" })}</span></h4>
      ${items.map(alertCalItemHtml).join("") || `<div class="hint alerts-week-empty">—</div>`}
    </section>`;
  }).join("")}</div>`;
}

function alertsMonthHtml(selected) {
  const month = selected.slice(0, 7);
  const first = alertsCalWeekStart(month + "-01");
  const last = alertsCalParse(month + "-01");
  last.setMonth(last.getMonth() + 1, 0);
  const end = alertsCalAdd(alertsCalWeekStart(toLocalDateStr(last)), 6);
  const days = [];
  for (let day = first; day <= end; day = alertsCalAdd(day, 1)) days.push(day);

  const cells = days.map((day) => {
    const items = alertsOnDay(day);
    const open = items.filter((a) => !a.done_at).length;
    const cls = [day.slice(0, 7) !== month && "is-outside", day === todayLocalStr() && "is-today", day === selected && "is-selected"].filter(Boolean).join(" ");
    const label = alertsCalParse(day).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    // Titles on a wide screen, dots on a phone (style.css shows one or the other).
    const chips = items.slice(0, 3).map((a) => `<span class="alerts-month-chip ${escHtml(alertCalClass(a))}"${a.done_at ? "" : ` data-alert-drag="${a.id}"`}>${escHtml(a.title)}</span>`).join("");
    return `<button type="button" class="alerts-month-day ${cls}" data-alerts-day="${day}" data-alerts-drop="${day}" aria-pressed="${day === selected}" aria-label="${label}, ${open} open, ${items.length - open} done">
      <span class="alerts-month-num">${Number(day.slice(8))}</span>${chips}
      ${items.length > 3 ? `<span class="alerts-month-more">+${items.length - 3}<span class="alerts-month-more-word"> more</span></span>` : ""}
    </button>`;
  }).join("");

  const items = alertsOnDay(selected);
  return `<div class="alerts-month">
      ${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="alerts-month-head">${d}</div>`).join("")}
      ${cells}
    </div>
    <h4 class="alerts-cal-subhead">${alertsCalParse(selected).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</h4>
    ${items.map(alertCalItemHtml).join("") || `<div class="hint">No alerts on this day.</div>`}`;
}

function renderAlertsCalendar() {
  if (!alertsCalDate) alertsCalDate = todayLocalStr();
  const week = alertsView === "week";
  const start = alertsCalWeekStart(alertsCalDate);
  const fmt = (s, opts) => alertsCalParse(s).toLocaleDateString([], opts);
  document.getElementById("alertsCalTitle").textContent = week
    ? `${fmt(start, { month: "short", day: "numeric" })} – ${fmt(alertsCalAdd(start, 6), { month: "short", day: "numeric", year: "numeric" })}`
    : fmt(alertsCalDate, { month: "long", year: "numeric" });

  const undated = alertsRows.filter((a) => !a.due_date && !a.done_at).sort(compareCalendarAlerts);
  const body = document.getElementById("alertsCalBody");
  body.innerHTML = (week ? alertsWeekHtml(start) : alertsMonthHtml(alertsCalDate)) +
    (undated.length ? `<h4 class="alerts-cal-subhead">No date</h4>${undated.map(alertCalItemHtml).join("")}` : "");

  bindAlertActions(body);
  body.querySelectorAll("[data-alerts-day]").forEach((b) => b.addEventListener("click", () => {
    alertsCalDate = b.dataset.alertsDay;
    renderAlertsCalendar();
    body.querySelector(`[data-alerts-day="${alertsCalDate}"]`).focus({ preventScroll: true });
  }));
}

// ---------- drag an alert to another day ----------
// Pointer events rather than HTML drag-and-drop, which phones don't support reliably.
// A mouse drags right away; a finger presses and holds first, so swiping still scrolls.
const ALERT_DRAG_HOLD_MS = 350;
const ALERT_DRAG_SLOP = 6; // px of movement before a press counts as a drag (mouse) or scroll (touch)
let alertDrag = null; // { id, pointerId, el, x, y, touch, active, timer, ghost, target, scrollFrame }

async function moveAlertToDay(id, day) {
  const row = alertsRows.find((a) => a.id === id);
  if (!row || row.due_date === day) return;
  const original = row.due_date;
  const show = (due) => {
    row.due_date = due;
    if (alertsEditingId === id) document.getElementById("alertDueInput").value = due || "";
    renderAlertsTable();
  };
  show(day);
  const { error } = await sb.from("alerts").update({ due_date: day }).eq("id", id);
  if (error) {
    if (row.due_date === day) show(original);
    alert("Couldn't move the alert: " + error.message);
  }
}

function startAlertDrag() {
  const d = alertDrag;
  d.active = true;
  d.ghost = document.createElement("div");
  d.ghost.className = "alerts-drag-ghost";
  d.ghost.textContent = alertsRows.find((a) => a.id === d.id)?.title || "";
  document.body.append(d.ghost);
  d.el.classList.add("is-dragging");
  document.body.classList.add("alerts-dragging");
  updateAlertDrag();
  // Near the top or bottom of the screen, scroll so off-screen days can be reached.
  const step = () => {
    if (alertDrag !== d) return;
    const dy = d.y < 60 ? -10 : d.y > window.innerHeight - 60 ? 10 : 0;
    if (dy) { window.scrollBy(0, dy); updateAlertDrag(); }
    d.scrollFrame = requestAnimationFrame(step);
  };
  d.scrollFrame = requestAnimationFrame(step);
}

function updateAlertDrag() {
  const d = alertDrag;
  d.ghost.style.transform = `translate(${d.x}px, ${d.y}px) translate(-50%, -120%)`;
  const target = document.elementFromPoint(d.x, d.y)?.closest("[data-alerts-drop]") || null;
  if (target === d.target) return;
  d.target?.classList.remove("is-drop-target");
  target?.classList.add("is-drop-target");
  d.target = target;
}

function endAlertDrag(drop) {
  const d = alertDrag;
  if (!d) return;
  alertDrag = null;
  clearTimeout(d.timer);
  if (!d.active) return;
  cancelAnimationFrame(d.scrollFrame);
  d.ghost.remove();
  d.el.classList.remove("is-dragging");
  d.target?.classList.remove("is-drop-target");
  document.body.classList.remove("alerts-dragging");
  // Letting go also fires a click, which would open the editor or select the day.
  const swallow = (e) => { e.preventDefault(); e.stopPropagation(); };
  document.addEventListener("click", swallow, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", swallow, { capture: true }), 50);
  if (drop && d.target) moveAlertToDay(d.id, d.target.dataset.alertsDrop);
}

document.getElementById("alertsCalBody").addEventListener("pointerdown", (e) => {
  const el = e.target.closest("[data-alert-drag]");
  if (!el || alertDrag || e.button !== 0 || !e.isPrimary || e.target.closest("a, [data-alert-finish]")) return;
  const touch = e.pointerType !== "mouse";
  alertDrag = { id: Number(el.dataset.alertDrag), pointerId: e.pointerId, el, x: e.clientX, y: e.clientY, touch, active: false, target: null };
  if (touch) alertDrag.timer = setTimeout(startAlertDrag, ALERT_DRAG_HOLD_MS);
});
document.addEventListener("pointermove", (e) => {
  const d = alertDrag;
  if (!d || e.pointerId !== d.pointerId) return;
  if (!d.active) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < ALERT_DRAG_SLOP) return;
    if (d.touch) { endAlertDrag(false); return; } // moved before the hold finished: a scroll
  }
  d.x = e.clientX;
  d.y = e.clientY;
  if (d.active) updateAlertDrag();
  else startAlertDrag();
});
document.addEventListener("pointerup", (e) => { if (e.pointerId === alertDrag?.pointerId) endAlertDrag(true); });
document.addEventListener("pointercancel", (e) => { if (e.pointerId === alertDrag?.pointerId) endAlertDrag(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") endAlertDrag(false); });
// While a finger is dragging, keep the page from scrolling and the long-press menu from opening.
document.addEventListener("touchmove", (e) => { if (alertDrag?.active) e.preventDefault(); }, { passive: false });
document.addEventListener("contextmenu", (e) => { if (alertDrag?.touch) e.preventDefault(); });

function moveAlertsCalendar(dir) {
  if (alertsView === "week") {
    alertsCalDate = alertsCalAdd(alertsCalDate, 7 * dir);
  } else {
    const d = alertsCalParse(alertsCalDate.slice(0, 7) + "-01");
    d.setMonth(d.getMonth() + dir);
    const month = toLocalDateStr(d);
    // Land on today when moving back to this month, else on the 1st.
    alertsCalDate = month.slice(0, 7) === todayLocalStr().slice(0, 7) ? todayLocalStr() : month;
  }
  renderAlertsCalendar();
}

document.getElementById("alertsCalPrev").addEventListener("click", () => moveAlertsCalendar(-1));
document.getElementById("alertsCalNext").addEventListener("click", () => moveAlertsCalendar(1));
document.getElementById("alertsCalToday").addEventListener("click", () => {
  alertsCalDate = todayLocalStr();
  renderAlertsCalendar();
});

async function updateAlertRow(id, patch) {
  const { error } = await sb.from("alerts").update(patch).eq("id", id);
  if (error) { alert("Couldn't update alert: " + error.message); return; }
  const row = alertsRows.find((a) => a.id === id);
  if (row) Object.assign(row, patch);
  renderAlertsTable();
}

// Click a "Pops up" date to change it in place. A picked or fully typed date saves right
// away; clearing it saves on leaving the field (a half-typed date also reads as empty, so
// that only counts when the field is really blank). Escape puts the old date back.
function editAlertDate(id, btn) {
  const row = alertsRows.find((a) => a.id === id);
  if (!row) return;
  const original = row.due_date;
  const input = document.createElement("input");
  input.type = "date";
  input.className = "alerts-date-input";
  input.value = original || "";
  input.setAttribute("aria-label", `Pops up on, for ${row.title}`);
  btn.replaceWith(input);

  let saving = Promise.resolve();
  const save = (due) => {
    saving = saving.then(async () => {
      if (due === row.due_date) return;
      const { error } = await sb.from("alerts").update({ due_date: due }).eq("id", id);
      if (error) { alert("Couldn't change the date: " + error.message); return; }
      row.due_date = due;
      if (alertsEditingId === id) document.getElementById("alertDueInput").value = due || "";
    });
  };
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await saving;
    renderAlertsTable();
  };
  // Typing a year passes through 0002, 0020…, so wait for a real one.
  const complete = () => input.value >= "2000-01-01";
  input.addEventListener("change", () => { if (complete()) save(input.value); });
  const finish = () => {
    if (closed) return;
    if (complete()) save(input.value);
    else if (!input.value && !input.validity.badInput) save(null);
    close();
  };
  input.addEventListener("blur", finish);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); finish(); }
    if (e.key === "Escape") { save(original); close(); }
  });
  input.focus();
  try { input.showPicker(); } catch (_) { /* no picker here — typing still works */ }
}

async function deleteAlertRow(id) {
  const row = alertsRows.find((a) => a.id === id);
  if (!row || !confirm(`Delete "${row.title}"? This can't be undone.`)) return;
  const { error } = await sb.from("alerts").delete().eq("id", id);
  if (error) { alert("Couldn't delete alert: " + error.message); return; }
  alertsRows = alertsRows.filter((a) => a.id !== id);
  if (alertsEditingId === id) resetAlertForm();
  renderAlertsTable();
}

function startAlertEdit(id) {
  const a = alertsRows.find((x) => x.id === id);
  if (!a) return;
  alertsEditingId = id;
  document.getElementById("alertTitleInput").value = a.title;
  document.getElementById("alertDueInput").value = a.due_date || "";
  document.getElementById("alertPriorityInput").value = a.priority;
  document.getElementById("alertCategoryInput").value = a.category || "";
  document.getElementById("alertDetailInput").value = a.detail || "";
  document.getElementById("alertLinkInput").value = a.link || "";
  document.getElementById("alertsFormHeading").textContent = "Edit alert";
  document.getElementById("alertSaveBtn").textContent = "Save changes";
  document.getElementById("alertCancelEditBtn").classList.remove("hidden");
  document.getElementById("alertsFormPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  document.getElementById("alertTitleInput").focus();
}

function resetAlertForm() {
  alertsEditingId = null;
  document.getElementById("alertForm").reset();
  document.getElementById("alertsFormHeading").textContent = "Add an alert";
  document.getElementById("alertSaveBtn").textContent = "Add alert";
  document.getElementById("alertCancelEditBtn").classList.add("hidden");
}

document.getElementById("alertForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = document.getElementById("alertTitleInput").value.trim();
  if (!title) return;
  const fields = {
    title,
    due_date: document.getElementById("alertDueInput").value || null,
    priority: document.getElementById("alertPriorityInput").value,
    category: document.getElementById("alertCategoryInput").value.trim() || null,
    detail: document.getElementById("alertDetailInput").value.trim() || null,
    link: document.getElementById("alertLinkInput").value.trim() || null,
  };
  const btn = document.getElementById("alertSaveBtn");
  btn.disabled = true;
  const { data, error } = alertsEditingId
    ? await sb.from("alerts").update(fields).eq("id", alertsEditingId).select().single()
    : await sb.from("alerts").insert({ ...fields, source: "me" }).select().single();
  btn.disabled = false;
  if (error) { alert("Couldn't save alert: " + error.message); return; }
  if (alertsEditingId) alertsRows = alertsRows.map((a) => (a.id === data.id ? data : a));
  else alertsRows.push(data);
  resetAlertForm();
  renderAlertsTable();
});

document.getElementById("alertCancelEditBtn").addEventListener("click", resetAlertForm);
document.getElementById("alertsStatusFilter").addEventListener("change", renderAlertsTable);
document.querySelectorAll("[data-alerts-sort]").forEach((th) => th.addEventListener("click", () => {
  const view = alertsView === "archive" ? "archive" : "active";
  const key = th.dataset.alertsSort;
  const cur = alertsSort[view];
  // Same column flips direction; a new column starts A→Z for text, newest/highest first otherwise.
  const dir = cur.key === key ? -cur.dir : (key === "title" || key === "category" ? 1 : -1);
  alertsSort = { ...alertsSort, [view]: { key, dir } };
  renderAlertsTable();
}));
document.querySelectorAll("[data-alerts-view]").forEach((b) => b.addEventListener("click", () => {
  alertsView = b.dataset.alertsView;
  renderAlertsTable();
}));
