// GSD → Alerts: the full list of alerts (open, upcoming and done) as a table, plus a form to
// add your own reminders for a future date. An alert with a due date stays off Today until
// that date, then sits at the top of Today until marked done (see renderTodayAlerts in
// today.js). Alerts Claude writes land in the same table.
let alertsRows = [];
let alertsLoadedOnce = false;
let alertsEditingId = null;
// "active" = on Today or upcoming; "archive" = done (marked done alerts move here).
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
  filterEl.classList.toggle("hidden", archive);
  document.querySelectorAll("[data-alerts-view]").forEach((b) => b.classList.toggle("on", b.dataset.alertsView === alertsView));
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

  body.querySelectorAll("[data-alert-edit]").forEach((b) => b.addEventListener("click", () => startAlertEdit(Number(b.dataset.alertEdit))));
  body.querySelectorAll("[data-alert-date]").forEach((b) => b.addEventListener("click", () => editAlertDate(Number(b.dataset.alertDate), b)));
  body.querySelectorAll("[data-alert-finish]").forEach((b) => b.addEventListener("click", () => updateAlertRow(Number(b.dataset.alertFinish), { done_at: new Date().toISOString() })));
  body.querySelectorAll("[data-alert-reopen]").forEach((b) => b.addEventListener("click", () => updateAlertRow(Number(b.dataset.alertReopen), { done_at: null })));
  body.querySelectorAll("[data-alert-delete]").forEach((b) => b.addEventListener("click", () => deleteAlertRow(Number(b.dataset.alertDelete))));
}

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
