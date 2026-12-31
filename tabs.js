const healthControls = document.getElementById("healthControls");

// ---------- top-level tabs ----------
const TOP_TABS = [
  { key: "today", btnId: "todayTabBtn", contentId: "todayApp" },
  { key: "health", btnId: "healthTabBtn", contentId: "app" },
  { key: "gsd", btnId: "spiritualTabBtn", contentId: "spiritualApp" },
  { key: "connections", btnId: "connectionsTabBtn", contentId: "connectionsApp" },
  { key: "paper", btnId: "paperTabBtn", contentId: "paperApp" },
  { key: "home", btnId: "homeTabBtn", contentId: "homeApp" },
  { key: "lists", btnId: "listsTabBtn", contentId: "listsApp" },
];

let homeLoaded = false;
let spiritualLoaded = false;
let connectionsLoaded = false;
let paperLoaded = false;
let listsLoaded = false;

// Which subtab is current within a top tab that has subtabs — tracked so the
// hash can be rebuilt (e.g. "#health/plan") whenever either level changes.
let currentHealthSubtab = "overview";
let currentHomeSubtab = "frametv";
let currentConnectionsSubtab = "businesses";
let currentGsdSubtab = "habits";

function activateTab(key) {
  TOP_TABS.forEach((t) => {
    document.getElementById(t.btnId).classList.toggle("active", t.key === key);
    document.getElementById(t.contentId).classList.toggle("hidden", t.key !== key);
  });
  healthControls.classList.toggle("hidden", key !== "health");

  // Not lazy-once like the others: Today is time-sensitive, so re-fetch on every visit.
  if (key === "today") loadTodayData();
  if (key === "health" && currentHealthSubtab === "strength") loadStrengthData();
  if (key === "home" && !homeLoaded) {
    homeLoaded = true;
    loadFrameTVData();
  }
  if (key === "gsd") {
    if (!spiritualLoaded) {
      spiritualLoaded = true;
      loadSpiritualData();
    }
    if (currentGsdSubtab === "alerts") openAlertsTab();
    if (currentGsdSubtab === "okrs") loadOkrData();
    if (currentGsdSubtab === "notes") loadNotesData();
  }
  if (key === "connections" && !connectionsLoaded) {
    connectionsLoaded = true;
    loadBusinessesData();
    loadCrmData();
  }
  if (key === "paper" && !paperLoaded) {
    paperLoaded = true;
    loadPaperData();
  }
  if (key === "lists" && !listsLoaded) {
    listsLoaded = true;
    loadListsData();
  }

  updateUrlHash();
}

TOP_TABS.forEach((t) => {
  document.getElementById(t.btnId).addEventListener("click", () => activateTab(t.key));
});

// ---------- health sub-tabs ----------
const HEALTH_SUBTABS = [
  { key: "overview", btnId: "overviewSubtabBtn", contentId: "healthOverview" },
  { key: "exercise", btnId: "exerciseSubtabBtn", contentId: "healthExercise" },
  { key: "strength", btnId: "strengthSubtabBtn", contentId: "healthStrength" },
  { key: "fasting", btnId: "fastingSubtabBtn", contentId: "healthFasting" },
  { key: "plan", btnId: "planSubtabBtn", contentId: "healthPlan" },
];

function activateHealthSubtab(key) {
  HEALTH_SUBTABS.forEach((t) => {
    document.getElementById(t.btnId).classList.toggle("active", t.key === key);
    document.getElementById(t.contentId).classList.toggle("hidden", t.key !== key);
  });
  const changed = currentHealthSubtab !== key;
  currentHealthSubtab = key;
  // Re-fetch on each visit: Claude adds Apple Watch data from the phone.
  if (key === "strength" && changed) loadStrengthData();
  updateUrlHash();
}

HEALTH_SUBTABS.forEach((t) => {
  document.getElementById(t.btnId).addEventListener("click", () => activateHealthSubtab(t.key));
});

// ---------- connections sub-tabs ----------
const CONNECTIONS_SUBTABS = [
  { key: "businesses", btnId: "businessesSubtabBtn", contentId: "connectionsBusinesses" },
  { key: "crm", btnId: "crmSubtabBtn", contentId: "connectionsCrm" },
];

function activateConnectionsSubtab(key) {
  CONNECTIONS_SUBTABS.forEach((t) => {
    document.getElementById(t.btnId).classList.toggle("active", t.key === key);
    document.getElementById(t.contentId).classList.toggle("hidden", t.key !== key);
  });
  currentConnectionsSubtab = key;
  updateUrlHash();
}

CONNECTIONS_SUBTABS.forEach((t) => {
  document.getElementById(t.btnId).addEventListener("click", () => activateConnectionsSubtab(t.key));
});

// ---------- GSD sub-tabs (Habits + OKRs + Notes + Alerts) ----------
const GSD_SUBTABS = [
  { key: "habits", btnId: "habitsSubtabBtn", contentId: "gsdHabits" },
  { key: "okrs", btnId: "okrsSubtabBtn", contentId: "gsdOkrs" },
  { key: "notes", btnId: "notesSubtabBtn", contentId: "gsdNotes" },
  { key: "alerts", btnId: "alertsSubtabBtn", contentId: "gsdAlerts" },
];

function activateGsdSubtab(key) {
  GSD_SUBTABS.forEach((t) => {
    document.getElementById(t.btnId).classList.toggle("active", t.key === key);
    document.getElementById(t.contentId).classList.toggle("hidden", t.key !== key);
  });
  const changed = currentGsdSubtab !== key;
  currentGsdSubtab = key;
  // Re-fetch on each visit — alerts also change from Today and from Claude.
  if (key === "alerts" && changed) openAlertsTab();
  if (key === "okrs" && changed) loadOkrData();
  if (key === "notes" && changed) loadNotesData();
  updateUrlHash();
}

GSD_SUBTABS.forEach((t) => {
  document.getElementById(t.btnId).addEventListener("click", () => activateGsdSubtab(t.key));
});

// ---------- home sub-tabs ----------
const HOME_SUBTABS = [
  { key: "frametv", btnId: "frametvSubtabBtn", contentId: "homeFrameTV" },
  { key: "meals", btnId: "mealsSubtabBtn", contentId: "homeMeals" },
  { key: "groceries", btnId: "groceriesSubtabBtn", contentId: "homeGroceries" },
];
let mealsTabLoaded = false;
let groceriesTabLoaded = false;

function activateHomeSubtab(key) {
  HOME_SUBTABS.forEach((t) => {
    document.getElementById(t.btnId).classList.toggle("active", t.key === key);
    document.getElementById(t.contentId).classList.toggle("hidden", t.key !== key);
  });
  currentHomeSubtab = key;
  if (key === "meals" && !mealsTabLoaded) {
    mealsTabLoaded = true;
    loadMealsData();
  }
  if (key === "groceries" && !groceriesTabLoaded) {
    groceriesTabLoaded = true;
    loadGroceriesData();
  }
  updateUrlHash();
}

HOME_SUBTABS.forEach((t) => {
  document.getElementById(t.btnId).addEventListener("click", () => activateHomeSubtab(t.key));
});

// ---------- URL routing ----------
// Hash-based (not the History API's pushState) since the app is served as a
// static file with no server-side route fallback — a real path like /crm
// would 404 on refresh, but a hash always resolves to the same index.html.
function updateUrlHash() {
  const activeTop = TOP_TABS.find((t) => document.getElementById(t.btnId).classList.contains("active"));
  if (!activeTop) return;
  const sub =
    activeTop.key === "health" ? currentHealthSubtab :
    activeTop.key === "home" ? currentHomeSubtab :
    activeTop.key === "gsd" ? (currentGsdSubtab === "notes" && noteOpenId ? `notes/${noteOpenId}` : currentGsdSubtab) :
    activeTop.key === "connections" ? (currentConnectionsSubtab === "crm" && typeof crmView !== "undefined" && crmView === "christmas" ? "crm/christmas" : currentConnectionsSubtab) :
    activeTop.key === "lists" ? (typeof listsSelectedId !== "undefined" && listsSelectedId ? String(listsSelectedId) : null) :
    null;
  const next = "#" + (sub ? `${activeTop.key}/${sub}` : activeTop.key);
  if (location.hash !== next) history.replaceState(null, "", next);
}

// Reads the current hash and activates the tab/subtab it names, falling back
// to Today for anything empty or unrecognized. Only called once
// signed in — calling it earlier would fire each tab's lazy data load before
// there's a session, permanently tripping its "already loaded" guard on the
// resulting error.
function applyRouteFromHash() {
  if (!window.isAuthed) return;

  let [topKey, subKey, viewKey] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  // Old links: the GSD tab used to be "Habits" at #spiritual.
  if (topKey === "spiritual") { topKey = "gsd"; subKey = "habits"; }

  // Before activateTab, which rebuilds the hash and may re-render the open note.
  if (topKey === "gsd" && subKey === "notes") noteOpenId = Number(viewKey) || null;

  const validTop = TOP_TABS.some((t) => t.key === topKey) ? topKey : "today";
  activateTab(validTop);

  if (validTop === "health") {
    const validSub = HEALTH_SUBTABS.some((t) => t.key === subKey) ? subKey : "overview";
    activateHealthSubtab(validSub);
  } else if (validTop === "home") {
    const validSub = HOME_SUBTABS.some((t) => t.key === subKey) ? subKey : "frametv";
    activateHomeSubtab(validSub);
  } else if (validTop === "gsd") {
    activateGsdSubtab(GSD_SUBTABS.some((t) => t.key === subKey) ? subKey : "habits");
  } else if (validTop === "connections") {
    const validSub = CONNECTIONS_SUBTABS.some((t) => t.key === subKey) ? subKey : "businesses";
    activateConnectionsSubtab(validSub);
    if (validSub === "crm") setCrmView(viewKey === "christmas" ? "christmas" : "people");
  } else if (validTop === "lists" && subKey) {
    selectListById(subKey);
  }
}

window.addEventListener("hashchange", applyRouteFromHash);
