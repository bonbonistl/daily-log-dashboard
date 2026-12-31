// "Today" dashboard — a time-aware landing page that pulls the few things that
// matter right now from every other tab: habits due in the current time slot
// (plus anything still open from earlier), today's/upcoming birthdays, unanswered
// prayer requests, Google Calendar events, active job openings, and today's food/exercise numbers. Fetches its own data rather
// than depending on the other tabs' lazy loads, so it works as the first screen.

// When each habit time slot "starts", in minutes after midnight. The current
// slot is the latest one whose start has passed; earlier slots with unchecked
// items surface as catch-up, later ones as "coming up".
const TODAY_SLOT_STARTS = {
  Morning: 0,
  "Mid Morning": 9 * 60,
  Noon: 11 * 60 + 30,
  "After Work": 16 * 60 + 30,
  Night: 19 * 60 + 30,
};
const BIRTHDAY_LOOKAHEAD_DAYS = 7;
const BIRTHDAY_BELATED_DAYS = 3;
const INACTIVE_JOB_STATUSES = ["declined", "auto_declined", "not_a_match", "didnt_apply", "gone_quiet"];
// Pipeline order, furthest along first — an offer matters more than something you're watching.
const JOB_STAGE_RANK = { offered: 0, interviewing: 1, heard_back: 2, applied: 3, watching: 4 };
const JOB_STALE_DAYS = 10;
const MEALS_AHEAD_DAYS = 7;
const ALERT_DONE_KEEP_DAYS = 7;

function addDaysLocal(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

let todayData = null; // { practices, habitLog, people, openings, businesses, logRows, planRows, prayers, disruptions }
let todayLoadedOnce = false;
let todayShowUpcomingHabits = false;
const todayShowPeriodHabits = { weekly: true, monthly: false };
// Prayer requests are private — collapsed on every page load so nothing shows over your shoulder.
let todayShowPrayers = false;

const escHtml = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Saved links are only ever rendered as http(s): anything else (javascript:, data:, junk) comes
// back as "" so callers show no link. "example.com/jobs" gets https://. Still wrap in escHtml.
function safeHref(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch { return ""; }
}

// Alerts may also link inside the app ("#gsd/notes/…").
function alertLinkHtml(a) {
  if (String(a.link || "").startsWith("#")) return `<a class="alert-link" href="${escHtml(a.link)}">Open ↗</a>`;
  const href = safeHref(a.link);
  return href ? `<a class="alert-link" href="${escHtml(href)}" target="_blank" rel="noopener">Open ↗</a>` : "";
}

async function loadTodayData() {
  const statusEl = document.getElementById("todayLoading");
  if (!todayLoadedOnce) {
    statusEl.textContent = "Loading data…";
    statusEl.classList.remove("hidden");
  }

  const todayStr = todayLocalStr();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);

  const fetchPromise = Promise.all([
    sb.from("rule_of_life_practices").select("*").is("archived_at", null).order("sort_order", { ascending: true }),
    sb.from("rule_of_life_log").select("*").eq("log_date", todayStr).neq("time_of_day", PERIOD_SLOT),
    sb.from("people").select("id, name, birthday, birthday_celebrated_year").not("birthday", "is", null),
    sb.from("job_openings").select("*"),
    sb.from("businesses").select("id, name"),
    // Yesterday too, so "time since last food" works before today's first meal.
    sb.from("daily_log").select("*").gte("log_date", toLocalDateStr(yesterday))
      .order("log_date", { ascending: true }).order("id", { ascending: true }),
    sb.from("food_plan").select("*").eq("log_date", todayStr),
    sb.from("prayer_requests").select("*, prayer_request_people(people(id, name))").is("answered_at", null).order("pray_on", { ascending: true }),
    // Every cause ever logged (not just today's) so a recurring one like "Sabbath" is a one-click chip.
    sb.from("rule_of_life_disruptions").select("id, log_date, cause").order("id", { ascending: true }),
    // All-time feelings check-ins so the patterns can line causes up with feelings.
    sb.from("checkins").select("id, checked_at, log_date, mood, feelings, causes, note").order("checked_at", { ascending: true }),
    // This week's meal plan (family-shared, House → Meals) — today plus the next six days.
    sb.from("meal_plan").select("*, recipes(id, title, url)")
      .gte("plan_date", todayStr).lte("plan_date", toLocalDateStr(addDaysLocal(new Date(), MEALS_AHEAD_DAYS - 1)))
      .order("plan_date", { ascending: true }).order("id", { ascending: true }),
    // Days marked "✈️ Away" on the meal plan — nothing to cook, so no dinner nags.
    sb.from("meal_away").select("away_date")
      .gte("away_date", todayStr).lte("away_date", toLocalDateStr(addDaysLocal(new Date(), MEALS_AHEAD_DAYS - 1))),
    // Alerts (Claude writes these into Supabase): every open one, plus the last week's done ones for undo.
    sb.from("alerts").select("*")
      .or(`done_at.is.null,done_at.gte.${addDaysLocal(new Date(), -ALERT_DONE_KEEP_DAYS).toISOString()}`)
      .order("created_at", { ascending: false }),
    // Weekly/monthly habit check-offs so far this week and month.
    sb.from("rule_of_life_log").select("*").eq("time_of_day", PERIOD_SLOT)
      .gte("log_date", [periodRange("weekly", todayStr).start, periodRange("monthly", todayStr).start].sort()[0]),
  ]);

  let results;
  try {
    results = await withTimeout(fetchPromise, 15000, "Loading today");
  } catch (e) {
    statusEl.textContent = e.message;
    statusEl.classList.remove("hidden");
    return;
  }
  const error = results.find((r) => r.error)?.error;
  if (error) {
    statusEl.textContent = "Error loading data: " + error.message;
    statusEl.classList.remove("hidden");
    return;
  }

  const [practicesRes, habitLogRes, peopleRes, openingsRes, businessesRes, logRes, planRes, prayersRes, disruptionsRes, checkinsRes, mealPlanRes, mealAwayRes, alertsRes, habitPeriodRes] = results;
  todayData = {
    practices: practicesRes.data,
    habitLog: habitLogRes.data,
    habitPeriodLog: habitPeriodRes.data,
    people: peopleRes.data,
    openings: openingsRes.data,
    businesses: businessesRes.data,
    logRows: logRes.data,
    planRows: planRes.data,
    prayers: prayersRes.data,
    disruptions: disruptionsRes.data,
    checkins: checkinsRes.data,
    mealPlan: mealPlanRes.data,
    mealAway: new Set((mealAwayRes.data || []).map((a) => a.away_date)),
    alerts: (alertsRes.data || []).filter((a) => alertShowsOnToday(a, todayStr)),
  };
  todayLoadedOnce = true;
  statusEl.classList.add("hidden");
  markUpdated("todayUpdatedAt");
  renderTodayDashboard();
}

function renderTodayDashboard() {
  if (!todayData) return;
  const now = new Date();
  const todayStr = todayLocalStr();
  renderTodayGreeting(now);
  renderTodayAlerts();
  renderTodayHabits(now, todayStr);
  renderTodayCheckins(todayStr);
  renderTodayCheckinPatterns();
  renderTodayBirthdays(now);
  renderTodayPrayers(now);
  renderTodayJobs(now);
  renderTodayHealth(todayStr);
  initQuickLog("todayQuickLog");
  renderTodayMeals(todayStr);
  renderTodayHeadlines();
  loadTodayWeather();
  loadTodayCalendar();
}

// ---------- weather (Open-Meteo, no API key) ----------
const WEATHER_TTL_MS = 30 * 60 * 1000;
let todayWeather = null; // { fetchedAt, loc, data }
let todayWeatherInflight = null;

// Called by settings.js after the location changes
function refreshTodayWeather() {
  todayWeather = null;
  loadTodayWeather();
}

// WMO weather codes → [emoji, label]
function weatherCodeInfo(code, isDay = true) {
  if (code === 0) return [isDay ? "☀️" : "🌙", "Clear"];
  if (code === 1) return [isDay ? "🌤️" : "🌙", "Mostly clear"];
  if (code === 2) return ["⛅", "Partly cloudy"];
  if (code === 3) return ["☁️", "Cloudy"];
  if (code === 45 || code === 48) return ["🌫️", "Fog"];
  if (code >= 51 && code <= 57) return ["🌦️", "Drizzle"];
  if (code >= 61 && code <= 67) return ["🌧️", "Rain"];
  if (code >= 71 && code <= 77) return ["🌨️", "Snow"];
  if (code >= 80 && code <= 82) return ["🌦️", "Showers"];
  if (code === 85 || code === 86) return ["🌨️", "Snow showers"];
  if (code >= 95) return ["⛈️", "Thunderstorms"];
  return ["🌡️", "—"];
}

async function loadTodayWeather() {
  const fresh = todayWeather && Date.now() - todayWeather.fetchedAt < WEATHER_TTL_MS;
  if (fresh || todayWeatherInflight) { renderTodayWeather(); return; }
  todayWeatherInflight = loadUserSettings().then(() => {
    const loc = weatherLocation();
    return fetchWeather(loc).then((data) => { todayWeather = { fetchedAt: Date.now(), loc, data }; });
  })
    .catch((err) => console.warn("Weather fetch failed", err))
    .finally(() => { todayWeatherInflight = null; renderTodayWeather(); });
}

function fetchWeather(loc) {
  const url = "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${loc.lat}&longitude=${loc.lon}` +
    "&current=temperature_2m,apparent_temperature,weather_code,is_day" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
    "&temperature_unit=fahrenheit&timezone=auto&forecast_days=5";
  return fetch(url).then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))));
}

function renderTodayWeather() {
  const el = document.getElementById("todayWeather");
  if (!el) return;
  if (!todayWeather) { el.innerHTML = ""; return; }
  const { current: c, daily: d } = todayWeather.data;
  const [icon, label] = weatherCodeInfo(c.weather_code, c.is_day === 1);
  const rain = d.precipitation_probability_max[0];
  const days = d.time.slice(1, 5).map((t, i) => {
    const [dIcon, dLabel] = weatherCodeInfo(d.weather_code[i + 1]);
    const name = new Date(t + "T12:00:00").toLocaleDateString(undefined, { weekday: "short" });
    return `<div class="weather-day" title="${escHtml(dLabel)}">
      <span class="weather-day-name">${name}</span>
      <span class="weather-day-icon">${dIcon}</span>
      <span class="weather-day-temps">${Math.round(d.temperature_2m_max[i + 1])}° <span class="muted">${Math.round(d.temperature_2m_min[i + 1])}°</span></span>
    </div>`;
  }).join("");
  el.innerHTML = `
    <div class="weather-now">
      <span class="weather-icon">${icon}</span>
      <div>
        <div class="weather-temp">${Math.round(c.temperature_2m)}°F <span class="weather-label">${escHtml(label)}</span></div>
        <div class="weather-sub">H ${Math.round(d.temperature_2m_max[0])}° · L ${Math.round(d.temperature_2m_min[0])}° · Feels ${Math.round(c.apparent_temperature)}°${rain != null ? ` · 💧 ${rain}%` : ""}</div>
      </div>
    </div>
    <div class="weather-days">${days}</div>
    <button type="button" class="weather-place" title="Change location in Settings">📍 ${escHtml(todayWeather.loc.name)}</button>`;
  el.querySelector(".weather-place").addEventListener("click", openSettingsDrawer);
  renderTodayHeadlines();
}

// ---------- greeting ----------
// ---------- calendar (Google "secret iCal address" feeds, via the calendar-feed edge function) ----------
const CALENDAR_TTL_MS = 10 * 60 * 1000;
let todayCalendar = null; // { fetchedAt, day, events, errors }
let todayCalendarInflight = null;

// Called by settings.js after calendars are added/removed
function refreshTodayCalendar() {
  todayCalendar = null;
  loadTodayCalendar();
}

async function fetchCalendarFeed(url) {
  const { data, error } = await sb.functions.invoke("calendar-feed", { body: { url } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch (_) { /* not JSON */ }
    throw new Error(msg);
  }
  return data;
}

// Every occurrence (recurring ones expanded) that overlaps [dayStart, dayEnd).
function calendarEventsForDay(icsText, calName, dayStart, dayEnd) {
  const root = new ICAL.Component(ICAL.parse(icsText));
  root.getAllSubcomponents("vtimezone").forEach((tz) => ICAL.TimezoneService.register(tz));
  const vevents = root.getAllSubcomponents("vevent");

  // Edited instances of a recurring event come as separate VEVENTs with a RECURRENCE-ID.
  const masters = new Map();
  const exceptions = [];
  vevents.forEach((v) => {
    const ev = new ICAL.Event(v);
    if (ev.isRecurrenceException()) exceptions.push(ev);
    else masters.set(ev.uid, ev);
  });
  exceptions.forEach((ex) => masters.get(ex.uid)?.relateException(ex));

  const out = [];
  const add = (ev, start, end) => {
    if ((ev.component.getFirstPropertyValue("status") || "").toUpperCase() === "CANCELLED") return;
    const allDay = start.isDate;
    const s = start.toJSDate();
    const e = end ? end.toJSDate() : new Date(s.getTime() + (allDay ? 86400000 : 0));
    if (s < dayEnd && (e > dayStart || (e.getTime() === s.getTime() && s >= dayStart))) {
      out.push({ uid: ev.uid || "", title: ev.summary || "(No title)", location: ev.location || "", start: s, end: e, allDay, cal: calName });
    }
  };

  masters.forEach((ev) => {
    if (!ev.isRecurring()) { add(ev, ev.startDate, ev.endDate); return; }
    const it = ev.iterator();
    for (let next, n = 0; (next = it.next()) && n < 20000; n++) {
      if (next.toJSDate() >= dayEnd) break;
      const d = ev.getOccurrenceDetails(next);
      add(d.item, d.startDate, d.endDate);
    }
  });
  return out;
}

async function loadTodayCalendar() {
  const day = todayLocalStr();
  const fresh = todayCalendar && todayCalendar.day === day && Date.now() - todayCalendar.fetchedAt < CALENDAR_TTL_MS;
  if (fresh || todayCalendarInflight) { renderTodayCalendar(); return; }
  todayCalendarInflight = loadUserSettings().then(async () => {
    const cals = calendarSettings();
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart); dayEnd.setDate(dayEnd.getDate() + 1);
    const events = [];
    const errors = [];
    await Promise.all(cals.map(async (c) => {
      try {
        events.push(...calendarEventsForDay(await fetchCalendarFeed(c.url), c.name, dayStart, dayEnd));
      } catch (err) {
        console.warn(`Calendar "${c.name}" failed`, err);
        errors.push(c.name);
      }
    }));
    events.sort((a, b) => b.allDay - a.allDay || a.start - b.start || a.title.localeCompare(b.title));
    todayCalendar = { fetchedAt: Date.now(), day, events, errors, multi: cals.length > 1 };
  })
    .catch((err) => console.warn("Calendar load failed", err))
    .finally(() => { todayCalendarInflight = null; renderTodayCalendar(); });
}

// Events you've marked done today. Stored in user_settings so it follows you across devices;
// only today's marks are kept (a new day starts clean). Key = event uid + start time, so each
// occurrence of a recurring event is marked separately.
let todayShowDoneEvents = false;
const calendarEventKey = (e) => `${e.uid}|${e.start.toISOString()}`;
function calendarDoneKeys() {
  const v = userSettings.calendar_done;
  return new Set(v && v.day === todayLocalStr() ? v.keys || [] : []);
}
const isCalendarEventDone = (e) => calendarDoneKeys().has(calendarEventKey(e));

async function setCalendarEventDone(key, done) {
  const keys = calendarDoneKeys();
  if (done) keys.add(key); else keys.delete(key);
  const prev = userSettings.calendar_done;
  userSettings.calendar_done = { day: todayLocalStr(), keys: [...keys] };
  renderTodayCalendar();
  try {
    await saveUserSetting("calendar_done", userSettings.calendar_done);
  } catch (err) {
    console.warn("Couldn't save calendar done state", err);
    userSettings.calendar_done = prev;
    renderTodayCalendar();
    alert("Couldn't save that — try again.");
  }
}

function renderTodayCalendar() {
  const el = document.getElementById("todayCalendar");
  const countEl = document.getElementById("todayCalendarCount");
  if (!el) return;
  if (!calendarSettings().length) {
    countEl.textContent = "";
    el.innerHTML = `<div class="journal-empty">No calendar connected. <button type="button" class="link-btn">Connect Google Calendar in Settings</button></div>`;
    el.querySelector(".link-btn").addEventListener("click", openSettingsDrawer);
    return;
  }
  if (!todayCalendar) { el.innerHTML = `<div class="journal-empty">Loading…</div>`; return; }

  const now = new Date();
  const { events, errors, multi } = todayCalendar;
  const fmt = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const doneKeys = calendarDoneKeys();
  const isDone = (e) => doneKeys.has(calendarEventKey(e));
  const open = events.filter((e) => !isDone(e));
  const done = events.filter(isDone);
  const remaining = open.filter((e) => e.allDay || e.end > now).length;
  countEl.textContent = events.length ? `${remaining} of ${events.length} left` : "";

  const rowHtml = (e, isDoneRow) => {
    const past = !e.allDay && e.end <= now;
    const current = !isDoneRow && !e.allDay && e.start <= now && e.end > now;
    const when = e.allDay ? "All day" : `${fmt(e.start)} – ${fmt(e.end)}${current ? " · Now" : ""}`;
    return `
      <div class="today-row ${current ? "today-row-highlight" : ""} ${past || isDoneRow ? "today-row-past" : ""} ${isDoneRow ? "today-row-done" : ""}">
        <div class="today-row-main">
          <div class="today-row-title">${escHtml(e.title)}</div>
          <div class="today-row-sub">${when}${e.location ? ` · ${escHtml(e.location)}` : ""}</div>
        </div>
        ${multi ? `<span class="today-item-tag">${escHtml(e.cal)}</span>` : ""}
        <label class="today-celebrate" title="${isDoneRow ? "Move back to the list" : "Mark done"}">
          <input type="checkbox" class="today-cal-done" data-key="${escHtml(calendarEventKey(e))}" ${isDoneRow ? "checked" : ""} />
          Done
        </label>
      </div>`;
  };

  let html = open.map((e) => rowHtml(e, false)).join("");
  if (!html && events.length) html = `<div class="today-allclear">✓ Everything on today's calendar is done</div>`;
  if (done.length) {
    html += `
      <button type="button" class="today-toggle" id="todayCalendarDoneToggle">
        ${todayShowDoneEvents ? "▾" : "▸"} Done <span class="hint">${done.length}</span>
      </button>
      ${todayShowDoneEvents ? done.map((e) => rowHtml(e, true)).join("") : ""}`;
  }
  const errorNote = errors.length
    ? `<div class="drawer-hint today-calendar-error">Couldn't load: ${errors.map(escHtml).join(", ")}</div>` : "";
  el.innerHTML = (html || `<div class="journal-empty">Nothing on the calendar today.</div>`) + errorNote;

  el.querySelectorAll(".today-cal-done").forEach((cb) => {
    cb.addEventListener("change", () => setCalendarEventDone(cb.dataset.key, cb.checked));
  });
  const toggle = document.getElementById("todayCalendarDoneToggle");
  if (toggle) toggle.addEventListener("click", () => {
    todayShowDoneEvents = !todayShowDoneEvents;
    renderTodayCalendar();
  });
  renderTodayHeadlines();
}

function currentHabitSlot(now) {
  const mins = now.getHours() * 60 + now.getMinutes();
  return TIMES_OF_DAY.filter((t) => TODAY_SLOT_STARTS[t] <= mins).pop() || TIMES_OF_DAY[0];
}

function renderTodayGreeting(now) {
  const h = now.getHours();
  const greeting = h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  document.getElementById("todayGreeting").textContent = greeting;
  document.getElementById("todayDateLine").textContent =
    now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) +
    " · " + now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

// ---------- headlines ----------
// "Heads up" is awareness only: facts about today (schedule, dinner, birthdays, weather…)
// with nothing to check off. Anything Justin has to DO belongs in Alerts (the `alerts`
// table) or in its own panel below — don't add nags like "follow up" or "not logged yet"
// here, that's what made the two feel like the same thing.
// Only uses data Today already has, so it re-renders whenever the dashboard, calendar or
// weather updates. Prayer requests are private, so their headline never names anyone.
const HEADLINE_TONE_RANK = { urgent: 0, warn: 1, info: 2, good: 3 };
const HEADLINE_MAX = 6;

function todayHeadlines(now) {
  const out = [];
  const add = (tone, icon, text, target) => out.push({ tone, icon, text, target });
  const fmtTime = (d) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const todayStr = todayLocalStr();

  // Calendar: what's happening now / next, and anything all-day.
  if (todayCalendar?.events && calendarSettings().length) {
    // Dinner is planned as a "Dinner: …" event — surface what it is
    // and keep it out of the generic now/next/all-day headlines below.
    const isDinner = (e) => /^\s*dinner\s*:/i.test(e.title);
    const dinner = todayCalendar.events.find(isDinner);
    if (dinner) {
      const what = dinner.title.replace(/^\s*dinner\s*:\s*/i, "") || "planned";
      add("info", "🍽️", `Dinner: ${what}${dinner.allDay ? "" : ` at ${fmtTime(dinner.start)}`}`, "todayCalendarPanel");
    }
    const events = todayCalendar.events.filter((e) => !isDinner(e) && !isCalendarEventDone(e));
    const timed = events.filter((e) => !e.allDay);
    const current = timed.find((e) => e.start <= now && e.end > now);
    const next = timed.find((e) => e.start > now);
    if (current) add("info", "📍", `Now: ${current.title} until ${fmtTime(current.end)}`, "todayCalendarPanel");
    if (next) {
      const mins = Math.round((next.start - now) / 60000);
      const soon = mins <= 60;
      add(soon ? "warn" : "info", "🗓️",
        `${soon ? `In ${mins} min` : `Next at ${fmtTime(next.start)}`}: ${next.title}${next.location ? ` · ${next.location}` : ""}`,
        "todayCalendarPanel");
    }
    const left = timed.filter((e) => e.start > now).length;
    if (left >= 4) add("info", "📆", `Busy day: ${left} more events on the calendar`, "todayCalendarPanel");
    events.filter((e) => e.allDay).slice(0, 2)
      .forEach((e) => add("info", "📌", `All day: ${e.title}`, "todayCalendarPanel"));
  }

  // Birthdays: today and tomorrow (missed ones stay in the Birthdays panel).
  todayData.people.forEach((p) => {
    const info = nextBirthdayInfo(p, now);
    if (!info || p.birthday_celebrated_year === info.year) return;
    if (info.diff === 0) add("urgent", "🎂", `${p.name}'s birthday is today`, "todayBirthdaysPanel");
    else if (info.diff === 1) add("info", "🎁", `${p.name}'s birthday is tomorrow`, "todayBirthdaysPanel");
  });

  // Habits: a win when everything's done.
  const due = todayData.practices.flatMap((p) => TIMES_OF_DAY
    .filter((t) => p[TIME_KEY[t]] && practiceAppliesOnDate(p, todayStr))
    .map((t) => ({ t, row: todayData.habitLog.find((r) => r.time_of_day === t && r.practice === p.name) })))
    .filter((it) => !(it.row && it.row.skipped));
  if (due.length && due.every((it) => it.row)) add("good", "🌟", "Every habit done today", "todayHabitsPanel");

  // Prayer: count only — names and requests stay behind the panel's toggle.
  const prayToday = todayData.prayers.filter((r) => r.pray_on === todayStr).length;
  if (prayToday) add("info", "🙏", `${prayToday} prayer request${prayToday === 1 ? "" : "s"} for today`, "todayPrayersPanel");

  // Weather: only when it changes plans.
  const d = todayWeather?.data?.daily;
  if (d) {
    const rain = d.precipitation_probability_max?.[0];
    if (rain != null && rain >= 60) add("info", "☔", `${rain}% chance of rain today`, null);
    const hi = d.temperature_2m_max?.[0], lo = d.temperature_2m_min?.[0];
    if (hi >= 95) add("warn", "🥵", `Hot one — high of ${Math.round(hi)}°`, null);
    else if (lo <= 20) add("warn", "🥶", `Bundle up — low of ${Math.round(lo)}°`, null);
  }

  return out
    .map((h, i) => ({ ...h, i }))
    .sort((a, b) => HEADLINE_TONE_RANK[a.tone] - HEADLINE_TONE_RANK[b.tone] || a.i - b.i);
}

function renderTodayHeadlines() {
  const el = document.getElementById("todayHeadlines");
  if (!el || !todayData) return;
  const all = todayHeadlines(new Date());
  if (!all.length) {
    el.classList.remove("hidden");
    el.innerHTML = `<div class="today-headlines-title">Heads up</div><div class="today-allclear">Nothing special going on today.</div>`;
    return;
  }
  const shown = all.slice(0, HEADLINE_MAX);
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="today-headlines-title">Heads up <span class="hint">what's going on today${all.length > shown.length ? ` · top ${shown.length} of ${all.length}` : ""}</span></div>
    <div class="today-headlines-list">
      ${shown.map((h) => `
        <button type="button" class="headline headline-${h.tone}" ${h.target ? `data-target="${h.target}"` : "disabled"}>
          <span class="headline-icon">${h.icon}</span><span>${escHtml(h.text)}</span>
        </button>`).join("")}
    </div>`;
  el.querySelectorAll(".headline[data-target]").forEach((btn) => {
    btn.addEventListener("click", () => document.getElementById(btn.dataset.target)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  });
}

// ---------- habits ----------
function renderTodayHabits(now, todayStr) {
  const { practices, habitLog } = todayData;
  const current = currentHabitSlot(now);
  const currentIdx = TIMES_OF_DAY.indexOf(current);

  const slotItems = (time) =>
    practices
      .filter((p) => p[TIME_KEY[time]] && practiceAppliesOnDate(p, todayStr))
      .map((p) => ({ p, time, row: habitLog.find((r) => r.time_of_day === time && r.practice === p.name) }));

  const itemHtml = (it, extraLabel) => habitItemHtml(it.p, it.time, it.row, extraLabel);

  const nowItems = slotItems(current);
  const earlierOpen = TIMES_OF_DAY.slice(0, currentIdx).flatMap(slotItems).filter((it) => !it.row);
  const laterItems = TIMES_OF_DAY.slice(currentIdx + 1).flatMap(slotItems);

  const allToday = TIMES_OF_DAY.flatMap(slotItems).filter((it) => !(it.row && it.row.skipped));
  const doneToday = allToday.filter((it) => it.row).length;
  document.getElementById("todayHabitsProgress").textContent = allToday.length ? `${doneToday}/${allToday.length} done today` : "";
  document.getElementById("todayHabitsHeading").textContent = `Habits — ${current}`;

  const nowDue = nowItems.filter((it) => !(it.row && it.row.skipped));
  const nowDone = nowDue.filter((it) => it.row).length;
  let html = `
    <div class="today-subhead">Now <span class="hint">${nowDue.length ? `${nowDone}/${nowDue.length}` : ""}</span></div>
    <div class="rol-checklist">
      ${nowItems.length ? nowItems.map((it) => itemHtml(it)).join("") : `<div class="journal-empty">Nothing scheduled for ${current.toLowerCase()}.</div>`}
    </div>
  `;
  if (nowItems.length && nowItems.every((it) => it.row)) {
    html = `<div class="today-allclear">✓ All ${current.toLowerCase()} habits done</div>` + html;
  }

  if (earlierOpen.length) {
    html += `
      <div class="today-subhead today-subhead-warn">Still open from earlier <span class="hint">${earlierOpen.length}</span></div>
      <div class="rol-checklist">${earlierOpen.map((it) => itemHtml(it, it.time)).join("")}</div>
    `;
  }

  if (laterItems.length) {
    const laterOpen = laterItems.filter((it) => !it.row).length;
    html += `
      <button type="button" class="today-toggle" id="todayUpcomingToggle">
        ${todayShowUpcomingHabits ? "▾" : "▸"} Coming up later <span class="hint">${laterOpen} to go</span>
      </button>
      ${todayShowUpcomingHabits ? `<div class="rol-checklist">${laterItems.map((it) => itemHtml(it, it.time)).join("")}</div>` : ""}
    `;
  }

  // Weekly/monthly habits: what's still open, plus anything checked off today (so it can be undone).
  const weekday = new Date(todayStr + "T00:00:00").getDay();
  Object.entries(PERIOD_CADENCES).forEach(([cadence, { heading }]) => {
    const all = practices.filter((p) => p.cadence === cadence)
      .map((p) => ({ p, status: periodStatus(p, todayData.habitPeriodLog, todayStr) }));
    if (!all.length) return;
    // Habits usually done on today's weekday go first.
    const isUsualDay = (p) => cadence === "weekly" && p.days.length < 7 && p.days.includes(weekday);
    const items = all.filter((it) => !it.status.settled || it.status.row.log_date === todayStr)
      .sort((a, b) => isUsualDay(b.p) - isUsualDay(a.p));
    const open = all.filter((it) => !it.status.settled).length;
    const shown = todayShowPeriodHabits[cadence];
    html += `
      <button type="button" class="today-toggle" data-period-toggle="${cadence}">
        ${shown ? "▾" : "▸"} ${heading} <span class="hint">${open ? `${open} to go` : "all done"}</span>
      </button>
      ${shown ? `<div class="rol-checklist">${items.map((it) => periodItemHtml(it.p, it.status, todayStr)).join("")}</div>` : ""}
    `;
  });

  const el = document.getElementById("todayHabits");
  el.innerHTML = html;
  el.querySelectorAll("[data-period-toggle]").forEach((btn) => btn.addEventListener("click", () => {
    todayShowPeriodHabits[btn.dataset.periodToggle] = !todayShowPeriodHabits[btn.dataset.periodToggle];
    renderTodayHabits(new Date(), todayLocalStr());
  }));

  wireHabitItems(el, todayLocalStr, async () => {
    await loadTodayData();
    // Keep the Habits tab in sync if it's already been opened this session.
    if (typeof spiritualLoaded !== "undefined" && spiritualLoaded) loadSpiritualData();
  });
  const toggle = document.getElementById("todayUpcomingToggle");
  if (toggle) toggle.addEventListener("click", () => {
    todayShowUpcomingHabits = !todayShowUpcomingHabits;
    renderTodayHabits(new Date(), todayLocalStr());
  });
}

// ---------- birthdays ----------
// people.birthday is free text like "8/24" (year usually unknown).
function nextBirthdayInfo(p, now) {
  const m = (p.birthday || "").match(/^(\d{1,2})\/(\d{1,2})/);
  if (!m) return null;
  const month = Number(m[1]) - 1, day = Number(m[2]);
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Check last year / this year / next year so both belated and upcoming-across-New-Year work.
  let best = null;
  for (const y of [now.getFullYear() - 1, now.getFullYear(), now.getFullYear() + 1]) {
    const d = new Date(y, month, day);
    const diff = Math.round((d - midnight) / 86400000);
    if (diff >= -BIRTHDAY_BELATED_DAYS && diff <= BIRTHDAY_LOOKAHEAD_DAYS && (best == null || Math.abs(diff) < Math.abs(best.diff))) {
      best = { diff, year: y, date: d };
    }
  }
  return best;
}

const bdayGroup = (e) => (e.info.diff === 0 ? 0 : e.info.diff < 0 ? 1 : 2);

function renderTodayBirthdays(now) {
  const entries = todayData.people
    .map((p) => ({ p, info: nextBirthdayInfo(p, now) }))
    .filter((e) => e.info)
    .map((e) => ({ ...e, celebrated: e.p.birthday_celebrated_year === e.info.year }))
    // Belated ones only matter if you haven't celebrated them yet.
    .filter((e) => e.info.diff >= 0 || !e.celebrated)
    // Today first, then belated (still actionable), then upcoming in date order.
    .sort((a, b) => bdayGroup(a) - bdayGroup(b) || a.info.diff - b.info.diff || a.p.name.localeCompare(b.p.name));

  const todays = entries.filter((e) => e.info.diff === 0);
  document.getElementById("todayBirthdaysCount").textContent = todays.length
    ? `${todays.length} today`
    : "";

  const whenLabel = (diff, date) => {
    if (diff === 0) return "Today 🎉";
    if (diff === 1) return "Tomorrow";
    if (diff === -1) return "Yesterday";
    if (diff < 0) return `${-diff} days ago`;
    return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  };

  const el = document.getElementById("todayBirthdays");
  if (!entries.length) {
    el.innerHTML = `<div class="journal-empty">No birthdays in the next ${BIRTHDAY_LOOKAHEAD_DAYS} days.</div>`;
    return;
  }
  el.innerHTML = entries.map((e) => `
    <div class="today-row ${e.info.diff === 0 ? "today-row-highlight" : ""} ${e.info.diff < 0 ? "today-row-belated" : ""}">
      <div class="today-row-main">
        <button type="button" class="today-row-title today-person-btn" data-person-id="${e.p.id}">${escHtml(e.p.name)}</button>
        <div class="today-row-sub">${whenLabel(e.info.diff, e.info.date)}</div>
      </div>
      ${e.info.diff <= 0 ? `
        <label class="today-celebrate">
          <input type="checkbox" data-person-id="${e.p.id}" data-year="${e.info.year}" ${e.celebrated ? "checked" : ""} />
          Celebrated
        </label>` : ""}
    </div>
  `).join("");

  el.querySelectorAll(".today-celebrate input").forEach((cb) => {
    cb.addEventListener("change", () => updateTodayCelebrated(cb));
  });
  el.querySelectorAll(".today-person-btn").forEach((btn) => {
    btn.addEventListener("click", () => openTodayPerson(btn.dataset.personId));
  });
}

// The person rail lives in crm.js and reads its full `people` list, so make sure
// that's loaded (Today only fetches name/birthday) before opening it.
async function openTodayPerson(personId) {
  if (!crmLoadedOnce || !people.some((p) => String(p.id) === personId)) await loadCrmData();
  openPersonDrawer(personId);
}

async function updateTodayCelebrated(cb) {
  cb.disabled = true;
  const year = cb.checked ? Number(cb.dataset.year) : null;
  const { error } = await sb.from("people").update({ birthday_celebrated_year: year }).eq("id", cb.dataset.personId);
  if (error) {
    alert("Failed to update: " + error.message);
    cb.checked = !cb.checked;
    cb.disabled = false;
    return;
  }
  const person = todayData.people.find((p) => String(p.id) === cb.dataset.personId);
  if (person) person.birthday_celebrated_year = year;
  cb.disabled = false;
  if (typeof connectionsLoaded !== "undefined" && connectionsLoaded) loadCrmData();
}

// ---------- prayer requests ----------
function renderTodayPrayers(now) {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const entries = todayData.prayers.map((r) => ({
    r,
    diff: Math.round((new Date(r.pray_on + "T00:00:00") - midnight) / 86400000),
  }))
    // Only requests dated within the next week (past-dated unanswered ones still show),
    // newest date first.
    .filter((e) => e.diff <= 7)
    .sort((a, b) => b.diff - a.diff);

  document.getElementById("todayPrayerCount").textContent = entries.length ? `${entries.length} open` : "";

  // A past date isn't overdue — the request just hasn't been answered yet — so it gets
  // a plain date, no "ago"/warning framing.
  const whenLabel = (diff, dateStr) => {
    if (diff === 0) return "Today";
    if (diff === 1) return "Tomorrow";
    const d = new Date(dateStr + "T00:00:00");
    return diff > 0
      ? d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
      : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };

  // One request can be for several people — each name opens their CRM rail.
  const prayerNamesHtml = (r) => {
    const ppl = (r.prayer_request_people || []).map((l) => l.people).filter(Boolean)
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!ppl.length) return "Someone";
    return ppl.map((p) => `<button type="button" class="today-person-btn" data-person-id="${p.id}">${escHtml(p.name)}</button>`).join(", ");
  };

  const rowHtml = (e) => `
    <div class="today-row ${e.diff === 0 ? "today-row-highlight" : ""}" data-prayer-row="${e.r.id}">
      <div class="today-row-main">
        <div class="today-row-title">${prayerNamesHtml(e.r)}</div>
        <div class="today-prayer-text">${escHtml(e.r.request)}</div>
        ${prayerUpdatesHtml(e.r)}
        <div class="today-row-sub">${whenLabel(e.diff, e.r.pray_on)} · ${prayerFollowupBtnHtml()}</div>
      </div>
      <label class="today-celebrate">
        <input type="checkbox" data-prayer-id="${e.r.id}" />
        Answered
      </label>
    </div>
  `;

  const el = document.getElementById("todayPrayers");
  if (!entries.length) {
    el.innerHTML = `<div class="journal-empty">No prayer requests in the next week. Add one from a person in Connections → CRM.</div>`;
    return;
  }
  // Every unanswered request stays listed until it's marked answered, in date order —
  // but hidden behind a toggle until you choose to show them.
  el.innerHTML = `
    <button type="button" class="today-toggle today-prayer-toggle" id="todayPrayersToggle">
      ${todayShowPrayers ? "▾ Hide" : "▸ Show"} prayer requests
    </button>
    ${todayShowPrayers ? entries.map(rowHtml).join("") : ""}
  `;
  document.getElementById("todayPrayersToggle").addEventListener("click", () => {
    todayShowPrayers = !todayShowPrayers;
    renderTodayPrayers(new Date());
  });

  el.querySelectorAll("input[data-prayer-id]").forEach((cb) => {
    cb.addEventListener("change", async () => {
      cb.disabled = true;
      // setPrayerAnswered (crm.js) reloads Today on success.
      if (await setPrayerAnswered(cb.dataset.prayerId, cb.checked)) { cb.checked = !cb.checked; cb.disabled = false; }
    });
  });
  el.querySelectorAll(".today-person-btn").forEach((btn) => {
    btn.addEventListener("click", () => openTodayPerson(btn.dataset.personId));
  });
  wirePrayerUpdates(el); // follow-up notes (crm.js)
}

// ---------- jobs ----------
function renderTodayJobs(now) {
  const { openings, businesses } = todayData;
  const nameFor = (id) => businesses.find((b) => b.id === id)?.name || "Unknown company";
  const daysSince = (ts) => (ts ? Math.floor((now - new Date(ts)) / 86400000) : null);

  const active = openings
    .filter((o) => !INACTIVE_JOB_STATUSES.includes(o.status))
    .map((o) => ({ o, age: daysSince(o.status_changed_at || o.created_at) }))
    .sort((a, b) => (JOB_STAGE_RANK[a.o.status] ?? 9) - (JOB_STAGE_RANK[b.o.status] ?? 9) || (b.age ?? 0) - (a.age ?? 0));

  document.getElementById("todayJobsCount").textContent = active.length ? `${active.length} active` : "";

  const el = document.getElementById("todayJobs");
  if (!active.length) {
    el.innerHTML = `<div class="journal-empty">No active openings. Add some under Connections → Businesses.</div>`;
    return;
  }

  // A short, specific nudge per opening — what (if anything) to do about it today.
  const nudgeFor = ({ o, age }) => {
    if (o.status === "offered") return "Offer pending — decide";
    if (o.status === "interviewing") return "Prep / follow up";
    if (o.status === "watching" && !o.reached_out) return "Reach out to a contact?";
    if (o.status === "watching") return "Ready to apply?";
    if ((o.status === "applied" || o.status === "heard_back") && age != null && age >= JOB_STALE_DAYS) return `No movement in ${age}d — follow up?`;
    return null;
  };

  el.innerHTML = active.map((it) => {
    const nudge = nudgeFor(it);
    return `
      <div class="today-row">
        <div class="today-row-main">
          <div class="today-row-title">
            ${escHtml(it.o.title || "Untitled opening")}
            ${safeHref(it.o.url) ? `<a class="job-opening-url-link" href="${escHtml(safeHref(it.o.url))}" target="_blank" rel="noopener noreferrer" title="Open posting">↗</a>` : ""}
          </div>
          <div class="today-row-sub">
            ${escHtml(nameFor(it.o.business_id))}${it.age != null ? ` · ${it.age}d in stage` : ""}${it.o.reached_out ? " · reached out" : ""}
          </div>
          ${nudge ? `<div class="today-nudge">${escHtml(nudge)}</div>` : ""}
        </div>
        <span class="job-status-badge status-${escHtml(it.o.status)}">${escHtml(JOB_STATUS_LABELS[it.o.status] || it.o.status)}</span>
      </div>
    `;
  }).join("") + `<button type="button" class="today-link-btn" id="todayJobsOpenBtn">Open pipeline →</button>`;

  document.getElementById("todayJobsOpenBtn").addEventListener("click", () => {
    activateTab("connections");
    activateConnectionsSubtab("businesses");
  });
}

// ---------- meal plan (House → Meals) ----------
// Read-mostly view of the family meal plan: tonight first, then whatever's planned for
// the rest of the next week. Cooked can be ticked here; everything else lives on Meals.
const TODAY_SHOP_LABELS = { need: "Need to shop", in_cart: "In cart", have: "Have ✓" };

function renderTodayMeals(todayStr) {
  const plan = todayData.mealPlan || [];
  const el = document.getElementById("todayMeals");
  const away = todayData.mealAway || new Set();
  const slotTag = (p) => mealsSlot(p) === "dinner" ? "" : `<span class="today-item-tag">${mealsSlot(p)}</span>`;
  const todayIn = (slot) => plan.filter((p) => p.plan_date === todayStr && mealsSlot(p) === slot);
  const breakfastToday = todayIn("breakfast");
  const lunchToday = todayIn("lunch");
  const tonight = todayIn("dinner");
  const later = plan.filter((p) => p.plan_date > todayStr)
    .sort((a, b) => a.plan_date.localeCompare(b.plan_date) || mealsSlotRank(a) - mealsSlotRank(b) || a.id - b.id);
  const needShop = plan.filter((p) => !p.cooked_at && !p.eating_out && p.shop_status === "need");

  document.getElementById("todayMealsCount").textContent = plan.length ? `${plan.length} planned` : "";

  const mealRow = (p, canCook) => {
    if (p.eating_out) {
      const tag = canCook ? "" : slotTag(p);
      return `
      <div class="today-meal-later-row">
        <span class="today-meal-main">🍴 Eating out${p.eat_out_place ? ` — ${escHtml(p.eat_out_place)}` : ""}</span>
        ${tag}
      </div>`;
    }
    const r = p.recipes || {};
    let link = "";
    try {
      const u = r.url ? new URL(/^https?:\/\//i.test(r.url) ? r.url : "https://" + r.url) : null;
      if (u) link = ` <a class="job-opening-url-link" href="${escHtml(u.href)}" target="_blank" rel="noopener noreferrer" title="Open the recipe">↗</a>`;
    } catch (_) { /* not a usable link */ }
    const shop = !p.cooked_at && p.shop_status
      ? `<span class="today-meal-shop ${p.shop_status}">${TODAY_SHOP_LABELS[p.shop_status] || ""}</span>` : "";
    const missing = !p.cooked_at && (p.shop_status === "need" || p.shop_status === "in_cart") && p.missing_items
      ? `<div class="today-row-sub">${escHtml(p.missing_items)}</div>` : "";
    const title = `<button type="button" class="today-meal-open" data-recipe-id="${r.id}">${escHtml(r.title || "Untitled")}</button>${link}`;
    if (canCook) {
      return `
        <label class="rol-item today-meal-item ${p.cooked_at ? "done" : ""}" data-id="${p.id}">
          <input type="checkbox" ${p.cooked_at ? "checked" : ""} aria-label="Cooked" />
          <span class="today-meal-main">${title}${missing}</span>
          ${shop || (p.cooked_at ? `<span class="today-item-tag">cooked</span>` : "")}
        </label>`;
    }
    return `
      <div class="today-meal-later-row">
        <span class="today-meal-main">${title}${missing}</span>
        ${slotTag(p)}${shop}
      </div>`;
  };

  const byDay = new Map();
  later.forEach((p) => {
    if (!byDay.has(p.plan_date)) byDay.set(p.plan_date, []);
    byDay.get(p.plan_date).push(p);
  });
  const tomorrowStr = toLocalDateStr(addDaysLocal(new Date(), 1));
  const dayLabel = (d) => d === tomorrowStr ? "Tomorrow"
    : new Date(d + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  const shopLine = needShop.length
    ? `<div class="today-nudge">🛒 ${needShop.length} meal${needShop.length === 1 ? "" : "s"} still need${needShop.length === 1 ? "s" : ""} shopping${
        needShop.some((p) => p.missing_items) ? ": " + needShop.map((p) => p.missing_items).filter(Boolean).map(escHtml).join(", ") : ""}</div>`
    : "";

  el.innerHTML = `
    ${shopLine}
    ${breakfastToday.length ? `<div class="today-subhead">Breakfast</div>
      <div class="rol-checklist">${breakfastToday.map((p) => mealRow(p, true)).join("")}</div>` : ""}
    ${lunchToday.length ? `<div class="today-subhead">Lunch</div>
      <div class="rol-checklist">${lunchToday.map((p) => mealRow(p, true)).join("")}</div>` : ""}
    <div class="today-subhead">Tonight</div>
    ${tonight.length
      ? `<div class="rol-checklist">${tonight.map((p) => mealRow(p, true)).join("")}</div>`
      : `<div class="journal-empty">${away.has(todayStr) ? "✈️ Traveling — nothing to plan." : breakfastToday.length || lunchToday.length ? "No dinner planned." : "Nothing planned for today."}</div>`}
    ${[...byDay.entries()].map(([d, meals]) => `
      <div class="today-meal-day">
        <div class="today-meal-day-label">${escHtml(dayLabel(d))}</div>
        <div class="today-meal-day-list">${meals.map((p) => mealRow(p, false)).join("")}</div>
      </div>`).join("")}
    ${!later.length ? `<div class="hint today-meal-none">Nothing else planned this week.</div>` : ""}
    <button type="button" class="today-link-btn" id="todayMealsOpenBtn">Open meal plan →</button>
  `;

  el.querySelectorAll(".today-meal-item").forEach((label) => {
    label.addEventListener("click", (e) => {
      if (e.target.closest(".today-meal-open, a")) return;
      e.preventDefault();
      if (label.dataset.busy) return;
      toggleTodayMealCooked(label);
    });
  });
  el.querySelectorAll(".today-meal-open").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openTodayRecipe(Number(btn.dataset.recipeId));
    });
  });
  document.getElementById("todayMealsOpenBtn").addEventListener("click", () => openTodayRecipe(null));
}

async function toggleTodayMealCooked(label) {
  label.dataset.busy = "1";
  const p = todayData.mealPlan.find((x) => String(x.id) === label.dataset.id);
  let patch = { cooked_at: null, cooked_by: null };
  if (!p.cooked_at) {
    const { data: { session } } = await sb.auth.getSession();
    patch = { cooked_at: new Date().toISOString(), cooked_by: session?.user?.email || null };
  }
  const { error } = await sb.from("meal_plan").update(patch).eq("id", p.id);
  if (error) { alert("Failed to update: " + error.message); delete label.dataset.busy; return; }
  Object.assign(p, patch);
  renderTodayMeals(todayLocalStr());
  // Keep House → Meals in sync if it's already loaded.
  if (typeof mealsTabLoaded !== "undefined" && mealsTabLoaded) loadMealsData();
}

// Jump to House → Meals, optionally opening a recipe's side pane once the data is in.
async function openTodayRecipe(recipeId) {
  activateTab("home");
  if (!mealsTabLoaded) {
    mealsTabLoaded = true;
    await loadMealsData();
  }
  activateHomeSubtab("meals");
  if (recipeId) openRecipeDrawer(recipeId);
}

// ---------- food & exercise ----------
function renderTodayHealth(todayStr) {
  const { logRows, planRows } = todayData;
  const today = logRows.filter((r) => r.log_date === todayStr);

  let cal = 0, prot = 0, fiber = 0, hasFiber = false, missingFiber = 0, hasCal = false, missing = 0, foodCount = 0;
  let exCal = 0, exMin = 0, exCount = 0, waterOz = 0;
  today.forEach((r) => {
    const v = categoryValue(r, r.details || "");
    if (r.category === "Food & Drink") {
      foodCount++;
      if (r.calories == null && r.est_calories == null) missing++;
      if (v.cal != null) { cal += v.cal; hasCal = true; }
      if (v.prot != null) prot += v.prot;
      if (v.fiber != null) { fiber += v.fiber; hasFiber = true; } else missingFiber++;
    } else if (r.category === "Exercise") {
      exCount++;
      if (v.cal != null) exCal += v.cal;
      if (v.min != null) exMin += v.min;
    } else if (r.category === "Water") {
      if (v.oz != null) waterOz += v.oz;
    }
  });

  // Same food-vs-drink split as the Health tab's "Last food" card.
  const lastFood = [...logRows].reverse().find((r) => r.category === "Food & Drink" && !isDrinkOnly(r.details));
  const lastFoodDate = lastFood ? parseLogTimeToDate(lastFood.log_date, lastFood.log_time) : null;

  const pending = planRows.filter((p) => !p.logged_daily_log_id);
  const pendingCal = pending.reduce((s, p) => s + (numOrNull(p.est_calories) || 0), 0);
  const pendingProt = pending.reduce((s, p) => s + (numOrNull(p.est_protein_g) || 0), 0);
  const pendingFiber = pending.reduce((s, p) => s + (numOrNull(p.est_fiber_g) || 0), 0);

  const cards = [
    { label: "Calories in", value: hasCal ? Math.round(cal) : "—", sub: missing ? `${missing} not yet estimated` : `${foodCount} food log${foodCount === 1 ? "" : "s"}`, cls: missing ? "warn" : "" },
    { label: "Net calories", value: hasCal ? Math.round(cal - exCal) : "—", sub: `${Math.round(exCal)} burned` },
    { label: "Protein", value: prot ? Math.round(prot) + " g" : "—", sub: pending.length ? `+${Math.round(pendingProt)} g planned` : "AI estimate" },
    { label: "Fiber", value: hasFiber ? Math.round(fiber) + " g" : "—", sub: missingFiber ? `${missingFiber} not yet estimated` : pending.length ? `+${Math.round(pendingFiber)} g planned` : "AI estimate", cls: missingFiber ? "warn" : "" },
    { label: "Exercise", value: exMin ? Math.round(exMin) + " min" : "—", sub: exCount ? `${exCount} session${exCount === 1 ? "" : "s"}` : "not logged yet", cls: exCount ? "" : "warn" },
    { label: "Water", value: waterOz ? waterOz + " oz" : "—", sub: waterOz ? "logged today" : "not logged yet" },
    {
      label: "Last food",
      value: lastFoodDate ? formatElapsedSince(lastFoodDate).replace(" since last food", "") : "—",
      sub: lastFood ? escHtml((lastFood.details || "").slice(0, 40)) : "nothing recent",
    },
  ];

  document.getElementById("todayHealthCards").innerHTML = cards.map((c) => `
    <div class="card ${c.cls || ""}">
      <div class="label">${c.label}</div>
      <div class="value">${c.value}</div>
      <div class="sub">${c.sub}</div>
    </div>
  `).join("");

  const planEl = document.getElementById("todayPlanList");
  const order = (p) => PLAN_TIME_SLOTS.indexOf(p.time_of_day);
  const plan = [...planRows].sort((a, b) => order(a) - order(b) || a.id - b.id);
  planEl.innerHTML = plan.length ? `
    <div class="today-subhead">Food plan <span class="hint">${pending.length ? `~${Math.round(pendingCal)} cal · ${Math.round(pendingProt)} g protein · ${Math.round(pendingFiber)} g fiber left` : "all eaten"}</span></div>
    <div class="rol-checklist">
      ${plan.map((p) => `
        <label class="rol-item ${p.logged_daily_log_id ? "done" : ""}" data-id="${p.id}">
          <input type="checkbox" ${p.logged_daily_log_id ? "checked" : ""} />
          <span>${escHtml(p.item)}
            <span class="plan-item-macro">${Math.round(numOrNull(p.est_calories) || 0)} cal · ${Math.round(numOrNull(p.est_protein_g) || 0)} g protein${p.est_fiber_g != null ? ` · ${Math.round(numOrNull(p.est_fiber_g))} g fiber` : ""}</span>
          </span>
          <span class="today-item-tag">${escHtml(p.time_of_day)}</span>
        </label>
      `).join("")}
    </div>
  ` : "";

  planEl.querySelectorAll(".rol-item").forEach((label) => {
    label.addEventListener("click", (e) => {
      e.preventDefault();
      if (label.dataset.busy) return;
      toggleTodayPlanItem(label);
    });
  });
}

async function toggleTodayPlanItem(label) {
  label.dataset.busy = "1";
  const item = todayData.planRows.find((p) => String(p.id) === label.dataset.id);
  const error = await setPlanItemLogged(item, item.log_date);
  if (error) { alert("Failed to update: " + error.message); delete label.dataset.busy; return; }
  await loadTodayData();
  // Keep the Health tab (overview totals + Plan subtab) in sync if it's already loaded.
  if (typeof healthLoadedOnce !== "undefined" && healthLoadedOnce) loadData();
}

document.getElementById("todayHealthOpenBtn").addEventListener("click", () => {
  activateTab("health");
  activateHealthSubtab("plan");
});

// ---------- feelings log (checkins) ----------
// "How am I feeling?" as often as you like. Each check-in names one or more feelings
// (feelings[]) and, optionally, what's causing it right then (causes[] — the tags) plus a note.
// mood (1–5) is derived from the feelings' valence so the 7-day strip still works. Rows from
// before 2026-12-09 have only a mood (and their old "areas" were copied into causes).
// Causes are mirrored into rule_of_life_disruptions for the day so the Habits tab's
// "What's Getting In The Way" trends keep working.
const CHECKIN_FEELINGS = [
  { name: "Joyful", emoji: "😄", v: 5 },
  { name: "Grateful", emoji: "🙏", v: 5 },
  { name: "Energized", emoji: "⚡", v: 5 },
  { name: "Peaceful", emoji: "😌", v: 4 },
  { name: "Content", emoji: "🙂", v: 4 },
  { name: "Hopeful", emoji: "🌱", v: 4 },
  { name: "Okay", emoji: "😐", v: 3 },
  { name: "Tired", emoji: "🥱", v: 2 },
  { name: "Anxious", emoji: "😰", v: 2 },
  { name: "Stressed", emoji: "😫", v: 2 },
  { name: "Frustrated", emoji: "😤", v: 2 },
  { name: "Sad", emoji: "😢", v: 1 },
  { name: "Lonely", emoji: "😔", v: 1 },
  { name: "Overwhelmed", emoji: "😵‍💫", v: 1 },
];
// Labels for the 1–5 mood scale (week strip, older mood-only check-ins).
const CHECKIN_MOODS = [
  { v: 1, emoji: "😣", label: "Struggling" },
  { v: 2, emoji: "😕", label: "Meh" },
  { v: 3, emoji: "😐", label: "Okay" },
  { v: 4, emoji: "🙂", label: "Good" },
  { v: 5, emoji: "😄", label: "Great" },
];
const CHECKIN_DAYS = 7;
const CHECKIN_EDIT_MS = 30 * 60 * 1000; // the latest check-in stays open for more feelings/causes/note this long
const CHECKIN_CAUSES_SHOWN = 12;
let checkinNoteTimer = null;
let checkinCausesShowAll = false;

const checkinMood = (v) => CHECKIN_MOODS.find((m) => m.v === Math.round(v)) || null;
const checkinFeeling = (name) => CHECKIN_FEELINGS.find((f) => f.name === name) || { name, emoji: "•", v: 3 };
const feelingsMood = (names) => Math.round(names.reduce((t, n) => t + checkinFeeling(n).v, 0) / names.length);
const causeKey = (s) => s.trim().toLowerCase();

// How a check-in reads: its feelings, or the old mood label for mood-only rows.
function checkinFeelingText(c) {
  if (c.feelings && c.feelings.length) return c.feelings.map((n) => `${checkinFeeling(n).emoji} ${escHtml(n)}`).join(", ");
  const m = checkinMood(c.mood);
  return m ? `${m.emoji} ${m.label}` : "";
}

function checkinDayAverages() {
  const byDay = new Map();
  (todayData.checkins || []).forEach((c) => {
    if (!byDay.has(c.log_date)) byDay.set(c.log_date, []);
    byDay.get(c.log_date).push(c.mood);
  });
  return new Map([...byDay].map(([d, ms]) => [d, { avg: ms.reduce((t, x) => t + x, 0) / ms.length, n: ms.length, moods: ms }]));
}
function checkinAgo(iso) {
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return h < 24 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}
const checkinTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

// Every cause ever used — on check-ins and older day tags — most-used first, most-used spelling.
function allCheckinCauses() {
  const rows = todayData.disruptions.map((d) => ({ cause: d.cause }));
  (todayData.checkins || []).forEach((c) => (c.causes || []).forEach((cause) => rows.push({ cause })));
  return groupCauses(rows);
}

function renderTodayCheckins(todayStr) {
  const el = document.getElementById("todayConsumption");
  // The 60s refresh shouldn't wipe a note or cause mid-typing.
  if (el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  const all = todayData.checkins || [];
  const todays = all.filter((c) => c.log_date === todayStr).sort((a, b) => b.checked_at.localeCompare(a.checked_at));
  const latest = all.length ? all.reduce((m, c) => (c.checked_at > m.checked_at ? c : m)) : null;
  const editable = todays[0] && Date.now() - new Date(todays[0].checked_at).getTime() < CHECKIN_EDIT_MS ? todays[0] : null;

  const feelingBtns = CHECKIN_FEELINGS.map((f) => `
    <button type="button" class="checkin-feeling mood-${f.v}" data-feeling="${escHtml(f.name)}">
      <span class="consumption-emoji">${f.emoji}</span><span>${escHtml(f.name)}</span>
    </button>`).join("");

  let details = "";
  if (editable) {
    const feelings = new Set(editable.feelings || []);
    const causes = editable.causes || [];
    const mine = new Set(causes.map(causeKey));
    const suggestions = allCheckinCauses().filter((e) => !mine.has(causeKey(e.label)));
    const shown = checkinCausesShowAll ? suggestions : suggestions.slice(0, CHECKIN_CAUSES_SHOWN);
    const hiddenCount = suggestions.length - shown.length;
    details = `
      <div class="consumption-details checkin-details" data-id="${editable.id}">
        <div class="consumption-sub"><strong>${checkinFeelingText(editable)}</strong> at ${checkinTime(editable.checked_at)}</div>
        <div class="checkin-sub-label">Anything else you're feeling?</div>
        <div class="checkin-feeling-toggles">
          ${CHECKIN_FEELINGS.map((f) => `<button type="button" class="consumption-area checkin-feeling-toggle${feelings.has(f.name) ? " active" : ""}" data-feeling="${escHtml(f.name)}">${f.emoji} ${escHtml(f.name)}</button>`).join("")}
        </div>
        <div class="checkin-sub-label">What's causing it? <span class="hint">tap a saved tag or add a new one</span></div>
        <div class="disruption-today-list${causes.length ? "" : " is-empty"}">
          ${causes.length ? causes.map((c, i) => `<span class="disruption-chip" data-index="${i}">${escHtml(c)}<button aria-label="Remove">&times;</button></span>`).join("") : `<span class="hint">No cause tagged yet.</span>`}
        </div>
        <div class="disruption-suggestions">
          ${shown.map((e, i) => `<button type="button" class="disruption-suggestion-chip" data-index="${i}" title="Used ${e.count} time${e.count === 1 ? "" : "s"}">+ ${escHtml(e.label)}</button>`).join("")}
          ${hiddenCount > 0 ? `<button type="button" class="disruption-suggestion-more" data-more="1">${hiddenCount} more…</button>`
            : (checkinCausesShowAll && suggestions.length > CHECKIN_CAUSES_SHOWN ? `<button type="button" class="disruption-suggestion-more" data-more="0">Show fewer</button>` : "")}
        </div>
        <div class="disruption-form-row">
          <div class="checkin-cause-wrap">
            <input type="text" class="checkin-cause-input" maxlength="120" placeholder="New cause — work deadline, kids, poor sleep…" aria-label="What's causing it" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" />
            <ul class="checkin-cause-suggest" role="listbox" hidden></ul>
          </div>
          <button type="button" class="checkin-cause-add">Add</button>
        </div>
        <input type="text" class="checkin-note" maxlength="500" placeholder="A few words (optional)" value="${escHtml(editable.note || "")}" />
      </div>`;
    details = { html: details, shown };
  }

  const timeline = todays.filter((c) => c !== editable).map((c) => {
    const causes = (c.causes || []).length ? `← ${(c.causes || []).map(escHtml).join(", ")}` : "";
    const extra = [causes, c.note ? escHtml(c.note) : ""].filter(Boolean).join(" — ");
    return `<li class="checkin-entry" data-id="${c.id}">
      <span class="checkin-entry-time">${checkinTime(c.checked_at)}</span>
      <span class="checkin-entry-mood mood-${c.mood}">${checkinFeelingText(c)}</span>
      ${extra ? `<span class="checkin-entry-extra">${extra}</span>` : ""}
      <button type="button" class="checkin-entry-delete" aria-label="Delete check-in">&times;</button>
    </li>`;
  }).join("");

  const avgs = checkinDayAverages();
  const days = [];
  for (let i = CHECKIN_DAYS - 1; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const ds = toLocalDateStr(d);
    const day = avgs.get(ds);
    const m = day && checkinMood(day.avg);
    const dayRows = all.filter((c) => c.log_date === ds);
    const feelings = [...new Set(dayRows.flatMap((c) => c.feelings || []))];
    const causes = [...new Set(dayRows.flatMap((c) => c.causes || []))];
    const label = d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
    const desc = day ? (feelings.length ? feelings.join(", ") : m.label) + ` (${day.n} check-in${day.n === 1 ? "" : "s"})` : "no check-ins";
    days.push(`<div class="consumption-day${ds === todayStr ? " is-today" : ""}" title="${escHtml(`${label}: ${desc}${causes.length ? " — " + causes.join(", ") : ""}`)}">
      <span class="consumption-dot${m ? " mood-" + m.v : ""}"></span>
      <span class="consumption-day-name">${d.toLocaleDateString(undefined, { weekday: "narrow" })}</span>
    </div>`);
  }
  const weekStart = (() => { const d = new Date(); d.setDate(d.getDate() - (CHECKIN_DAYS - 1)); return toLocalDateStr(d); })();
  const week = all.filter((c) => c.log_date >= weekStart);
  const weekFeelings = {};
  week.forEach((c) => (c.feelings || []).forEach((n) => { weekFeelings[n] = (weekFeelings[n] || 0) + 1; }));
  const topFeeling = Object.keys(weekFeelings).sort((a, b) => weekFeelings[b] - weekFeelings[a])[0];
  const summary = week.length
    ? `${week.length} check-in${week.length === 1 ? "" : "s"} this week${topFeeling ? ` · mostly ${checkinFeeling(topFeeling).emoji} ${escHtml(topFeeling)}` : ""}`
    : "No check-ins this week yet";

  el.innerHTML = `
    <div class="checkin-last hint">${latest ? `Last check-in ${checkinAgo(latest.checked_at)}` : "No check-ins yet"}</div>
    <div class="checkin-feelings">${feelingBtns}</div>
    ${details ? details.html : ""}
    ${timeline ? `<ul class="checkin-timeline">${timeline}</ul>` : ""}
    <div class="consumption-week">
      <div class="consumption-days">${days.join("")}</div>
      <span class="consumption-summary">${summary}</span>
    </div>`;

  el.querySelectorAll(".checkin-feeling").forEach((btn) => {
    btn.addEventListener("click", () => addCheckin(btn.dataset.feeling));
  });
  if (editable) {
    const box = el.querySelector(".checkin-details");
    box.querySelectorAll(".checkin-feeling-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const set = new Set(editable.feelings || []);
        set.has(btn.dataset.feeling) ? set.delete(btn.dataset.feeling) : set.add(btn.dataset.feeling);
        const feelings = CHECKIN_FEELINGS.map((f) => f.name).filter((n) => set.has(n));
        if (!feelings.length) return; // a check-in keeps at least one feeling; delete it instead
        updateCheckin(editable, { feelings, mood: feelingsMood(feelings) });
      });
    });
    box.querySelectorAll(".disruption-chip button").forEach((btn) => {
      btn.addEventListener("click", () => removeCheckinCause(editable, editable.causes[Number(btn.closest(".disruption-chip").dataset.index)]));
    });
    box.querySelectorAll(".disruption-suggestion-chip").forEach((btn) => {
      btn.addEventListener("click", () => addCheckinCause(editable, details.shown[Number(btn.dataset.index)].label));
    });
    box.querySelector(".disruption-suggestion-more")?.addEventListener("click", (e) => {
      checkinCausesShowAll = e.currentTarget.dataset.more === "1";
      renderTodayCheckins(todayStr);
    });
    const causeInput = box.querySelector(".checkin-cause-input");
    const addCause = (v) => { v = v.trim(); if (v) { causeInput.value = ""; causeInput.blur(); addCheckinCause(editable, v); } };
    const typeahead = setupCauseTypeahead(causeInput, box.querySelector(".checkin-cause-suggest"), () => {
      const mine = new Set((editable.causes || []).map(causeKey));
      return allCheckinCauses().filter((e) => !mine.has(causeKey(e.label)));
    }, addCause);
    box.querySelector(".checkin-cause-add").addEventListener("click", () => addCause(typeahead.pick() ?? causeInput.value));

    const note = box.querySelector(".checkin-note");
    const save = () => { clearTimeout(checkinNoteTimer); const v = note.value.trim() || null; if (v !== (editable.note || null)) updateCheckin(editable, { note: v }, true); };
    note.addEventListener("input", () => { clearTimeout(checkinNoteTimer); checkinNoteTimer = setTimeout(save, 800); });
    note.addEventListener("blur", save);
    note.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); note.blur(); } });
  }
  el.querySelectorAll(".checkin-entry-delete").forEach((btn) => {
    btn.addEventListener("click", () => deleteCheckin(Number(btn.closest(".checkin-entry").dataset.id)));
  });
}

// Type-ahead for the cause box: as you type, saved causes containing the text drop down
// (starts-with matches first, then most used) with the match highlighted. Arrow keys move,
// Enter/Tab or a click picks; Enter with nothing highlighted adds exactly what was typed.
const CAUSE_SUGGEST_MAX = 8;
function setupCauseTypeahead(input, list, getCauses, onPick) {
  let matches = [];
  let active = -1;
  const close = () => { list.hidden = true; list.innerHTML = ""; matches = []; active = -1; input.setAttribute("aria-expanded", "false"); };
  const paint = () => list.querySelectorAll("li").forEach((li, i) => li.classList.toggle("active", i === active));
  const highlight = (label, q) => {
    const i = label.toLowerCase().indexOf(q);
    return escHtml(label.slice(0, i)) + `<mark>${escHtml(label.slice(i, i + q.length))}</mark>` + escHtml(label.slice(i + q.length));
  };
  const open = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { close(); return; }
    matches = getCauses()
      .filter((e) => e.label.toLowerCase().includes(q))
      .sort((a, b) => (b.label.toLowerCase().startsWith(q) - a.label.toLowerCase().startsWith(q)) || b.count - a.count)
      .slice(0, CAUSE_SUGGEST_MAX);
    if (!matches.length) { close(); return; }
    // Highlight the first match only when it's an exact hit, so Enter still adds new text as typed.
    active = matches[0].label.toLowerCase() === q ? 0 : -1;
    list.innerHTML = matches.map((e, i) => `<li role="option" data-index="${i}"><span>${highlight(e.label, q)}</span><span class="hint">${e.count}×</span></li>`).join("");
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    paint();
  };
  input.addEventListener("input", open);
  input.addEventListener("focus", open);
  input.addEventListener("blur", () => setTimeout(close, 120));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && matches.length) { e.preventDefault(); active = (active + 1) % matches.length; paint(); }
    else if (e.key === "ArrowUp" && matches.length) { e.preventDefault(); active = active <= 0 ? matches.length - 1 : active - 1; paint(); }
    else if (e.key === "Escape" && !list.hidden) { e.preventDefault(); close(); }
    else if ((e.key === "Tab" && active >= 0) || e.key === "Enter") {
      e.preventDefault();
      const v = active >= 0 ? matches[active].label : input.value;
      close();
      onPick(v);
    }
  });
  // mousedown (not click) so the pick lands before the input's blur closes the list.
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    e.preventDefault();
    const v = matches[Number(li.dataset.index)].label;
    close();
    onPick(v);
  });
  return { pick: () => (active >= 0 && !list.hidden ? matches[active].label : null) };
}

async function addCheckin(feeling) {
  const todayStr = todayLocalStr();
  const { data, error } = await sb.from("checkins")
    .insert({ feelings: [feeling], mood: checkinFeeling(feeling).v, log_date: todayStr, checked_at: new Date().toISOString() })
    .select().single();
  if (error) { alert("Failed to save check-in: " + error.message); return; }
  todayData.checkins = (todayData.checkins || []).concat(data);
  renderTodayCheckins(todayStr);
  renderTodayCheckinPatterns();
}

async function updateCheckin(row, patch, quiet) {
  const { error } = await sb.from("checkins").update(patch).eq("id", row.id);
  if (error) { alert("Failed to save check-in: " + error.message); return false; }
  Object.assign(row, patch);
  if (!quiet) renderTodayCheckins(todayLocalStr());
  renderTodayCheckinPatterns();
  return true;
}

async function addCheckinCause(row, typed) {
  const causes = row.causes || [];
  if (causes.some((c) => causeKey(c) === causeKey(typed))) return;
  // Typed text that matches a saved cause reuses its spelling, so patterns group cleanly.
  const saved = allCheckinCauses().find((e) => causeKey(e.label) === causeKey(typed));
  const cause = saved ? saved.label : typed.trim();
  if (!(await updateCheckin(row, { causes: causes.concat(cause) }))) return;
  // Mirror to the day's tags (Habits → What's Getting In The Way).
  if (!todayData.disruptions.some((d) => d.log_date === row.log_date && causeKey(d.cause) === causeKey(cause))) {
    const { data, error } = await sb.from("rule_of_life_disruptions").insert({ log_date: row.log_date, cause }).select("id, log_date, cause").single();
    if (!error && data) { todayData.disruptions.push(data); refreshHabitsTrends(); }
  }
}

async function removeCheckinCause(row, cause) {
  if (!(await updateCheckin(row, { causes: (row.causes || []).filter((c) => c !== cause) }))) return;
  await unmirrorCause(row.log_date, cause, row.id);
}

// Drop the day-level tag once no other check-in that day still names the cause.
async function unmirrorCause(logDate, cause, exceptId) {
  const stillUsed = (todayData.checkins || []).some((c) => c.id !== exceptId && c.log_date === logDate && (c.causes || []).some((x) => causeKey(x) === causeKey(cause)));
  if (stillUsed) return;
  const ids = todayData.disruptions.filter((d) => d.log_date === logDate && causeKey(d.cause) === causeKey(cause)).map((d) => d.id);
  if (!ids.length) return;
  const { error } = await sb.from("rule_of_life_disruptions").delete().in("id", ids);
  if (error) return;
  todayData.disruptions = todayData.disruptions.filter((d) => !ids.includes(d.id));
  refreshHabitsTrends();
}

function refreshHabitsTrends() {
  if (typeof spiritualLoaded !== "undefined" && spiritualLoaded) loadSpiritualData();
}

async function deleteCheckin(id) {
  if (!confirm("Delete this check-in?")) return;
  const row = (todayData.checkins || []).find((c) => c.id === id);
  const { error } = await sb.from("checkins").delete().eq("id", id);
  if (error) { alert("Failed to delete: " + error.message); return; }
  todayData.checkins = (todayData.checkins || []).filter((c) => c.id !== id);
  if (row) for (const cause of row.causes || []) await unmirrorCause(row.log_date, cause, id);
  renderTodayCheckins(todayLocalStr());
  renderTodayCheckinPatterns();
}

// ---------- check-in patterns (causes × feelings) ----------
// For each cause, which feelings tend to come with it and how those check-ins went on the
// 1–5 scale. Older check-ins with no causes of their own borrow that day's tags.
const PATTERN_MIN_CHECKINS = 3; // check-ins with a cause before showing anything
const PATTERN_MIN_TAG = 2; // a cause needs this many check-ins to get a row
const PATTERN_ROWS = 6;
const PATTERN_GAP = 0.5; // how far from the overall average (on the 1–5 scale) to flag a cause

function renderTodayCheckinPatterns() {
  const el = document.getElementById("todayCheckinPatterns");
  if (!el || !todayData) return;
  const checkins = todayData.checkins || [];

  const dayTags = new Map();
  todayData.disruptions.forEach((d) => {
    if (!dayTags.has(d.log_date)) dayTags.set(d.log_date, []);
    dayTags.get(d.log_date).push(d.cause);
  });
  const labels = new Map(allCheckinCauses().map((e) => [causeKey(e.label), e.label]));

  const causes = new Map(); // key -> { label, rows: [checkin] }
  let tagged = 0;
  checkins.forEach((c) => {
    const own = c.causes || [];
    const list = own.length ? own : (dayTags.get(c.log_date) || []);
    const keys = [...new Set(list.map(causeKey))];
    if (keys.length) tagged++;
    keys.forEach((k) => {
      if (!causes.has(k)) causes.set(k, { label: labels.get(k) || k, rows: [] });
      causes.get(k).rows.push(c);
    });
  });

  if (tagged < PATTERN_MIN_CHECKINS) {
    el.innerHTML = `<div class="checkin-patterns-empty">📈 Patterns show up here once ${PATTERN_MIN_CHECKINS} check-ins have a cause
      <span class="hint">(${tagged} so far)</span>.</div>`;
    return;
  }

  const baseline = checkins.reduce((t, c) => t + c.mood, 0) / checkins.length;

  const rows = [...causes.values()].map((t) => {
    const counts = Object.fromEntries(CHECKIN_MOODS.map((m) => [m.v, t.rows.filter((c) => c.mood === m.v).length]));
    const fc = {};
    t.rows.forEach((c) => (c.feelings || []).forEach((n) => { fc[n] = (fc[n] || 0) + 1; }));
    const top = Object.keys(fc).sort((a, b) => fc[b] - fc[a]).slice(0, 3);
    return { label: t.label, n: t.rows.length, counts, top, avg: t.rows.reduce((s, c) => s + c.mood, 0) / t.rows.length };
  }).filter((r) => r.n >= PATTERN_MIN_TAG)
    .sort((a, b) => a.avg - b.avg || b.n - a.n)
    .slice(0, PATTERN_ROWS);

  const flag = (r) => r.avg <= baseline - PATTERN_GAP ? `<span class="pattern-flag up">weighs on you</span>`
    : r.avg >= baseline + PATTERN_GAP ? `<span class="pattern-flag down">lifts you</span>` : "";
  const low = rows.find((r) => r.avg <= baseline - PATTERN_GAP && r.top.length);
  const teaser = low ? `“${escHtml(low.label)}” usually comes with ${escHtml(low.top[0].toLowerCase())}` : `${tagged} check-ins with a cause so far`;

  const body = rows.length ? rows.map((r) => `
    <div class="pattern-row">
      <div class="pattern-label">${escHtml(r.label)} ${flag(r)}
        ${r.top.length ? `<div class="pattern-feelings">${r.top.map((n) => `${checkinFeeling(n).emoji} ${escHtml(n)}`).join(" · ")}</div>` : ""}
      </div>
      <div class="pattern-bar" title="${CHECKIN_MOODS.map((m) => `${m.label}: ${r.counts[m.v]}`).join(" · ")}">
        ${CHECKIN_MOODS.map((m) => r.counts[m.v] ? `<span class="consumption-dot mood-${m.v}" style="flex:${r.counts[m.v]}"></span>` : "").join("")}
      </div>
      <div class="pattern-count">${r.n}×</div>
    </div>`).join("")
    : `<div class="hint">No cause has ${PATTERN_MIN_TAG}+ check-ins yet.</div>`;

  const wasOpen = el.querySelector("details")?.open;
  el.innerHTML = `
    <details class="checkin-patterns"${wasOpen ? " open" : ""}>
      <summary><span>📈 Patterns</span> <span class="hint">${teaser}</span></summary>
      <div class="pattern-baseline">What each cause tends to bring up, and how those moments felt (red = hard, green = good).</div>
      ${body}
    </details>`;
}

// ---------- alerts ----------
// Rows in `alerts` are written by Claude (or anything else) when it finds something that
// needs doing. Today shows the ones due today, overdue or undated (collapsible); recently done ones sit
// behind a toggle so a mis-tap can be undone.
const ALERT_PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };
const ALERT_PRIORITY_TONE = { urgent: "urgent", high: "warn", normal: "info", low: "low" };
let todayShowDoneAlerts = false;
let todayAlertsCollapsed = localStorage.getItem("today:alertsCollapsed") === "1";

// Due today, open and overdue, or no date at all (= show now, until done). Undated ones
// finished today stay for Undo. Future ones wait in GSD → Alerts.
function alertShowsOnToday(a, todayStr) {
  if (!a.due_date) return !a.done_at || toLocalDateStr(new Date(a.done_at)) === todayStr;
  return a.due_date === todayStr || (!a.done_at && a.due_date < todayStr);
}

function alertAgo(ts) {
  const mins = Math.round((Date.now() - new Date(ts)) / 60000);
  if (mins < 60) return mins <= 1 ? "just now" : `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}

function alertDueLabel(due) {
  if (!due) return "";
  const diff = Math.round((new Date(due + "T00:00") - new Date(todayLocalStr() + "T00:00")) / 86400000);
  if (diff < 0) return { text: `due ${-diff === 1 ? "yesterday" : `${-diff}d ago`}`, late: true };
  if (diff === 0) return { text: "due today", late: true };
  if (diff === 1) return { text: "due tomorrow", late: false };
  return { text: `due ${new Date(due + "T00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`, late: false };
}

function alertItemHtml(a) {
  const tone = ALERT_PRIORITY_TONE[a.priority] || "info";
  const due = alertDueLabel(a.due_date);
  const link = alertLinkHtml(a);
  const meta = [
    a.category ? escHtml(a.category) : "",
    due ? `<span class="${due.late ? "alert-late" : ""}">${due.text}</span>` : "",
    `${a.source === "claude" ? "from Claude" : escHtml(a.source)} · ${alertAgo(a.created_at)}`,
  ].filter(Boolean).join(" · ");
  if (a.done_at) {
    return `<div class="alert-item alert-done">
      <div class="alert-body"><div class="alert-title">${escHtml(a.title)}</div>
        <div class="alert-meta">done ${alertAgo(a.done_at)}</div></div>
      <button type="button" class="alert-undo" data-alert-undo="${a.id}">Undo</button>
    </div>`;
  }
  return `<div class="alert-item headline-${tone}">
    <div class="alert-body">
      <div class="alert-title">${escHtml(a.title)}</div>
      ${a.detail ? `<div class="alert-detail">${escHtml(a.detail)}</div>` : ""}
      <div class="alert-meta">${meta}${link ? ` · ${link}` : ""}</div>
    </div>
    <button type="button" class="alert-done-btn" data-alert-done="${a.id}" title="Mark done">✓ Done</button>
  </div>`;
}

function renderTodayAlerts() {
  const el = document.getElementById("todayAlerts");
  if (!el || !todayData) return;
  const open = todayData.alerts.filter((a) => !a.done_at).sort((a, b) =>
    (ALERT_PRIORITY_RANK[a.priority] ?? 2) - (ALERT_PRIORITY_RANK[b.priority] ?? 2) ||
    (a.due_date || "9999").localeCompare(b.due_date || "9999") ||
    new Date(b.created_at) - new Date(a.created_at));
  const done = todayData.alerts.filter((a) => a.done_at).sort((a, b) => new Date(b.done_at) - new Date(a.done_at));
  if (!open.length && !done.length) { el.classList.add("hidden"); el.innerHTML = ""; return; }
  el.classList.remove("hidden");
  el.innerHTML = `
    <button type="button" class="today-headlines-title today-alerts-head" id="todayAlertsCollapse" aria-expanded="${!todayAlertsCollapsed}">
      <span class="today-alerts-caret">${todayAlertsCollapsed ? "▸" : "▾"}</span> Alerts <span class="hint">to do today${open.some((a) => a.due_date < todayLocalStr()) ? " & overdue" : ""}</span> ${open.length ? `<span class="today-count">${open.length} open</span>` : ""}
    </button>
    ${todayAlertsCollapsed ? "" : `
    ${open.length ? `<div class="alert-list">${open.map(alertItemHtml).join("")}</div>`
      : `<div class="today-allclear">✓ All alerts handled.</div>`}
    ${done.length ? `
      <button type="button" class="today-toggle" id="todayAlertsDoneToggle">${todayShowDoneAlerts ? "Hide" : "Show"} recently done (${done.length})</button>
      ${todayShowDoneAlerts ? `<div class="alert-list">${done.map(alertItemHtml).join("")}</div>` : ""}` : ""}`}
  `;
  document.getElementById("todayAlertsCollapse").addEventListener("click", () => {
    todayAlertsCollapsed = !todayAlertsCollapsed;
    localStorage.setItem("today:alertsCollapsed", todayAlertsCollapsed ? "1" : "0");
    renderTodayAlerts();
  });
  el.querySelectorAll("[data-alert-done]").forEach((btn) =>
    btn.addEventListener("click", () => setAlertDone(Number(btn.dataset.alertDone), true)));
  el.querySelectorAll("[data-alert-undo]").forEach((btn) =>
    btn.addEventListener("click", () => setAlertDone(Number(btn.dataset.alertUndo), false)));
  document.getElementById("todayAlertsDoneToggle")?.addEventListener("click", () => {
    todayShowDoneAlerts = !todayShowDoneAlerts;
    renderTodayAlerts();
  });
}

async function setAlertDone(id, done) {
  const a = todayData?.alerts.find((x) => x.id === id);
  if (!a) return;
  const prev = a.done_at;
  a.done_at = done ? new Date().toISOString() : null;
  renderTodayAlerts();
  const { error } = await sb.from("alerts").update({ done_at: a.done_at }).eq("id", id);
  if (error) {
    a.done_at = prev;
    renderTodayAlerts();
    alert("Couldn't update alert: " + error.message);
    return;
  }
  if (typeof alertsLoadedOnce !== "undefined" && alertsLoadedOnce) loadAlertsData();
}
