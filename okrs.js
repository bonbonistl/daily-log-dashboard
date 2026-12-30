// GSD → OKRs: big one-time goals (okr_objectives), each with key results to check off
// (okr_key_results). Recurring things belong in Habits instead.
let okrObjectives = [];
let okrKeyResults = [];
let okrEditingId = null; // the objective whose card is in edit mode
let okrShowDone = false;

async function loadOkrData() {
  const loading = document.getElementById("okrLoading");
  const [objRes, krRes] = await Promise.all([
    sb.from("okr_objectives").select("*").order("sort_order").order("id"),
    sb.from("okr_key_results").select("*").order("sort_order").order("id"),
  ]);
  const error = objRes.error || krRes.error;
  if (error) {
    loading.textContent = "Error loading OKRs: " + error.message;
    loading.classList.remove("hidden");
    return;
  }
  loading.classList.add("hidden");
  // The Health tab's first load hides every .panel in the app until it finishes.
  document.getElementById("okrFormPanel").classList.remove("hidden");
  okrObjectives = objRes.data;
  okrKeyResults = krRes.data;
  markUpdated("okrUpdatedAt");
  renderOkrs();
}

const okrTable = (kind) => (kind === "kr" ? "okr_key_results" : "okr_objectives");
const okrRows = (kind) => (kind === "kr" ? okrKeyResults : okrObjectives);

function okrDateText(dateStr) {
  const sameYear = dateStr.slice(0, 4) === todayLocalStr().slice(0, 4);
  return new Date(dateStr + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

function okrCardHtml(o) {
  const krs = okrKeyResults.filter((k) => k.objective_id === o.id);
  const done = krs.filter((k) => k.done_at).length;
  const pct = krs.length ? Math.round((done / krs.length) * 100) : 0;
  const editing = okrEditingId === o.id;
  const today = todayLocalStr();

  const krHtml = (k) => editing ? `
    <li class="okr-kr-edit">
      <input type="text" data-okr-field="title" data-kind="kr" data-id="${k.id}" value="${escHtml(k.title)}" maxlength="300" aria-label="Key result" />
      <input type="date" data-okr-field="due_date" data-kind="kr" data-id="${k.id}" value="${k.due_date || ""}" aria-label="Due date" />
      <button type="button" data-okr-delete="${k.id}" data-kind="kr" title="Delete key result" aria-label="Delete key result">✕</button>
    </li>` : `
    <li>
      <label class="okr-kr ${k.done_at ? "done" : ""}">
        <input type="checkbox" data-okr-check="${k.id}" ${k.done_at ? "checked" : ""} />
        <span class="okr-kr-title">${escHtml(k.title)}</span>
        ${k.due_date ? `<span class="okr-kr-due ${!k.done_at && k.due_date < today ? "late" : ""}">${okrDateText(k.due_date)}</span>` : ""}
      </label>
    </li>`;

  return `
    <section class="panel okr-card ${o.done_at ? "okr-done" : ""}" data-okr="${o.id}">
      <div class="okr-head">
        ${editing ? `
          <input type="text" class="okr-title-input" data-okr-field="title" data-kind="obj" data-id="${o.id}" value="${escHtml(o.title)}" maxlength="200" aria-label="Objective" />
          <input type="date" data-okr-field="target_date" data-kind="obj" data-id="${o.id}" value="${o.target_date || ""}" aria-label="Target date" />
        ` : `
          <h2>${escHtml(o.title)}</h2>
          <span class="hint">${o.done_at ? `Completed ${okrDateText(toLocalDateStr(new Date(o.done_at)))}` : o.target_date ? `by ${okrDateText(o.target_date)}` : ""}</span>
        `}
      </div>
      ${krs.length ? `
        <div class="okr-progress">
          <div class="rol-breakdown-bar-track"><div class="rol-breakdown-bar" style="width:${pct}%"></div></div>
          <span>${done}/${krs.length} key results</span>
        </div>` : ""}
      <ul class="okr-krs">${krs.map(krHtml).join("")}</ul>
      ${o.done_at ? "" : `
        <form class="okr-form" data-okr-add="${o.id}">
          <input type="text" placeholder="Add a key result" aria-label="New key result" required maxlength="300" autocomplete="off" />
          <label>By <input type="date" /></label>
          <button type="submit">Add</button>
        </form>`}
      <div class="okr-actions">
        <button type="button" data-okr-complete="${o.id}">${o.done_at ? "Reopen" : "✓ Mark complete"}</button>
        <button type="button" data-okr-edit="${o.id}">${editing ? "Done editing" : "Edit"}</button>
        ${editing ? `<button type="button" class="okr-delete" data-okr-delete="${o.id}" data-kind="obj">Delete objective</button>` : ""}
      </div>
    </section>`;
}

function renderOkrs() {
  const list = document.getElementById("okrList");
  const active = okrObjectives.filter((o) => !o.done_at);
  const completed = okrObjectives.filter((o) => o.done_at);
  list.innerHTML = (active.length ? active.map(okrCardHtml).join("")
    : `<section class="panel"><div class="journal-empty">No open objectives. Add one above.</div></section>`) +
    (completed.length ? `
      <button type="button" class="today-toggle" id="okrDoneToggle">${okrShowDone ? "▾" : "▸"} Completed <span class="hint">${completed.length}</span></button>
      ${okrShowDone ? completed.map(okrCardHtml).join("") : ""}` : "");

  document.getElementById("okrDoneToggle")?.addEventListener("click", () => { okrShowDone = !okrShowDone; renderOkrs(); });

  list.querySelectorAll("[data-okr-check]").forEach((box) => box.addEventListener("change", async () => {
    box.disabled = true;
    await updateOkrRow("kr", Number(box.dataset.okrCheck), { done_at: box.checked ? new Date().toISOString() : null });
    renderOkrs();
  }));

  // Edits save as you leave each field, without a re-render, so focus isn't lost moving between fields.
  list.querySelectorAll("[data-okr-field]").forEach((input) => input.addEventListener("change", async () => {
    const { kind, okrField: field } = input.dataset;
    const id = Number(input.dataset.id);
    const row = okrRows(kind).find((r) => r.id === id);
    const value = input.value.trim() || null;
    if (field === "title" && !value) { input.value = row.title; return; }
    if (!(await updateOkrRow(kind, id, { [field]: value }))) input.value = row[field] || "";
  }));

  list.querySelectorAll("[data-okr-edit]").forEach((btn) => btn.addEventListener("click", () => {
    const id = Number(btn.dataset.okrEdit);
    okrEditingId = okrEditingId === id ? null : id;
    renderOkrs();
  }));

  list.querySelectorAll("[data-okr-complete]").forEach((btn) => btn.addEventListener("click", async () => {
    const id = Number(btn.dataset.okrComplete);
    const row = okrObjectives.find((o) => o.id === id);
    btn.disabled = true;
    if (await updateOkrRow("obj", id, { done_at: row.done_at ? null : new Date().toISOString() })) okrEditingId = null;
    renderOkrs();
  }));

  list.querySelectorAll("[data-okr-delete]").forEach((btn) => btn.addEventListener("click", () => deleteOkrRow(btn.dataset.kind, Number(btn.dataset.okrDelete))));

  list.querySelectorAll("[data-okr-add]").forEach((form) => form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const objectiveId = Number(form.dataset.okrAdd);
    const [titleInput, dateInput] = form.querySelectorAll("input");
    const title = titleInput.value.trim();
    if (!title) return;
    const siblings = okrKeyResults.filter((k) => k.objective_id === objectiveId);
    const added = await insertOkrRow("kr", form, {
      objective_id: objectiveId, title, due_date: dateInput.value || null,
      sort_order: Math.max(0, ...siblings.map((k) => k.sort_order)) + 1,
    });
    // Ready for the next one: key results usually get typed in a batch.
    if (added) list.querySelector(`[data-okr-add="${objectiveId}"] input`)?.focus();
  }));
}

async function updateOkrRow(kind, id, patch) {
  const { error } = await sb.from(okrTable(kind)).update(patch).eq("id", id);
  if (error) { alert("Couldn't save: " + error.message); return false; }
  Object.assign(okrRows(kind).find((r) => r.id === id), patch);
  return true;
}

async function insertOkrRow(kind, form, fields) {
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  const { data, error } = await sb.from(okrTable(kind)).insert(fields).select().single();
  btn.disabled = false;
  if (error) { alert("Couldn't add: " + error.message); return false; }
  okrRows(kind).push(data);
  form.reset();
  renderOkrs();
  return true;
}

async function deleteOkrRow(kind, id) {
  const row = okrRows(kind).find((r) => r.id === id);
  const extra = kind === "obj" ? " and all its key results" : "";
  if (!row || !confirm(`Delete "${row.title}"${extra}? This can't be undone.`)) return;
  const { error } = await sb.from(okrTable(kind)).delete().eq("id", id);
  if (error) { alert("Couldn't delete: " + error.message); return; }
  if (kind === "obj") {
    okrObjectives = okrObjectives.filter((o) => o.id !== id);
    okrKeyResults = okrKeyResults.filter((k) => k.objective_id !== id);
    okrEditingId = null;
  } else {
    okrKeyResults = okrKeyResults.filter((k) => k.id !== id);
  }
  renderOkrs();
}

document.getElementById("okrForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = document.getElementById("okrTitleInput").value.trim();
  if (!title) return;
  insertOkrRow("obj", e.target, {
    title,
    target_date: document.getElementById("okrDateInput").value || null,
    sort_order: Math.max(0, ...okrObjectives.map((o) => o.sort_order)) + 1,
  });
});
