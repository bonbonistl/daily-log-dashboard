// Quick log: foods Justin eats often, saved in `food_favorites`. One tap logs one to the
// journal (daily_log, right now) from the Today tab or the journal drawer, or adds it to a
// time slot on Health → Plan (see quickPlanHtml, used by food_plan.js).
let quickFoods = [];
let quickFoodsPromise = null; // shared so every caller awaits the same first load

function loadQuickFoods() {
  if (!quickFoodsPromise) {
    quickFoodsPromise = sb.from("food_favorites").select("*").order("sort_order").order("id").then(({ data, error }) => {
      if (error) { console.warn("Failed to load quick foods", error); quickFoodsPromise = null; return false; }
      quickFoods = data || [];
      return true;
    });
  }
  return quickFoodsPromise;
}

// ---------- quick log (Today tab + journal drawer) ----------
// Each place has its own state, so a form open in one isn't affected by the other.
const quickLogState = {
  todayQuickLog: { edit: false, form: null, msg: "", undoId: null },
  journalQuickLog: { edit: false, form: null, msg: "", undoId: null },
};

// First call loads and draws; later calls (background refreshes) leave it alone so a
// half-filled form isn't wiped.
async function initQuickLog(hostId) {
  const el = document.getElementById(hostId);
  if (el.childElementCount) return;
  if (await loadQuickFoods()) renderQuickLog(hostId);
}

function renderAllQuickFoods() {
  Object.keys(quickLogState).forEach((id) => {
    if (document.getElementById(id).childElementCount) renderQuickLog(id);
  });
  if (planLoadedOnce) renderPlan();
}

function quickFoodTitle(f) {
  return f.category === "Water" ? f.details
    : `${f.details} — ${Math.round(f.est_calories)} cal · ${Math.round(f.est_protein_g)} g protein${f.est_fiber_g != null ? ` · ${Math.round(f.est_fiber_g)} g fiber` : ""}`;
}

function quickFormHtml(f) {
  const water = f.category === "Water";
  return `
    <form class="quick-form">
      <input name="label" placeholder="Button name (e.g. Breakfast tacos)" maxlength="60" required value="${escHtml(f.label || "")}" />
      <input name="details" placeholder="What to write in the journal" maxlength="500" required value="${escHtml(f.details || "")}" />
      <div class="quick-form-row">
        <select name="category" aria-label="Type">
          <option value="Food &amp; Drink" ${water ? "" : "selected"}>Food / drink</option>
          <option value="Water" ${water ? "selected" : ""}>Water</option>
        </select>
        <input name="cal" type="number" min="0" step="any" placeholder="cal" aria-label="Calories" value="${f.est_calories ?? ""}" ${water ? "disabled" : "required"} />
        <input name="protein" type="number" min="0" step="any" placeholder="prot g" aria-label="Protein grams" value="${f.est_protein_g ?? ""}" ${water ? "disabled" : "required"} />
        <input name="fiber" type="number" min="0" step="any" placeholder="fiber g" aria-label="Fiber grams (optional)" title="Optional" value="${f.est_fiber_g ?? ""}" ${water ? "disabled" : ""} />
        <button type="submit">${f.id ? "Save" : "Add"}</button>
        <button type="button" class="quick-cancel">Cancel</button>
      </div>
    </form>`;
}

function renderQuickLog(hostId) {
  const el = document.getElementById(hostId);
  const st = quickLogState[hostId];
  el.innerHTML = `
    <div class="quick-head">
      <span class="today-subhead">Quick log</span>
      <button type="button" class="link-btn quick-edit-toggle">${st.edit ? "Done" : "Edit"}</button>
    </div>
    ${st.edit ? `<div class="hint">Tap a food to change it, or × to take it off this list. Your journal isn't affected.</div>` : ""}
    <div class="quick-chips">
      ${quickFoods.map((f) => `<span class="quick-chip-wrap"><button type="button" class="quick-chip" data-id="${f.id}" title="${escHtml(quickFoodTitle(f))}">${escHtml(f.label)}</button>${
        st.edit ? `<button type="button" class="quick-chip-remove" data-id="${f.id}" aria-label="Remove ${escHtml(f.label)}">&times;</button>` : ""}</span>`).join("")}
      ${st.edit || !quickFoods.length ? `<button type="button" class="quick-chip quick-new">+ New</button>` : ""}
    </div>
    ${st.form ? quickFormHtml(st.form) : ""}
    <div class="quick-msg" role="status">${escHtml(st.msg)}${st.undoId ? ` <button type="button" class="link-btn quick-undo">Undo</button>` : ""}</div>`;

  el.querySelector(".quick-edit-toggle").addEventListener("click", () => {
    st.edit = !st.edit; st.form = null; st.msg = ""; st.undoId = null;
    renderQuickLog(hostId);
  });
  el.querySelectorAll(".quick-chip[data-id]").forEach((b) => b.addEventListener("click", () => {
    const f = quickFoods.find((x) => String(x.id) === b.dataset.id);
    if (st.edit) openQuickForm(hostId, f);
    else quickLogFood(hostId, f, b);
  }));
  el.querySelectorAll(".quick-chip-remove").forEach((b) => b.addEventListener("click", () => removeQuickFood(hostId, b)));
  el.querySelector(".quick-new")?.addEventListener("click", () => openQuickForm(hostId, {}));
  el.querySelector(".quick-undo")?.addEventListener("click", (e) => undoQuickLog(hostId, e.target));

  const form = el.querySelector(".quick-form");
  if (!form) return;
  form.addEventListener("submit", (e) => { e.preventDefault(); saveQuickFood(hostId, form); });
  form.querySelector(".quick-cancel").addEventListener("click", () => { st.form = null; renderQuickLog(hostId); });
  form.elements.category.addEventListener("change", () => {
    const water = form.elements.category.value === "Water";
    [form.elements.cal, form.elements.protein].forEach((i) => { i.disabled = water; i.required = !water; });
    form.elements.fiber.disabled = water; // optional, so never required
  });
}

function openQuickForm(hostId, food) {
  quickLogState[hostId].form = food;
  renderQuickLog(hostId);
  document.querySelector(`#${hostId} .quick-form input`).focus();
}

// The journal changed: refresh whatever shows it.
async function refreshAfterQuickLog() {
  const jobs = [];
  if (todayLoadedOnce) jobs.push(loadTodayData());
  if (healthLoadedOnce) jobs.push(loadData());
  await Promise.all(jobs);
  if (document.getElementById("journalDrawer").classList.contains("open")) renderJournal();
}

async function quickLogFood(hostId, f, btn) {
  btn.disabled = true; // no accidental double logs while saving
  const st = quickLogState[hostId];
  const { data, error } = await sb.from("daily_log").insert({
    log_date: todayLocalStr(), log_time: nowTimeStr(), category: f.category, details: f.details,
    est_calories: f.est_calories, est_protein_g: f.est_protein_g, est_fiber_g: f.est_fiber_g,
  }).select("id").single();
  if (error) { btn.disabled = false; alert("Couldn't log that: " + error.message); return; }
  st.msg = `✓ Logged ${f.label} at ${nowTimeStr()}.`;
  st.undoId = data.id;
  renderQuickLog(hostId);
  await refreshAfterQuickLog();
}

async function undoQuickLog(hostId, btn) {
  btn.disabled = true;
  const st = quickLogState[hostId];
  const { error } = await sb.from("daily_log").delete().eq("id", st.undoId);
  if (error) { btn.disabled = false; alert("Couldn't undo: " + error.message); return; }
  st.msg = "Undone."; st.undoId = null;
  renderQuickLog(hostId);
  await refreshAfterQuickLog();
}

async function saveQuickFood(hostId, form) {
  const st = quickLogState[hostId];
  const v = form.elements;
  const water = v.category.value === "Water";
  const fields = {
    label: v.label.value.trim(), details: v.details.value.trim(), category: v.category.value,
    est_calories: water ? null : Number(v.cal.value), est_protein_g: water ? null : Number(v.protein.value),
    est_fiber_g: water || v.fiber.value === "" ? null : Number(v.fiber.value),
  };
  if (!fields.label || !fields.details) return;
  const btn = form.querySelector("[type=submit]");
  btn.disabled = true;
  const id = st.form.id;
  const { data, error } = id
    ? await sb.from("food_favorites").update(fields).eq("id", id).select().single()
    : await sb.from("food_favorites").insert(fields).select().single();
  if (error) { btn.disabled = false; alert("Couldn't save: " + error.message); return; }
  quickFoods = id ? quickFoods.map((f) => (f.id === id ? data : f)) : [...quickFoods, data];
  st.form = null; st.undoId = null;
  st.msg = id ? `Saved ${data.label}.` : `Added ${data.label} to Quick log.`;
  renderAllQuickFoods();
  if (document.getElementById("journalDrawer").classList.contains("open")) renderJournal();
}

async function removeQuickFood(hostId, btn) {
  const f = quickFoods.find((x) => String(x.id) === btn.dataset.id);
  if (!confirm(`Take "${f.label}" off your quick list?`)) return;
  const { error } = await sb.from("food_favorites").delete().eq("id", f.id);
  if (error) { alert("Couldn't remove: " + error.message); return; }
  quickFoods = quickFoods.filter((x) => x.id !== f.id);
  if (quickLogState[hostId].form?.id === f.id) quickLogState[hostId].form = null;
  renderAllQuickFoods();
}

// ---------- "save to quick log" on journal entries ----------
function journalStarHtml(r) {
  if (r.category !== "Food & Drink" && r.category !== "Water") return "";
  const saved = quickFoods.some((f) => f.details.toLowerCase() === (r.details || "").trim().toLowerCase());
  return saved ? `<span class="journal-star" title="On your quick list">★</span>`
    : `<button type="button" class="journal-star" data-id="${r.id}" title="Save to Quick log">☆</button>`;
}

function wireJournalStars(rows) {
  document.querySelectorAll("#journalList button.journal-star").forEach((b) => b.addEventListener("click", () => {
    const r = rows.find((x) => String(x.id) === b.dataset.id);
    const v = categoryValue(r, r.details || "");
    openQuickForm("journalQuickLog", {
      // A short first guess at the name: "Coffee, 12oz (black)" → "Coffee"
      label: r.details.split(/\s*[(,—]/)[0].trim().slice(0, 60),
      details: r.details.trim().slice(0, 500), category: r.category,
      est_calories: v.cal ?? null, est_protein_g: v.prot ?? null, est_fiber_g: v.fiber ?? null,
    });
    document.getElementById("journalQuickLog").scrollIntoView({ behavior: "smooth", block: "start" });
  }));
}

// ---------- quick add on Health → Plan ----------
const planQuickOpen = new Set(); // slots showing their quick-add buttons

function quickPlanHtml(slot) {
  const foods = quickFoods.filter((f) => f.category !== "Water"); // the plan is food only
  if (!foods.length) return "";
  const open = planQuickOpen.has(slot);
  return `
    <div class="plan-quick" data-slot="${slot}">
      <button type="button" class="link-btn plan-quick-toggle" aria-expanded="${open}">${open ? "▾" : "▸"} Quick add</button>
      ${open ? `<div class="quick-chips">${foods.map((f) =>
        `<button type="button" class="quick-chip" data-id="${f.id}" title="${escHtml(quickFoodTitle(f))}">+ ${escHtml(f.label)}</button>`).join("")}</div>` : ""}
    </div>`;
}

function wireQuickPlan() {
  document.querySelectorAll(".plan-quick").forEach((el) => {
    const slot = el.dataset.slot;
    el.querySelector(".plan-quick-toggle").addEventListener("click", () => {
      if (!planQuickOpen.delete(slot)) planQuickOpen.add(slot);
      renderPlan();
    });
    el.querySelectorAll(".quick-chip").forEach((b) => b.addEventListener("click", async () => {
      const f = quickFoods.find((x) => String(x.id) === b.dataset.id);
      b.disabled = true;
      const { error } = await sb.from("food_plan").insert({
        log_date: planViewDate, time_of_day: slot, item: f.details,
        est_calories: f.est_calories, est_protein_g: f.est_protein_g, est_fiber_g: f.est_fiber_g,
      });
      if (error) { b.disabled = false; alert("Failed to add: " + error.message); return; }
      await renderFoodPlanDeepDive();
    }));
  });
}
