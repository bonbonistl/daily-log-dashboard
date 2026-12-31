// GSD → Notes: a page of notes; each note has a title, sections, and items under each section.
// Private unless shared with the family (notes.family_id). Opening a note is a plain link to
// #gsd/notes/<id>, so the browser's Back button returns to the list.
let notesAll = [];
let noteSections = [];
let noteItems = [];
let noteOpenId = null;        // set by the router in tabs.js
let noteEditingItemId = null;

const NOTE_TABLES = { note: "notes", section: "note_sections", item: "note_items" };
const noteRows = (kind) => (kind === "note" ? notesAll : kind === "section" ? noteSections : noteItems);
const noteSectionsOf = (noteId) => noteSections.filter((s) => s.note_id === noteId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
const noteItemsOf = (sectionId) => noteItems.filter((i) => i.section_id === sectionId).sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
const noteNextOrder = (rows) => Math.max(0, ...rows.map((r) => r.sort_order)) + 1;

async function loadNotesData() {
  const loading = document.getElementById("notesLoading");
  const results = await Promise.all([
    sb.from("notes").select("*").order("created_at", { ascending: false }),
    sb.from("note_sections").select("*"),
    sb.from("note_items").select("*"),
  ]);
  const error = results.map((r) => r.error).find(Boolean);
  if (error) {
    loading.textContent = "Error loading notes: " + error.message;
    loading.classList.remove("hidden");
    return;
  }
  loading.classList.add("hidden");
  [notesAll, noteSections, noteItems] = results.map((r) => r.data);
  renderNotes();
}

// Escapes text and turns web addresses into links. Trailing punctuation stays out of the link.
function noteBodyHtml(text) {
  return String(text).split(/(https?:\/\/[^\s<>"]+)/).map((part, i) => {
    if (i % 2 === 0) return escHtml(part);
    const url = part.replace(/[.,;:!?)\]]+$/, "");
    return `<a href="${escHtml(url)}" target="_blank" rel="noopener noreferrer">${escHtml(url)}</a>${escHtml(part.slice(url.length))}`;
  }).join("");
}

function renderNotes() {
  const note = notesAll.find((n) => n.id === noteOpenId);
  document.getElementById("notesView").innerHTML = note ? notePageHtml(note) : notesIndexHtml();
}

function notesIndexHtml() {
  const rows = notesAll.map((n) => {
    const names = noteSectionsOf(n.id).map((s) => s.title);
    return `<li><a class="note-link" href="#gsd/notes/${n.id}">
      <span class="note-link-title">${escHtml(n.title)}</span>
      ${n.family_id ? `<span class="note-shared">Shared</span>` : ""}
      <span class="note-link-sections">${names.length ? escHtml(names.join(" · ")) : "No sections yet"}</span>
    </a></li>`;
  }).join("");
  return `<section class="panel">
    <h2>Notes</h2>
    <form class="note-form" data-note-add="note">
      <input type="text" placeholder="New note title" aria-label="New note title" required maxlength="200" autocomplete="off" />
      <button type="submit" class="lists-primary">Add note</button>
    </form>
    ${noteOpenId ? `<p class="hint">That note isn't here. It may have been deleted or is no longer shared.</p>` : ""}
    ${rows ? `<ul class="note-index">${rows}</ul>` : `<div class="journal-empty">No notes yet. Add one above.</div>`}
  </section>`;
}

function notePageHtml(note) {
  const mine = note.owner_email === window.appAccess?.email;
  const canShare = mine && (note.family_id || window.appAccess?.families?.length);
  const sections = noteSectionsOf(note.id);
  return `
    <a class="note-back" href="#gsd/notes">‹ All notes</a>
    <section class="panel">
      <input type="text" class="note-title" data-note-field="title" data-kind="note" data-id="${note.id}" value="${escHtml(note.title)}" maxlength="200" aria-label="Note title" />
      <div class="note-meta">
        ${canShare ? `<label><input type="checkbox" data-note-share="${note.id}" ${note.family_id ? "checked" : ""} /> Share with family</label>`
          : note.family_id && !mine ? `<span>Shared with your family</span>` : ""}
        ${mine ? `<button type="button" class="note-quiet note-danger" data-note-delete="note" data-id="${note.id}">Delete note</button>` : ""}
      </div>
    </section>
    ${sections.map((s, i) => noteSectionHtml(s, i, sections)).join("")}
    <section class="panel">
      <form class="note-form" data-note-add="section">
        <input type="text" placeholder="New section, like a town or a topic" aria-label="New section" required maxlength="200" autocomplete="off" />
        <button type="submit" class="lists-primary">Add section</button>
      </form>
    </section>`;
}

function noteSectionHtml(section, index, sections) {
  return `<section class="panel">
    <div class="note-section-head">
      <input type="text" class="note-section-title" data-note-field="title" data-kind="section" data-id="${section.id}" value="${escHtml(section.title)}" maxlength="200" aria-label="Section title" />
      ${index ? `<button type="button" class="note-quiet" data-note-up="${section.id}" title="Move section up" aria-label="Move section up">↑</button>` : ""}
      <button type="button" class="note-quiet" data-note-delete="section" data-id="${section.id}" title="Delete section" aria-label="Delete section">✕</button>
    </div>
    <ul class="note-items">${noteItemsOf(section.id).map((i) => (i.id === noteEditingItemId ? noteItemEditHtml(i, sections) : `
      <li>
        <div class="note-body">${noteBodyHtml(i.body)}${i.url ? `<a class="note-item-link" href="${escHtml(i.url)}" title="${escHtml(i.url)}" target="_blank" rel="noopener noreferrer">${escHtml(listsHost(i.url) || i.url)} ↗</a>` : ""}</div>
        <button type="button" class="note-quiet" data-note-edit="${i.id}">Edit</button>
      </li>`)).join("")}</ul>
    <form class="note-form" data-note-add="item" data-section="${section.id}">
      <textarea rows="1" placeholder="Add an item" aria-label="New item in ${escHtml(section.title)}"></textarea>
      <input type="text" inputmode="url" data-note-url placeholder="Link (optional)" aria-label="Link (optional)" maxlength="2000" autocomplete="off" autocapitalize="off" />
      <button type="submit">Add</button>
    </form>
  </section>`;
}

function noteItemEditHtml(item, sections) {
  return `<li><form class="note-edit" data-note-save="${item.id}">
    <textarea rows="4" aria-label="Item text">${escHtml(item.body)}</textarea>
    <input type="text" inputmode="url" data-note-url value="${escHtml(item.url || "")}" placeholder="Link (optional)" aria-label="Link (optional)" maxlength="2000" autocomplete="off" autocapitalize="off" />
    <div class="note-edit-actions">
      <label>Section <select>${sections.map((s) => `<option value="${s.id}" ${s.id === item.section_id ? "selected" : ""}>${escHtml(s.title)}</option>`).join("")}</select></label>
      <button type="submit" class="lists-primary">Save</button>
      <button type="button" data-note-cancel>Cancel</button>
      <button type="button" class="note-quiet note-danger" data-note-delete="item" data-id="${item.id}">Delete</button>
    </div>
  </form></li>`;
}

// ---------- saving ----------
// Reads an item's text and link from its form. With only a link, the page's title becomes the text.
// Returns null, after telling the user, if there's nothing to save or the link isn't a web address.
async function noteReadItem(form) {
  const text = form.querySelector("textarea").value.trim();
  const link = form.querySelector("[data-note-url]").value.trim();
  if (link && !listsLooksLikeUrl(link)) { alert("That link doesn't look like a web address."); return null; }
  if (!text && !link) return null;
  const url = link ? listsFullUrl(link) : null;
  return { body: text || (await listsLookupTitle(url)) || listsTitleFromUrl(url) || url, url };
}

async function noteUpdate(kind, id, patch) {
  // select() so a row we're no longer allowed to change reads as a failure, not a silent no-op.
  const { data, error } = await sb.from(NOTE_TABLES[kind]).update(patch).eq("id", id).select("id");
  if (error || !data.length) { alert("Couldn't save: " + (error ? error.message : "this is no longer available.")); return false; }
  Object.assign(noteRows(kind).find((r) => r.id === id), patch);
  return true;
}

async function noteAdd(form) {
  const kind = form.dataset.noteAdd;
  const input = form.querySelector("input, textarea");
  const btn = form.querySelector("button[type=submit]");
  if (btn.disabled) return;
  btn.disabled = true;
  const noteId = noteOpenId;
  const text = input.value.trim();
  const item = kind === "item" ? await noteReadItem(form) : null;
  if (kind === "item" ? !item : !text) { btn.disabled = false; return; }
  const sectionId = Number(form.dataset.section);
  const fields = kind === "note" ? { title: text }
    : kind === "section" ? { note_id: noteId, title: text, sort_order: noteNextOrder(noteSectionsOf(noteId)) }
    : { section_id: sectionId, ...item, sort_order: noteNextOrder(noteItemsOf(sectionId)) };
  const { data, error } = await sb.from(NOTE_TABLES[kind]).insert(fields).select().single();
  btn.disabled = false;
  if (error) { alert("Couldn't add: " + error.message); return; }
  noteRows(kind).unshift(data);
  if (kind === "note") { location.hash = `#gsd/notes/${data.id}`; return; }
  form.reset();
  noteRender();
  // Ready to type the next thing: items after a new section, or another item in the same one.
  document.querySelector(`#notesView [data-section="${kind === "section" ? data.id : sectionId}"] textarea`)?.focus();
}

// Re-renders without losing half-typed text in the page's "add" boxes.
function noteRender() {
  const forms = () => [...document.querySelectorAll("#notesView [data-note-add]")];
  const key = (f) => f.dataset.noteAdd + (f.dataset.section || "");
  const inputs = (f) => [...f.querySelectorAll("input, textarea")];
  const drafts = new Map(forms().map((f) => [key(f), inputs(f).map((el) => el.value)]));
  renderNotes();
  forms().forEach((f) => inputs(f).forEach((el, i) => { el.value = drafts.get(key(f))?.[i] || ""; }));
}

async function noteDelete(kind, id) {
  const row = noteRows(kind).find((r) => r.id === id);
  const what = kind === "item" ? "this item" : kind === "note" ? `"${row.title}" and everything in it` : `"${row.title}" and its items`;
  if (!confirm(`Delete ${what}? This can't be undone.`)) return;
  const { error } = await sb.from(NOTE_TABLES[kind]).delete().eq("id", id);
  if (error) { alert("Couldn't delete: " + error.message); return; }
  noteRows(kind).splice(noteRows(kind).indexOf(row), 1);
  if (kind === "note") location.hash = "#gsd/notes";
  else noteRender();
}

async function noteMoveSectionUp(id) {
  const sections = noteSectionsOf(noteOpenId);
  const at = sections.findIndex((s) => s.id === id);
  [sections[at - 1], sections[at]] = [sections[at], sections[at - 1]];
  for (const [i, s] of sections.entries()) {
    if (s.sort_order !== i + 1 && !(await noteUpdate("section", s.id, { sort_order: i + 1 }))) break;
  }
  noteRender();
}

// ---------- events (delegated, since the view is re-rendered) ----------
const notesView = document.getElementById("notesView");

notesView.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.noteAdd) { noteAdd(form); return; }
  const id = Number(form.dataset.noteSave);
  const item = noteItems.find((i) => i.id === id);
  const btn = form.querySelector("button[type=submit]");
  if (btn.disabled) return;
  btn.disabled = true;
  const sectionId = Number(form.querySelector("select").value);
  const patch = await noteReadItem(form);
  if (!patch) { btn.disabled = false; return; }
  if (sectionId !== item.section_id) Object.assign(patch, { section_id: sectionId, sort_order: noteNextOrder(noteItemsOf(sectionId)) });
  if (!(await noteUpdate("item", id, patch))) { btn.disabled = false; return; }
  noteEditingItemId = null;
  noteRender();
});

// Enter adds the item; Shift+Enter makes a new line.
notesView.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing || !e.target.matches("[data-note-add] textarea")) return;
  e.preventDefault();
  e.target.form.requestSubmit();
});

// Titles save when you leave the field.
notesView.addEventListener("change", async (e) => {
  const el = e.target;
  if (el.dataset.noteField) {
    const id = Number(el.dataset.id);
    const row = noteRows(el.dataset.kind).find((r) => r.id === id);
    const title = el.value.trim();
    if (!title || !(await noteUpdate(el.dataset.kind, id, { title }))) el.value = row.title;
  } else if (el.dataset.noteShare) {
    el.disabled = true;
    const familyId = el.checked ? window.appAccess.families[0].id : null;
    if (!(await noteUpdate("note", Number(el.dataset.noteShare), { family_id: familyId }))) el.checked = !el.checked;
    el.disabled = false;
  }
});

notesView.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn) return;
  if (btn.dataset.noteDelete) noteDelete(btn.dataset.noteDelete, Number(btn.dataset.id));
  else if (btn.dataset.noteUp) { btn.disabled = true; noteMoveSectionUp(Number(btn.dataset.noteUp)); }
  else if (btn.dataset.noteEdit || "noteCancel" in btn.dataset) {
    noteEditingItemId = Number(btn.dataset.noteEdit) || null;
    noteRender();
    notesView.querySelector(".note-edit textarea")?.focus();
  }
});
