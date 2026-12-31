let crmLoadedOnce = false;
let people = []; // [{id, name, title, linkedin_url, instagram_url, email, phone, city, state, country, birthday, birthday_celebrated_year, business_id, created_at}] — birthday is free text (e.g. "8/24"), not a date column, since the year is often unknown
let crmBusinesses = []; // [{id, name}] — lightweight, just for the business select + display
let personParents = []; // [{kid_id, parent_id}] — a kid is an ordinary person linked to one row per parent
let openPersonId = null; // id of the person currently shown in the side rail, or null if closed
let personNotes = []; // [{id, person_id, note_date, body, created_at}] — for the currently open rail only
let personPrayers = []; // [{id, request, pray_on, answered_at, created_at, updates, prayer_request_people: [{person_id, people: {id, name}}]}] — for the currently open rail only; answered_at null = still being prayed for
let prayerAlsoIds = []; // extra people picked in the rail's "add request" form (the open person is always included)

async function loadCrmData() {
  if (!crmLoadedOnce) {
    document.getElementById("crmLoading").classList.remove("hidden");
    document.getElementById("crmLoading").textContent = "Loading data…";
    document.getElementById("crmPanel").classList.add("hidden");
  }

  const fetchPromise = Promise.all([
    sb.from("people").select("*").order("name", { ascending: true }),
    sb.from("businesses").select("id, name").order("name", { ascending: true }),
    sb.from("person_parents").select("kid_id, parent_id"),
  ]);

  let peopleRes, businessesRes, parentsRes;
  try {
    [peopleRes, businessesRes, parentsRes] = await withTimeout(fetchPromise, 15000, "Loading CRM data");
  } catch (e) {
    document.getElementById("crmLoading").textContent = e.message;
    document.getElementById("crmLoading").classList.remove("hidden");
    return;
  }

  const error = peopleRes.error || businessesRes.error || parentsRes.error;
  if (error) {
    document.getElementById("crmLoading").textContent = "Error loading data: " + error.message;
    document.getElementById("crmLoading").classList.remove("hidden");
    return;
  }

  people = peopleRes.data;
  crmBusinesses = businessesRes.data;
  personParents = parentsRes.data;
  fillPeopleFilterSelects();
  fillPrayerPeopleOptions();
  fillTagOptions();

  document.getElementById("crmLoading").classList.add("hidden");
  document.getElementById("crmPanel").classList.remove("hidden");
  crmLoadedOnce = true;
  markUpdated("crmUpdatedAt");
  renderPeopleTable();
}

function businessSelectHtml(selectedId) {
  return [
    `<option value="">— none —</option>`,
    ...crmBusinesses.map((b) => `<option value="${b.id}" ${String(b.id) === String(selectedId) ? "selected" : ""}>${escCrm(b.name)}</option>`),
  ].join("");
}

function businessNameFor(businessId) {
  const b = crmBusinesses.find((biz) => biz.id === businessId);
  return b ? b.name : null;
}

// ---------- people table: sort + filter ----------
function currentYear() {
  return Number(todayLocalStr().slice(0, 4));
}

function celebratedThisYear(p) {
  return p.birthday_celebrated_year === currentYear();
}

// Birthday is free text like "8/24" — parse out month/day, or null if it doesn't look like one.
function birthdayParts(p) {
  const match = (p.birthday || "").match(/^(\d{1,2})\/(\d{1,2})/);
  if (!match) return null;
  const month = Number(match[1]);
  const day = Number(match[2]);
  return month >= 1 && month <= 12 ? { month, day } : null;
}

// Sort by calendar order (month, then day), not as a string, or "10/5" would sort before "2/3".
function birthdaySortValue(p) {
  const parts = birthdayParts(p);
  return parts ? parts.month * 100 + parts.day : null;
}

// Days from today until their next birthday (0 = today).
function daysUntilBirthday(p) {
  const parts = birthdayParts(p);
  if (!parts) return null;
  const today = new Date(todayLocalStr() + "T00:00:00");
  let next = new Date(today.getFullYear(), parts.month - 1, parts.day);
  if (next < today) next = new Date(today.getFullYear() + 1, parts.month - 1, parts.day);
  return Math.round((next - today) / (24 * 60 * 60 * 1000));
}

const personById = (id) => (id == null ? null : people.find((x) => String(x.id) === String(id)) || null);
const spouseOf = (p) => personById(p.spouse_id);
const byName = (a, b) => a.name.localeCompare(b.name);
const kidsOf = (p) => personParents.filter((l) => String(l.parent_id) === String(p.id)).map((l) => personById(l.kid_id)).filter(Boolean).sort(byName);
const parentsOf = (p) => personParents.filter((l) => String(l.kid_id) === String(p.id)).map((l) => personById(l.parent_id)).filter(Boolean).sort(byName);
const hasMailingAddress = (p) => !!(p.address_line1 && p.address_line1.trim());

// Address columns and the rail inputs that edit them.
const PERSON_ADDRESS_INPUTS = {
  address_line1: "personAddress1",
  address_line2: "personAddress2",
  city: "personCity",
  state: "personState",
  postal_code: "personPostal",
  country: "personCountry",
};
const addressPart = (p, field) => (p[field] || "").trim().toLowerCase();
const hasAnyAddress = (p) => Object.keys(PERSON_ADDRESS_INPUTS).some((f) => addressPart(p, f));

// True when two spouses' addresses match, or one is unfinished and doesn't contradict the other.
function sharesAddress(a, b) {
  if (Object.keys(PERSON_ADDRESS_INPUTS).every((f) => addressPart(a, f) === addressPart(b, f))) return true;
  if (hasMailingAddress(a) && hasMailingAddress(b)) return false;
  return ["city", "state"].every((f) => !addressPart(a, f) || !addressPart(b, f) || addressPart(a, f) === addressPart(b, f));
}

// Whose record holds this person's address: their own, or their spouse's when theirs is blank.
function addressFor(p) {
  const spouse = spouseOf(p);
  if (!spouse || hasMailingAddress(p) || !sharesAddress(p, spouse)) return p;
  return hasMailingAddress(spouse) || !hasAnyAddress(p) ? spouse : p;
}

const personLocation = (p) => {
  const a = addressFor(p);
  return [a.city, a.state, a.country].filter(Boolean).join(", ");
};
// The location filter groups by state when there is one (most people are US), else country.
const personRegion = (p) => addressFor(p).state || addressFor(p).country || "";

const lowerOrNull = (s) => (s ? s.toLowerCase() : null);

const PEOPLE_SORT_VALUE = {
  name: (p) => p.name.toLowerCase(),
  business: (p) => lowerOrNull(businessNameFor(p.business_id)),
  title: (p) => lowerOrNull(p.title),
  location: (p) => lowerOrNull(personLocation(p)),
  birthday: birthdaySortValue,
  upcoming: daysUntilBirthday,
  // Not-yet-celebrated first, then celebrated, then no-birthday-at-all last — surfaces who still needs a shoutout.
  celebrated: (p) => (!p.birthday ? null : celebratedThisYear(p) ? 1 : 0),
  links: (p) => (p.linkedin_url ? 1 : 0) + (p.instagram_url ? 1 : 0),
  added: (p) => p.created_at || null,
};

const peopleTable = createTableControls({
  storageKey: "people",
  render: () => renderPeopleTable(),
  headers: [
    { id: "peopleSortName", key: "name" },
    { id: "peopleSortBusiness", key: "business" },
    { id: "peopleSortLocation", key: "location" },
    { id: "peopleSortBirthday", key: "birthday" },
    { id: "peopleSortCelebrated", key: "celebrated" },
    { id: "peopleSortLinks", key: "links" },
  ],
  sortOptions: [
    { key: "name", label: "Name" },
    { key: "business", label: "Business" },
    { key: "title", label: "Title" },
    { key: "location", label: "Location" },
    { key: "birthday", label: "Birthday (Jan → Dec)" },
    { key: "upcoming", label: "Next birthday" },
    { key: "celebrated", label: "Celebrated" },
    { key: "links", label: "# Links" },
    { key: "added", label: "Date added" },
  ],
  defaultSort: { key: "name", dir: 1 },
  defaultDir: (key) => (key === "added" || key === "links" ? -1 : 1),
  controlIds: ["peopleFilterInput", "peopleNotCelebratedFilter", "peopleTagFilter", "peopleBusinessFilter", "peopleLocationFilter", "peopleBirthdayFilter", "peopleInfoFilter"],
  sortSelectId: "peopleSortSelect",
  sortDirId: "peopleSortDirBtn",
  clearBtnId: "peopleClearFiltersBtn",
  countId: "peopleTableCount",
});

// Business + location choices come from the loaded data, so refresh them on every load.
function fillPeopleFilterSelects() {
  fillFilterSelect(document.getElementById("peopleBusinessFilter"), [
    { value: "", label: "Any business" },
    { value: "none", label: "No business" },
    ...crmBusinesses.filter((b) => people.some((p) => p.business_id === b.id)).map((b) => ({ value: String(b.id), label: b.name })),
  ]);
  const regions = [...new Set(people.map(personRegion).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  fillFilterSelect(document.getElementById("peopleLocationFilter"), [
    { value: "", label: "Any location" },
    { value: "none", label: "No location" },
    ...regions.map((r) => ({ value: r, label: r })),
  ]);
}

function matchesBirthdayFilter(p, filter) {
  if (!filter) return true;
  if (filter === "none") return !birthdayParts(p);
  const parts = birthdayParts(p);
  if (!parts) return false;
  if (filter === "30") return daysUntilBirthday(p) <= 30;
  const thisMonth = Number(todayLocalStr().slice(5, 7));
  if (filter === "this") return parts.month === thisMonth;
  if (filter === "next") return parts.month === (thisMonth % 12) + 1;
  return parts.month === Number(filter.slice(1)); // "m1".."m12"
}

const PEOPLE_INFO_FILTERS = {
  has_email: (p) => !!p.email,
  has_phone: (p) => !!p.phone,
  has_linkedin: (p) => !!p.linkedin_url,
  has_instagram: (p) => !!p.instagram_url,
  no_email: (p) => !p.email,
  no_phone: (p) => !p.phone,
  no_linkedin: (p) => !p.linkedin_url,
  no_location: (p) => !personLocation(p),
  no_title: (p) => !p.title,
  has_address: (p) => hasMailingAddress(addressFor(p)),
  no_address: (p) => !hasMailingAddress(addressFor(p)),
  married: (p) => !!spouseOf(p),
  xmas: (p) => !!p.christmas_card,
  has_kids: (p) => kidsOf(p).length > 0,
  kid: (p) => parentsOf(p).length > 0,
  not_kid: (p) => !parentsOf(p).length,
};

function getVisiblePeople() {
  const val = (id) => document.getElementById(id).value;
  const filterText = val("peopleFilterInput").trim().toLowerCase();
  const notCelebratedOnly = document.getElementById("peopleNotCelebratedFilter").checked;
  const tagFilter = val("peopleTagFilter");
  const businessFilter = val("peopleBusinessFilter");
  const locationFilter = val("peopleLocationFilter");
  const birthdayFilter = val("peopleBirthdayFilter");
  const infoFilter = PEOPLE_INFO_FILTERS[val("peopleInfoFilter")];

  const filtered = people.filter((p) => {
    if (notCelebratedOnly && (!p.birthday || celebratedThisYear(p))) return false;
    if (tagFilter === "none" && personTags(p).length) return false;
    if (tagFilter.startsWith("t:") && !personTags(p).includes(tagFilter.slice(2))) return false;
    if (businessFilter === "none" && p.business_id) return false;
    if (businessFilter && businessFilter !== "none" && String(p.business_id) !== businessFilter) return false;
    if (locationFilter === "none" && personRegion(p)) return false;
    if (locationFilter && locationFilter !== "none" && personRegion(p) !== locationFilter) return false;
    if (!matchesBirthdayFilter(p, birthdayFilter)) return false;
    if (infoFilter && !infoFilter(p)) return false;
    if (!filterText) return true;
    const businessName = businessNameFor(p.business_id) || "";
    const haystack = `${p.name} ${businessName} ${p.title || ""} ${personLocation(p)} ${p.email || ""} ${spouseOf(p)?.name || ""} ${personTags(p).join(" ")} ${[...kidsOf(p), ...parentsOf(p)].map((x) => x.name).join(" ")}`.toLowerCase();
    return haystack.includes(filterText);
  });

  const valueFn = PEOPLE_SORT_VALUE[peopleTable.sortKey];
  return filtered.sort((a, b) =>
    compareNullsLast(valueFn(a), valueFn(b), peopleTable.sortDir) || a.name.localeCompare(b.name));
}

// ---------- people table ----------
function renderPeopleTable() {
  const bodyEl = document.getElementById("peopleTableBody");
  peopleTable.sync();
  peopleTable.setCount(0, people.length);

  renderXmasList();
  if (!people.length) {
    bodyEl.innerHTML = `<tr><td colspan="7" class="journal-empty">No people tracked yet — add one above.</td></tr>`;
    return;
  }

  const visible = getVisiblePeople();
  peopleTable.setCount(visible.length, people.length);
  if (!visible.length) {
    bodyEl.innerHTML = `<tr><td colspan="7" class="journal-empty">No people match your filter.</td></tr>`;
    return;
  }

  bodyEl.innerHTML = visible.map((p) => {
    const businessName = businessNameFor(p.business_id);
    const location = personLocation(p);
    const links = [
      safeHref(p.linkedin_url) ? `<a class="job-careers-link" href="${escCrm(safeHref(p.linkedin_url))}" target="_blank" rel="noopener noreferrer">LinkedIn</a>` : "",
      safeHref(p.instagram_url) ? `<a class="job-careers-link" href="${escCrm(safeHref(p.instagram_url))}" target="_blank" rel="noopener noreferrer">Instagram</a>` : "",
    ].filter(Boolean).join(" · ");
    const celebratedCell = p.birthday
      ? `<input type="checkbox" class="celebrated-checkbox" title="Celebrated their ${currentYear()} birthday" ${celebratedThisYear(p) ? "checked" : ""} />`
      : `<span class="job-table-empty">—</span>`;

    return `
      <tr data-person-id="${p.id}">
        <td>
          ${tagModeTag() ? `<input type="checkbox" class="person-tag-checkbox" aria-label="Tag ${escCrm(p.name)}" ${personTags(p).includes(tagModeTag()) ? "checked" : ""} />` : ""}
          <button type="button" class="job-company-name-btn">${escCrm(p.name)}</button>${p.christmas_card ? ` <span title="On the Christmas card list">🎄</span>` : ""}
          ${p.title ? `<div class="job-table-sub">${escCrm(p.title)}</div>` : ""}
          ${spouseOf(p) ? `<div class="job-table-sub person-spouse-sub">♥ ${escCrm(spouseOf(p).name)}</div>` : ""}
          ${kidsOf(p).length ? `<div class="job-table-sub">Kids: ${escCrm(kidsOf(p).map((k) => k.name).join(", "))}</div>` : ""}
          ${parentsOf(p).length ? `<div class="job-table-sub">Kid of ${escCrm(parentsOf(p).map((k) => k.name).join(" & "))}</div>` : ""}
          <div class="person-tags">${personTagChipsHtml(p)}</div>
        </td>
        <td>${businessName ? escCrm(businessName) : `<span class="job-table-empty">—</span>`}</td>
        <td>${escCrm(location) || `<span class="job-table-empty">—</span>`}</td>
        <td>${escCrm(p.birthday) || `<span class="job-table-empty">—</span>`}</td>
        <td class="job-table-pmf">${celebratedCell}</td>
        <td>${links || `<span class="job-table-empty">—</span>`}</td>
        <td class="job-table-actions"><button type="button" class="job-company-remove" title="Remove person">&times;</button></td>
      </tr>
    `;
  }).join("");

  bindPeopleRowEvents();
}

function bindPeopleRowEvents() {
  document.querySelectorAll("#peopleTableBody .job-company-name-btn").forEach((btn) => {
    btn.addEventListener("click", () => openPersonDrawer(btn.closest("[data-person-id]").dataset.personId));
  });
  document.querySelectorAll("#peopleTableBody .job-company-remove").forEach((btn) => {
    btn.addEventListener("click", () => removePerson(btn.closest("[data-person-id]").dataset.personId));
  });
  document.querySelectorAll("#peopleTableBody .celebrated-checkbox").forEach((checkbox) => {
    checkbox.addEventListener("change", () => updateCelebrated(checkbox));
  });
}

async function updateCelebrated(checkbox) {
  if (checkbox.dataset.busy) return;
  checkbox.dataset.busy = "1";
  checkbox.disabled = true;

  const personId = checkbox.closest("[data-person-id]").dataset.personId;
  const newYear = checkbox.checked ? currentYear() : null;
  const { error } = await sb.from("people").update({ birthday_celebrated_year: newYear }).eq("id", personId);
  if (error) {
    alert("Failed to update: " + error.message);
    checkbox.checked = !checkbox.checked;
  } else {
    const person = people.find((p) => String(p.id) === personId);
    if (person) person.birthday_celebrated_year = newYear;
  }

  checkbox.disabled = false;
  delete checkbox.dataset.busy;
}

// ---------- tags ----------
let tagModeOn = false; // "Tag people": tick people in the table to put one tag on them
const personTags = (p) => p.tags || [];
const allPersonTags = () => [...new Set(people.flatMap(personTags))].sort((a, b) => a.localeCompare(b));

// Tidy a typed tag, reusing the existing spelling so "community group" joins "Community Group".
function cleanTag(text) {
  const tag = text.trim().replace(/\s+/g, " ");
  return allPersonTags().find((t) => t.toLowerCase() === tag.toLowerCase()) || tag;
}
const tagModeTag = () => (tagModeOn ? cleanTag(document.getElementById("tagModeInput").value) : "");

const personTagChipsHtml = (p) => personTags(p).map((t) =>
  `<button type="button" class="person-tag" data-tag="${escAttrTT(t)}" title="Show everyone with this tag">${escHtmlTT(t)}</button>`).join("");

function fillTagOptions() {
  const tags = allPersonTags();
  document.getElementById("personTagOptions").innerHTML = tags.map((t) => `<option value="${escAttrTT(t)}"></option>`).join("");
  fillFilterSelect(document.getElementById("peopleTagFilter"), [
    { value: "", label: "Any tag" },
    { value: "none", label: "No tags" },
    ...tags.map((t) => ({ value: "t:" + t, label: `${t} (${people.filter((p) => personTags(p).includes(t)).length})` })),
  ]);
}

// Saves right away. Returns false (and puts the old tags back) if the save fails.
async function setPersonTag(personId, tag, on) {
  const person = personById(personId);
  if (!person || !tag || personTags(person).includes(tag) === on) return true;
  const before = personTags(person);
  person.tags = on ? [...before, tag] : before.filter((t) => t !== tag);
  const { error } = await sb.from("people").update({ tags: person.tags }).eq("id", person.id);
  if (error) {
    person.tags = before;
    alert("Failed to save tag: " + error.message);
  }
  fillTagOptions();
  return !error;
}

function renderPersonTags() {
  const person = personById(openPersonId);
  const el = document.getElementById("personTagChips");
  el.innerHTML = !person ? "" : personTags(person).map((t) => `
    <span class="person-tag">${escHtmlTT(t)}<button type="button" class="prayer-person-unlink" data-tag="${escAttrTT(t)}" aria-label="Remove tag ${escAttrTT(t)}">&times;</button></span>`).join("");
}

async function changeOpenPersonTag(tag, on) {
  await setPersonTag(openPersonId, tag, on);
  renderPersonTags();
  renderPeopleTable();
}

document.getElementById("personTagForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = document.getElementById("personTagInput");
  const tag = cleanTag(input.value);
  input.value = "";
  if (tag) changeOpenPersonTag(tag, true);
});
document.getElementById("personTagChips").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-tag]");
  if (btn) changeOpenPersonTag(btn.dataset.tag, false);
});

function renderTagModeStatus() {
  const tag = tagModeTag();
  const n = people.filter((p) => personTags(p).includes(tag)).length;
  document.getElementById("tagModeStatus").textContent = tag
    ? `Tick people below to tag them. Saves right away. ${n} tagged.`
    : "Type a new tag or pick one you already use.";
}

function setTagMode(on) {
  tagModeOn = on;
  document.getElementById("tagModeBar").classList.toggle("hidden", !on);
  document.getElementById("tagModeBtn").setAttribute("aria-expanded", String(on));
  const input = document.getElementById("tagModeInput");
  if (on) {
    // Start with the tag being filtered on, but show everyone so there are people to add.
    const filter = document.getElementById("peopleTagFilter");
    input.value = filter.value.startsWith("t:") ? filter.value.slice(2) : "";
    filter.value = "";
    input.focus();
  }
  renderTagModeStatus();
  renderPeopleTable();
}
document.getElementById("tagModeBtn").addEventListener("click", () => setTagMode(!tagModeOn));
document.getElementById("tagModeDoneBtn").addEventListener("click", () => setTagMode(false));
document.getElementById("tagModeInput").addEventListener("input", () => { renderTagModeStatus(); renderPeopleTable(); });

document.getElementById("peopleTableBody").addEventListener("click", (e) => {
  const chip = e.target.closest(".person-tag");
  if (!chip) return;
  document.getElementById("peopleTagFilter").value = "t:" + chip.dataset.tag;
  renderPeopleTable();
});
// Only this row is redrawn, so the list doesn't jump while ticking through it.
document.getElementById("peopleTableBody").addEventListener("change", async (e) => {
  const cb = e.target.closest(".person-tag-checkbox");
  if (!cb) return;
  const row = cb.closest("[data-person-id]");
  const on = cb.checked;
  cb.disabled = true;
  if (!(await setPersonTag(row.dataset.personId, tagModeTag(), on))) cb.checked = !on;
  cb.disabled = false;
  row.querySelector(".person-tags").innerHTML = personTagChipsHtml(personById(row.dataset.personId));
  renderTagModeStatus();
});

// ---------- add / remove ----------
document.getElementById("addPersonForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nameInput = document.getElementById("newPersonName");
  const name = nameInput.value.trim();
  if (!name) return;

  const { error } = await sb.from("people").insert({ name });
  if (error) { alert("Failed to add person: " + error.message); return; }

  nameInput.value = "";
  await loadCrmData();
});

async function removePerson(personId) {
  personId = String(personId);
  const person = people.find((p) => String(p.id) === personId);
  if (!confirm(`Remove ${person.name}?`)) return;

  const { error } = await sb.from("people").delete().eq("id", personId);
  if (error) { alert("Failed to remove person: " + error.message); return; }
  if (String(openPersonId) === personId) closePersonDrawer();
  await loadCrmData();
  // Drop their contact badge from the Businesses subtab too.
  if (typeof loadBusinessesData === "function") loadBusinessesData();
  if (typeof todayLoadedOnce !== "undefined" && todayLoadedOnce) loadTodayData();
}

// ---------- person detail rail ----------
function openPersonDrawer(personId) {
  const person = people.find((p) => String(p.id) === String(personId));
  if (!person) return;
  openPersonId = person.id;

  document.getElementById("personDrawerTitle").textContent = person.name;
  document.getElementById("personName").value = person.name;
  document.getElementById("personTagInput").value = "";
  renderPersonTags();
  document.getElementById("personKidForm").reset();
  document.getElementById("personParentInput").value = "";
  renderPersonFamily();
  document.getElementById("personBusiness").innerHTML = businessSelectHtml(person.business_id);
  document.getElementById("personTitle").value = person.title || "";
  document.getElementById("personLinkedin").value = person.linkedin_url || "";
  document.getElementById("personInstagram").value = person.instagram_url || "";
  document.getElementById("personEmail").value = person.email || "";
  document.getElementById("personPhone").value = person.phone || "";
  document.getElementById("personSpouse").innerHTML = spouseSelectHtml(person);
  fillPersonAddress(addressFor(person));
  document.getElementById("personXmas").checked = !!person.christmas_card;
  syncShareAddress();
  renderPersonAddressCard();
  document.getElementById("personBirthday").value = person.birthday || "";

  personNotes = [];
  personPrayers = [];
  document.getElementById("personNotesList").innerHTML = `<div class="journal-empty">Loading…</div>`;
  document.getElementById("personPrayerList").innerHTML = "";
  document.getElementById("personNoteText").value = "";
  document.getElementById("personNoteDate").value = todayLocalStr();
  document.getElementById("personPrayerText").value = "";
  document.getElementById("personPrayerDate").value = "";
  document.getElementById("personPrayerDate").min = todayLocalStr();
  document.getElementById("personPrayerAlso").value = "";
  prayerAlsoIds = [];
  renderPrayerAlso();
  loadPersonHistory(person.id);

  document.getElementById("personDrawer").classList.add("open");
  document.getElementById("personBackdrop").classList.add("open");
}

function closePersonDrawer() {
  openPersonId = null;
  personNotes = [];
  personPrayers = [];
  document.getElementById("personDrawer").classList.remove("open");
  document.getElementById("personBackdrop").classList.remove("open");
}

document.getElementById("personDrawerCloseBtn").addEventListener("click", closePersonDrawer);
document.getElementById("personBackdrop").addEventListener("click", closePersonDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openPersonId != null) closePersonDrawer(); });

document.getElementById("personRemoveBtn").addEventListener("click", () => {
  if (openPersonId != null) removePerson(openPersonId);
});

document.getElementById("personDetailsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (openPersonId == null) return;

  const address = personAddressFormValues();
  const update = {
    name: document.getElementById("personName").value.trim(),
    business_id: document.getElementById("personBusiness").value || null,
    title: document.getElementById("personTitle").value.trim() || null,
    linkedin_url: document.getElementById("personLinkedin").value.trim() || null,
    instagram_url: document.getElementById("personInstagram").value.trim() || null,
    email: document.getElementById("personEmail").value.trim() || null,
    phone: document.getElementById("personPhone").value.trim() || null,
    ...address,
    spouse_id: document.getElementById("personSpouse").value || null,
    birthday: document.getElementById("personBirthday").value.trim() || null,
  };

  if (!update.name) { alert("Name can't be empty."); return; }
  const newSpouse = personById(update.spouse_id);
  const current = personById(openPersonId);
  if (newSpouse && newSpouse.spouse_id && String(newSpouse.spouse_id) !== String(openPersonId)) {
    if (!confirm(`${newSpouse.name} is currently linked to ${spouseOf(newSpouse)?.name || "someone else"}. Link them to ${update.name} instead?`)) return;
  }
  // A card goes to the household: a newly linked spouse joins (or leaves) the list with this person.
  if (newSpouse && current && !!newSpouse.christmas_card !== !!current.christmas_card) {
    const { error: spouseErr } = await sb.from("people").update({ christmas_card: !!current.christmas_card }).eq("id", newSpouse.id);
    if (spouseErr) { alert("Failed to update spouse's Christmas card: " + spouseErr.message); return; }
  }

  const personId = openPersonId;
  const shareAddress = newSpouse && document.getElementById("personShareAddress").checked;
  const { error } = await sb.from("people").update(update).eq("id", personId);
  if (error) { alert("Failed to save contact details: " + error.message); return; }
  if (shareAddress) {
    const { error: addrErr } = await sb.from("people").update(address).eq("id", newSpouse.id);
    if (addrErr) alert(`Saved ${update.name}, but couldn't update ${newSpouse.name}'s address: ${addrErr.message}`);
  }
  await loadCrmData();
  if (openPersonId === personId) {
    document.getElementById("personDrawerTitle").textContent = update.name;
    syncShareAddress();
    renderPersonAddressCard();
    renderPersonFamily();
  }
  // Contact badges on the Businesses subtab show name + title + business link.
  if (typeof loadBusinessesData === "function" && typeof businessesLoadedOnce !== "undefined" && businessesLoadedOnce) loadBusinessesData();
  // The rail can be opened from the Today dashboard's birthdays — keep that in sync.
  if (typeof todayLoadedOnce !== "undefined" && todayLoadedOnce) loadTodayData();
});

// ---------- spouse + mailing address ----------
function spouseSelectHtml(person) {
  const others = people.filter((p) => String(p.id) !== String(person.id)).sort((a, b) => a.name.localeCompare(b.name));
  return [
    `<option value="">— none —</option>`,
    ...others.map((p) => {
      const taken = p.spouse_id && String(p.spouse_id) !== String(person.id) ? ` (married to ${escCrm(spouseOf(p)?.name || "someone")})` : "";
      return `<option value="${p.id}" ${String(p.id) === String(person.spouse_id) ? "selected" : ""}>${escCrm(p.name)}${taken}</option>`;
    }),
  ].join("");
}

// Married couples share one address: while the box is ticked, saving either spouse writes
// the address to both. It starts ticked unless the two have different addresses on file.
function syncShareAddress() {
  const person = personById(openPersonId);
  const spouse = personById(document.getElementById("personSpouse").value);
  document.getElementById("personShareAddressLabel").classList.toggle("hidden", !spouse);
  document.getElementById("personShareAddressText").textContent = spouse ? `Same address as ${spouse.name}` : "";
  document.getElementById("personShareAddress").checked = !!(person && spouse && sharesAddress(person, spouse));
}

function fillPersonAddress(p) {
  Object.entries(PERSON_ADDRESS_INPUTS).forEach(([field, id]) => { document.getElementById(id).value = p[field] || ""; });
}

const personAddressFormValues = () => Object.fromEntries(
  Object.entries(PERSON_ADDRESS_INPUTS).map(([field, id]) => [field, document.getElementById(id).value.trim() || null]));

// Ticking the box brings in the spouse's address, unless they don't have one yet (then
// this person's address is the one that gets shared).
function useSpouseAddress() {
  const spouse = personById(document.getElementById("personSpouse").value);
  if (spouse && document.getElementById("personShareAddress").checked && hasMailingAddress(spouse)) fillPersonAddress(spouse);
}
document.getElementById("personShareAddress").addEventListener("change", useSpouseAddress);
document.getElementById("personSpouse").addEventListener("change", () => {
  syncShareAddress();
  if (!personAddressFormValues().address_line1) useSpouseAddress();
});

// Address at the top of the rail, one tap from driving directions. Apple devices get Apple
// Maps plus a Google Maps option; everything else gets Google Maps.
function renderPersonAddressCard() {
  const card = document.getElementById("personAddressCard");
  const person = personById(openPersonId);
  const from = person && addressFor(person);
  card.classList.toggle("hidden", !from || !hasMailingAddress(from));
  if (!from || !hasMailingAddress(from)) { card.innerHTML = ""; return; }

  const lines = addressLines(from);
  // Leave the unit number out of the destination — it can throw off the map search.
  const dest = encodeURIComponent(addressLines({ ...from, address_line2: null }).join(", "));
  const google = `https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`;
  const apple = `https://maps.apple.com/?daddr=${dest}&dirflg=d`;
  const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);
  const attrs = `target="_blank" rel="noopener noreferrer"`;
  const poBox = /^\s*p\.?\s*o\.?\s*box/i.test(from.address_line1); // nowhere to drive to
  card.innerHTML = `
    <div class="person-address-card-text">${escCrm(lines.join("\n"))}</div>
    ${poBox ? "" : `<div class="person-address-card-actions">
      <a class="person-directions-btn" href="${isApple ? apple : google}" ${attrs}><span>🚗</span> Directions</a>
      ${isApple ? `<a class="person-directions-alt" href="${google}" ${attrs}>Google Maps</a>` : ""}
    </div>`}`;
}

// ---------- kids + parents ----------
const lastNameOf = (p) => { const parts = p.name.trim().split(/\s+/); return parts.length > 1 ? parts[parts.length - 1] : ""; };

function familyRowsHtml(list) {
  return list.map((p) => `
    <div class="person-family-row" data-person-id="${p.id}">
      <button type="button" class="prayer-person-link person-family-link">${escCrm(p.name)}</button>
      ${p.birthday ? `<span class="hint">🎂 ${escCrm(p.birthday)}</span>` : ""}
      <button type="button" class="prayer-person-unlink" title="Unlink (keeps them in your CRM)" aria-label="Unlink ${escCrm(p.name)}">&times;</button>
    </div>`).join("");
}

// The spouse's kids who aren't linked to this person yet.
function spouseOnlyKids(person) {
  const spouse = spouseOf(person);
  const mine = kidsOf(person).map((k) => k.id);
  return spouse ? kidsOf(spouse).filter((k) => !mine.includes(k.id)) : [];
}

function renderPersonFamily() {
  const person = personById(openPersonId);
  if (!person) return;
  const spouse = spouseOf(person);
  document.getElementById("personKidsList").innerHTML = familyRowsHtml(kidsOf(person));
  document.getElementById("personParentsList").innerHTML = familyRowsHtml(parentsOf(person));

  const extra = spouseOnlyKids(person);
  const btn = document.getElementById("personSpouseKidsBtn");
  btn.classList.toggle("hidden", !extra.length);
  btn.textContent = extra.length ? `Add ${spouse.name}'s kids too: ${extra.map((k) => k.name).join(", ")}` : "";

  document.getElementById("personKidSpouseLabel").classList.toggle("hidden", !spouse);
  document.getElementById("personKidSpouseText").textContent = spouse ? `Also ${spouse.name}'s kid` : "";
  const last = lastNameOf(person);
  document.getElementById("personKidHint").textContent = last ? `Just a first name? We'll add "${last}" as the last name.` : "";
}

async function refreshPersonFamily() {
  await loadCrmData();
  renderPersonFamily();
  refreshTodayIfLoaded();
}

async function linkParents(rows) {
  const { error } = await sb.from("person_parents").upsert(rows, { onConflict: "kid_id,parent_id", ignoreDuplicates: true });
  if (error) alert("Failed to link family: " + error.message);
  return !error;
}

document.getElementById("personKidForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const person = personById(openPersonId);
  let name = document.getElementById("personKidName").value.trim().replace(/\s+/g, " ");
  if (!person || !name || form.dataset.busy) return;
  if (!name.includes(" ") && lastNameOf(person)) name += " " + lastNameOf(person);
  const birthday = document.getElementById("personKidBirthday").value.trim() || null;
  const spouse = spouseOf(person);
  const parents = [person, ...(spouse && document.getElementById("personKidSpouse").checked ? [spouse] : [])];

  if (kidsOf(person).some((k) => k.name.toLowerCase() === name.toLowerCase())) { alert(`${name} is already listed as ${person.name}'s kid.`); return; }
  const match = findPersonByName(name);
  const canLink = match && !parents.includes(match) && !parentsOf(person).includes(match);
  const existing = canLink && confirm(`${match.name} is already in your CRM. Is this the same person?\n\nOK links them. Cancel adds a new person with the same name.`) ? match : null;

  form.dataset.busy = "1";
  try {
    let kidId = existing?.id;
    if (!existing) {
      const { data, error } = await sb.from("people").insert({ name, birthday }).select("id").single();
      if (error) { alert("Failed to add kid: " + error.message); return; }
      kidId = data.id;
    } else if (birthday && !existing.birthday) {
      const { error } = await sb.from("people").update({ birthday }).eq("id", kidId);
      if (error) alert("Failed to save birthday: " + error.message);
    }
    if (await linkParents(parents.map((p) => ({ kid_id: kidId, parent_id: p.id })))) form.reset();
    await refreshPersonFamily();
  } finally {
    delete form.dataset.busy;
  }
});

document.getElementById("personSpouseKidsBtn").addEventListener("click", async () => {
  const person = personById(openPersonId);
  if (!person) return;
  if (await linkParents(spouseOnlyKids(person).map((k) => ({ kid_id: k.id, parent_id: person.id })))) await refreshPersonFamily();
});

wirePrayerPersonInput(document.getElementById("personParentInput"), async (parent) => {
  const person = personById(openPersonId);
  if (!person || parent.id === person.id) return;
  if (kidsOf(person).includes(parent)) { alert(`${parent.name} is already listed as ${person.name}'s kid.`); return; }
  if (await linkParents([{ kid_id: person.id, parent_id: parent.id }])) await refreshPersonFamily();
});

// Clicking a name opens them; × only removes the link, never the person.
[["personKidsList", "parent_id", "kid_id"], ["personParentsList", "kid_id", "parent_id"]].forEach(([listId, mine, theirs]) => {
  document.getElementById(listId).addEventListener("click", async (e) => {
    const row = e.target.closest(".person-family-row");
    if (!row) return;
    if (e.target.closest(".person-family-link")) { openPersonDrawer(row.dataset.personId); return; }
    if (!e.target.closest(".prayer-person-unlink")) return;
    const { error } = await sb.from("person_parents").delete().eq(mine, openPersonId).eq(theirs, row.dataset.personId);
    if (error) { alert("Failed to unlink: " + error.message); return; }
    await refreshPersonFamily();
  });
});

// ---------- Christmas card list (one row per household) ----------
const DOMESTIC_COUNTRIES = ["", "us", "usa", "u.s.", "u.s.a.", "united states", "united states of america"];

function addressLines(p) {
  const cityLine = [[p.city, p.state].filter(Boolean).join(", "), p.postal_code].filter(Boolean).join(" ");
  const country = (p.country || "").trim();
  return [p.address_line1, p.address_line2, cityLine, DOMESTIC_COUNTRIES.includes(country.toLowerCase()) ? "" : country]
    .map((x) => (x || "").trim()).filter(Boolean);
}

// "Justin & Lauren Thorp" when they share a last name, else both full names.
function householdName(members) {
  if (members.length === 1) return members[0].name;
  const split = (n) => { const parts = n.trim().split(/\s+/); return { first: parts.slice(0, -1).join(" ") || parts[0], last: parts.length > 1 ? parts[parts.length - 1] : "" }; };
  const [a, b] = members.map((m) => split(m.name));
  if (a.last && a.last.toLowerCase() === b.last.toLowerCase()) return `${a.first} & ${b.first} ${a.last}`;
  return `${members[0].name} & ${members[1].name}`;
}

// "The Thorp Family" for a couple sharing a last name — the greeting on the card.
function familyCardName(members) {
  if (members.length === 1) return members[0].name;
  const lasts = members.map((m) => { const parts = m.name.trim().split(/\s+/); return parts.length > 1 ? parts[parts.length - 1] : ""; });
  if (lasts[0] && lasts[0].toLowerCase() === lasts[1].toLowerCase()) return `The ${lasts[0]} Family`;
  return householdName(members);
}

// "Hand deliver" = within N miles of home. Home and the radius live in the
// private `christmas_home` user setting ({label, lat, lon, miles}) — never in
// this public code. Distance is measured to the center of each household's ZIP
// (US Census ZCTA centroids for the St. Louis area; a ZIP not listed is 20+ mi
// out). Nothing is sent to a geocoding service. No ZIP = can't measure = Mail.
const xmasHome = () => (typeof userSettings !== "undefined" && userSettings.christmas_home) || null;
const XMAS_ZIP_CENTERS = {"62026":[38.7862,-90.0039],"62034":[38.7549,-89.9722],"62040":[38.7149,-90.0989],"62048":[38.7729,-90.1372],"62059":[38.653,-90.1731],"62060":[38.6818,-90.1424],"62062":[38.7257,-89.9631],"62084":[38.8407,-90.0634],"62087":[38.8148,-90.071],"62090":[38.6671,-90.1665],"62095":[38.8626,-90.0743],"62201":[38.6351,-90.1407],"62203":[38.6017,-90.076],"62204":[38.6295,-90.0959],"62205":[38.6028,-90.1186],"62206":[38.5679,-90.1693],"62207":[38.5829,-90.1254],"62208":[38.5953,-90.0047],"62220":[38.4783,-89.998],"62223":[38.5359,-90.0595],"62226":[38.5368,-90.0003],"62232":[38.6324,-90.0054],"62234":[38.6822,-89.9806],"62236":[38.4339,-90.2119],"62239":[38.5246,-90.1567],"62240":[38.5019,-90.1766],"62260":[38.4609,-90.0986],"62269":[38.6,-89.9154],"63010":[38.4304,-90.3921],"63011":[38.6052,-90.5577],"63017":[38.6563,-90.5419],"63021":[38.5698,-90.5457],"63026":[38.5027,-90.4589],"63031":[38.812,-90.3536],"63033":[38.7984,-90.2742],"63034":[38.8454,-90.2885],"63042":[38.7813,-90.3791],"63043":[38.7292,-90.455],"63044":[38.7729,-90.4298],"63045":[38.7696,-90.464],"63049":[38.478,-90.5286],"63052":[38.393,-90.4326],"63053":[38.3665,-90.364],"63074":[38.7264,-90.3889],"63088":[38.5486,-90.5017],"63101":[38.6314,-90.1928],"63102":[38.6345,-90.1863],"63103":[38.6298,-90.2171],"63104":[38.6111,-90.2141],"63105":[38.6443,-90.3281],"63106":[38.6444,-90.208],"63107":[38.6637,-90.212],"63108":[38.6448,-90.2534],"63109":[38.5846,-90.2944],"63110":[38.6254,-90.2665],"63111":[38.5581,-90.25],"63112":[38.6599,-90.2833],"63113":[38.658,-90.2476],"63114":[38.7023,-90.3637],"63115":[38.6819,-90.2402],"63116":[38.58,-90.2651],"63117":[38.6308,-90.3304],"63118":[38.5923,-90.225],"63119":[38.5901,-90.3499],"63120":[38.6906,-90.2621],"63121":[38.7081,-90.3006],"63122":[38.5794,-90.4209],"63123":[38.5474,-90.3281],"63124":[38.6366,-90.3747],"63125":[38.5194,-90.2927],"63126":[38.5496,-90.3787],"63127":[38.5345,-90.4174],"63128":[38.492,-90.3866],"63129":[38.4578,-90.3191],"63130":[38.6649,-90.3249],"63131":[38.6167,-90.4396],"63132":[38.6761,-90.3774],"63133":[38.6823,-90.3067],"63134":[38.7402,-90.3458],"63135":[38.751,-90.2995],"63136":[38.7448,-90.2599],"63137":[38.7497,-90.213],"63138":[38.8011,-90.1924],"63139":[38.6104,-90.2918],"63140":[38.7394,-90.324],"63141":[38.658,-90.4554],"63143":[38.6117,-90.3214],"63144":[38.6194,-90.3482],"63146":[38.701,-90.4803],"63147":[38.6938,-90.2153],"63155":[38.6279,-90.2055],"63303":[38.7398,-90.5437],"63386":[38.8702,-90.2195]};

function milesBetween([lat1, lon1], [lat2, lon2]) {
  const r = (d) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(a));
}

// Miles from home for one person: a number, Infinity (ZIP known but 20+ mi), or null (no ZIP).
function milesFromHome(p) {
  const zip = (p.postal_code || "").trim().slice(0, 5);
  if (!/^\d{5}$/.test(zip)) return null;
  const center = XMAS_ZIP_CENTERS[zip];
  const home = xmasHome();
  return center ? milesBetween([home.lat, home.lon], center) : Infinity;
}

function householdMiles(members) {
  if (!xmasHome()) return null;
  const known = members.map(milesFromHome).filter((m) => m != null);
  return known.length ? Math.min(...known) : null;
}

function milesLabel(miles) {
  if (miles == null) return xmasHome() ? "Distance unknown — add a ZIP" : "Home location not set";
  if (miles === Infinity) return "20+ mi away";
  return `~${miles.toFixed(1)} mi away`;
}

function christmasHouseholds() {
  const seen = new Set();
  const households = [];
  people.forEach((p) => {
    if (seen.has(p.id)) return;
    const spouse = spouseOf(p);
    const members = spouse ? [p, spouse].sort((a, b) => a.name.localeCompare(b.name)) : [p];
    if (!members.some((m) => m.christmas_card)) return;
    members.forEach((m) => seen.add(m.id));
    const addressFrom = members.find(hasMailingAddress) || null;
    households.push({
      members,
      isFamily: members.length > 1,
      name: householdName(members),
      cardName: familyCardName(members),
      addressFrom,
      lines: addressFrom ? addressLines(addressFrom) : [],
      sent: members.some((m) => m.christmas_card_sent_year === currentYear()),
      miles: householdMiles(members),
    });
  });
  const radius = xmasHome()?.miles ?? 7;
  households.forEach((h) => { h.local = h.miles != null && h.miles <= radius; });
  return households.sort((a, b) => a.name.localeCompare(b.name));
}

// Puts a person — and their spouse, since the card goes to the household —
// on or off the Christmas card list. Saves immediately; no Save button needed.
async function setChristmasCard(personId, on) {
  const person = personById(personId);
  if (!person) return false;
  const spouse = spouseOf(person);
  const ids = [person.id, ...(spouse ? [spouse.id] : [])];
  const { error } = await sb.from("people").update({ christmas_card: on }).in("id", ids);
  if (error) { alert("Failed to update the Christmas card list: " + error.message); return false; }
  ids.forEach((id) => { const p = personById(id); if (p) p.christmas_card = on; });
  renderPeopleTable();
  return true;
}

document.getElementById("personXmas").addEventListener("change", async (e) => {
  const cb = e.target;
  if (openPersonId == null) return;
  cb.disabled = true;
  const ok = await setChristmasCard(openPersonId, cb.checked);
  cb.disabled = false;
  if (!ok) cb.checked = !cb.checked;
});

function fillXmasAddSelect() {
  const sel = document.getElementById("xmasAddSelect");
  if (!sel) return;
  const off = people.filter((p) => !p.christmas_card && !(spouseOf(p)?.christmas_card));
  const seen = new Set();
  const opts = [];
  off.sort((a, b) => a.name.localeCompare(b.name)).forEach((p) => {
    if (seen.has(p.id)) return;
    const spouse = spouseOf(p);
    seen.add(p.id);
    if (spouse) seen.add(spouse.id);
    opts.push(`<option value="${p.id}">${escCrm(spouse ? householdName([p, spouse].sort((a, b) => a.name.localeCompare(b.name))) : p.name)}</option>`);
  });
  sel.innerHTML = `<option value="">${opts.length ? "Add someone to the list…" : "Everyone's already on the list"}</option>` + opts.join("");
}

document.getElementById("xmasAddBtn").addEventListener("click", async (e) => {
  const sel = document.getElementById("xmasAddSelect");
  if (!sel.value) return;
  e.currentTarget.disabled = true;
  await setChristmasCard(sel.value, true);
  e.currentTarget.disabled = false;
});

// ---------- CRM view switch: People table vs Christmas card report ----------
let crmView = "people";

function setCrmView(view) {
  crmView = view === "christmas" ? "christmas" : "people";
  document.getElementById("crmPeopleView").classList.toggle("hidden", crmView !== "people");
  document.getElementById("crmXmasView").classList.toggle("hidden", crmView !== "christmas");
  document.querySelectorAll(".crm-view-btn[data-crm-view]").forEach((b) => b.classList.toggle("on", b.dataset.crmView === crmView));
  if (crmView === "christmas") {
    renderXmasList();
    if (typeof loadUserSettings === "function" && !xmasHome()) loadUserSettings().then(() => { if (xmasHome()) renderXmasList(); });
  }
  if (typeof updateUrlHash === "function") updateUrlHash();
}

document.querySelectorAll(".crm-view-btn[data-crm-view]").forEach((b) => b.addEventListener("click", () => setCrmView(b.dataset.crmView)));

const XMAS_SHOW_FILTERS = {
  unsent: (h) => !h.sent,
  sent: (h) => h.sent,
  missing: (h) => !h.addressFrom,
  families: (h) => h.isFamily,
  singles: (h) => !h.isFamily,
};

let xmasTab = "mail"; // "mail" (7+ miles or unknown) | "hand" (within 7 miles of home)
const xmasInTab = (h, tab = xmasTab) => (tab === "hand" ? h.local : !h.local);

document.querySelectorAll(".xmas-tab-btn").forEach((b) => b.addEventListener("click", () => {
  xmasTab = b.dataset.xmasTab;
  renderXmasList();
}));

function visibleXmasHouseholds(all = christmasHouseholds(), tab = xmasTab) {
  all = all.filter((h) => xmasInTab(h, tab));
  const show = XMAS_SHOW_FILTERS[document.getElementById("xmasShowFilter").value];
  const q = document.getElementById("xmasFilterInput").value.trim().toLowerCase();
  return all.filter((h) => {
    if (show && !show(h)) return false;
    if (!q) return true;
    const a = h.addressFrom || {};
    return `${h.name} ${h.cardName} ${a.city || ""} ${a.state || ""} ${a.postal_code || ""}`.toLowerCase().includes(q);
  });
}

function renderXmasList() {
  const body = document.getElementById("xmasListBody");
  if (!body) return;
  fillXmasAddSelect();
  const everyone = christmasHouseholds();
  const counts = { mail: everyone.filter((h) => !h.local).length, hand: everyone.filter((h) => h.local).length };
  document.querySelectorAll(".xmas-tab-btn").forEach((b) => {
    b.classList.toggle("on", b.dataset.xmasTab === xmasTab);
    b.querySelector(".xmas-tab-count").textContent = counts[b.dataset.xmasTab];
  });
  const all = everyone.filter((h) => xmasInTab(h));
  const shown = visibleXmasHouseholds(everyone);
  const sentCount = all.filter((h) => h.sent).length;
  const missing = all.filter((h) => !h.addressFrom).length;
  const families = all.filter((h) => h.isFamily).length;
  const card = (label, value, sub = "") => `<div class="card"><div class="label">${label}</div><div class="value">${value}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`;
  document.getElementById("xmasCards").innerHTML = [
    card(xmasTab === "hand" ? "To hand deliver" : "To mail", all.length, `${families} famil${families === 1 ? "y" : "ies"} · ${all.length - families} single`),
    card(xmasTab === "hand" ? `Delivered in ${currentYear()}` : `Sent in ${currentYear()}`, sentCount, `${all.length - sentCount} to go`),
    card("Missing address", missing),
    card("People covered", all.reduce((n, h) => n + h.members.length, 0)),
  ].join("");
  document.getElementById("xmasListCount").textContent = shown.length === all.length
    ? `${all.length} household${all.length === 1 ? "" : "s"}`
    : `${shown.length} of ${all.length} households`;
  if (!shown.length) {
    body.innerHTML = `<tr><td colspan="5" class="journal-empty">${all.length ? "No households match this filter." : everyone.length ? (xmasTab === "hand" ? "No one within 7 miles on the list." : "No one farther than 7 miles on the list.") : "No one on the list yet — open a person and tick “Send a Christmas card”."}</td></tr>`;
    return;
  }
  body.innerHTML = shown.map((h) => `
    <tr data-person-ids="${h.members.map((m) => m.id).join(",")}">
      <td>${h.members.map((m) => `<button type="button" class="job-company-name-btn xmas-person-btn" data-person-id="${m.id}">${escCrm(m.name)}</button>`).join(" &amp; ")}
        <div class="job-table-sub">${h.isFamily ? "Family" : "Single"}</div></td>
      <td>${escCrm(h.cardName)}${h.cardName !== h.name ? `<div class="job-table-sub">${escCrm(h.name)}</div>` : ""}</td>
      <td>${h.lines.length ? `<div class="xmas-address">${escCrm(h.lines.join("\n"))}</div>` : `<span class="xmas-missing">No address yet</span>`}
        <div class="job-table-sub">${milesLabel(h.miles)}</div></td>
      <td class="job-table-pmf"><input type="checkbox" class="xmas-sent-checkbox" title="Card sent in ${currentYear()}" ${h.sent ? "checked" : ""} /></td>
      <td><button type="button" class="job-company-remove xmas-remove-btn" title="Take off the Christmas card list">&times;</button></td>
    </tr>`).join("");
  body.querySelectorAll(".xmas-remove-btn").forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.closest("[data-person-ids]").dataset.personIds.split(",")[0];
    setChristmasCard(id, false);
  }));
  body.querySelectorAll(".xmas-person-btn").forEach((btn) => btn.addEventListener("click", () => openPersonDrawer(btn.dataset.personId)));
  body.querySelectorAll(".xmas-sent-checkbox").forEach((cb) => cb.addEventListener("change", () => setXmasSent(cb)));
}

async function setXmasSent(cb) {
  cb.disabled = true;
  const ids = cb.closest("[data-person-ids]").dataset.personIds.split(",");
  const year = cb.checked ? currentYear() : null;
  const { error } = await sb.from("people").update({ christmas_card_sent_year: year }).in("id", ids);
  cb.disabled = false;
  if (error) { alert("Failed to update: " + error.message); cb.checked = !cb.checked; return; }
  ids.forEach((id) => { const p = personById(id); if (p) p.christmas_card_sent_year = year; });
  renderXmasList();
}

document.getElementById("xmasShowFilter").addEventListener("change", renderXmasList);
document.getElementById("xmasFilterInput").addEventListener("input", renderXmasList);

// Label-ready rows: everything visible under the current filter, with an address.
function xmasListForLabels() {
  return visibleXmasHouseholds().filter((h) => h.addressFrom);
}

document.getElementById("xmasCopyBtn").addEventListener("click", async () => {
  const list = xmasListForLabels();
  if (!list.length) { alert("No addresses to copy yet."); return; }
  const text = list.map((h) => [h.name, ...h.lines].join("\n")).join("\n\n");
  try {
    await navigator.clipboard.writeText(text);
    alert(`Copied ${list.length} address${list.length === 1 ? "" : "es"}.`);
  } catch {
    prompt("Copy these addresses:", text);
  }
});

function downloadBlob(blob, filename) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

document.getElementById("xmasCsvBtn").addEventListener("click", () => {
  const list = xmasListForLabels();
  if (!list.length) { alert("No addresses to export yet."); return; }
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const rows = [["Name", "Address 1", "Address 2", "City", "State", "ZIP", "Country"],
    ...list.map((h) => { const a = h.addressFrom; return [h.name, a.address_line1, a.address_line2, a.city, a.state, a.postal_code, a.country]; })];
  downloadBlob(new Blob([rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }), `christmas-cards-${currentYear()}.csv`);
});

// SheetJS is only needed for this one button, so it's fetched on first click
// rather than on every page load.
let sheetJsPromise = null;
function loadSheetJs() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!sheetJsPromise) {
    sheetJsPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.mini.min.js";
      s.integrity = "sha384-NG/W3xvO3ynQEcDQYIOcZTXRtwUs83cLv1FIl9PuqWPDuNhsMRF6wutlNLFwlb71";
      s.crossOrigin = "anonymous";
      s.onload = () => resolve(window.XLSX);
      s.onerror = () => { sheetJsPromise = null; reject(new Error("Couldn't load the Excel library.")); };
      document.head.appendChild(s);
    });
  }
  return sheetJsPromise;
}

document.getElementById("xmasXlsxBtn").addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  const all = christmasHouseholds();
  const sheets = [
    { name: "Mail (7+ mi)", list: visibleXmasHouseholds(all, "mail") },
    { name: "Hand deliver (within 7 mi)", list: visibleXmasHouseholds(all, "hand") },
  ];
  if (!sheets.some((sh) => sh.list.length)) { alert("Nothing to export under this filter."); return; }
  btn.disabled = true;
  try {
    const XLSX = await loadSheetJs();
    const year = currentYear();
    const wb = XLSX.utils.book_new();
    sheets.forEach(({ name, list }) => {
      const header = ["Household", "Card Name", "Type", "People", "Address 1", "Address 2", "City", "State", "ZIP", "Country", "Full Address", "Miles From Home", `Sent ${year}`];
      const rows = list.map((h) => {
        const a = h.addressFrom || {};
        return [h.name, h.cardName, h.isFamily ? "Family" : "Single", h.members.length,
          a.address_line1 || "", a.address_line2 || "", a.city || "", a.state || "", a.postal_code || "", a.country || "",
          h.lines.join(", ") || "No address yet",
          h.miles == null ? "Unknown" : h.miles === Infinity ? "20+" : Math.round(h.miles * 10) / 10, h.sent ? "Yes" : "No"];
      });
      const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
      ws["!cols"] = [28, 26, 8, 7, 28, 14, 16, 7, 9, 12, 48, 10, 9].map((wch) => ({ wch }));
      if (rows.length) ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: header.length - 1 } }) };
      XLSX.utils.book_append_sheet(wb, ws, name);
    });
    XLSX.writeFile(wb, `christmas-cards-${year}.xlsx`);
  } catch (err) {
    alert("Excel export failed: " + err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- person notes + prayer requests (per-person history in the rail) ----------

const escCrm = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// "Oct 5" this year, "Oct 5, 2025" otherwise — notes are a long-running log.
function fmtCrmDate(dateStr) {
  const d = new Date(dateStr + "T00:00:00");
  const opts = { month: "short", day: "numeric" };
  if (d.getFullYear() !== currentYear()) opts.year = "numeric";
  return d.toLocaleDateString(undefined, opts);
}

function refreshTodayIfLoaded() {
  if (typeof todayLoadedOnce !== "undefined" && todayLoadedOnce) loadTodayData();
}

async function loadPersonHistory(personId) {
  // A request can be for several people, so find this person's via the link table.
  const prayersFor = async () => {
    const links = await sb.from("prayer_request_people").select("request_id").eq("person_id", personId);
    if (links.error) return links;
    if (!links.data.length) return { data: [], error: null };
    return sb.from("prayer_requests").select("*, prayer_request_people(person_id, people(id, name))")
      .in("id", links.data.map((l) => l.request_id)).order("pray_on", { ascending: true });
  };
  const [notesRes, prayersRes] = await Promise.all([
    sb.from("person_notes").select("*").eq("person_id", personId)
      .order("note_date", { ascending: false }).order("created_at", { ascending: false }),
    prayersFor(),
  ]);
  if (String(openPersonId) !== String(personId)) return; // rail moved on while loading
  const error = notesRes.error || prayersRes.error;
  if (error) {
    document.getElementById("personNotesList").innerHTML = `<div class="journal-empty">Error loading: ${escCrm(error.message)}</div>`;
    return;
  }
  personNotes = notesRes.data;
  personPrayers = prayersRes.data;
  renderPersonNotes();
  renderPersonPrayers();
}

function renderPersonNotes() {
  const el = document.getElementById("personNotesList");
  el.innerHTML = personNotes.length
    ? `<ul class="person-history">${personNotes.map((n) => `
        <li data-id="${n.id}">
          <div class="person-history-head">
            <span class="person-history-date">${fmtCrmDate(n.note_date)}</span>
            <button type="button" class="plan-item-remove person-note-remove" title="Delete note">&times;</button>
          </div>
          <div class="person-history-body">${escCrm(n.body)}</div>
        </li>`).join("")}</ul>`
    : `<div class="journal-empty">No notes yet.</div>`;
  el.querySelectorAll(".person-note-remove").forEach((btn) => {
    btn.addEventListener("click", () => removePersonNote(btn.closest("[data-id]").dataset.id));
  });
}

function renderPersonPrayers() {
  const el = document.getElementById("personPrayerList");
  // Open requests by date first, then answered ones (most recently answered first).
  const open = personPrayers.filter((r) => !r.answered_at);
  const answered = personPrayers.filter((r) => r.answered_at).sort((a, b) => b.answered_at.localeCompare(a.answered_at));
  const itemHtml = (r) => `
    <li data-id="${r.id}" data-prayer-row="${r.id}" class="${r.answered_at ? "done" : ""}">
      <div class="person-history-head">
        <label class="person-prayer-check">
          <input type="checkbox" ${r.answered_at ? "checked" : ""} title="Mark as answered" />
          <span class="person-history-date">${fmtCrmDate(r.pray_on)}${r.answered_at ? ` · answered ${fmtCrmDate(toLocalDateStr(new Date(r.answered_at)))}` : ""}</span>
        </label>
        <span class="person-prayer-actions">
          <button type="button" class="prayer-add-person-btn" title="Add someone else to this request">+ Person</button>
          ${prayerFollowupBtnHtml()}
          <button type="button" class="plan-item-remove person-prayer-remove" title="Delete request">&times;</button>
        </span>
      </div>
      <div class="person-history-body">${escCrm(r.request)}</div>
      ${prayerOthersHtml(r)}
      <div class="prayer-person-slot"></div>
      ${prayerUpdatesHtml(r)}
    </li>`;
  el.innerHTML = personPrayers.length
    ? `<ul class="person-history">${[...open, ...answered].map(itemHtml).join("")}</ul>`
    : `<div class="journal-empty">No prayer requests yet.</div>`;
  el.querySelectorAll(".person-prayer-check input").forEach((cb) => {
    cb.addEventListener("change", () => setPrayerAnswered(cb.closest("[data-id]").dataset.id, cb.checked));
  });
  el.querySelectorAll(".person-prayer-remove").forEach((btn) => {
    btn.addEventListener("click", () => removePrayerRequest(btn.closest("[data-id]").dataset.id));
  });
  el.querySelectorAll(".prayer-person-link").forEach((btn) => {
    btn.addEventListener("click", () => openPersonDrawer(btn.dataset.personId));
  });
  el.querySelectorAll(".prayer-person-unlink").forEach((btn) => {
    btn.addEventListener("click", () => unlinkPrayerPerson(btn.closest("[data-id]").dataset.id, btn.dataset.personId));
  });
  el.querySelectorAll(".prayer-add-person-btn").forEach((btn) => {
    btn.addEventListener("click", () => openPrayerAddPerson(btn.closest("[data-id]")));
  });
  wirePrayerUpdates(el);
}

document.getElementById("personNoteForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (openPersonId == null) return;
  const body = document.getElementById("personNoteText").value.trim();
  const note_date = document.getElementById("personNoteDate").value;
  if (!body || !note_date) return;
  const { error } = await sb.from("person_notes").insert({ person_id: openPersonId, body, note_date });
  if (error) { alert("Failed to add note: " + error.message); return; }
  document.getElementById("personNoteText").value = "";
  document.getElementById("personNoteDate").value = todayLocalStr();
  await loadPersonHistory(openPersonId);
});

document.getElementById("personPrayerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (openPersonId == null) return;
  const request = document.getElementById("personPrayerText").value.trim();
  const pray_on = document.getElementById("personPrayerDate").value;
  if (!request || !pray_on) return;
  const { data: row, error } = await sb.from("prayer_requests")
    .insert({ person_id: openPersonId, request, pray_on }).select("id").single();
  if (error) { alert("Failed to add prayer request: " + error.message); return; }
  const ids = [openPersonId, ...prayerAlsoIds.filter((id) => String(id) !== String(openPersonId))];
  const { error: linkErr } = await sb.from("prayer_request_people")
    .insert(ids.map((person_id) => ({ request_id: row.id, person_id })));
  if (linkErr) {
    await sb.from("prayer_requests").delete().eq("id", row.id);
    alert("Failed to add prayer request: " + linkErr.message);
    return;
  }
  document.getElementById("personPrayerText").value = "";
  document.getElementById("personPrayerDate").value = "";
  document.getElementById("personPrayerAlso").value = "";
  prayerAlsoIds = [];
  renderPrayerAlso();
  await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
});

async function removePersonNote(noteId) {
  if (!confirm("Delete this note?")) return;
  const { error } = await sb.from("person_notes").delete().eq("id", noteId);
  if (error) { alert("Failed to delete note: " + error.message); return; }
  await loadPersonHistory(openPersonId);
}

async function removePrayerRequest(requestId) {
  const r = personPrayers.find((x) => String(x.id) === String(requestId));
  const n = (r?.prayer_request_people || []).length;
  if (!confirm(n > 1 ? `Delete this prayer request? It's shared by ${n} people — it will be removed for all of them.` : "Delete this prayer request?")) return;
  const { error } = await sb.from("prayer_requests").delete().eq("id", requestId);
  if (error) { alert("Failed to delete prayer request: " + error.message); return; }
  await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
}

// ---------- several people on one prayer request ----------

// Everyone on the request other than the person whose rail is open.
function prayerOthersHtml(r) {
  const others = (r.prayer_request_people || [])
    .filter((l) => String(l.person_id) !== String(openPersonId))
    .map((l) => ({ id: l.person_id, name: l.people?.name || "Someone" }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!others.length) return "";
  return `<div class="prayer-people">Also for ${others.map((p) => `
    <span class="prayer-person-chip">
      <button type="button" class="prayer-person-link" data-person-id="${p.id}">${escCrm(p.name)}</button>
      <button type="button" class="prayer-person-unlink" data-person-id="${p.id}" title="Take ${escCrm(p.name)} off this request">&times;</button>
    </span>`).join("")}</div>`;
}

function fillPrayerPeopleOptions() {
  const dl = document.getElementById("prayerPeopleOptions");
  if (dl) dl.innerHTML = people.map((p) => `<option value="${escCrm(p.name)}"></option>`).join("");
}

function findPersonByName(name) {
  const n = name.trim().toLowerCase();
  return n ? people.find((p) => p.name.trim().toLowerCase() === n) : null;
}

// A name box backed by the people datalist: picking a suggestion or pressing Enter resolves it.
function wirePrayerPersonInput(input, onPick) {
  const resolve = () => {
    const person = findPersonByName(input.value);
    if (!person) return false;
    input.value = "";
    onPick(person);
    return true;
  };
  input.addEventListener("input", (e) => {
    // Datalist picks arrive without a typing inputType.
    if (!e.inputType || e.inputType === "insertReplacementText") resolve();
  });
  // A full name typed out and then tabbed/clicked away from still counts.
  input.addEventListener("change", resolve);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (input.value.trim() && !resolve()) alert(`No one named "${input.value.trim()}" in your CRM. Add them there first.`);
  });
}

function renderPrayerAlso() {
  const el = document.getElementById("personPrayerAlsoChips");
  el.innerHTML = prayerAlsoIds.map((id) => {
    const p = people.find((x) => String(x.id) === String(id));
    return `<span class="prayer-person-chip">${escCrm(p?.name || "Someone")}
      <button type="button" class="prayer-person-unlink" data-person-id="${id}" title="Remove">&times;</button></span>`;
  }).join("");
  el.querySelectorAll(".prayer-person-unlink").forEach((btn) => {
    btn.addEventListener("click", () => {
      prayerAlsoIds = prayerAlsoIds.filter((id) => String(id) !== btn.dataset.personId);
      renderPrayerAlso();
    });
  });
}

wirePrayerPersonInput(document.getElementById("personPrayerAlso"), (person) => {
  if (String(person.id) === String(openPersonId) || prayerAlsoIds.some((id) => String(id) === String(person.id))) return;
  prayerAlsoIds.push(person.id);
  renderPrayerAlso();
});

function openPrayerAddPerson(row) {
  const slot = row.querySelector(".prayer-person-slot");
  if (slot.firstElementChild) { slot.querySelector("input").focus(); return; }
  slot.innerHTML = `<div class="prayer-followup-form"><input type="text" list="prayerPeopleOptions" placeholder="Add a person…" /></div>`;
  const input = slot.querySelector("input");
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") slot.innerHTML = ""; });
  input.addEventListener("blur", () => setTimeout(() => { if (!input.value.trim() && document.activeElement !== input) slot.innerHTML = ""; }, 150));
  wirePrayerPersonInput(input, (person) => linkPrayerPerson(row.dataset.id, person.id));
  input.focus();
}

async function linkPrayerPerson(requestId, personId) {
  const { error } = await sb.from("prayer_request_people")
    .upsert({ request_id: requestId, person_id: personId }, { onConflict: "request_id,person_id", ignoreDuplicates: true });
  if (error) { alert("Failed to add person: " + error.message); return; }
  if (openPersonId != null) await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
}

async function unlinkPrayerPerson(requestId, personId) {
  const { error } = await sb.from("prayer_request_people").delete().eq("request_id", requestId).eq("person_id", personId);
  if (error) { alert("Failed to remove person: " + error.message); return; }
  if (openPersonId != null) await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
}

// ---------- prayer follow-ups (shared with the Today dashboard) ----------
// Stored on the request as updates: [{ at: ISO timestamp, body }], oldest first.
// A row opts in with data-prayer-row="<request id>", a .prayer-followup-btn somewhere in it,
// and the block from prayerUpdatesHtml (the list + a slot the add form opens into).

function prayerUpdatesHtml(r) {
  const ups = Array.isArray(r.updates) ? r.updates : [];
  const list = ups.length
    ? `<ul class="prayer-updates">${ups.map((u) => `
        <li>
          <span class="prayer-update-date">${fmtCrmDate(toLocalDateStr(new Date(u.at)))}</span>
          <span class="prayer-update-body">${escCrm(u.body)}</span>
          <button type="button" class="prayer-update-remove" data-at="${escCrm(u.at)}" title="Delete follow-up">&times;</button>
        </li>`).join("")}</ul>`
    : "";
  return `${list}<div class="prayer-followup-slot"></div>`;
}

const prayerFollowupBtnHtml = () =>
  `<button type="button" class="prayer-followup-btn" title="Add a follow-up note">+ Follow-up</button>`;

function wirePrayerUpdates(el) {
  el.querySelectorAll(".prayer-followup-btn").forEach((btn) => {
    btn.addEventListener("click", () => openPrayerFollowupForm(btn.closest("[data-prayer-row]")));
  });
  el.querySelectorAll(".prayer-update-remove").forEach((btn) => {
    btn.addEventListener("click", () => removePrayerUpdate(btn.closest("[data-prayer-row]").dataset.prayerRow, btn.dataset.at));
  });
}

function openPrayerFollowupForm(row) {
  const slot = row.querySelector(".prayer-followup-slot");
  if (slot.firstElementChild) { slot.querySelector("input").focus(); return; }
  slot.innerHTML = `
    <form class="prayer-followup-form">
      <input type="text" maxlength="1000" placeholder="What's the latest?" required />
      <button type="submit">Save</button>
    </form>`;
  const form = slot.firstElementChild;
  const input = form.querySelector("input");
  const close = () => { slot.innerHTML = ""; };
  input.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
  // Clicking away from an empty box just closes it.
  input.addEventListener("blur", () => setTimeout(() => {
    if (!input.value.trim() && !form.contains(document.activeElement)) close();
  }, 150));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    form.querySelectorAll("input, button").forEach((x) => { x.disabled = true; });
    const ok = await savePrayerUpdates(row.dataset.prayerRow, (ups) => [...ups, { at: new Date().toISOString(), body }]);
    if (!ok) form.querySelectorAll("input, button").forEach((x) => { x.disabled = false; });
  });
  input.focus();
}

async function removePrayerUpdate(requestId, at) {
  if (!confirm("Delete this follow-up?")) return;
  await savePrayerUpdates(requestId, (ups) => ups.filter((u) => u.at !== at));
}

// Read-modify-write against the latest row so an edit made elsewhere isn't clobbered.
async function savePrayerUpdates(requestId, change) {
  const { data, error } = await sb.from("prayer_requests").select("updates").eq("id", requestId).single();
  if (error) { alert("Failed to load follow-ups: " + error.message); return false; }
  const updates = change(Array.isArray(data.updates) ? data.updates : []);
  const { error: saveErr } = await sb.from("prayer_requests").update({ updates }).eq("id", requestId);
  if (saveErr) { alert("Failed to save follow-up: " + saveErr.message); return false; }
  if (openPersonId != null) await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
  return true;
}

// Shared with the Today dashboard's prayer list.
async function setPrayerAnswered(requestId, answered) {
  const { error } = await sb.from("prayer_requests")
    .update({ answered_at: answered ? new Date().toISOString() : null }).eq("id", requestId);
  if (error) { alert("Failed to update: " + error.message); return error; }
  if (openPersonId != null) await loadPersonHistory(openPersonId);
  refreshTodayIfLoaded();
  return null;
}
