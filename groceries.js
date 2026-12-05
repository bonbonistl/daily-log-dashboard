// Home → Groceries: what the family has actually bought (Instacart receipts imported
// through Claude chat with import_grocery_order), and what's probably due again.
// Read-mostly: the only edits here are an item's category and sending items to a
// shopping list in the Lists tab.

let groceriesLoadedOnce = false;
let groceryItems = [];     // [{id, name, function, department}]
let groceryOrders = [];    // [{id, retailer, order_date, total, external_id, status}] newest first
let groceryLines = [];     // [{id, order_id, item_id, quantity, product_name, size, unit_price, line_total}]
let groceryCategories = []; // ["Kid Breakfast", …] from grocery_item_functions
let groceryShoppingLists = []; // [{id, name, emoji}] — Lists of type "shopping"
let groceryOnList = new Set(); // lowercased titles of not-done items on the chosen shopping list
let groceryStats = [];     // per-item rollup, see buildGroceryStats()
let grocerySort = { key: "times", dir: -1 };
let groceryRangeOrders = []; // groceryOrders inside the chosen time range (newest first)

const GROCERY_RANGE_KEY = "groceries:range";
const GROCERY_PAGE = 1000; // PostgREST returns at most this many rows per request

// Supabase caps each select at 1000 rows; years of receipts are well past that.
async function groceryFetchAll(makeQuery) {
  const rows = [];
  for (let from = 0; ; from += GROCERY_PAGE) {
    const { data, error } = await makeQuery().order("id").range(from, from + GROCERY_PAGE - 1);
    if (error) return { data: null, error };
    rows.push(...data);
    if (data.length < GROCERY_PAGE) return { data: rows, error: null };
  }
}

function groceryRangeMonths() {
  const v = document.getElementById("groceryRangeSelect").value;
  return v === "all" ? null : Number(v);
}

const GROCERY_LIST_KEY = "groceries:listId";
const escG = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtMoney = (n) => (n == null || isNaN(n) ? "—" : "$" + Number(n).toFixed(2));
const daysBetween = (a, b) => Math.round((new Date(b + "T00:00:00") - new Date(a + "T00:00:00")) / 86400000);

function fmtGroceryDate(d) {
  if (!d) return "—";
  const date = new Date(d + "T00:00:00");
  const opts = { month: "short", day: "numeric" };
  if (date.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return date.toLocaleDateString(undefined, opts);
}

async function loadGroceriesData() {
  const loadingEl = document.getElementById("groceriesLoading");
  if (!groceriesLoadedOnce) {
    loadingEl.textContent = "Loading data…";
    loadingEl.classList.remove("hidden");
    document.getElementById("groceriesContent").classList.add("hidden");
  }
  let res;
  try {
    res = await withTimeout(Promise.all([
      groceryFetchAll(() => sb.from("grocery_items").select("id, name, function, department")),
      groceryFetchAll(() => sb.from("grocery_orders").select("id, retailer, order_date, total, external_id, status").neq("status", "cart")),
      groceryFetchAll(() => sb.from("grocery_order_items").select("id, order_id, item_id, quantity, product_name, size, unit_price, line_total")),
      sb.from("grocery_item_functions").select("name, sort_order").order("sort_order"),
      sb.from("lists").select("id, name, emoji").eq("list_type", "shopping").order("name"),
    ]), 15000, "Loading groceries");
  } catch (e) {
    loadingEl.textContent = e.message;
    loadingEl.classList.remove("hidden");
    return;
  }
  const err = res.find((r) => r.error)?.error;
  if (err) {
    loadingEl.textContent = "Error loading data: " + err.message;
    loadingEl.classList.remove("hidden");
    return;
  }
  [groceryItems, groceryOrders, groceryLines] = res.map((r) => r.data);
  groceryItems.sort((a, b) => a.name.localeCompare(b.name));
  groceryOrders.sort((a, b) => b.order_date.localeCompare(a.order_date) || b.id - a.id);
  groceryCategories = res[3].data.map((c) => c.name);
  groceryShoppingLists = res[4].data;
  const orderIds = new Set(groceryOrders.map((o) => o.id));
  groceryLines = groceryLines.filter((l) => orderIds.has(l.order_id)); // drop lines of the old "cart" snapshot

  buildGroceryStats();
  fillGroceryFilters();
  await loadGroceryListItems();

  loadingEl.classList.add("hidden");
  document.getElementById("groceriesContent").classList.remove("hidden");
  groceriesLoadedOnce = true;
  markUpdated("groceriesUpdatedAt");
  renderGroceries();
}

// ---------- rollup ----------
function buildGroceryStats() {
  const months = groceryRangeMonths();
  let cutoff = null;
  if (months) {
    const d = new Date(todayLocalStr() + "T00:00:00");
    d.setMonth(d.getMonth() - months);
    cutoff = d.toISOString().slice(0, 10);
  }
  groceryRangeOrders = cutoff ? groceryOrders.filter((o) => o.order_date >= cutoff) : groceryOrders;
  const allDate = new Map(groceryOrders.map((o) => [o.id, o.order_date]));
  // "New" means first bought ever, not first bought inside the range.
  const firstEver = new Map();
  groceryLines.forEach((l) => {
    const d = allDate.get(l.order_id);
    if (d && (!firstEver.has(l.item_id) || d < firstEver.get(l.item_id))) firstEver.set(l.item_id, d);
  });
  const orderDate = new Map(groceryRangeOrders.map((o) => [o.id, o.order_date]));
  const byItem = new Map();
  groceryLines.forEach((l) => {
    if (!orderDate.has(l.order_id)) return;
    const s = byItem.get(l.item_id) || { dates: new Set(), qty: 0, spent: 0, priced: 0, unitSum: 0, names: new Set() };
    s.dates.add(orderDate.get(l.order_id));
    s.qty += Number(l.quantity) || 0;
    if (l.line_total != null) s.spent += Number(l.line_total);
    if (l.unit_price != null) { s.unitSum += Number(l.unit_price); s.priced += 1; }
    if (l.product_name) s.names.add(l.product_name);
    byItem.set(l.item_id, s);
  });
  const today = todayLocalStr();
  groceryStats = groceryItems.filter((i) => byItem.has(i.id)).map((i) => {
    const s = byItem.get(i.id);
    const dates = [...s.dates].filter(Boolean).sort();
    const last = dates[dates.length - 1] || null;
    // Typical gap between purchases — the median, so one long break doesn't skew it.
    const gaps = dates.slice(1).map((d, k) => daysBetween(dates[k], d)).filter((g) => g > 0).sort((a, b) => a - b);
    const every = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
    const since = last ? daysBetween(last, today) : null;
    return {
      item: i,
      times: dates.length,
      share: groceryRangeOrders.length ? dates.length / groceryRangeOrders.length : 0,
      qty: s.qty,
      spent: s.spent || null,
      avgPrice: s.priced ? s.unitSum / s.priced : null,
      first: firstEver.get(i.id) || dates[0] || null,
      last,
      every,
      since,
      // >= 1 means it's been at least as long as usual since we last bought it.
      dueRatio: every && since != null ? since / every : null,
      productNames: [...s.names],
    };
  });
}

// ---------- shopping list (Lists tab) ----------
function selectedGroceryListId() {
  const v = document.getElementById("groceryListSelect").value;
  return v && v !== "new" ? Number(v) : null;
}

async function loadGroceryListItems() {
  groceryOnList = new Set();
  const listId = selectedGroceryListId();
  if (!listId) return;
  const { data } = await sb.from("list_items").select("title").eq("list_id", listId).eq("done", false);
  (data || []).forEach((r) => groceryOnList.add(r.title.trim().toLowerCase()));
}

function fillGroceryFilters() {
  const listSel = document.getElementById("groceryListSelect");
  let saved = null;
  try { saved = localStorage.getItem(GROCERY_LIST_KEY); } catch { /* storage blocked */ }
  listSel.innerHTML = [
    ...groceryShoppingLists.map((l) => `<option value="${l.id}">${escG(l.emoji || "🛒")} ${escG(l.name)}</option>`),
    `<option value="new">+ New “Groceries” list</option>`,
  ].join("");
  if (saved && groceryShoppingLists.some((l) => String(l.id) === saved)) listSel.value = saved;
  else listSel.value = groceryShoppingLists.length ? String(groceryShoppingLists[0].id) : "new";

  const aisleSel = document.getElementById("groceryAisleFilter");
  const wantAisle = aisleSel.value;
  const aisles = [...new Set(groceryStats.map((s) => s.item.department).filter(Boolean))].sort();
  aisleSel.innerHTML = [`<option value="">All aisles</option>`,
    ...aisles.map((a) => `<option value="${escG(a)}">${escG(a)}</option>`)].join("");
  aisleSel.value = aisles.includes(wantAisle) ? wantAisle : "";

  const catSel = document.getElementById("groceryCategoryFilter");
  const want = catSel.value;
  catSel.innerHTML = [`<option value="">All categories</option>`, `<option value="none">Uncategorized</option>`,
    ...groceryCategories.map((c) => `<option value="${escG(c)}">${escG(c)}</option>`)].join("");
  catSel.value = want;
}

async function ensureGroceryList() {
  const existing = selectedGroceryListId();
  if (existing) return existing;
  const { data, error } = await sb.from("lists").insert({ name: "Groceries", emoji: "🛒", list_type: "shopping" }).select("id, name, emoji").single();
  if (error) {
    // Already have a list called Groceries (maybe another type) — reuse it.
    const { data: found } = await sb.from("lists").select("id, name, emoji").ilike("name", "groceries").maybeSingle();
    if (!found) { alert("Couldn't create a Groceries list: " + error.message); return null; }
    await sb.from("lists").update({ list_type: "shopping" }).eq("id", found.id);
    groceryShoppingLists.push(found);
    rememberGroceryList(found.id);
    fillGroceryFilters();
    return found.id;
  }
  groceryShoppingLists.push(data);
  rememberGroceryList(data.id);
  fillGroceryFilters();
  return data.id;
}

function rememberGroceryList(id) {
  try { localStorage.setItem(GROCERY_LIST_KEY, String(id)); } catch { /* storage blocked */ }
}

async function addGroceriesToList(names) {
  names = names.filter((n) => !groceryOnList.has(n.trim().toLowerCase()));
  if (!names.length) return;
  const listId = await ensureGroceryList();
  if (!listId) return;
  const { error } = await sb.from("list_items").insert(names.map((title) => ({ list_id: listId, title })));
  if (error) { alert("Failed to add to list: " + error.message); return; }
  names.forEach((n) => groceryOnList.add(n.trim().toLowerCase()));
  renderGroceries();
  if (typeof listsLoaded !== "undefined" && listsLoaded) loadListsData();
}

(function initGroceryRange() {
  const sel = document.getElementById("groceryRangeSelect");
  try { const saved = localStorage.getItem(GROCERY_RANGE_KEY); if (saved && [...sel.options].some((o) => o.value === saved)) sel.value = saved; } catch { /* storage blocked */ }
  sel.addEventListener("change", () => {
    try { localStorage.setItem(GROCERY_RANGE_KEY, sel.value); } catch { /* storage blocked */ }
    buildGroceryStats();
    fillGroceryFilters();
    renderGroceries();
  });
})();

document.getElementById("groceryListSelect").addEventListener("change", async (e) => {
  if (e.target.value !== "new") rememberGroceryList(e.target.value);
  await loadGroceryListItems();
  renderGroceries();
});

// ---------- render ----------
function renderGroceries() {
  renderGroceryCards();
  renderGroceryStaples();
  renderGroceryNew();
  renderGroceryDue();
  renderGroceryTable();
  renderGroceryOrders();
}

function renderGroceryCards() {
  const groceryOrders = groceryRangeOrders;
  const spent = groceryOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
  const withTotal = groceryOrders.filter((o) => o.total != null).length;
  const last = groceryOrders[0];
  const months = groceryOrders.length > 1
    ? Math.max(1, daysBetween(groceryOrders[groceryOrders.length - 1].order_date, groceryOrders[0].order_date) / 30.4) : 1;
  const cards = [
    { label: "Orders", value: groceryOrders.length, sub: groceryOrders.length ? `since ${fmtGroceryDate(groceryOrders[groceryOrders.length - 1].order_date)}` : "" },
    { label: "Spent", value: withTotal ? fmtMoney(spent) : "—", sub: withTotal && groceryOrders.length > 1 ? `≈ ${fmtMoney(spent / months)}/month` : "" },
    { label: "Avg order", value: withTotal ? fmtMoney(spent / withTotal) : "—", sub: "" },
    { label: "Different items", value: groceryStats.length, sub: `${groceryStats.filter((s) => s.times > 1).length} bought more than once` },
    { label: "Last order", value: last ? fmtGroceryDate(last.order_date) : "—", sub: last ? escG(last.retailer || "") : "" },
  ];
  document.getElementById("groceryCards").innerHTML = cards.map((c) =>
    `<div class="card"><div class="label">${c.label}</div><div class="value">${c.value}</div><div class="sub">${c.sub}</div></div>`).join("");
}

function groceryAddBtn(name) {
  const on = groceryOnList.has(name.trim().toLowerCase());
  return `<button type="button" class="grocery-add-btn${on ? " on-list" : ""}" data-name="${escG(name)}" ${on ? "disabled" : ""}>${on ? "✓ On list" : "+ List"}</button>`;
}

function bindGroceryAddBtns(root) {
  root.querySelectorAll(".grocery-add-btn:not([disabled])").forEach((btn) => {
    btn.addEventListener("click", () => { btn.disabled = true; addGroceriesToList([btn.dataset.name]); });
  });
}

const GROCERY_NEW_DAYS = 30;
const GROCERY_STAPLE_SHARE = 0.25;

function isNewGrocery(s) {
  return s.first && daysBetween(s.first, todayLocalStr()) <= GROCERY_NEW_DAYS;
}

function renderGroceryStaples() {
  const el = document.getElementById("groceryStaplesList");
  const top = groceryStats.filter((s) => s.times >= 2)
    .sort((a, b) => b.times - a.times || b.qty - a.qty).slice(0, 15);
  if (!top.length) { el.innerHTML = `<div class="journal-empty">Nothing bought more than once yet.</div>`; return; }
  el.innerHTML = `<ol class="grocery-rank">${top.map((s) => `
    <li>
      <div class="grocery-rank-main">
        <div class="grocery-rank-name">${escG(s.item.name)}</div>
        <div class="grocery-bar"><span style="width:${Math.round(s.share * 100)}%"></span></div>
        <div class="job-table-sub">${s.times} of ${groceryRangeOrders.length} orders (${Math.round(s.share * 100)}%)${s.every ? ` · every ~${s.every}d` : ""} · ${Number(s.qty.toFixed(1))} total</div>
      </div>
      ${groceryAddBtn(s.item.name)}
    </li>`).join("")}</ol>`;
  bindGroceryAddBtns(el);
}

function renderGroceryNew() {
  const el = document.getElementById("groceryNewList");
  const fresh = groceryStats.filter(isNewGrocery).sort((a, b) => b.first.localeCompare(a.first) || a.item.name.localeCompare(b.item.name));
  document.getElementById("groceryNewCount").textContent = fresh.length ? `(${fresh.length})` : "";
  if (!fresh.length) { el.innerHTML = `<div class="journal-empty">Nothing new in the last ${GROCERY_NEW_DAYS} days.</div>`; return; }
  el.innerHTML = `<ul class="grocery-new">${fresh.map((s) => `
    <li>
      <div>
        <div class="grocery-rank-name">${escG(s.item.name)}</div>
        <div class="job-table-sub">${fmtGroceryDate(s.first)}${s.item.department ? ` · ${escG(s.item.department)}` : ""}${s.times > 1 ? ` · bought again (${s.times}×)` : ""} · ${fmtMoney(s.avgPrice)}</div>
      </div>
      ${groceryAddBtn(s.item.name)}
    </li>`).join("")}</ul>`;
  bindGroceryAddBtns(el);
}

function groceryDueItems() {
  return groceryStats
    // Bought regularly (3+ times in range), due again, but not so long ago that we've clearly stopped buying it.
    .filter((s) => s.times >= 3 && s.dueRatio != null && s.dueRatio >= 0.85 && s.dueRatio <= 2.5)
    .sort((a, b) => b.dueRatio - a.dueRatio);
}

function renderGroceryDue() {
  const el = document.getElementById("groceryDueList");
  const due = groceryDueItems();
  document.getElementById("groceryDueCount").textContent = due.length ? `(${due.length})` : "";
  document.getElementById("groceryAddAllDueBtn").classList.toggle("hidden", !due.some((s) => !groceryOnList.has(s.item.name.trim().toLowerCase())));
  if (!groceryStats.length) {
    el.innerHTML = `<div class="journal-empty">No orders imported yet. In Claude chat, ask it to read your Instacart receipt emails and import them into LifeOS groceries.</div>`;
    return;
  }
  if (!due.length) {
    el.innerHTML = `<div class="journal-empty">Nothing looks due yet — items show up here once you've bought them 3+ times in this range and it's been about as long as usual.</div>`;
    return;
  }
  el.innerHTML = `<ul class="grocery-due">${due.map((s) => `
    <li>
      <div>
        <div class="grocery-due-name">${escG(s.item.name)}</div>
        <div class="job-table-sub">usually every ~${s.every} day${s.every === 1 ? "" : "s"} · last bought ${s.since} day${s.since === 1 ? "" : "s"} ago${s.dueRatio >= 1.5 ? ` · <span class="grocery-overdue">overdue</span>` : ""}</div>
      </div>
      ${groceryAddBtn(s.item.name)}
    </li>`).join("")}</ul>`;
  bindGroceryAddBtns(el);
}

document.getElementById("groceryAddAllDueBtn").addEventListener("click", () => {
  addGroceriesToList(groceryDueItems().map((s) => s.item.name));
});

const GROCERY_SORT_VALUE = {
  name: (s) => s.item.name.toLowerCase(),
  category: (s) => (s.item.function || "").toLowerCase() || null,
  aisle: (s) => (s.item.department || "").toLowerCase() || null,
  first: (s) => s.first,
  times: (s) => s.times,
  qty: (s) => s.qty,
  last: (s) => s.last,
  every: (s) => s.every,
  price: (s) => s.avgPrice,
  spent: (s) => s.spent,
};

function renderGroceryTable() {
  const text = document.getElementById("groceryFilterInput").value.trim().toLowerCase();
  const cat = document.getElementById("groceryCategoryFilter").value;
  const view = document.getElementById("groceryViewFilter").value;
  const aisle = document.getElementById("groceryAisleFilter").value;
  const inView = (s) => !view
    || (view === "staples" && s.share >= GROCERY_STAPLE_SHARE)
    || (view === "repeat" && s.times > 1)
    || (view === "once" && s.times === 1)
    || (view === "new" && isNewGrocery(s));
  const valueFn = GROCERY_SORT_VALUE[grocerySort.key];
  const rows = groceryStats
    .filter((s) => inView(s)
      && (!aisle || s.item.department === aisle)
      && (!cat || (cat === "none" ? !s.item.function : s.item.function === cat))
      && (!text || `${s.item.name} ${s.productNames.join(" ")}`.toLowerCase().includes(text)))
    .sort((a, b) => compareNullsLast(valueFn(a), valueFn(b), grocerySort.dir) || a.item.name.localeCompare(b.item.name));

  document.querySelectorAll("#groceryTable th[data-sort]").forEach((th) => {
    th.querySelector(".sort-indicator").textContent = th.dataset.sort === grocerySort.key ? (grocerySort.dir === 1 ? " ▲" : " ▼") : "";
  });
  document.getElementById("groceryTableCount").textContent = `Showing ${rows.length} of ${groceryStats.length}`;

  const body = document.getElementById("groceryTableBody");
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="10" class="journal-empty">${groceryStats.length ? "No items match your filter." : "No purchases yet."}</td></tr>`;
    return;
  }
  const catOptions = (cur) => [`<option value="">Uncategorized</option>`,
    ...groceryCategories.map((c) => `<option value="${escG(c)}" ${c === cur ? "selected" : ""}>${escG(c)}</option>`)].join("");
  body.innerHTML = rows.map((s) => `
    <tr data-item-id="${s.item.id}">
      <td>${escG(s.item.name)}${s.productNames.length && !(s.productNames.length === 1 && s.productNames[0] === s.item.name)
        ? `<div class="job-table-sub" title="${escG(s.productNames.join("\n"))}">${escG(s.productNames[0])}${s.productNames.length > 1 ? ` +${s.productNames.length - 1} more` : ""}</div>` : ""}</td>
      <td class="job-table-sub">${escG(s.item.department || "")}</td>
      <td><select class="grocery-cat-select">${catOptions(s.item.function)}</select></td>
      <td class="num">${s.times}<div class="job-table-sub">${Math.round(s.share * 100)}%</div></td>
      <td class="num">${Number(s.qty.toFixed(2))}</td>
      <td>${fmtGroceryDate(s.first)}${isNewGrocery(s) ? ` <span class="grocery-new-tag">new</span>` : ""}</td>
      <td>${fmtGroceryDate(s.last)}</td>
      <td>${s.every ? `~${s.every}d` : `<span class="job-table-empty">—</span>`}</td>
      <td class="num">${fmtMoney(s.avgPrice)}</td>
      <td class="job-table-actions">${groceryAddBtn(s.item.name)}</td>
    </tr>`).join("");
  body.querySelectorAll(".grocery-cat-select").forEach((sel) => sel.addEventListener("change", () => setGroceryCategory(sel)));
  bindGroceryAddBtns(body);
}

async function setGroceryCategory(sel) {
  const id = Number(sel.closest("[data-item-id]").dataset.itemId);
  const value = sel.value || null;
  sel.disabled = true;
  const { error } = await sb.from("grocery_items").update({ function: value }).eq("id", id);
  sel.disabled = false;
  if (error) { alert("Failed to update category: " + error.message); return; }
  const item = groceryItems.find((i) => i.id === id);
  if (item) item.function = value;
}

document.querySelectorAll("#groceryTable th[data-sort]").forEach((th) => {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    if (grocerySort.key === key) grocerySort.dir *= -1;
    else grocerySort = { key, dir: ["name", "category", "aisle"].includes(key) ? 1 : -1 };
    renderGroceryTable();
  });
});
["groceryFilterInput", "groceryViewFilter", "groceryAisleFilter", "groceryCategoryFilter"].forEach((id) => {
  document.getElementById(id).addEventListener(id === "groceryFilterInput" ? "input" : "change", renderGroceryTable);
});

function renderGroceryOrders() {
  const groceryOrders = groceryRangeOrders;
  const el = document.getElementById("groceryOrdersList");
  document.getElementById("groceryOrdersCount").textContent = groceryOrders.length ? `(${groceryOrders.length})` : "";
  if (!groceryOrders.length) { el.innerHTML = `<div class="journal-empty">No orders yet.</div>`; return; }
  const itemName = new Map(groceryItems.map((i) => [i.id, i.name]));
  const linesByOrder = new Map();
  groceryLines.forEach((l) => { if (!linesByOrder.has(l.order_id)) linesByOrder.set(l.order_id, []); linesByOrder.get(l.order_id).push(l); });
  el.innerHTML = groceryOrders.map((o) => {
    const lines = linesByOrder.get(o.id) || [];
    return `
      <details class="grocery-order">
        <summary><strong>${fmtGroceryDate(o.order_date)}</strong> · ${escG(o.retailer || "Unknown store")} · ${lines.length} item${lines.length === 1 ? "" : "s"}${o.total != null ? ` · ${fmtMoney(o.total)}` : ""}</summary>
        <ul class="grocery-order-lines">${lines.map((l) => `
          <li><span>${Number(l.quantity) !== 1 ? `${Number(l.quantity)} × ` : ""}${escG(l.product_name || itemName.get(l.item_id) || "")}${l.size ? ` <span class="hint">${escG(l.size)}</span>` : ""}</span>
            <span class="hint">${l.line_total != null ? fmtMoney(l.line_total) : ""}</span></li>`).join("")}</ul>
      </details>`;
  }).join("");
}
