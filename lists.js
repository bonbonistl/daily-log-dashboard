// Lists tab: any number of personal lists (movies, restaurants, albums…), each with items.
// Tables `lists` and `list_items` (supabase/migrations/20261119_lists.sql), private per owner.
// Pasting a link fills the item's name from the page via the `recipe-title` edge function,
// which falls back to og:title / <title> for non-recipe pages.

let listsLoadedOnce = false;
let listsAll = [];      // [{id, name, emoji, list_type, created_at}]
let listItemsAll = [];  // [{id, list_id, title, url, notes, details, rating, done, done_at, created_at}]
let listsSelectedId = null;
let listsEditingItemId = null;
const LIST_ITEM_COLS = "id, list_id, title, url, notes, details, rating, done, done_at, created_at";
let listsTitleTouched = false;
let listsLookupTimer = null;
let listsLookupSeq = 0;

const LISTS_SELECTED_KEY = "lists.selectedId";

// List types (lists.list_type, 20261201_list_types.sql). Each type gets a default icon, its own
// item fields (stored in list_items.details), the word for "done", and — except generic — a
// 1–5 rating once an item is done.
const LIST_TYPES = [
  { key: "generic", label: "Generic", emoji: "📋", done: "Done", todo: "to go", fields: [] },
  { key: "articles", label: "Articles", emoji: "📰", done: "Read", todo: "to read",
    fields: [{ key: "source", label: "Source / author" }, { key: "topic", label: "Topic" }] },
  { key: "books", label: "Books", emoji: "📚", done: "Read", todo: "to read", doing: "Reading", have: "Have, unread",
    fields: [{ key: "author", label: "Author", prefix: "by " }, { key: "format", label: "Format", options: ["Print", "Kindle", "Audiobook", "Library"] }, { key: "rec", label: "Recommended by", prefix: "rec. by " }] },
  { key: "music", label: "Music", emoji: "🎵", done: "Listened", todo: "to hear",
    fields: [{ key: "artist", label: "Artist", prefix: "by " }, { key: "kind", label: "Album / song", options: ["Album", "Song", "EP", "Playlist", "Artist"] }, { key: "rec", label: "Recommended by", prefix: "rec. by " }] },
  { key: "movies", label: "Movies", emoji: "🎬", done: "Watched", todo: "to watch",
    fields: [{ key: "year", label: "Year" }, { key: "where", label: "Where to watch", prefix: "on " }, { key: "rec", label: "Recommended by", prefix: "rec. by " }] },
  { key: "tv", label: "TV shows", emoji: "📺", done: "Watched", todo: "to watch",
    fields: [{ key: "where", label: "Where to watch", prefix: "on " }, { key: "progress", label: "Up to (e.g. S2E4)", prefix: "up to " }, { key: "rec", label: "Recommended by", prefix: "rec. by " }] },
  { key: "restaurants", label: "Restaurants", emoji: "🍽️", done: "Been", todo: "to try",
    fields: [{ key: "cuisine", label: "Cuisine" }, { key: "area", label: "Neighborhood" }, { key: "price", label: "Price", options: ["$", "$$", "$$$", "$$$$"] }] },
  { key: "shopping", label: "Shopping", emoji: "🛒", done: "Got", todo: "to buy",
    fields: [{ key: "qty", label: "How many", prefix: "× " }, { key: "store", label: "Store", prefix: "at " }] },
  { key: "places", label: "Locations", emoji: "📍", done: "Been", todo: "to visit",
    fields: [{ key: "area", label: "Where (city, area)" }, { key: "kind", label: "Kind (park, museum…)" }, { key: "season", label: "Best time" }] },
];
const listTypeOf = (l) => LIST_TYPES.find((t) => t.key === (l && l.list_type)) || LIST_TYPES[0];
// Guess a type from a new list's name ("Movies with the Guys" → movies).
function listsGuessType(name) {
  const n = (name || "").toLowerCase();
  const rules = [["shopping", /grocer|shopping|to buy|costco|aldi|target/], ["movies", /movie|film/], ["tv", /\btv\b|show|series/], ["music", /music|album|song|playlist/], ["books", /book|read/],
    ["restaurants", /restaurant|eat|food|dinner|brunch|bar\b|coffee/], ["articles", /article|essay|link/], ["places", /place|trip|travel|visit|park|hike|museum/]];
  const hit = rules.find(([, re]) => re.test(n));
  return hit ? hit[0] : "generic";
}
function listTypeOptionsHtml(cur) {
  return LIST_TYPES.map((t) => `<option value="${t.key}"${t.key === cur ? " selected" : ""}>${t.emoji} ${t.label}</option>`).join("");
}
function listFieldInputHtml(f, value, cls) {
  const v = value || "";
  if (f.options) {
    return `<select class="${cls}" data-field="${f.key}" aria-label="${escList(f.label)}"><option value="">${escList(f.label)}…</option>${
      f.options.map((o) => `<option${o === v ? " selected" : ""}>${escList(o)}</option>`).join("")}${
      v && !f.options.includes(v) ? `<option selected>${escList(v)}</option>` : ""}</select>`;
  }
  return `<input type="text" class="${cls}" data-field="${f.key}" value="${escList(v)}" placeholder="${escList(f.label)}" maxlength="200" autocomplete="off" />`;
}
function listReadDetails(root, cls, base) {
  const out = { ...(base || {}) };
  root.querySelectorAll("." + cls).forEach((el) => {
    const v = el.value.trim();
    if (v) out[el.dataset.field] = v; else delete out[el.dataset.field];
  });
  return out;
}
function listDetailsLine(type, details) {
  const d = details || {};
  return type.fields.filter((f) => d[f.key]).map((f) => escList((f.prefix || "") + d[f.key])).join(" · ");
}
// Types with a `doing` word (books) have a status menu instead of a checkbox: to do, have (own it, not
// started), doing, done. "Have" and "doing" are kept in details.status; details.started is a YYYY-MM-DD date; the finish date is done_at.
const listStatusOf = (i) => {
  const st = (i.details || {}).status;
  return i.done ? "done" : st === "doing" || st === "have" ? st : "todo";
};
function listStatusOptionsHtml(type, cur) {
  const todo = type.todo.charAt(0).toUpperCase() + type.todo.slice(1);
  return [["todo", todo], ["have", type.have], ["doing", type.doing], ["done", type.done]]
    .map(([k, label]) => `<option value="${k}"${k === cur ? " selected" : ""}>${escList(label)}</option>`).join("");
}
function listsDateInputValue(iso) {
  const d = iso ? new Date(iso) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const listsDateToIso = (v) => (v ? new Date(v + "T12:00:00").toISOString() : null); // noon, so the day doesn't shift
function listStatusFieldsHtml(type, i) {
  const st = i ? listStatusOf(i) : "todo";
  const started = (i && (i.details || {}).started) || "";
  const finished = i && i.done && i.done_at ? listsDateInputValue(i.done_at) : "";
  return `<label class="lists-status-field">Status <select class="lists-status-select">${listStatusOptionsHtml(type, st)}</select></label>
    <label class="lists-status-field${st === "doing" || st === "done" ? "" : " hidden"}">Started <input type="date" class="lists-started" value="${escList(started)}" /></label>
    <label class="lists-status-field${st === "done" ? "" : " hidden"}">Finished <input type="date" class="lists-finished" value="${finished}" /></label>`;
}
// Show the dates that fit the chosen status, filling in today for a new start or finish.
function listsSyncStatusFields(root, fillToday) {
  const sel = root.querySelector(".lists-status-select");
  if (!sel) return;
  const started = root.querySelector(".lists-started");
  const finished = root.querySelector(".lists-finished");
  started.parentElement.classList.toggle("hidden", sel.value !== "doing" && sel.value !== "done");
  finished.parentElement.classList.toggle("hidden", sel.value !== "done");
  if (fillToday && sel.value === "doing" && !started.value) started.value = listsDateInputValue();
  if (fillToday && sel.value === "done" && !finished.value) finished.value = listsDateInputValue();
}
// Adds status and dates from a form to `patch` (which already has details).
function listApplyStatusFields(root, patch) {
  const sel = root.querySelector(".lists-status-select");
  if (!sel) return patch;
  const started = root.querySelector(".lists-started").value;
  patch.done = sel.value === "done";
  patch.done_at = patch.done ? listsDateToIso(root.querySelector(".lists-finished").value) : null;
  if (sel.value === "doing" || sel.value === "have") patch.details.status = sel.value; else delete patch.details.status;
  if (started && (sel.value === "doing" || sel.value === "done")) patch.details.started = started; else delete patch.details.started;
  return patch;
}
const LISTS_SHOW_DONE_KEY = "lists.showDone";

const escList = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const listsStore = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

function listsLooksLikeUrl(s) {
  const v = (s || "").trim();
  return /^https?:\/\/\S+$/i.test(v) || /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i.test(v);
}
function listsFullUrl(s) {
  const v = (s || "").trim();
  if (!v) return "";
  return /^https?:\/\//i.test(v) ? v : "https://" + v;
}
function listsHost(url) {
  try { return new URL(url).hostname.replace(/^(www|m)\./, ""); } catch { return ""; }
}
// Last resort name from the link itself: "/the-grand-budapest-hotel-2014/" → "The Grand Budapest Hotel 2014".
function listsTitleFromUrl(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter(Boolean).pop() || "";
    const words = decodeURIComponent(seg).replace(/\.[a-z]{2,5}$/i, "").replace(/[-_+]+/g, " ").trim();
    if (words && /[a-z]{3,}/i.test(words) && !/^\d+$/.test(words)) return words.replace(/\b\w/g, (c) => c.toUpperCase());
    return listsHost(url);
  } catch { return ""; }
}

async function listsLookupTitle(url) {
  try {
    const { data } = await withTimeout(sb.functions.invoke("recipe-title", { body: { url } }), 15000, "Name lookup");
    return (data && data.title) || "";
  } catch { return ""; }
}

// ---------- loading ----------
async function loadListsData() {
  const loading = document.getElementById("listsLoading");
  if (!listsLoadedOnce) {
    loading.textContent = "Loading lists…";
    loading.classList.remove("hidden");
    document.getElementById("listsPanel").classList.add("hidden");
  }
  let res;
  try {
    res = await withTimeout(Promise.all([
      sb.from("lists").select("id, name, emoji, list_type, created_at").order("name"),
      sb.from("list_items").select(LIST_ITEM_COLS).order("created_at", { ascending: false }),
    ]), 15000, "Loading lists");
  } catch (e) {
    loading.textContent = e.message;
    loading.classList.remove("hidden");
    return;
  }
  const err = res[0].error || res[1].error;
  if (err) {
    loading.textContent = "Error loading lists: " + err.message;
    loading.classList.remove("hidden");
    return;
  }
  listsAll = res[0].data;
  listItemsAll = res[1].data;
  listsLoadedOnce = true;
  loading.classList.add("hidden");
  document.getElementById("listsPanel").classList.remove("hidden");

  const wanted = Number(window.listsRouteId || listsStore.get(LISTS_SELECTED_KEY));
  window.listsRouteId = null;
  if (!listsAll.some((l) => l.id === listsSelectedId)) {
    listsSelectedId = listsAll.some((l) => l.id === wanted) ? wanted : (listsAll[0] ? listsAll[0].id : null);
  }
  document.getElementById("listsShowDone").checked = listsStore.get(LISTS_SHOW_DONE_KEY) !== "0";
  const newType = document.getElementById("listsNewType");
  if (!newType.options.length) newType.innerHTML = listTypeOptionsHtml("generic");
  renderLists();
}

// Called by the router for "#lists/<id>".
function selectListById(id) {
  const n = Number(id);
  if (!listsLoadedOnce) { window.listsRouteId = n; return; }
  if (listsAll.some((l) => l.id === n)) { listsSelectedId = n; renderLists(); }
}

function currentList() { return listsAll.find((l) => l.id === listsSelectedId) || null; }

// ---------- rendering ----------
function renderLists() {
  renderListsSidebar();
  renderListMain();
  if (typeof updateUrlHash === "function") updateUrlHash();
}

function renderListsSidebar() {
  const el = document.getElementById("listsNav");
  if (!listsAll.length) {
    el.innerHTML = `<div class="journal-empty">No lists yet. Make your first one below.</div>`;
    return;
  }
  // Grouped by type, in LIST_TYPES order.
  el.innerHTML = LIST_TYPES.map((t) => {
    const lists = listsAll.filter((l) => listTypeOf(l).key === t.key);
    if (!lists.length) return "";
    return `<div class="lists-nav-group">${t.emoji} ${escList(t.label)}</div>` + lists.map((l) => {
      const items = listItemsAll.filter((i) => i.list_id === l.id);
      const open = items.filter((i) => !i.done).length;
      return `<button type="button" class="lists-nav-btn${l.id === listsSelectedId ? " active" : ""}" data-id="${l.id}">
        <span class="lists-nav-emoji">${escList(l.emoji || t.emoji)}</span>
        <span class="lists-nav-name">${escList(l.name)}</span>
        <span class="lists-nav-count" title="${open} ${t.todo} of ${items.length}">${open}</span>
      </button>`;
    }).join("");
  }).join("");
}

function renderListMain() {
  const list = currentList();
  const main = document.getElementById("listsMain");
  const empty = document.getElementById("listsMainEmpty");
  main.classList.toggle("hidden", !list);
  empty.classList.toggle("hidden", !!list);
  if (!list) return;

  const type = listTypeOf(list);
  document.getElementById("listsTitleEmoji").textContent = list.emoji || type.emoji;
  document.getElementById("listsTitleName").textContent = list.name;
  document.getElementById("listsTypeSelect").innerHTML = listTypeOptionsHtml(type.key);
  const addDetails = document.getElementById("listsAddDetails");
  if (addDetails.dataset.type !== type.key) {
    addDetails.dataset.type = type.key;
    addDetails.innerHTML = type.fields.map((f) => listFieldInputHtml(f, "", "lists-add-field")).join("") +
      (type.doing ? listStatusFieldsHtml(type, null) : "");
  }

  const q = document.getElementById("listsFilter").value.trim().toLowerCase();
  const showDone = document.getElementById("listsShowDone").checked;
  const all = listItemsAll.filter((i) => i.list_id === list.id);
  const doneCount = all.filter((i) => i.done).length;
  let items = all.filter((i) => showDone || !i.done);
  if (q) items = items.filter((i) => [i.title, i.notes, i.url, ...Object.values(i.details || {})].some((v) => String(v || "").toLowerCase().includes(q)));
  // In progress first, then owned but unread, then to-do (newest on top), then done (most recently done on top).
  const rank = (i) => (type.doing ? { doing: 0, have: 1, todo: 2, done: 3 }[listStatusOf(i)] : i.done ? 3 : 2);
  const doingCount = all.filter((i) => rank(i) === 0).length;
  const haveCount = all.filter((i) => rank(i) === 1).length;
  items.sort((a, b) =>
    (rank(a) - rank(b)) ||
    (a.done ? String(b.done_at || "").localeCompare(String(a.done_at || "")) : String(b.created_at).localeCompare(String(a.created_at))));

  document.getElementById("listsCount").textContent =
    (doingCount ? `${doingCount} ${type.doing.toLowerCase()} · ` : "") +
    (haveCount ? `${haveCount} ${type.have.toLowerCase()} · ` : "") +
    `${all.length - doneCount - doingCount - haveCount} ${type.todo} · ${doneCount} ${type.done.toLowerCase()}` + (q ? ` · showing ${items.length}` : "");

  const ul = document.getElementById("listsItems");
  if (!items.length) {
    ul.innerHTML = `<li class="journal-empty lists-empty">${all.length ? "Nothing matches." : "Nothing on this list yet. Add something above."}</li>`;
    return;
  }
  ul.innerHTML = items.map((i) => (i.id === listsEditingItemId ? listItemEditHtml(i, type) : listItemHtml(i, type))).join("");
  if (listsEditingItemId) {
    const t = ul.querySelector(".lists-edit-title");
    if (t) t.focus();
  }
}

function listItemHtml(i, type) {
  const host = i.url ? listsHost(i.url) : "";
  const meta = listDetailsLine(type, i.details);
  // Rating shows once something is done (not on generic lists).
  let rating = "";
  if (i.done && type.key !== "generic") {
    rating = `<div class="lists-rating" role="group" aria-label="Rating">${[1, 2, 3, 4, 5].map((n) =>
      `<button type="button" class="lists-star${i.rating >= n ? " on" : ""}" data-stars="${n}" aria-label="${n} star${n === 1 ? "" : "s"}">★</button>`).join("")}</div>`;
  }
  const href = safeHref(i.url);
  const title = href
    ? `<a href="${escList(href)}" target="_blank" rel="noopener noreferrer" class="lists-item-title">${escList(i.title)}</a>`
    : `<span class="lists-item-title">${escList(i.title)}</span>`;
  return `<li class="lists-item${i.done ? " is-done" : ""}" data-id="${i.id}">
    ${type.doing
      ? `<select class="lists-item-status is-${listStatusOf(i)}" aria-label="Status">${listStatusOptionsHtml(type, listStatusOf(i))}</select>`
      : `<input type="checkbox" class="lists-item-done" ${i.done ? "checked" : ""} aria-label="Mark ${type.done.toLowerCase()}" title="${type.done}" />`}
    <div class="lists-item-body">
      <div class="lists-item-line">${title}${host ? `<span class="lists-item-host">${escList(host)}</span>` : ""}</div>
      ${meta ? `<div class="lists-item-meta">${meta}</div>` : ""}
      ${rating}
      ${i.notes ? `<div class="lists-item-notes">${escList(i.notes)}</div>` : ""}
      ${listItemDatesHtml(i, type)}
    </div>
    <div class="lists-item-actions">
      <button type="button" class="lists-item-edit" aria-label="Edit">Edit</button>
      <button type="button" class="lists-item-delete" aria-label="Delete">✕</button>
    </div>
  </li>`;
}

function listsShortDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const opts = { month: "short", day: "numeric" };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString([], opts);
}

function listItemDatesHtml(i, type) {
  const parts = [];
  if (i.created_at) parts.push(`Added ${listsShortDate(i.created_at)}`);
  const started = type.doing && ["doing", "done"].includes(listStatusOf(i)) && (i.details || {}).started;
  if (started) parts.push(`Started ${listsShortDate(started + "T12:00:00")}`);
  if (i.done && i.done_at) parts.push(`${type.done === "Been" ? "Visited" : type.done} ${listsShortDate(i.done_at)}`);
  return parts.length ? `<div class="lists-item-dates">${parts.join(" · ")}</div>` : "";
}

function listItemEditHtml(i, type) {
  return `<li class="lists-item is-editing" data-id="${i.id}">
    <form class="lists-edit-form">
      <input type="text" class="lists-edit-title" value="${escList(i.title)}" placeholder="Name" maxlength="300" required />
      <input type="text" inputmode="url" class="lists-edit-url" value="${escList(i.url || "")}" placeholder="Link (optional)" maxlength="2000" />
      ${type.fields.length ? `<div class="lists-edit-details">${type.fields.map((f) => listFieldInputHtml(f, (i.details || {})[f.key], "lists-edit-field")).join("")}</div>` : ""}
      ${type.doing ? `<div class="lists-edit-details">${listStatusFieldsHtml(type, i)}</div>` : ""}
      <textarea class="lists-edit-notes" rows="2" placeholder="Notes (optional)" maxlength="4000">${escList(i.notes || "")}</textarea>
      <div class="lists-edit-actions">
        <button type="submit" class="lists-primary">Save</button>
        <button type="button" class="lists-edit-cancel">Cancel</button>
      </div>
    </form>
  </li>`;
}

// ---------- lists: create / rename / delete ----------
document.getElementById("listsNav").addEventListener("click", (e) => {
  const btn = e.target.closest(".lists-nav-btn");
  if (!btn) return;
  listsSelectedId = Number(btn.dataset.id);
  listsEditingItemId = null;
  listsStore.set(LISTS_SELECTED_KEY, String(listsSelectedId));
  renderLists();
  document.getElementById("listsItemUrl").focus({ preventScroll: true });
});

function listsSplitEmoji(raw) {
  // "🎬 Movies" → emoji 🎬, name Movies. Anything without a leading emoji keeps the default icon.
  const m = raw.trim().match(/^(\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic}|\p{Emoji_Modifier})*)\s*(.*)$/u);
  return m && m[2] ? { emoji: m[1], name: m[2].trim() } : { emoji: null, name: raw.trim() };
}

document.getElementById("listsNewForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("listsNewName");
  const { emoji, name } = listsSplitEmoji(input.value);
  if (!name) return;
  const status = document.getElementById("listsNewStatus");
  if (listsAll.some((l) => l.name.trim().toLowerCase() === name.toLowerCase())) {
    status.textContent = "You already have a list with that name.";
    return;
  }
  status.textContent = "";
  const list_type = document.getElementById("listsNewType").value || "generic";
  const { data, error } = await sb.from("lists").insert({ name, emoji, list_type }).select("id, name, emoji, list_type, created_at").single();
  if (error) { status.textContent = "Couldn't create it: " + error.message; return; }
  input.value = "";
  listsNewTypeTouched = false;
  document.getElementById("listsNewType").value = "generic";
  listsAll.push(data);
  listsAll.sort((a, b) => a.name.localeCompare(b.name));
  listsSelectedId = data.id;
  listsStore.set(LISTS_SELECTED_KEY, String(data.id));
  renderLists();
  document.getElementById("listsItemUrl").focus();
});

let listsNewTypeTouched = false;
document.getElementById("listsNewType").addEventListener("change", () => { listsNewTypeTouched = true; });
document.getElementById("listsNewName").addEventListener("input", (e) => {
  if (!listsNewTypeTouched) document.getElementById("listsNewType").value = listsGuessType(listsSplitEmoji(e.target.value).name);
});

document.getElementById("listsTypeSelect").addEventListener("change", async (e) => {
  const list = currentList();
  if (!list) return;
  const list_type = e.target.value;
  const { error } = await sb.from("lists").update({ list_type }).eq("id", list.id);
  if (error) { alert("Couldn't change the type: " + error.message); renderListMain(); return; }
  list.list_type = list_type; // item details are kept, so switching back restores them
  renderLists();
});

document.getElementById("listsRenameBtn").addEventListener("click", async () => {
  const list = currentList();
  if (!list) return;
  const raw = prompt("Rename list (start with an emoji to change its icon):", `${list.emoji ? list.emoji + " " : ""}${list.name}`);
  if (raw == null) return;
  const { emoji, name } = listsSplitEmoji(raw);
  if (!name) return;
  if (listsAll.some((l) => l.id !== list.id && l.name.trim().toLowerCase() === name.toLowerCase())) {
    alert("You already have a list with that name.");
    return;
  }
  const patch = { name, emoji: emoji || list.emoji };
  const { error } = await sb.from("lists").update(patch).eq("id", list.id);
  if (error) { alert("Couldn't rename: " + error.message); return; }
  Object.assign(list, patch);
  listsAll.sort((a, b) => a.name.localeCompare(b.name));
  renderLists();
});

document.getElementById("listsDeleteBtn").addEventListener("click", async () => {
  const list = currentList();
  if (!list) return;
  const n = listItemsAll.filter((i) => i.list_id === list.id).length;
  if (!confirm(`Delete "${list.name}"${n ? ` and its ${n} item${n === 1 ? "" : "s"}` : ""}? This can't be undone.`)) return;
  const { error } = await sb.from("lists").delete().eq("id", list.id);
  if (error) { alert("Couldn't delete: " + error.message); return; }
  listsAll = listsAll.filter((l) => l.id !== list.id);
  listItemsAll = listItemsAll.filter((i) => i.list_id !== list.id);
  listsSelectedId = listsAll[0] ? listsAll[0].id : null;
  renderLists();
});

// ---------- adding items ----------
const listsUrlEl = document.getElementById("listsItemUrl");
const listsTitleEl = document.getElementById("listsItemTitle");
const listsAddStatus = document.getElementById("listsAddStatus");

function listsScheduleLookup() {
  clearTimeout(listsLookupTimer);
  const raw = listsUrlEl.value.trim();
  if (!raw || !listsLooksLikeUrl(raw)) { listsAddStatus.textContent = ""; return; }
  listsLookupTimer = setTimeout(async () => {
    const url = listsFullUrl(raw);
    const seq = ++listsLookupSeq;
    listsAddStatus.textContent = "Looking up the name…";
    const title = await listsLookupTitle(url);
    if (seq !== listsLookupSeq || listsFullUrl(listsUrlEl.value) !== url) return; // link changed meanwhile
    if (title) {
      listsAddStatus.textContent = "";
      if (!listsTitleTouched || !listsTitleEl.value.trim()) { listsTitleEl.value = title; listsTitleTouched = false; }
    } else {
      listsAddStatus.textContent = "Couldn't read the name from that page. Type one in.";
      if (!listsTitleTouched && !listsTitleEl.value.trim()) listsTitleEl.value = listsTitleFromUrl(url);
    }
  }, 500);
}

listsUrlEl.addEventListener("input", listsScheduleLookup);
listsTitleEl.addEventListener("input", () => { listsTitleTouched = !!listsTitleEl.value.trim(); });
// A link pasted into the name box goes to the link box instead.
listsTitleEl.addEventListener("paste", (e) => {
  const text = (e.clipboardData || window.clipboardData).getData("text");
  if (listsLooksLikeUrl(text) && !listsUrlEl.value.trim()) {
    e.preventDefault();
    listsUrlEl.value = text.trim();
    listsTitleTouched = false;
    listsScheduleLookup();
  }
});

document.getElementById("listsAddForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const list = currentList();
  if (!list) return;
  const btn = document.getElementById("listsAddBtn");
  let url = listsUrlEl.value.trim() ? listsFullUrl(listsUrlEl.value) : null;
  let title = listsTitleEl.value.trim();
  if (url && !listsLooksLikeUrl(url)) { listsAddStatus.textContent = "That link doesn't look right."; return; }
  btn.disabled = true;
  if (url && !title) {
    listsAddStatus.textContent = "Looking up the name…";
    title = (await listsLookupTitle(url)) || listsTitleFromUrl(url);
  }
  if (!title) { btn.disabled = false; listsAddStatus.textContent = "Add a name or a link."; listsTitleEl.focus(); return; }
  const notes = document.getElementById("listsItemNotes").value.trim() || null;
  const details = listReadDetails(document.getElementById("listsAddDetails"), "lists-add-field");
  const row = listApplyStatusFields(e.target, { list_id: list.id, title, url, notes, details });
  const { data, error } = await sb.from("list_items")
    .insert(row)
    .select(LIST_ITEM_COLS).single();
  btn.disabled = false;
  if (error) { listsAddStatus.textContent = "Couldn't add it: " + error.message; return; }
  listItemsAll.unshift(data);
  e.target.reset();
  listsSyncStatusFields(e.target, false);
  listsTitleTouched = false;
  listsLookupSeq++;
  listsAddStatus.textContent = "";
  renderLists();
  listsUrlEl.focus();
});

document.getElementById("listsAddForm").addEventListener("change", (e) => {
  if (e.target.classList.contains("lists-status-select")) listsSyncStatusFields(e.currentTarget, true);
});

// ---------- item actions ----------
document.getElementById("listsItems").addEventListener("change", async (e) => {
  if (e.target.classList.contains("lists-status-select")) {
    listsSyncStatusFields(e.target.closest(".lists-edit-form"), true);
    return;
  }
  if (e.target.classList.contains("lists-item-status")) {
    const item = listItemsAll.find((i) => i.id === Number(e.target.closest(".lists-item").dataset.id));
    if (!item) return;
    const status = e.target.value;
    const details = { ...(item.details || {}) };
    if (status === "doing") {
      details.status = "doing";
      if (!details.started) details.started = listsDateInputValue();
    } else {
      if (status === "have") details.status = "have"; else delete details.status;
      if (status !== "done") delete details.started;
    }
    const patch = { details, done: status === "done", done_at: status === "done" ? new Date().toISOString() : null };
    const { error } = await sb.from("list_items").update(patch).eq("id", item.id);
    if (error) { e.target.value = listStatusOf(item); alert("Couldn't save: " + error.message); return; }
    Object.assign(item, patch);
    renderLists();
    return;
  }
  if (!e.target.classList.contains("lists-item-done")) return;
  const li = e.target.closest(".lists-item");
  const item = listItemsAll.find((i) => i.id === Number(li.dataset.id));
  if (!item) return;
  const done = e.target.checked;
  const patch = { done, done_at: done ? new Date().toISOString() : null };
  const { error } = await sb.from("list_items").update(patch).eq("id", item.id);
  if (error) { e.target.checked = !done; alert("Couldn't save: " + error.message); return; }
  Object.assign(item, patch);
  renderLists();
});

document.getElementById("listsItems").addEventListener("click", async (e) => {
  const li = e.target.closest(".lists-item");
  if (!li) return;
  const item = listItemsAll.find((i) => i.id === Number(li.dataset.id));
  if (!item) return;
  const star = e.target.closest(".lists-star");
  if (star) {
    const n = Number(star.dataset.stars);
    const rating = item.rating === n ? null : n; // click the current rating to clear it
    const { error } = await sb.from("list_items").update({ rating }).eq("id", item.id);
    if (error) { alert("Couldn't save: " + error.message); return; }
    item.rating = rating;
    renderListMain();
    return;
  }
  if (e.target.closest(".lists-item-edit")) {
    listsEditingItemId = item.id;
    renderListMain();
  } else if (e.target.closest(".lists-edit-cancel")) {
    listsEditingItemId = null;
    renderListMain();
  } else if (e.target.closest(".lists-item-delete")) {
    if (!confirm(`Remove "${item.title}"?`)) return;
    const { error } = await sb.from("list_items").delete().eq("id", item.id);
    if (error) { alert("Couldn't remove: " + error.message); return; }
    listItemsAll = listItemsAll.filter((i) => i.id !== item.id);
    renderLists();
  }
});

document.getElementById("listsItems").addEventListener("submit", async (e) => {
  if (!e.target.classList.contains("lists-edit-form")) return;
  e.preventDefault();
  const li = e.target.closest(".lists-item");
  const item = listItemsAll.find((i) => i.id === Number(li.dataset.id));
  if (!item) return;
  const title = e.target.querySelector(".lists-edit-title").value.trim();
  const rawUrl = e.target.querySelector(".lists-edit-url").value.trim();
  if (!title) return;
  const patch = {
    title, url: rawUrl ? listsFullUrl(rawUrl) : null,
    notes: e.target.querySelector(".lists-edit-notes").value.trim() || null,
    details: listReadDetails(e.target, "lists-edit-field", item.details),
  };
  listApplyStatusFields(e.target, patch);
  const { error } = await sb.from("list_items").update(patch).eq("id", item.id);
  if (error) { alert("Couldn't save: " + error.message); return; }
  Object.assign(item, patch);
  listsEditingItemId = null;
  renderLists();
});

document.getElementById("listsItems").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && listsEditingItemId) { listsEditingItemId = null; renderListMain(); }
});

document.getElementById("listsFilter").addEventListener("input", renderListMain);
document.getElementById("listsShowDone").addEventListener("change", (e) => {
  listsStore.set(LISTS_SHOW_DONE_KEY, e.target.checked ? "1" : "0");
  renderListMain();
});
