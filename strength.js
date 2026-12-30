// Health → Strength: movements (strength_movements), workouts (strength_workouts) and the
// sets in each (strength_sets). Volume is always computed from sets, never stored.
// The apple_* columns on a workout are filled in by Claude from the watch, not here.
let strMovements = [];
let strWorkouts = [];
let strSets = [];
let strOpenId = null;     // workout being edited
let strMovementId = null; // movement whose history is showing
let strLoaded = false;

const STR_PATTERNS = ["Squat", "Hinge", "Lunge", "Push", "Pull", "Core", "Other"];
const STR_WEIGHT_TYPES = { each: "Two dumbbells (×2)", total: "One dumbbell", bodyweight: "Bodyweight" };
const strNum = (n) => Math.round(n).toLocaleString();
const strPlural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Supabase returns at most 1,000 rows per request, and sets will pass that.
async function strFetchAll(table, columns = "*") {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select(columns).order("id").range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

async function loadStrengthData() {
  const status = document.getElementById("strStatus");
  try {
    const [movements, workouts, sets] = await Promise.all([
      strFetchAll("strength_movements"),
      strFetchAll("strength_workouts", "*, daily_log(duration_min, calories, avg_hr, max_hr)"),
      strFetchAll("strength_sets"),
    ]);
    strMovements = movements;
    strWorkouts = workouts;
    strSets = sets;
  } catch (e) {
    status.textContent = "Error loading strength data: " + e.message;
    status.classList.remove("hidden");
    return;
  }
  strLoaded = true;
  status.classList.add("hidden");
  renderStrength();
}

// ---------- calculations ----------
const strMovement = (id) => strMovements.find((m) => m.id === id);
const strWorkout = (id) => strWorkouts.find((w) => w.id === id);

function strSetVolume(s) {
  const times = strMovement(s.movement_id)?.weight_type === "each" ? 2 : 1;
  return (Number(s.weight_lb) || 0) * (s.reps || 0) * times;
}

// Sets without reps haven't been done yet, so they don't count.
function strTotals(sets) {
  const done = sets.filter((s) => s.reps > 0);
  return {
    sets: done.length,
    reps: done.reduce((sum, s) => sum + s.reps, 0),
    volume: done.reduce((sum, s) => sum + strSetVolume(s), 0),
    top: Math.max(0, ...done.map((s) => Number(s.weight_lb) || 0)),
  };
}

function strTotalsText(t) {
  if (!t.sets) return "No sets done yet";
  return `${strPlural(t.sets, "set")} · ${strPlural(t.reps, "rep")}${t.volume ? ` · ${strNum(t.volume)} lb volume` : ""}`;
}

const strSortedWorkouts = () => [...strWorkouts].sort((a, b) => b.workout_date.localeCompare(a.workout_date) || b.id - a.id);
const strWorkoutSets = (id) => strSets.filter((s) => s.workout_id === id);
const strMovementSets = (workoutId, movementId) => strSets
  .filter((s) => s.workout_id === workoutId && s.movement_id === movementId)
  .sort((a, b) => a.set_number - b.set_number || a.id - b.id);

// Movement ids in a workout, in the order they were added.
function strWorkoutMovementIds(workoutId) {
  const sets = strWorkoutSets(workoutId).sort((a, b) => a.position - b.position || a.id - b.id);
  return [...new Set(sets.map((s) => s.movement_id))];
}

// Workouts where this movement was actually done, newest first.
const strMovementHistory = (movementId) => strSortedWorkouts()
  .map((w) => ({ workout: w, sets: strMovementSets(w.id, movementId).filter((s) => s.reps > 0) }))
  .filter((h) => h.sets.length);

function strPreviousSets(workout, movementId) {
  return strMovementHistory(movementId).find(({ workout: w }) =>
    w.workout_date < workout.workout_date || (w.workout_date === workout.workout_date && w.id < workout.id))?.sets || [];
}

const strSetText = (s) => (s.weight_lb > 0 ? `${Number(s.weight_lb)} lb × ${s.reps}` : `${s.reps} reps`);

function strDateText(dateStr) {
  const sameYear = dateStr.slice(0, 4) === todayLocalStr().slice(0, 4);
  return new Date(dateStr + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

// Watch numbers: the workout's own columns first, then the linked journal entry.
function strAppleText(w) {
  const pick = (column, logColumn) => numOrNull(w[column]) ?? numOrNull(w.daily_log?.[logColumn]);
  const min = pick("apple_duration_min", "duration_min");
  const cal = pick("apple_active_calories", "calories");
  const avg = pick("apple_avg_hr", "avg_hr");
  const max = pick("apple_max_hr", "max_hr");
  return [
    min != null && `${Math.round(min)} min`,
    cal != null && `${strNum(Math.abs(cal))} cal`,
    avg != null && `avg HR ${Math.round(avg)}`,
    max != null && `max HR ${Math.round(max)}`,
  ].filter(Boolean).join(" · ");
}

// ---------- rendering ----------
function renderStrength() {
  if (strOpenId && !strWorkout(strOpenId)) strOpenId = null;
  renderStrWorkout();
  renderStrHistory();
  renderStrMovements();
}

function strMovementOptions(excludeIds) {
  return STR_PATTERNS.map((p) => {
    const options = strMovements
      .filter((m) => m.pattern === p && !m.archived_at && !excludeIds.includes(m.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    return options.length ? `<optgroup label="${p}">${options.map((m) => `<option value="${m.id}">${escHtml(m.name)}</option>`).join("")}</optgroup>` : "";
  }).join("");
}

function strMovementCardHtml(w, movementId) {
  const m = strMovement(movementId);
  const previous = strPreviousSets(w, movementId);
  const weightLabel = { total: "Dumbbell (lb)", each: "Each dumbbell (lb)", bodyweight: "Added weight (lb)" }[m.weight_type];
  return `
    <div class="str-movement">
      <div class="str-movement-head">
        <h3>${escHtml(m.name)}</h3>
        <span class="hint" data-str-movement-total="${movementId}"></span>
      </div>
      ${previous.length ? `<div class="hint">Last time: ${previous.map(strSetText).join(", ")}</div>` : ""}
      <div class="str-set str-set-labels" aria-hidden="true"><span>Set</span><span>${weightLabel}</span><span>Reps</span><span class="str-set-volume">Volume</span><span></span></div>
      ${strMovementSets(w.id, movementId).map((s, i) => {
        const prev = previous[i] || previous[previous.length - 1];
        return `
        <div class="str-set">
          <span>${i + 1}</span>
          <input type="number" inputmode="decimal" min="0" step="any" data-str-field="weight_lb" data-id="${s.id}" value="${s.weight_lb == null ? "" : Number(s.weight_lb)}" placeholder="${prev?.weight_lb == null ? "" : Number(prev.weight_lb)}" aria-label="${escHtml(m.name)} set ${i + 1}, ${weightLabel}" />
          <input type="number" inputmode="numeric" min="0" step="1" data-str-field="reps" data-id="${s.id}" value="${s.reps ?? ""}" placeholder="${prev?.reps ?? ""}" aria-label="${escHtml(m.name)} set ${i + 1}, reps" />
          <span class="str-set-volume" data-str-set-volume="${s.id}"></span>
          <button type="button" data-str-delete-set="${s.id}" title="Remove set" aria-label="Remove ${escHtml(m.name)} set ${i + 1}">✕</button>
        </div>`;
      }).join("")}
      <button type="button" data-str-add-set="${movementId}">+ Add set</button>
    </div>`;
}

function renderStrWorkout() {
  const el = document.getElementById("strWorkout");
  const w = strWorkout(strOpenId);
  if (!w) {
    el.innerHTML = `
      <section class="panel">
        <h2>New workout</h2>
        <form id="strNewForm" class="str-form">
          <input type="text" name="name" placeholder="Name, e.g. Upper body" aria-label="Workout name" maxlength="120" autocomplete="off" />
          <input type="date" name="date" value="${todayLocalStr()}" aria-label="Workout date" required />
          <button type="submit">Start workout</button>
        </form>
      </section>`;
    return;
  }
  const ids = strWorkoutMovementIds(w.id);
  const apple = strAppleText(w);
  el.innerHTML = `
    <section class="panel">
      <div class="str-form">
        <input type="text" class="str-name" data-str-workout-field="name" value="${escHtml(w.name)}" maxlength="120" aria-label="Workout name" />
        <input type="date" data-str-workout-field="workout_date" value="${w.workout_date}" aria-label="Workout date" />
      </div>
      <div class="str-total" id="strWorkoutTotal"></div>
      <div class="hint">⌚ ${apple || "Apple Watch: not synced yet"}</div>
      ${ids.map((id) => strMovementCardHtml(w, id)).join("")}
      <div class="str-form str-add-movement">
        <select id="strAddMovement" aria-label="Add a movement">
          <option value="">+ Add a movement…</option>
          ${strMovementOptions(ids)}
        </select>
      </div>
      <textarea data-str-workout-field="notes" rows="2" placeholder="Notes" aria-label="Workout notes">${escHtml(w.notes)}</textarea>
      <div class="str-actions">
        <button type="button" data-str-close>Done</button>
        <button type="button" class="str-delete" data-str-delete-workout="${w.id}">Delete workout</button>
      </div>
    </section>`;
  updateStrTotals();
}

// Refreshes the numbers in place, so typing through the sets never loses focus.
function updateStrTotals() {
  if (!strOpenId) return;
  document.getElementById("strWorkoutTotal").textContent = strTotalsText(strTotals(strWorkoutSets(strOpenId)));
  document.querySelectorAll("[data-str-movement-total]").forEach((el) => {
    el.textContent = strTotalsText(strTotals(strMovementSets(strOpenId, Number(el.dataset.strMovementTotal))));
  });
  document.querySelectorAll("[data-str-set-volume]").forEach((el) => {
    const volume = strSetVolume(strSets.find((s) => s.id === Number(el.dataset.strSetVolume)));
    el.textContent = volume ? strNum(volume) : "—";
  });
}

function renderStrHistory() {
  const workouts = strSortedWorkouts();
  document.getElementById("strHistory").innerHTML = `
    <section class="panel">
      <h2>Workouts</h2>
      ${workouts.length ? `
      <table class="data-table">
        <thead><tr><th>Date</th><th>Workout</th><th>Sets</th><th>Reps</th><th>Volume (lb)</th><th>Apple Watch</th><th></th></tr></thead>
        <tbody>${workouts.map((w) => {
          const t = strTotals(strWorkoutSets(w.id));
          return `
          <tr>
            <td>${strDateText(w.workout_date)}</td>
            <td><button type="button" class="link-btn" data-str-open="${w.id}">${escHtml(w.name)}</button></td>
            <td>${t.sets}</td><td>${t.reps}</td><td>${strNum(t.volume)}</td>
            <td>${strAppleText(w) || "—"}</td>
            <td><button type="button" data-str-repeat="${w.id}" title="Start a new workout with the same movements and weights">Repeat</button></td>
          </tr>`;
        }).join("")}</tbody>
      </table>` : `<div class="journal-empty">No workouts yet. Start one above.</div>`}
    </section>`;
}

function renderStrMovements() {
  const rows = strMovements.filter((m) => !m.archived_at)
    .sort((a, b) => STR_PATTERNS.indexOf(a.pattern) - STR_PATTERNS.indexOf(b.pattern) || a.name.localeCompare(b.name));
  const selected = strMovement(strMovementId);
  const history = selected ? strMovementHistory(selected.id) : [];

  document.getElementById("strMovements").innerHTML = `
    ${selected ? `
    <section class="panel" id="strMovementDetail">
      <div class="panel-heading-row">
        <h2>${escHtml(selected.name)} <span class="hint">${selected.pattern} · ${STR_WEIGHT_TYPES[selected.weight_type]}</span></h2>
        <button type="button" data-str-close-movement>Close</button>
      </div>
      ${history.length ? `
      <canvas id="strMovementChart" height="90"></canvas>
      <table class="data-table">
        <thead><tr><th>Date</th><th>Sets</th><th>Top weight</th><th>Reps</th><th>Volume (lb)</th></tr></thead>
        <tbody>${history.map(({ workout, sets }) => {
          const t = strTotals(sets);
          return `<tr><td>${strDateText(workout.workout_date)}</td><td>${sets.map(strSetText).join(", ")}</td><td>${t.top ? `${t.top} lb` : "—"}</td><td>${t.reps}</td><td>${t.volume ? strNum(t.volume) : "—"}</td></tr>`;
        }).join("")}</tbody>
      </table>` : `<div class="journal-empty">Not done yet.</div>`}
      <div class="str-actions"><button type="button" class="str-delete" data-str-archive="${selected.id}">Hide movement</button></div>
    </section>` : ""}
    <section class="panel">
      <h2>Movements <span class="hint">tap one to see its history</span></h2>
      <table class="data-table">
        <thead><tr><th>Movement</th><th>Type</th><th>Last done</th><th>Last volume (lb)</th><th>Best weight</th></tr></thead>
        <tbody>${rows.map((m) => {
          const h = strMovementHistory(m.id);
          const last = h[0] && strTotals(h[0].sets);
          const best = Math.max(0, ...h.map((x) => strTotals(x.sets).top));
          return `
          <tr>
            <td><button type="button" class="link-btn" data-str-movement="${m.id}">${escHtml(m.name)}</button></td>
            <td>${m.pattern}</td>
            <td>${last ? strDateText(h[0].workout.workout_date) : "—"}</td>
            <td>${last?.volume ? strNum(last.volume) : "—"}</td>
            <td>${best ? `${best} lb` : "—"}</td>
          </tr>`;
        }).join("")}</tbody>
      </table>
      <form id="strMovementForm" class="str-form">
        <input type="text" name="name" placeholder="Add a movement" aria-label="Movement name" required maxlength="80" autocomplete="off" />
        <select name="pattern" aria-label="Movement type">${STR_PATTERNS.map((p) => `<option>${p}</option>`).join("")}</select>
        <select name="weight_type" aria-label="How weight is counted">${Object.entries(STR_WEIGHT_TYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
        <button type="submit">Add</button>
      </form>
    </section>`;

  if (history.length) renderStrMovementChart([...history].reverse());
}

function renderStrMovementChart(history) {
  const totals = history.map((h) => strTotals(h.sets));
  // Bodyweight movements have no volume in pounds, so chart reps instead.
  const useVolume = totals.some((t) => t.volume > 0);
  const label = useVolume ? "Volume (lb)" : "Total reps";
  renderChart("strMovementChart", {
    type: "bar",
    data: {
      labels: history.map((h) => fmtShort(h.workout.workout_date)),
      datasets: [{ label, data: totals.map((t) => (useVolume ? t.volume : t.reps)), backgroundColor: "#0f766e", maxBarThickness: 48 }],
    },
    options: {
      responsive: true,
      scales: {
        y: { beginAtZero: true, title: { display: true, text: label }, ticks: { color: "#64748b" }, grid: { color: "#e1e6ec" } },
        x: { ticks: { color: "#64748b" }, grid: { display: false } },
      },
      plugins: { legend: { display: false } },
    },
  });
}

// ---------- saving ----------
async function strInsert(table, rows) {
  const { data, error } = await sb.from(table).insert(rows).select();
  if (error) { alert("Couldn't save: " + error.message); return null; }
  return data;
}

// Updates the row on screen right away and puts it back if the save fails.
async function strUpdate(table, row, patch) {
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, row[k]]));
  Object.assign(row, patch);
  const { error } = await sb.from(table).update(patch).eq("id", row.id);
  if (!error) return true;
  Object.assign(row, before);
  alert("Couldn't save: " + error.message);
  return false;
}

async function strCreateWorkout(fields, sourceId) {
  const created = await strInsert("strength_workouts", fields);
  if (!created) return;
  const workout = created[0];
  strWorkouts.push(workout);
  if (sourceId) {
    // Same movements and weights; reps stay blank until each set is done.
    const copies = strWorkoutSets(sourceId).map((s) => ({
      workout_id: workout.id, movement_id: s.movement_id, position: s.position, set_number: s.set_number, weight_lb: s.weight_lb,
    }));
    if (copies.length) strSets.push(...(await strInsert("strength_sets", copies) || []));
  }
  strOpenId = workout.id;
  renderStrength();
  document.getElementById("strWorkout").scrollIntoView({ block: "start" });
}

async function strAddSet(movementId) {
  const existing = strMovementSets(strOpenId, movementId);
  const last = existing[existing.length - 1];
  const previous = last ? null : strPreviousSets(strWorkout(strOpenId), movementId)[0];
  const added = await strInsert("strength_sets", {
    workout_id: strOpenId,
    movement_id: movementId,
    position: last ? last.position : Math.max(0, ...strWorkoutSets(strOpenId).map((s) => s.position)) + 1,
    set_number: last ? last.set_number + 1 : 1,
    weight_lb: last ? last.weight_lb : previous?.weight_lb ?? null,
  });
  if (!added) return;
  strSets.push(...added);
  renderStrength();
  document.querySelector(`[data-str-field="${added[0].weight_lb == null ? "weight_lb" : "reps"}"][data-id="${added[0].id}"]`)?.focus();
}

async function strAddMovement(form) {
  const fields = Object.fromEntries(new FormData(form));
  fields.name = fields.name.trim();
  if (!fields.name) return;
  const existing = strMovements.find((m) => m.name.toLowerCase() === fields.name.toLowerCase());
  if (existing && !existing.archived_at) { alert(`"${existing.name}" is already in your movements.`); return; }
  if (existing) {
    // Re-adding a hidden movement brings it back with its history.
    if (!(await strUpdate("strength_movements", existing, { archived_at: null }))) return;
  } else {
    const added = await strInsert("strength_movements", fields);
    if (!added) return;
    strMovements.push(...added);
  }
  renderStrength();
}

async function strDelete(table, id) {
  const { error } = await sb.from(table).delete().eq("id", id);
  if (error) alert("Couldn't delete: " + error.message);
  return !error;
}

// ---------- events (delegated, since everything inside is re-rendered) ----------
const strRoot = document.getElementById("healthStrength");

strRoot.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  if (form.id === "strNewForm") await strCreateWorkout({ name: form.elements.name.value.trim() || "Strength", workout_date: form.elements.date.value });
  if (form.id === "strMovementForm") await strAddMovement(form);
  btn.disabled = false;
});

strRoot.addEventListener("change", async (e) => {
  const input = e.target;
  if (input.id === "strAddMovement" && input.value) {
    input.disabled = true;
    await strAddSet(Number(input.value));
    if (input.isConnected) { input.disabled = false; input.value = ""; }
    return;
  }

  const field = input.dataset.strField;
  if (field) {
    const set = strSets.find((s) => s.id === Number(input.dataset.id));
    const show = () => { input.value = set[field] == null ? "" : Number(set[field]); };
    if (!input.checkValidity()) { input.reportValidity(); show(); return; }
    const saving = strUpdate("strength_sets", set, { [field]: input.value === "" ? null : Number(input.value) });
    updateStrTotals();
    if (!(await saving)) { show(); updateStrTotals(); }
    renderStrHistory();
    renderStrMovements();
    return;
  }

  const workoutField = input.dataset.strWorkoutField;
  if (workoutField) {
    const w = strWorkout(strOpenId);
    const value = input.value.trim() || null;
    if (!value && workoutField !== "notes") { input.value = w[workoutField]; return; }
    if (!(await strUpdate("strength_workouts", w, { [workoutField]: value }))) input.value = w[workoutField] ?? "";
    renderStrHistory();
    renderStrMovements();
  }
});

strRoot.addEventListener("click", async (e) => {
  const btn = e.target.closest("button");
  if (!btn || btn.type === "submit") return;
  const d = btn.dataset;
  btn.disabled = true;
  if (d.strOpen) {
    strOpenId = Number(d.strOpen);
    renderStrWorkout();
    document.getElementById("strWorkout").scrollIntoView({ block: "start" });
  } else if ("strClose" in d) {
    strOpenId = null;
    renderStrength();
  } else if (d.strRepeat) {
    const source = strWorkout(Number(d.strRepeat));
    await strCreateWorkout({ name: source.name, workout_date: todayLocalStr() }, source.id);
  } else if (d.strAddSet) {
    await strAddSet(Number(d.strAddSet));
  } else if (d.strDeleteSet) {
    const id = Number(d.strDeleteSet);
    if (await strDelete("strength_sets", id)) {
      strSets = strSets.filter((s) => s.id !== id);
      renderStrength();
    }
  } else if (d.strDeleteWorkout) {
    const w = strWorkout(Number(d.strDeleteWorkout));
    if (confirm(`Delete "${w.name}" and all its sets? This can't be undone.`) && await strDelete("strength_workouts", w.id)) {
      strWorkouts = strWorkouts.filter((x) => x.id !== w.id);
      strSets = strSets.filter((s) => s.workout_id !== w.id);
      renderStrength();
    }
  } else if (d.strMovement) {
    strMovementId = Number(d.strMovement);
    renderStrMovements();
    document.getElementById("strMovementDetail").scrollIntoView({ block: "start" });
  } else if ("strCloseMovement" in d) {
    strMovementId = null;
    renderStrMovements();
  } else if (d.strArchive) {
    const m = strMovement(Number(d.strArchive));
    if (confirm(`Hide "${m.name}"? Past workouts keep it, and adding it again brings it back.`) &&
        await strUpdate("strength_movements", m, { archived_at: new Date().toISOString() })) {
      strMovementId = null;
      renderStrength();
    }
  }
  btn.disabled = false;
});

// Pick up a watch sync done on the phone, unless a field is being edited.
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !window.isAuthed || !strLoaded) return;
  if (strRoot.offsetParent && !strRoot.contains(document.activeElement)) loadStrengthData();
});
