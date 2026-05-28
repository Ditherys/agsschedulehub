// ─── ScheduleHub — app.js ─────────────────────────────────────────────────────

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ─── Mini toast (transient, non-blocking) ─────────────────────────────────────
let _miniToastTimer = null;
function showMiniToast(message, kind = "ok") {
  let toast = document.getElementById("miniToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "miniToast";
    toast.className = "mini-toast";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.classList.remove("mini-toast-ok", "mini-toast-err");
  toast.classList.add(kind === "err" ? "mini-toast-err" : "mini-toast-ok");
  toast.classList.add("is-visible");
  clearTimeout(_miniToastTimer);
  _miniToastTimer = setTimeout(() => toast.classList.remove("is-visible"), 1800);
}

// ─── API endpoints ────────────────────────────────────────────────────────────
const SCHEDULE_API = "/api/schedule";
const BREAKS_API   = "/api/breaks";
const VL_API       = "/api/vl";

// ─── App state ────────────────────────────────────────────────────────────────
const state = {
  activeType:          "shifts",   // "shifts" | "breaks"
  scheduleData:        null,
  breaksData:          null,
  scheduleLoaded:      false,
  breaksLoaded:        false,
  scheduleMonth:       -1,
  scheduleView:        "monthly",
  scheduleTeam:        "all",
  scheduleSearch:      "",
  scheduleWeekStart:   null,
  cardDayIdx:          -1,
  dayOffCollapsed:     true,
  scheduleShiftFilter: "",            // "" | "am" | "mid" | "night" | "vl" | "off"
  scheduleDensity:     localStorage.getItem("scheduleDensity") || "comfortable", // "comfortable" | "compact"
  hasScrolledToToday:  false,
  vlData:              null,          // {entries: [{date, name}]}
  vlLoaded:            false,
};

// ─── Type-switcher helpers ────────────────────────────────────────────────────
function getActiveData() {
  return state.activeType === "shifts" ? state.scheduleData : state.breaksData;
}
function isActiveLoaded() {
  return state.activeType === "shifts" ? state.scheduleLoaded : state.breaksLoaded;
}
function setActiveLoaded(v) {
  if (state.activeType === "shifts") state.scheduleLoaded = v;
  else                               state.breaksLoaded   = v;
}
function setActiveData(d) {
  if (state.activeType === "shifts") state.scheduleData = d;
  else                               state.breaksData   = d;
}
function getActiveApiUrl() {
  return state.activeType === "shifts" ? SCHEDULE_API : BREAKS_API;
}

// ─── Eastern Time "today" helper ─────────────────────────────────────────────
// Returns a plain Date whose .getFullYear() / .getMonth() / .getDate() / .getDay()
// all reflect the current date in America/New_York (handles DST automatically).
// Use this everywhere "today" is needed so the calendar follows ET, not PHT.
function etToday() {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(new Date());
  const y = parseInt(parts.find((p) => p.type === "year").value,  10);
  const m = parseInt(parts.find((p) => p.type === "month").value, 10) - 1; // 0-indexed
  const d = parseInt(parts.find((p) => p.type === "day").value,   10);
  return new Date(y, m, d);
}

// ─── Schedule constants ───────────────────────────────────────────────────────
const SCHED_MONTH_NAMES = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const SCHED_MONTH_FULL  = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const SCHED_DAY_FULL    = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const SCHED_DAY_SHORT   = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"];

// Parse "1-Jan", "15-Feb" etc. → month index 0–11
function schedMonthFromDateStr(dateStr) {
  if (!dateStr) return -1;
  const parts = String(dateStr).split("-");
  if (parts.length < 2) return -1;
  const abbr = parts[1].trim().slice(0, 3).toLowerCase();
  return SCHED_MONTH_NAMES.findIndex((m) => m.toLowerCase() === abbr);
}

function schedAvailableMonths(dates) {
  const seen = new Set();
  for (const d of dates) {
    const m = schedMonthFromDateStr(d);
    if (m >= 0) seen.add(m);
  }
  return [...seen].sort((a, b) => a - b);
}

function scheduleShowStatus(msg, type = "info") {
  const el = document.getElementById("scheduleSaveStatus");
  if (!el) return;
  clearTimeout(el._hideTimer);
  if (!msg) { el.classList.add("hidden"); return; }
  el.textContent = msg;
  el.className = `schedule-save-status schedule-save-${type}`;
  el.classList.remove("hidden");
  if (type === "ok") {
    // P5: brief pulse animation on successful save
    el.classList.add("is-ok");
    setTimeout(() => el.classList.remove("is-ok"), 900);
    el._hideTimer = setTimeout(() => el.classList.add("hidden"), 3000);
  }
}

// ─── Data loading ─────────────────────────────────────────────────────────────
async function loadVLData() {
  try {
    const res  = await fetch(VL_API);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.vlData   = data;
    state.vlLoaded = true;
    console.log(`[VL API] Loaded ${data.entries?.length ?? 0} entries`);
  } catch (e) {
    console.error("[VL load error]", e.message);
    state.vlData   = { entries: [] };
    state.vlLoaded = true;
  }
}

async function loadActiveSchedule() {
  scheduleShowStatus("Loading…", "info");
  try {
    const res  = await fetch(getActiveApiUrl());
    const data = await res.json();
    console.log(`[${state.activeType} API]`, res.status, JSON.stringify(data).slice(0, 300));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setActiveData(data);
    setActiveLoaded(true);
    if (state.scheduleMonth === -1) {
      const curMonth  = etToday().getMonth();
      const available = schedAvailableMonths(data.dates || []);
      state.scheduleMonth = available.includes(curMonth) ? curMonth : (available[0] ?? 0);
    }
    scheduleShowStatus("", "info");
  } catch (e) {
    console.error(`[${state.activeType} load error]`, e.message);
    scheduleShowStatus("Error: " + e.message, "err");
    setActiveData(null);
    setActiveLoaded(false);
  }
}

// ─── Common helpers ───────────────────────────────────────────────────────────
function schedShiftType(val) {
  if (!val || !String(val).trim()) return "empty";
  const v = String(val).trim().toUpperCase();
  if (v === "OFF") return "off";
  if (v === "VL")  return "vl";
  const match = v.match(/^(\d{1,2})(AM|PM)/);
  if (!match) return "shift";
  let hour = parseInt(match[1], 10);
  if (match[2] === "PM" && hour !== 12) hour += 12;
  if (match[2] === "AM" && hour === 12) hour = 0;
  if (hour >= 18 || hour < 6) return "night";
  if (hour >= 9)               return "mid";
  return "am";
}
function schedShiftClass(val) { return `sched-${schedShiftType(val)}`; }

// Parse a break/lunch cell value into individual time segments
function parseBLTimes(value) {
  if (!value) return [];
  const v = String(value).trim();
  const up = v.toUpperCase();
  if (up === "OFF" || up === "VL" || up === "N/A" || up === "-") return [];
  // Newline-separated (Alt+Enter in Sheets)
  if (v.includes("\n")) return v.split("\n").map(s => s.trim()).filter(Boolean);
  // Slash-separated but not a time range like "8:00 AM - 8:15 AM"
  const slashParts = v.split("/").map(s => s.trim()).filter(Boolean);
  if (slashParts.length > 1) return slashParts;
  // Pipe-separated
  const pipeParts = v.split("|").map(s => s.trim()).filter(Boolean);
  if (pipeParts.length > 1) return pipeParts;
  // Semicolon-separated
  const semiParts = v.split(";").map(s => s.trim()).filter(Boolean);
  if (semiParts.length > 1) return semiParts;
  return [v];
}

// ─── Break/Lunch utility helpers ─────────────────────────────────────────────

// Parse "9:00 PM - 9:15 PM" → "15 min"  |  "12:00 AM - 1:00 AM" → "1 hr"
function parseDuration(timeRange) {
  if (!timeRange) return "";
  const m = String(timeRange).match(
    /(\d{1,2}):(\d{2})\s*(AM|PM)\s*[-–]\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i
  );
  if (!m) return "";
  let h1 = parseInt(m[1], 10), mm1 = parseInt(m[2], 10), p1 = m[3].toUpperCase();
  let h2 = parseInt(m[4], 10), mm2 = parseInt(m[5], 10), p2 = m[6].toUpperCase();
  if (p1 === "PM" && h1 !== 12) h1 += 12;
  if (p1 === "AM" && h1 === 12) h1 = 0;
  if (p2 === "PM" && h2 !== 12) h2 += 12;
  if (p2 === "AM" && h2 === 12) h2 = 0;
  let mins = (h2 * 60 + mm2) - (h1 * 60 + mm1);
  if (mins < 0) mins += 24 * 60;
  if (mins <= 0) return "";
  if (mins % 60 === 0) return `${mins / 60} hr`;
  if (mins >= 60)      return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  return `${mins} min`;
}

// Return escaped HTML with <mark class="search-hl"> around the matched query substring
function highlightMatch(text, query) {
  const safe = escapeHtml(text);
  if (!query) return safe;
  const q = query.trim().toLowerCase();
  if (!q) return safe;
  const idx = text.toLowerCase().indexOf(q);
  if (idx < 0) return safe;
  return escapeHtml(text.slice(0, idx)) +
    `<mark class="search-hl">${escapeHtml(text.slice(idx, idx + q.length))}</mark>` +
    escapeHtml(text.slice(idx + q.length));
}

// Classify a shift-line string ("8:00 PM - 5:00 AM") → "am" | "mid" | "night" | ""
function shiftTypeFromLine(shiftLine) {
  if (!shiftLine) return "";
  const m = String(shiftLine).match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (!m) return "";
  let h = parseInt(m[1], 10);
  const p = m[3].toUpperCase();
  if (p === "PM" && h !== 12) h += 12;
  if (p === "AM" && h === 12) h = 0;
  if (h >= 18 || h < 6) return "night";
  if (h >= 9)            return "mid";
  return "am";
}

// ─── Team logos ───────────────────────────────────────────────────────────────
const TEAM_LOGOS = {
  banyan:   "/banyan.webp",
  legacy:   "/legacy.svg",
  takahami: "/takahami.png",
};
function teamLogoHtml(team, cssClass = "card-team-logo") {
  const key = String(team).toLowerCase();
  const src = TEAM_LOGOS[key];
  if (!src) return `<span class="agent-team-badge agent-team-${escapeHtml(key)}">${escapeHtml(team.toUpperCase())}</span>`;
  return `<img class="${cssClass}" src="${src}" alt="${escapeHtml(team)}" loading="lazy" />`;
}

// Check if the current clock time falls inside a time-range string (handles overnight).
// NOTE: no calendar-day awareness — use isShiftActiveNow for the ON SHIFT badge.
function isInTimeRange(timeRange) {
  if (!timeRange) return false;
  const m = String(timeRange).match(
    /(\d{1,2}):(\d{2})\s*(AM|PM)\s*[-–]\s*(\d{1,2}):(\d{2})\s*(AM|PM)/i
  );
  if (!m) return false;
  function toMins(h, min, ap) {
    let hr = parseInt(h, 10);
    if (ap.toUpperCase() === "PM" && hr !== 12) hr += 12;
    if (ap.toUpperCase() === "AM" && hr === 12) hr = 0;
    return hr * 60 + parseInt(min, 10);
  }
  const start = toMins(m[1], m[2], m[3]);
  let end = toMins(m[4], m[5], m[6]);
  if (end <= start) end += 24 * 60;          // overnight (e.g. 9 PM – 6 AM)
  const now = new Date();
  let nowMins = now.getHours() * 60 + now.getMinutes();
  if (nowMins < start) nowMins += 24 * 60;   // we might be in the "after midnight" segment
  return nowMins >= start && nowMins < end;
}

// Extract the end time from a time-range string (e.g. "11:30 PM - 11:45 PM" → "11:45 PM")
function extractEndTime(timeRange) {
  const m = String(timeRange).match(/[-–]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i);
  if (!m) return "";
  return `${m[1]}:${m[2] || "00"} ${m[3].toUpperCase()}`;
}

// Day-aware shift check — prevents night shifts from showing ON SHIFT on the wrong day.
// shiftDayName: the weekday name the shift STARTS on ("Monday", "Tuesday", etc.)
// timeRange:    shift time string e.g. "9:00 PM – 6:00 AM"
function isShiftActiveNow(shiftDayName, timeRange) {
  if (!shiftDayName || !timeRange) return false;
  const m = String(timeRange).match(
    /(\d{1,2})(?::(\d{2}))?\s*(AM|PM)\s*[-–]\s*(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i
  );
  if (!m) return false;
  function toMins(h, min, ap) {
    let hr = parseInt(h, 10);
    if (ap.toUpperCase() === "PM" && hr !== 12) hr += 12;
    if (ap.toUpperCase() === "AM" && hr === 12) hr = 0;
    return hr * 60 + (min ? parseInt(min, 10) : 0);
  }
  const startMins = toMins(m[1], m[2], m[3]);
  const endMins   = toMins(m[4], m[5], m[6]);
  const now        = new Date();
  const nowMins    = now.getHours() * 60 + now.getMinutes();
  // Use LOCAL day-of-week (PHT) — shift times in the schedule are PHT,
  // so nowMins (local) and todayIdx must be in the same timezone.
  const todayIdx   = now.getDay();
  const shiftIdx   = SCHED_DAY_FULL.findIndex(
    (d) => d.toLowerCase() === String(shiftDayName).toLowerCase()
  );
  if (shiftIdx === -1) return false;
  // dayDiff: how many calendar days ago did this shift start?
  // 0 = shift started today, 1 = shift started yesterday, etc.
  const dayDiff = (todayIdx - shiftIdx + 7) % 7;

  if (endMins > startMins) {
    // Regular same-day shift (e.g. 6 AM – 3 PM): active only on its start day
    return dayDiff === 0 && nowMins >= startMins && nowMins < endMins;
  } else {
    // Overnight shift (e.g. 9 PM – 6 AM): spans two calendar days
    if (dayDiff === 0) return nowMins >= startMins;  // evening portion on start day
    if (dayDiff === 1) return nowMins < endMins;     // morning tail on the following day
    return false;
  }
}

// Group multiple API rows for the same agent (1st break row, lunch row, 2nd break row)
function groupAgentRows(agents) {
  const groups = new Map(); // name+team → [{rowLabel, values, sheetRow}]
  const order  = [];
  for (const a of agents) {
    const key = `${a.name}||${a.team}`;
    if (!groups.has(key)) {
      groups.set(key, { name: a.name, team: a.team, shiftLine: a.shiftLine || "", rows: [] });
      order.push(key);
    }
    groups.get(key).rows.push({ day: a.day || "", shiftLine: a.shiftLine || "", values: a.values, sheetRow: a.sheetRow });
  }
  return order.map(k => groups.get(k));
}

function schedFilteredAgents() {
  const agents = getActiveData()?.agents || [];
  const data   = getActiveData();
  const dates  = data?.dates || [];
  const team   = state.scheduleTeam;
  const q      = state.scheduleSearch.trim().toLowerCase();
  const sf     = state.scheduleShiftFilter;
  return agents.filter((a) => {
    if (team !== "all" && a.team.toLowerCase() !== team) return false;
    if (q && !a.name.toLowerCase().includes(q)) return false;
    if (sf && state.activeType === "shifts") {
      const month    = state.scheduleMonth;
      const hasMatch = dates.some((d, i) =>
        schedMonthFromDateStr(d) === month && schedShiftType(a.values[i] ?? "") === sf
      );
      if (!hasMatch) return false;
    }
    return true;
  });
}

function schedTodayColIndex() {
  const dates = getActiveData()?.dates || [];
  const today = etToday();
  const str   = `${today.getDate()}-${SCHED_MONTH_NAMES[today.getMonth()]}`;
  return dates.findIndex((d) => d === str);
}

function schedOnDeckCount(agents, todayIdx) {
  if (todayIdx < 0) return 0;
  return agents.filter((a) => {
    const v = String(a.values[todayIdx] || "").trim().toUpperCase();
    return v && v !== "OFF" && v !== "VL";
  }).length;
}

function schedWeekMonday(date) {
  const d   = new Date(date);
  const day = d.getDay();
  d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
  d.setHours(0, 0, 0, 0);
  return d;
}

// Build array of 7 days (Mon–Sun) for a week starting at ws
function buildWeekDays(ws, dates) {
  const weekDays = [];
  for (let d = 0; d < 7; d++) {
    const day   = new Date(ws);
    day.setDate(ws.getDate() + d);
    const dayNum = day.getDate();
    const monIdx = day.getMonth();
    const dayStr = `${dayNum}-${SCHED_MONTH_NAMES[monIdx]}`;
    const colIdx = (dates || []).findIndex((s) => s === dayStr);
    weekDays.push({
      day,
      dayStr,
      colIdx,
      dayName:  SCHED_DAY_FULL[day.getDay()],
      shortName: SCHED_DAY_SHORT[day.getDay()],
      date:      dayNum,
      monthName: SCHED_MONTH_FULL[monIdx].slice(0, 3),
    });
  }
  return weekDays;
}

// ─── Event wiring ─────────────────────────────────────────────────────────────
let _schedEvtsBound  = false;
let _schedSearchTimer = null;

function bindScheduleEvents() {
  if (_schedEvtsBound) return;
  _schedEvtsBound = true;

  const section = document.getElementById("scheduleSection");
  if (!section) return;

  section.addEventListener("click", (e) => {
    // Card day-tab click
    const dayTab = e.target.closest("[data-card-day-idx]");
    if (dayTab) {
      state.cardDayIdx = parseInt(dayTab.dataset.cardDayIdx, 10);
      renderSchedule();
      return;
    }

    const vBtn = e.target.closest(".sched-view-btn");
    if (vBtn) {
      // In Shifts mode buttons carry data-sched-view ("monthly"|"weekly"|"vl"),
      // in B&L mode they carry data-bl-view ("monthly"|"weekly"). Read whichever is present.
      const newView = vBtn.dataset.schedView || vBtn.dataset.blView;
      if (newView) { state.scheduleView = newView; renderSchedule(); }
      return;
    }

    const blViewBtn = e.target.closest(".bl-view-btn");
    if (blViewBtn && blViewBtn.dataset.blView) { state.scheduleView = blViewBtn.dataset.blView; renderSchedule(); return; }

    const tBtn = e.target.closest(".sched-team-btn");
    if (tBtn) { state.scheduleTeam = tBtn.dataset.schedTeam; renderSchedule(); return; }

    if (e.target.closest("#schedPrevBtn"))  { schedNav(-1); return; }
    if (e.target.closest("#schedNextBtn"))  { schedNav(+1); return; }
    if (e.target.closest("#schedTodayBtn")) { schedNavToday(); return; }

    if (e.target.closest("#schedRefreshBtn")) {
      const refreshBtn = document.getElementById("schedRefreshBtn");
      refreshBtn?.classList.add("is-refreshing");
      refreshBtn?.setAttribute("disabled", "true");
      setActiveLoaded(false);
      setActiveData(null);
      state.cardDayIdx = -1;
      state.vlLoaded   = false;   // force VL re-fetch on next VL Calendar view
      state.vlData     = null;
      // Also refresh the B&L widget data so the sidebar stays in sync
      state.breaksLoaded = false;
      state.breaksData   = null;
      Promise.all([
        loadActiveSchedule(),
        loadBreaksForWidget(),
      ]).then(() => {
        renderSchedule();
        updateOnShiftWidget();
        updateOnBreakWidget();
        updateTeamBtnCounts();
      }).finally(() => {
        const btn = document.getElementById("schedRefreshBtn");
        btn?.classList.remove("is-refreshing");
        btn?.removeAttribute("disabled");
      });
      return;
    }

    // Copy schedule button
    const copyBtn = e.target.closest(".card-copy-btn");
    if (copyBtn) {
      const text = decodeURIComponent(copyBtn.dataset.copy || "");
      const agentName = (text.split("\n")[0] || "").trim();
      navigator.clipboard.writeText(text).then(() => {
        copyBtn.classList.add("copied");
        copyBtn.textContent = "✓";
        setTimeout(() => { copyBtn.classList.remove("copied"); copyBtn.textContent = "⎘"; }, 1500);
        showMiniToast(`Copied ${agentName ? "“" + agentName + "”" : "schedule"}`);
      }).catch(() => showMiniToast("Copy failed", "err"));
      return;
    }

    // Day-off section collapse/expand toggle
    const offToggle = e.target.closest("[data-off-toggle]");
    if (offToggle) {
      state.dayOffCollapsed = !state.dayOffCollapsed;
      const grid  = document.getElementById("dayOffGrid");
      const arrow = offToggle.querySelector(".off-toggle-arrow");
      if (grid)  grid.classList.toggle("is-collapsed", state.dayOffCollapsed);
      if (arrow) arrow.classList.toggle("is-collapsed", state.dayOffCollapsed);
      return;
    }

    // Agent name quick-view (shifts only)
    const nameTd = e.target.closest("td.sched-name-clickable");
    if (nameTd && state.activeType === "shifts") {
      const agentName = nameTd.closest("tr")?.dataset.agentName;
      if (agentName) {
        const agentObj = getActiveData()?.agents?.find((a) => a.name === agentName);
        if (agentObj) showAgentQuickView(agentObj, nameTd);
      }
      return;
    }

    // Cell editing disabled — edits should be made directly in Google Sheets.
  });

  section.addEventListener("input", (e) => {
    if (e.target.id !== "schedSearchInput") return;
    clearTimeout(_schedSearchTimer);
    _schedSearchTimer = setTimeout(() => {
      state.scheduleSearch = e.target.value;
      renderSchedule();
    }, 200);
  });

  // ─── Focus cell: date-header column indicator ────────────────────────────────
  // Only the <th> cells in the header light up — not every cell in the column.
  let _hoverCol    = -1;
  let _scrolling   = false;
  let _scrollTimer = null;
  const content = document.getElementById("schedContent");

  function clearColHover() {
    content.querySelectorAll("thead th.sched-col-hover").forEach(el => el.classList.remove("sched-col-hover"));
    _hoverCol = -1;
  }

  content.addEventListener("mouseover", (e) => {
    if (_scrolling) return;   // ignore mouseover fired by content sliding under mouse during scroll

    const cell = e.target.closest(".sched-matrix td, .sched-matrix th");
    if (!cell) { clearColHover(); return; }

    // Determine the visual column index.
    // tbody/thead-row-1 cells: cellIndex maps directly (0 = Agent, 1+ = dates).
    // thead-row-2 (day names): cellIndex is offset by -1 because the Agent <th rowspan=2>
    //   is absent from this row, so cellIndex 0 here = visual column 1.
    let col = cell.cellIndex;
    if (cell.tagName === "TH" && cell.closest("thead tr:nth-child(2)")) col += 1;

    if (col === 0) { clearColHover(); return; }   // agent name column — no date header
    if (col === _hoverCol) return;                 // same column — nothing to do

    const table = cell.closest(".sched-matrix");
    if (!table) return;

    // Clear previous header highlights
    table.querySelectorAll("thead th.sched-col-hover").forEach(el => el.classList.remove("sched-col-hover"));
    _hoverCol = col;

    // Highlight the date-number header (thead row 1) — th:nth-child is 1-based
    table.querySelector(`thead tr:first-child > th:nth-child(${col + 1})`)?.classList.add("sched-col-hover");
    // Highlight the day-name header (thead row 2) — offset by -1 because no Agent th in this row
    table.querySelector(`thead tr:nth-child(2) > th:nth-child(${col})`)?.classList.add("sched-col-hover");
  });

  content.addEventListener("mouseleave", clearColHover);

  // When scrolling begins: clear the column indicator AND suppress mouseover events
  // for a short window so cells sliding under the mouse don't re-trigger it.
  // capture:true catches scroll on #schedContent and any descendant.
  document.addEventListener("scroll", () => {
    clearColHover();
    _scrolling = true;
    clearTimeout(_scrollTimer);
    _scrollTimer = setTimeout(() => { _scrolling = false; }, 200);
  }, { capture: true, passive: true });
}

function schedNav(dir) {
  if (state.scheduleView === "weekly" || state.activeType !== "shifts") {
    const ws = state.scheduleWeekStart || schedWeekMonday(etToday());
    ws.setDate(ws.getDate() + dir * 7);
    state.scheduleWeekStart = ws;
    if (state.activeType !== "shifts") state.cardDayIdx = -1; // auto-pick day in new week
  } else {
    const avail = schedAvailableMonths(getActiveData()?.dates || []);
    const idx   = avail.indexOf(state.scheduleMonth);
    const next  = avail[idx + dir];
    if (next !== undefined) state.scheduleMonth = next;
  }
  renderSchedule();
}

function schedNavToday() {
  const today = etToday();
  state.scheduleWeekStart  = schedWeekMonday(today);
  state.cardDayIdx         = -1;
  state.hasScrolledToToday = false;  // re-scroll to today column on next render
  if (state.activeType === "shifts") {
    const avail    = schedAvailableMonths(getActiveData()?.dates || []);
    const curMonth = today.getMonth();
    state.scheduleMonth = avail.includes(curMonth) ? curMonth : (avail[0] ?? 0);
  }
  renderSchedule();
}

// ─── Section entry point ──────────────────────────────────────────────────────
function renderScheduleSection() {
  bindScheduleEvents();
  if (!isActiveLoaded()) {
    const contentEl = document.getElementById("schedContent");
    const emptyEl   = document.getElementById("scheduleEmpty");
    if (emptyEl)   emptyEl.classList.add("hidden");
    if (contentEl) contentEl.innerHTML = renderSkeletonLoader();
    loadActiveSchedule().then(() => {
      if (!getActiveData()) {
        const msg = document.getElementById("scheduleSaveStatus")?.textContent || "Unknown error";
        if (contentEl) contentEl.innerHTML = `
          <div class="sched-error-state">
            <div class="sched-error-icon">⚠️</div>
            <p class="sched-error-msg">Failed to load schedule data from Google Sheets.<br><small>${escapeHtml(msg)}</small></p>
            <button class="sched-error-retry" id="schedRetryBtn" type="button">↻ Try Again</button>
          </div>`;
        document.getElementById("schedRetryBtn")?.addEventListener("click", () => {
          setActiveLoaded(false);
          renderScheduleSection();
        });
        return;
      }
      renderSchedule();
      updateOnShiftWidget();
      updateOnBreakWidget();
      updateTeamBtnCounts();
    });
  } else {
    renderSchedule();
    updateOnShiftWidget();
    updateOnBreakWidget();
    updateTeamBtnCounts();
  }
}

// ─── Dispatcher ───────────────────────────────────────────────────────────────
function hideBLDayHeader() {
  const el = document.getElementById("blDayHeader");
  if (el) { el.classList.add("hidden"); el.innerHTML = ""; }
}

function renderSchedule() {
  dismissUndoToast();   // clear any open undo toast — its td ref is about to become stale
  hideBLDayHeader();    // hide day-tabs bar by default; B&L daily view will re-show it
  const data    = getActiveData();
  const emptyEl = document.getElementById("scheduleEmpty");

  // Dynamic title
  const titleEl = document.getElementById("schedTitle");
  if (titleEl) {
    titleEl.textContent = state.activeType === "shifts" ? "Shift Schedule" : "Break & Lunch Schedule";
  }

  // Swap the topbar view-tabs to either Shifts modes or B&L modes based on activeType
  const viewTabs = document.querySelector(".sched-view-tabs");
  if (state.scheduleView === "vl" && state.activeType !== "shifts") state.scheduleView = "monthly";
  if (viewTabs) {
    if (state.activeType === "shifts") {
      // For B&L "weekly" leftover, fall back to monthly when switching to shifts
      if (state.scheduleView !== "monthly" && state.scheduleView !== "weekly" && state.scheduleView !== "vl") {
        state.scheduleView = "monthly";
      }
      viewTabs.innerHTML = `
        <button class="sched-view-btn${state.scheduleView === "monthly" ? " is-active" : ""}" data-sched-view="monthly" role="tab" aria-selected="${state.scheduleView === "monthly"}" type="button">Monthly</button>
        <button class="sched-view-btn${state.scheduleView === "weekly"  ? " is-active" : ""}" data-sched-view="weekly"  role="tab" aria-selected="${state.scheduleView === "weekly"}"  type="button">Weekly</button>
        <button class="sched-view-btn${state.scheduleView === "vl"      ? " is-active" : ""}" data-sched-view="vl"      role="tab" aria-selected="${state.scheduleView === "vl"}"      type="button">VL Calendar</button>`;
    } else {
      // B&L tab: scheduleView is repurposed as "monthly" = Daily and "weekly" = Weekly
      if (state.scheduleView === "vl") state.scheduleView = "monthly";
      viewTabs.innerHTML = `
        <button class="sched-view-btn${state.scheduleView === "monthly" ? " is-active" : ""}" data-bl-view="monthly" role="tab" aria-selected="${state.scheduleView === "monthly"}" type="button">Daily</button>
        <button class="sched-view-btn${state.scheduleView === "weekly"  ? " is-active" : ""}" data-bl-view="weekly"  role="tab" aria-selected="${state.scheduleView === "weekly"}"  type="button">Weekly</button>`;
    }
  }

  // ── Breaks / Lunches: card view ───────────────────────────────────────────
  if (state.activeType !== "shifts") {
    // Hide the sched-controls date nav (week nav is part of the card view header)
    const dateNav = document.querySelector(".sched-date-nav");
    if (dateNav) dateNav.style.display = "none";

    // Sync team filter + search
    document.querySelectorAll(".sched-team-btn").forEach((b) =>
      b.classList.toggle("is-active", b.dataset.schedTeam === state.scheduleTeam));
    const searchEl = document.getElementById("schedSearchInput");
    if (searchEl && searchEl.value !== state.scheduleSearch) searchEl.value = state.scheduleSearch;

    const contentEl = document.getElementById("schedContent");
    if (!data || !data.agents || !data.agents.length) {
      if (emptyEl) {
        const reason  = data?.error || (data ? "No data in the sheet." : "Could not load break schedule. Please refresh the page.");
        const apiUrl  = getActiveApiUrl();
        emptyEl.innerHTML = `${escapeHtml(reason)}<br><small>Open <a href="${apiUrl}" target="_blank">${apiUrl}</a> to see the raw response.</small>`;
        emptyEl.classList.remove("hidden");
      }
      if (contentEl) contentEl.innerHTML = "";
      return;
    }
    if (emptyEl) emptyEl.classList.add("hidden");
    if (state.scheduleView === "weekly") {
      renderBreakLunchWeeklyView(data);
    } else {
      renderBreakLunchDayView(data);
    }
    return;
  }

  // ── Shifts: restore date nav ──────────────────────────────────────────────
  const dateNav = document.querySelector(".sched-date-nav");
  if (dateNav) dateNav.style.display = "";

  // Sync chrome
  const agents   = schedFilteredAgents();
  const todayIdx = schedTodayColIndex();
  const onDeck   = schedOnDeckCount(agents, todayIdx);
  const countEl  = document.getElementById("schedAgentCount");
  const deckEl   = document.getElementById("schedOnDeck");
  const labelEl  = document.getElementById("schedPeriodLabel");

  if (countEl) countEl.textContent = `${agents.length} agent${agents.length !== 1 ? "s" : ""}`;
  if (deckEl) {
    if (onDeck > 0) { deckEl.textContent = `${onDeck} on deck today`; deckEl.classList.remove("hidden"); }
    else            { deckEl.classList.add("hidden"); }
  }
  document.querySelectorAll(".sched-team-btn").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.schedTeam === state.scheduleTeam));
  const searchEl = document.getElementById("schedSearchInput");
  if (searchEl && searchEl.value !== state.scheduleSearch) searchEl.value = state.scheduleSearch;

  if (!data || !data.agents || !data.agents.length) {
    if (emptyEl) {
      const reason = data?.error || (data ? "No schedule data in the sheet." : "Schedule data is currently unavailable.");
      emptyEl.innerHTML = `${escapeHtml(reason)}<br><small>Open <a href="${SCHEDULE_API}" target="_blank">${SCHEDULE_API}</a> in a new tab.</small>`;
      emptyEl.classList.remove("hidden");
    }
    if (labelEl) labelEl.textContent = "—";
    const contentEl = document.getElementById("schedContent");
    if (contentEl) contentEl.innerHTML = "";
    return;
  }
  if (emptyEl) emptyEl.classList.add("hidden");

  if (state.scheduleView === "weekly") {
    if (!state.scheduleWeekStart) state.scheduleWeekStart = schedWeekMonday(etToday());
    renderScheduleWeekly(agents, data, labelEl);
  } else if (state.scheduleView === "vl") {
    renderScheduleVLCal(agents, data, labelEl);
  } else {
    renderScheduleMonthly(agents, data, labelEl);
  }
}

// ─── Break / Lunch card view ──────────────────────────────────────────────────

function initCardDayIdx(data) {
  if (state.cardDayIdx >= 0) return;
  const dates = data.dates || [];
  // Try to land on today
  const today    = etToday();
  const todayStr = `${today.getDate()}-${SCHED_MONTH_NAMES[today.getMonth()]}`;
  const todayIdx = dates.findIndex((d) => d === todayStr);
  if (todayIdx >= 0) { state.cardDayIdx = todayIdx; return; }
  // Else first day in the current week that has data
  if (!state.scheduleWeekStart) state.scheduleWeekStart = schedWeekMonday(today);
  const weekDays = buildWeekDays(state.scheduleWeekStart, dates);
  const first = weekDays.find((d) => d.colIdx >= 0);
  if (first) { state.cardDayIdx = first.colIdx; return; }
  state.cardDayIdx = dates.length > 0 ? 0 : -1;
}

function renderBreakLunchDayView(data) {
  const DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
  const todayDayIdx = (() => { const d = etToday().getDay(); return d === 0 ? 6 : d - 1; })();

  if (state.cardDayIdx < 0) state.cardDayIdx = todayDayIdx;
  const selDayName = DAYS[state.cardDayIdx] || DAYS[0];
  const query = state.scheduleSearch.trim().toLowerCase();

  const dayTabsHtml = DAYS.map((dayName, idx) => {
    const isSelected = idx === state.cardDayIdx;
    const isToday    = idx === todayDayIdx;
    const cnt = groupAgentRows(schedFilteredAgents()).filter(g => {
      const r = g.rows.find(r => r.day.toLowerCase() === dayName.toLowerCase());
      if (!r) return false;
      const v = String(r.values[0] || "").trim().toUpperCase();
      return v && v !== "OFF" && v !== "VL";
    }).length;
    const countBadge = cnt > 0 ? `<span class="day-tab-count">${cnt}</span>` : "";
    return `<button class="card-day-tab${isSelected ? " is-active" : ""}${isToday ? " is-today" : ""}"
      data-card-day-idx="${idx}" type="button">${dayName}${countBadge}</button>`;
  }).join("");

  const rawFiltered = schedFilteredAgents();
  const agentGroups = groupAgentRows(rawFiltered);
  const working = [];
  const dayOff  = [];

  for (const group of agentGroups) {
    const matchRow = group.rows.find((r) => r.day.toLowerCase() === selDayName.toLowerCase());
    if (matchRow) {
      const v = String(matchRow.values[0] || "").trim().toUpperCase();
      if (v && v !== "OFF" && v !== "VL") working.push({ group, matchRow });
      else dayOff.push({ group });
    } else {
      dayOff.push({ group });
    }
  }

  // Sort by shift type: AM → Mid → Night
  const SHIFT_SORT = { am: 0, mid: 1, night: 2 };
  working.sort((a, b) => {
    const at = shiftTypeFromLine(a.matchRow.shiftLine || a.group.shiftLine || "");
    const bt = shiftTypeFromLine(b.matchRow.shiftLine || b.group.shiftLine || "");
    return (SHIFT_SORT[at] ?? 3) - (SHIFT_SORT[bt] ?? 3);
  });

  const rowsHtml  = working.map(({ group, matchRow }) => buildAgentTableRow(group, matchRow, query)).join("");
  const offHtml   = dayOff.map(({ group }) =>
    `<div class="agent-off-pill">
      <span class="agent-off-name">${highlightMatch(group.name, query)}</span>
      ${teamLogoHtml(group.team, "off-pill-logo")}
    </div>`
  ).join("");

  const workingPct = agentGroups.length > 0 ? Math.round((working.length / agentGroups.length) * 100) : 0;
  const summaryHtml = `<div class="cards-summary">
    <span class="summary-chip summary-total"><strong>${agentGroups.length}</strong> agents</span>
    <span class="summary-sep">·</span>
    <span class="summary-chip summary-working"><strong>${working.length}</strong> working</span>
    <span class="summary-sep">·</span>
    <span class="summary-chip summary-off"><strong>${dayOff.length}</strong> day off</span>
    <span class="summary-pct">${workingPct}% coverage</span>
  </div>`;

  const isCollapsed = state.dayOffCollapsed;

  const workingSection = working.length
    ? `<div class="cards-section-header">
         <span>Working &mdash; ${working.length}</span>
         <button class="bl-export-btn" id="blDailyExportBtn" type="button">⬇ CSV</button>
       </div>
       <div class="bl-table-wrap">
         <table class="bl-table">
           <thead>
             <tr>
               <th class="bl-th-name">Agent</th>
               <th class="bl-th-team">Team</th>
               <th class="bl-th-shift">Shift</th>
               <th class="bl-th-time">1st Break</th>
               <th class="bl-th-time bl-th-lunch">Lunch</th>
               <th class="bl-th-time">2nd Break</th>
               <th class="bl-th-actions"></th>
             </tr>
           </thead>
           <tbody>${rowsHtml}</tbody>
         </table>
       </div>`
    : `<div class="sched-empty-day">
        <span class="sched-empty-day-icon">🌙</span>
        <span class="sched-empty-day-msg">No agents are scheduled on ${escapeHtml(selDayName)}</span>
      </div>`;

  // Day Off section: show first 3 names as preview chips when collapsed, full grid when expanded
  const previewNames = dayOff.slice(0, 3).map(({ group }) => group.name).join(", ");
  const moreCount    = dayOff.length - 3;
  const previewHtml  = isCollapsed && dayOff.length > 0
    ? `<span class="off-preview-names">${escapeHtml(previewNames)}${moreCount > 0 ? ` <span class="off-preview-more">+${moreCount} more</span>` : ""}</span>`
    : "";
  const offSection = dayOff.length
    ? `<div class="cards-section-header cards-section-off cards-off-toggle" data-off-toggle>
        <span class="off-header-left">
          <span>Day Off &mdash; ${dayOff.length}</span>
          ${previewHtml}
        </span>
        <span class="off-toggle-arrow${isCollapsed ? " is-collapsed" : ""}">▾</span>
      </div>
      <div class="agent-off-grid${isCollapsed ? " is-collapsed" : ""}" id="dayOffGrid">${offHtml}</div>`
    : "";

  const countEl = document.getElementById("schedAgentCount");
  if (countEl) countEl.textContent = `${agentGroups.length} agent${agentGroups.length !== 1 ? "s" : ""}`;
  const deckEl = document.getElementById("schedOnDeck");
  if (deckEl) {
    if (working.length) { deckEl.textContent = `${working.length} working`; deckEl.classList.remove("hidden"); }
    else deckEl.classList.add("hidden");
  }

  const searchEl = document.getElementById("schedSearchInput");
  if (searchEl && searchEl.value !== state.scheduleSearch) searchEl.value = state.scheduleSearch;
  document.querySelectorAll(".sched-team-btn").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.schedTeam === state.scheduleTeam));

  // Day tabs live outside the scroll container so they never scroll away
  const blDayHeader = document.getElementById("blDayHeader");
  if (blDayHeader) {
    blDayHeader.innerHTML = `<div class="card-day-tabs">${dayTabsHtml}</div>`;
    blDayHeader.classList.remove("hidden");
  }

  document.getElementById("schedContent").innerHTML = `
    <div class="card-view-wrapper">
      ${summaryHtml}
      ${workingSection}
      ${offSection}
    </div>`;
}

// Build agent card from a specific day row (day-based spreadsheet structure)
function buildAgentCardDay(group, matchRow, query) {
  const team          = group.team.toLowerCase();
  const shiftTime     = matchRow.shiftLine || group.shiftLine || "";
  const defaultLabels = ["1st Break", "Lunch", "2nd Break"];
  const shiftCls      = shiftTypeFromLine(shiftTime);

  const onShift   = isShiftActiveNow(matchRow.day || group.day, shiftTime);

  let timesHtml = "";
  const copyLines = [];
  matchRow.values.forEach((val, idx) => {
    const v = String(val || "").trim();
    if (!v || v.toUpperCase() === "OFF" || v.toUpperCase() === "N/A") return;
    const label     = defaultLabels[idx] || `Break ${idx + 1}`;
    const iconClass = /lunch/i.test(label) ? "cti-lunch" : "cti-break";
    const dur       = parseDuration(v);
    const durHtml   = dur ? `<span class="card-time-dur">${escapeHtml(dur)}</span>` : "";
    const isNow     = onShift && isInTimeRange(v);
    copyLines.push(`${label}: ${v}${dur ? ` (${dur})` : ""}`);
    timesHtml += `<div class="card-time-row${isNow ? " is-now" : ""}">
      <span class="card-time-icon ${iconClass}"></span>
      <span class="card-time-label">${escapeHtml(label)}</span>
      <span class="card-time-value">${escapeHtml(v)}</span>
      ${durHtml}
      ${isNow ? `<span class="badge-now">NOW</span>` : ""}
    </div>`;
  });

  if (!timesHtml) {
    timesHtml = `<div class="card-time-row card-time-empty"><span class="card-time-label">No times listed</span></div>`;
  }

  const shiftHtml = shiftTime
    ? `<div class="agent-card-shift${shiftCls ? ` shift-${shiftCls}` : ""}${onShift ? " is-on-shift" : ""}">
        <span class="card-shift-icon"></span>
        <span class="card-shift-time">${escapeHtml(shiftTime)}</span>
        ${onShift ? `<span class="badge-on-shift">ON SHIFT</span>` : ""}
      </div>`
    : "";

  const copyData = [group.name, shiftTime ? `Shift: ${shiftTime}` : "", ...copyLines].filter(Boolean).join("\n");

  return `<div class="agent-card agent-card-${team}${onShift ? " card-on-shift" : ""}">
    <div class="agent-card-header">
      <div class="agent-card-name">${highlightMatch(group.name, query)}</div>
      <div class="agent-card-actions">
        ${teamLogoHtml(group.team, "card-team-logo")}
        <button class="card-copy-btn" data-copy="${encodeURIComponent(copyData)}" title="Copy schedule" type="button">⎘</button>
      </div>
    </div>
    ${shiftHtml}
    <div class="agent-card-times">${timesHtml}</div>
  </div>`;
}

// Build a table row for the B&L daily table view
function buildAgentTableRow(group, matchRow, query) {
  const team      = group.team.toLowerCase();
  const shiftTime = matchRow.shiftLine || group.shiftLine || "";
  const shiftCls  = shiftTypeFromLine(shiftTime);
  const onShift   = isShiftActiveNow(matchRow.day || group.day, shiftTime);
  const defaultLabels = ["1st Break", "Lunch", "2nd Break"];

  const copyLines = [];
  const cells = [];

  matchRow.values.forEach((val, idx) => {
    const v     = String(val || "").trim();
    const label = defaultLabels[idx] || `Break ${idx + 1}`;
    if (!v || v.toUpperCase() === "OFF" || v.toUpperCase() === "N/A") {
      cells.push({ label, v: "", dur: "", isNow: false });
      return;
    }
    const dur   = parseDuration(v);
    const isNow = onShift && isInTimeRange(v);
    copyLines.push(`${label}: ${v}${dur ? ` (${dur})` : ""}`);
    cells.push({ label, v, dur, isNow });
  });

  while (cells.length < 3) cells.push({ label: "", v: "", dur: "", isNow: false });

  const copyData = [group.name, shiftTime ? `Shift: ${shiftTime}` : "", ...copyLines].filter(Boolean).join("\n");

  const makeCellHtml = (cell, extraClass = "") => {
    const base = `bl-td-time${extraClass ? " " + extraClass : ""}`;
    if (!cell.v) return `<td class="${base} bl-td-empty">—</td>`;
    const iconCls = extraClass.includes("lunch") ? "cti-lunch" : "cti-break";
    return `<td class="${base}${cell.isNow ? " is-now" : ""}">
      <span class="bl-cell-inner">
        <span class="card-time-icon ${iconCls}"></span>
        <span class="bl-time-val">${escapeHtml(cell.v)}</span>
        ${cell.dur ? `<span class="bl-time-dur">${escapeHtml(cell.dur)}</span>` : ""}
        ${cell.isNow ? `<span class="badge-now">NOW</span>` : ""}
      </span>
    </td>`;
  };

  const shiftDotHtml = shiftCls ? `<span class="bl-shift-dot bl-shift-dot-${shiftCls}"></span>` : "";

  return `<tr class="bl-row bl-row-${team}${onShift ? " bl-row-onshift" : ""}">
    <td class="bl-td-name">${highlightMatch(group.name, query)}</td>
    <td class="bl-td-team"><span class="bl-team-badge bl-team-${team}">${escapeHtml(group.team.toUpperCase())}</span></td>
    <td class="bl-td-shift">
      <span class="bl-shift-inner">
        ${shiftDotHtml}
        <span class="bl-shift-time bl-shift-${shiftCls}">${escapeHtml(shiftTime)}</span>
        ${onShift ? `<span class="badge-on-shift">ON SHIFT</span>` : ""}
      </span>
    </td>
    ${makeCellHtml(cells[0])}
    ${makeCellHtml(cells[1], "bl-td-lunch")}
    ${makeCellHtml(cells[2])}
    <td class="bl-td-actions">
      <button class="card-copy-btn" data-copy="${encodeURIComponent(copyData)}" title="Copy schedule" type="button">⎘</button>
    </td>
  </tr>`;
}

// Build a single agent card for the card view
// ─── Break / Lunch weekly view ────────────────────────────────────────────────
function renderBreakLunchWeeklyView(data) {
  const DAYS      = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
  const todayIdx  = (() => { const d = etToday().getDay(); return d === 0 ? 6 : d - 1; })();
  const shortDays = ["MON","TUE","WED","THU","FRI","SAT","SUN"];
  const query     = state.scheduleSearch.trim().toLowerCase();

  const rawFiltered = schedFilteredAgents();
  const agentGroups = groupAgentRows(rawFiltered);

  const countEl = document.getElementById("schedAgentCount");
  if (countEl) countEl.textContent = `${agentGroups.length} agent${agentGroups.length !== 1 ? "s" : ""}`;
  const deckEl = document.getElementById("schedOnDeck");
  if (deckEl) deckEl.classList.add("hidden");
  const labelEl = document.getElementById("schedPeriodLabel");
  if (labelEl) labelEl.textContent = "Weekly schedule";
  const searchEl = document.getElementById("schedSearchInput");
  if (searchEl && searchEl.value !== state.scheduleSearch) searchEl.value = state.scheduleSearch;
  document.querySelectorAll(".sched-team-btn").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.schedTeam === state.scheduleTeam));

  const defaultLabels = ["B1", "L", "B2"];
  const todayDayName  = DAYS[todayIdx];

  // Shared thead — built once, reused per team table
  const theadHtml = `<thead><tr>
    <th class="wk-mcol-name-hd">Agent</th>
    ${shortDays.map((d, i) => {
      const isToday = i === todayIdx;
      return `<th class="wk-mcol-day${isToday ? " wk-col-today" : ""}">${d}${isToday ? `<span class="wk-today-pill">Today</span>` : ""}</th>`;
    }).join("")}
  </tr></thead>`;

  // One <tr> per agent
  function buildAgentMatrixRow(group) {
    const team = group.team.toLowerCase();
    const dayCells = DAYS.map((dayName, idx) => {
      const isToday  = idx === todayIdx;
      const todayCls = isToday ? " wk-col-today" : "";
      const matchRow = group.rows.find((r) => r.day.toLowerCase() === dayName.toLowerCase());

      const isEmpty = !matchRow || (() => {
        const v = String(matchRow.values[0] || "").trim().toUpperCase();
        return !v || v === "OFF" || v === "VL";
      })();

      if (isEmpty) {
        return `<td class="wk-mcell wk-mcell-off${todayCls}"><span class="wk-off-dash">—</span></td>`;
      }

      const shiftTime = matchRow.shiftLine || group.shiftLine || "";
      const shiftCls  = shiftTypeFromLine(shiftTime);
      const shiftHtml = shiftTime
        ? `<div class="wk-mcell-shift wk-mshift-${shiftCls}">${escapeHtml(shiftTime)}</div>`
        : "";

      let timesHtml = "";
      matchRow.values.forEach((val, i) => {
        const v = String(val || "").trim();
        if (!v || v.toUpperCase() === "OFF") return;
        const isNow = isShiftActiveNow(dayName, shiftTime) && isInTimeRange(v);
        timesHtml += `<div class="wk-mcell-time${isNow ? " is-now" : ""}">
          <span class="wk-mct-label">${defaultLabels[i] || `B${i + 1}`}</span>
          <span class="wk-mct-val">${escapeHtml(v)}</span>
          ${isNow ? `<span class="badge-now">NOW</span>` : ""}
        </div>`;
      });

      return `<td class="wk-mcell wk-mcell-working${todayCls}">${shiftHtml}${timesHtml}</td>`;
    }).join("");

    return `<tr class="wk-mrow wk-mrow-${team}">
      <td class="wk-mcol-name">${highlightMatch(group.name, query)}</td>
      ${dayCells}
    </tr>`;
  }

  // Group by team
  const TEAM_ORDER = ["LEGACY", "TAKAHAMI", "BANYAN"];
  const byTeam = {};
  for (const group of agentGroups) {
    const t = group.team.toUpperCase();
    if (!byTeam[t]) byTeam[t] = [];
    byTeam[t].push(group);
  }

  const sectionsHtml = TEAM_ORDER.map((teamName) => {
    const teamGroups = byTeam[teamName];
    if (!teamGroups?.length) return "";
    const workingCount = teamGroups.filter((group) => {
      const matchRow = group.rows.find((r) => r.day.toLowerCase() === todayDayName.toLowerCase());
      if (!matchRow) return false;
      const v = String(matchRow.values[0] || "").trim().toUpperCase();
      return v && v !== "OFF" && v !== "VL";
    }).length;
    const offCount = teamGroups.length - workingCount;
    const pct      = Math.round((workingCount / teamGroups.length) * 100);
    const teamCls  = teamName.toLowerCase();

    return `<div class="wk-team-section">
      <div class="wk-team-header wk-team-header-${teamCls}">
        ${teamLogoHtml(teamName, "wk-team-logo")}
        <span class="wk-team-stats">${workingCount} working · ${offCount} off today</span>
        <div class="wk-team-progress-wrap">
          <div class="wk-team-progress-bar wk-team-pb-${teamCls}" style="width:${pct}%"></div>
        </div>
      </div>
      <div class="wk-matrix-wrap">
        <table class="wk-matrix">
          ${theadHtml}
          <tbody>${teamGroups.map(buildAgentMatrixRow).join("")}</tbody>
        </table>
      </div>
    </div>`;
  }).join("");

  document.getElementById("schedContent").innerHTML = `
    <div class="card-view-wrapper bl-weekly-wrapper">
      ${agentGroups.length ? sectionsHtml : `<div class="sched-loading">No agents found.</div>`}
    </div>`;
}

// ─── Monthly view ─────────────────────────────────────────────────────────────
function renderScheduleMonthly(agents, data, labelEl) {
  const { dates, dayNames, dateColStart } = data;
  const month    = state.scheduleMonth;
  const todayIdx = schedTodayColIndex();

  if (labelEl) labelEl.textContent = `${SCHED_MONTH_FULL[month]} ${etToday().getFullYear()}`;

  const monthCols = dates
    .map((d, i) => ({ d, i, m: schedMonthFromDateStr(d) }))
    .filter((x) => x.m === month);

  const content = document.getElementById("schedContent");
  if (!content) return;
  if (!monthCols.length) {
    content.innerHTML = `<p class="sched-empty-msg">No dates for this month.</p>`;
    return;
  }

  const hcMap = buildHeadcountMap(agents, monthCols);
  const numCells = monthCols.map(({ d, i }) => {
    const isToday = i === todayIdx;
    const hc      = hcMap.get(i) || { am: 0, mid: 0, night: 0, total: 0 };
    const isGap   = agents.length > 0 && hc.total === 0;
    const chips   = agents.length > 0
      ? `<div class="sched-hc-chips">`
        + (hc.am    ? `<span class="hc-chip hc-am">${hc.am}</span>`       : "")
        + (hc.mid   ? `<span class="hc-chip hc-mid">${hc.mid}</span>`     : "")
        + (hc.night ? `<span class="hc-chip hc-night">${hc.night}</span>` : "")
        + `</div>`
      : "";
    return `<th class="sched-date-num${isToday ? " sched-today-col" : ""}${isGap ? " sched-gap-col" : ""}">`
      + (isToday ? `<span class="sched-today-badge">${escapeHtml(d.split("-")[0])}</span>` : escapeHtml(d.split("-")[0]))
      + chips + `</th>`;
  }).join("");
  const nameCells = monthCols.map(({ i }) => {
    const isToday = i === todayIdx;
    const hc      = hcMap.get(i) || { total: 0 };
    const isGap   = agents.length > 0 && hc.total === 0;
    return `<th class="sched-day-name${isToday ? " sched-today-col" : ""}${isGap ? " sched-gap-col" : ""}">${escapeHtml(dayNames[i] || "")}</th>`;
  }).join("");

  let rows = "";
  let prevTeam = null;
  let agentRowIdx = 0;
  for (const agent of agents) {
    if (agent.team !== prevTeam) {
      rows += `<tr class="sched-team-divider"><td class="sched-team-divider-cell" colspan="${monthCols.length + 1}">${escapeHtml(agent.team)}</td></tr>`;
      prevTeam = agent.team;
    }
    const cells   = monthCols.map(({ i }) =>
      schedCellHtml(agent.values[i] ?? "", agent.sheetRow, i, dateColStart, i === todayIdx)
    ).join("");
    const teamCls = `sched-team-${agent.team.toLowerCase()}`;
    rows += `<tr${agentRowIdx % 2 === 1 ? ' class="sched-odd"' : ""} data-agent-name="${escapeHtml(agent.name)}">
      <td class="sched-agent-name sched-name-clickable"><span class="sched-name-text">${escapeHtml(agent.name)}</span><small class="sched-team-label ${teamCls}">${escapeHtml(agent.team)}</small></td>
      ${cells}
    </tr>`;
    agentRowIdx++;
  }

  content.innerHTML = `
    <div class="schedule-table-wrap">
      <table class="sched-matrix${state.scheduleDensity === "compact" ? " sched-compact" : ""}">
        <thead>
          <tr><th class="sched-agent-col" rowspan="2">Agent</th>${numCells}</tr>
          <tr>${nameCells}</tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;

  // Fix sticky day-name row: measure real height of the date-num row (which includes
  // headcount chip badges) and apply it as the `top` offset for the day-name row.
  // The hardcoded CSS value (1.85rem) is always slightly too small once chips render.
  requestAnimationFrame(() => {
    const dateCell = content.querySelector("thead tr:first-child th.sched-date-num");
    if (dateCell) {
      const h = dateCell.offsetHeight;
      content.querySelectorAll("thead th.sched-day-name").forEach(th => {
        th.style.top = `${h}px`;
      });
    }
  });

  // Auto-scroll to today's column once per session (or after clicking Today)
  if (!state.hasScrolledToToday && todayIdx >= 0) {
    state.hasScrolledToToday = true;
    requestAnimationFrame(() => {
      const todayTh = content.querySelector("th.sched-today-col");
      if (todayTh) todayTh.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    });
  }
}

// ─── Weekly view ──────────────────────────────────────────────────────────────
function renderScheduleWeekly(agents, data, labelEl) {
  const { dates, dayNames, dateColStart } = data;
  const ws       = state.scheduleWeekStart || schedWeekMonday(new Date());
  const todayIdx = schedTodayColIndex();
  const weekDays = buildWeekDays(ws, dates);

  const startLabel = `${SCHED_MONTH_FULL[ws.getMonth()].slice(0, 3)} ${ws.getDate()}`;
  const endDay     = weekDays[6].day;
  const endLabel   = `${SCHED_MONTH_FULL[endDay.getMonth()].slice(0, 3)} ${endDay.getDate()}, ${endDay.getFullYear()}`;
  if (labelEl) labelEl.textContent = `${startLabel}–${endLabel}`;

  const headCells = weekDays.map(({ day, dayName, colIdx }) => {
    const isToday = colIdx === todayIdx && colIdx >= 0;
    const label   = `${dayName}<br><span class="sched-wk-date">${SCHED_MONTH_FULL[day.getMonth()].slice(0, 3)} ${day.getDate()}</span>`;
    return `<th class="sched-wk-head${isToday ? " sched-today-col" : ""}">${isToday ? `<span class="sched-today-badge">${day.getDate()}</span><br><span class="sched-wk-date">${SCHED_MONTH_FULL[day.getMonth()].slice(0, 3)}</span>` : label}</th>`;
  }).join("");

  const rows = agents.map((agent) => {
    const cells = weekDays.map(({ colIdx }) => {
      const isToday = colIdx === todayIdx && colIdx >= 0;
      const val     = colIdx >= 0 ? (agent.values[colIdx] ?? "") : "";
      const cls     = schedShiftClass(val);
      return `<td class="sched-cell sched-wk-cell ${cls}${isToday ? " sched-today-col" : ""}"
        data-sheet-row="${agent.sheetRow}"
        data-date-col="${colIdx}"
        data-col-start="${dateColStart}">${escapeHtml(val)}</td>`;
    }).join("");
    const wkTeamCls = `sched-team-${agent.team.toLowerCase()}`;
    return `<tr data-agent-name="${escapeHtml(agent.name)}">
      <td class="sched-agent-name sched-name-clickable"><span class="sched-name-text">${escapeHtml(agent.name)}</span><small class="sched-team-label ${wkTeamCls}">${escapeHtml(agent.team)}</small></td>
      ${cells}
    </tr>`;
  }).join("");

  document.getElementById("schedContent").innerHTML = `
    <div class="schedule-table-wrap">
      <table class="sched-matrix sched-weekly${state.scheduleDensity === "compact" ? " sched-compact" : ""}">
        <thead><tr><th class="sched-agent-col">Agent</th>${headCells}</tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ─── VL Calendar view ─────────────────────────────────────────────────────────
function renderScheduleVLCal(agents, data, labelEl) {
  const month = state.scheduleMonth;
  const today = etToday();

  if (labelEl) labelEl.textContent = `${SCHED_MONTH_FULL[month]} ${today.getFullYear()}`;

  // Lazy-load VL data from its own sheet on first view (or after refresh)
  if (!state.vlLoaded) {
    document.getElementById("schedContent").innerHTML = renderSkeletonLoader();
    loadVLData().then(() => renderSchedule());
    return;
  }

  const entries      = state.vlData?.entries || [];
  const teamFilter   = state.scheduleTeam;
  const searchFilter = state.scheduleSearch.trim().toLowerCase();

  // Helper: normalize a name for comparison
  const normName = (s) => String(s).trim().toLowerCase().replace(/[,\.]/g, " ").replace(/\s+/g, " ");

  // Helper: split a name into meaningful tokens (ignore single-char tokens like ".")
  const nameTokens = (s) => normName(s).split(" ").filter((t) => t.length > 1);

  // Look up which schedule team a VL-sheet name belongs to, using token matching
  // to handle format differences like "Galong, Julia Mae" vs "Julia Mae Galong".
  const allSchedAgents = state.scheduleData?.agents || [];
  function findTeam(vlName) {
    const normVl  = normName(vlName);
    const tokVl   = new Set(nameTokens(vlName));
    // 1. Exact normalized match
    for (const ag of allSchedAgents) {
      if (normName(ag.name) === normVl) return (ag.team || "").toLowerCase();
    }
    // 2. Token overlap: ≥2 shared tokens → same person
    for (const ag of allSchedAgents) {
      const tokAg = nameTokens(ag.name);
      let shared = 0;
      for (const t of tokAg) if (tokVl.has(t)) shared++;
      if (shared >= 2) return (ag.team || "").toLowerCase();
    }
    return null; // unknown — not in schedule data
  }

  // Determine the calendar year from the VL entries for this month.
  // Fallback: use current year for future months, current year for past months.
  const thisYear = today.getFullYear();
  let calYear = thisYear;
  for (const { date } of entries) {
    const p = new Date(date);
    if (!isNaN(p.getTime()) && p.getMonth() === month) {
      calYear = p.getFullYear();
      break;
    }
  }
  // If no VL entries found for this month, guess: future months → thisYear, past → thisYear
  // (handles empty months gracefully — calendar grid still renders correctly)

  const vlMap = {};
  let vlTotal = 0;
  for (const { date, name } of entries) {
    if (!date || !name) continue;

    // Team filter — token-matched against schedule agent list
    if (teamFilter !== "all") {
      const team = findTeam(name);
      if (!team || team !== teamFilter.toLowerCase()) continue;
    }

    // Search filter — simple substring on the VL sheet's name
    if (searchFilter && !normName(name).includes(searchFilter)) continue;

    const parsed = new Date(date);
    if (isNaN(parsed.getTime())) continue;
    if (parsed.getMonth() !== month) continue;
    const dayNum = parsed.getDate();
    if (!vlMap[dayNum]) vlMap[dayNum] = [];
    vlMap[dayNum].push(name);
    vlTotal++;
  }

  const firstDay    = new Date(calYear, month, 1).getDay();
  const daysInMonth = new Date(calYear, month + 1, 0).getDate();
  const todayNum    = (today.getMonth() === month && today.getFullYear() === calYear) ? today.getDate() : -1;

  const dowHeaders = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(
    (d) => `<div class="sched-cal-head">${d}</div>`
  ).join("");

  let cells = "";
  for (let i = 0; i < firstDay; i++) cells += `<div class="sched-cal-day sched-cal-blank"></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    const isToday  = d === todayNum;
    const vlNames  = vlMap[d] || [];
    const nameHtml = vlNames.map((n) => `<div class="sched-cal-vl-name">${escapeHtml(n)}</div>`).join("");
    cells += `<div class="sched-cal-day${isToday ? " is-today" : ""}${vlNames.length ? " has-vl" : ""}">
      <span class="sched-cal-num">${d}</span>
      ${nameHtml}
    </div>`;
  }

  document.getElementById("schedContent").innerHTML = `
    <div class="sched-vl-header">
      <span class="sched-vl-count">${vlTotal} VL this month</span>
    </div>
    <div class="sched-vl-cal">
      ${dowHeaders}
      ${cells}
    </div>`;
}

// ─── Cell HTML helper ─────────────────────────────────────────────────────────
function schedCellHtml(value, sheetRow, dateColIndex, dateColStart, isToday = false) {
  const v   = String(value).trim();
  const cls = schedShiftClass(v);
  return `<td class="sched-cell ${cls}${isToday ? " sched-today-col" : ""}"
    data-sheet-row="${sheetRow}"
    data-date-col="${dateColIndex}"
    data-col-start="${dateColStart}"
    data-is-today="${isToday ? "1" : "0"}"${v ? ` title="${escapeHtml(v)}"` : ""}>${escapeHtml(v)}</td>`;
}

function activateSchedCell(td) {
  const sheetRow     = parseInt(td.dataset.sheetRow, 10);
  const dateColIndex = parseInt(td.dataset.dateCol,  10);
  const dateColStart = parseInt(td.dataset.colStart, 10);
  const oldValue     = td.textContent.trim();

  td.classList.add("sched-cell-editing");
  td.innerHTML = `<input class="sched-edit-input" value="${escapeHtml(oldValue)}" />`;
  const input = td.querySelector("input");
  input.focus();
  input.select();

  let committed = false;
  function commit() {
    if (committed) return;
    committed = true;
    const newValue = input.value.trim();
    td.classList.remove("sched-cell-editing");
    if (newValue === oldValue) { restoreSchedCell(td, oldValue); return; }
    saveSchedCell(td, sheetRow, dateColIndex, dateColStart, newValue, oldValue);
  }

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter")  { e.preventDefault(); commit(); }
    if (e.key === "Escape") { committed = true; td.classList.remove("sched-cell-editing"); restoreSchedCell(td, oldValue); }
  });
  input.addEventListener("blur", commit);
}

function restoreSchedCell(td, value) {
  const v        = String(value).trim();
  const todayCls = td.dataset.isToday === "1" ? " sched-today-col" : "";
  td.className   = `sched-cell ${schedShiftClass(v)}${todayCls}`;
  td.textContent = v;
  if (v) td.title = v; else td.removeAttribute("title");
}

async function saveSchedCell(td, sheetRow, dateColIndex, dateColStart, newValue, oldValue) {
  scheduleShowStatus("Saving…", "info");
  try {
    const apiUrl = getActiveApiUrl();
    const res    = await fetch(
      `${apiUrl}?sheetRow=${sheetRow}&dateColIndex=${dateColIndex}&dateColStart=${dateColStart}`,
      { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value: newValue }) }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `HTTP ${res.status}`);
    }
    const activeData = getActiveData();
    if (activeData) {
      const agent = activeData.agents.find((a) => a.sheetRow === sheetRow);
      if (agent) agent.values[dateColIndex] = newValue;
    }
    restoreSchedCell(td, newValue);
    scheduleShowStatus("Saved ✓", "ok");
    showUndoToast(td, sheetRow, dateColIndex, dateColStart, oldValue, newValue);
  } catch (e) {
    restoreSchedCell(td, oldValue);
    scheduleShowStatus("Save failed: " + e.message, "err");
  }
}

// ─── Skeleton loader ──────────────────────────────────────────────────────────
function renderSkeletonLoader() {
  const nameSkel  = `<div class="skel-cell skel-name"></div>`;
  const dataCells = Array.from({ length: 14 }, () => `<div class="skel-cell skel-data"></div>`).join("");
  const rows      = Array.from({ length: 9 }, (_, i) =>
    `<div class="skel-row" style="--skel-i:${i}">${nameSkel}${dataCells}</div>`
  ).join("");
  return `<div class="sched-skeleton">${rows}</div>`;
}

// ─── Headcount map (monthly view) ─────────────────────────────────────────────
function buildHeadcountMap(agents, monthCols) {
  const map = new Map();
  for (const { i } of monthCols) {
    const counts = { am: 0, mid: 0, night: 0, vl: 0, off: 0, total: 0 };
    for (const agent of agents) {
      const type = schedShiftType(agent.values[i] ?? "");
      if (type === "am")    { counts.am++;    counts.total++; }
      else if (type === "mid")   { counts.mid++;   counts.total++; }
      else if (type === "night") { counts.night++;  counts.total++; }
      else if (type === "vl")    counts.vl++;
      else if (type === "off")   counts.off++;
      else if (type === "shift") counts.total++;
    }
    map.set(i, counts);
  }
  return map;
}

// ─── Agent quick-view panel ────────────────────────────────────────────────────
let _aqvOutsideHandler = null;

function showAgentQuickView(agent, anchor) {
  dismissAgentQuickView();
  const dates   = getActiveData()?.dates || [];
  const today   = etToday();
  const ws      = schedWeekMonday(today);
  const weekDays = buildWeekDays(ws, dates);

  const rowsHtml = weekDays.map(({ shortName, colIdx }) => {
    const val = colIdx >= 0 ? String(agent.values[colIdx] ?? "").trim() : "";
    const cls = val ? schedShiftClass(val) : "sched-empty";
    return `<div class="aqv-day-row">
      <span class="aqv-day-label">${escapeHtml(shortName)}</span>
      <span class="aqv-day-val ${cls}">${escapeHtml(val || "—")}</span>
    </div>`;
  }).join("");

  const teamCls = `sched-team-${agent.team.toLowerCase()}`;
  const panel   = document.createElement("div");
  panel.className = "agent-quick-view";
  panel.id        = "agentQuickView";
  panel.innerHTML = `
    <div class="aqv-header">
      <div class="aqv-name">${escapeHtml(agent.name)}</div>
      <small class="sched-team-label ${teamCls}">${escapeHtml(agent.team)}</small>
      <button class="aqv-close" type="button" title="Close">✕</button>
    </div>
    <div class="aqv-week-label">This week</div>
    <div class="aqv-days">${rowsHtml}</div>`;
  document.body.appendChild(panel);

  // Position near anchor — measure actual rendered height before committing position
  const rect      = anchor.getBoundingClientRect();
  const panelW    = panel.offsetWidth  || 210;
  const panelH    = panel.offsetHeight || 260;
  let top  = rect.bottom + 6;
  let left = rect.left;
  if (left + panelW > window.innerWidth  - 8) left = window.innerWidth  - panelW - 8;
  if (top  + panelH > window.innerHeight - 8) top  = rect.top - panelH - 6;
  if (top < 8) top = 8;  // never push off the top of the viewport
  panel.style.top  = top  + "px";
  panel.style.left = left + "px";

  panel.querySelector(".aqv-close")?.addEventListener("click", dismissAgentQuickView);
  _aqvOutsideHandler = (ev) => { if (!panel.contains(ev.target) && ev.target !== anchor) dismissAgentQuickView(); };
  setTimeout(() => document.addEventListener("click", _aqvOutsideHandler), 0);
}

function dismissAgentQuickView() {
  document.getElementById("agentQuickView")?.remove();
  if (_aqvOutsideHandler) {
    document.removeEventListener("click", _aqvOutsideHandler);
    _aqvOutsideHandler = null;
  }
}

// ─── Undo toast ────────────────────────────────────────────────────────────────
let _undoTimer = null;

function showUndoToast(td, sheetRow, dateColIndex, dateColStart, oldValue, newValue) {
  dismissUndoToast();
  const toast = document.createElement("div");
  toast.className = "undo-toast";
  toast.id        = "undoToast";
  toast.innerHTML = `
    <span class="undo-toast-msg">Cell updated to <strong>${escapeHtml(newValue || "empty")}</strong></span>
    <button class="undo-toast-btn" type="button">Undo</button>
    <button class="undo-toast-close" type="button">✕</button>`;
  document.body.appendChild(toast);

  // Trigger enter animation next frame
  requestAnimationFrame(() => toast.classList.add("is-visible"));

  toast.querySelector(".undo-toast-btn").addEventListener("click", async () => {
    dismissUndoToast();
    scheduleShowStatus("Undoing…", "info");
    try {
      const apiUrl = getActiveApiUrl();
      const res    = await fetch(
        `${apiUrl}?sheetRow=${sheetRow}&dateColIndex=${dateColIndex}&dateColStart=${dateColStart}`,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value: oldValue }) }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const activeData = getActiveData();
      if (activeData) {
        const ag = activeData.agents.find((a) => a.sheetRow === sheetRow);
        if (ag) ag.values[dateColIndex] = oldValue;
      }
      // Re-query the live cell — the DOM may have been replaced by a re-render
      const liveTd = document.querySelector(
        `[data-sheet-row="${sheetRow}"][data-date-col="${dateColIndex}"]`
      );
      if (liveTd) restoreSchedCell(liveTd, oldValue);
      scheduleShowStatus("Undone ✓", "ok");
    } catch (e) {
      scheduleShowStatus("Undo failed: " + e.message, "err");
    }
  });
  toast.querySelector(".undo-toast-close").addEventListener("click", dismissUndoToast);
  _undoTimer = setTimeout(dismissUndoToast, 8000);
}

function dismissUndoToast() {
  clearTimeout(_undoTimer);
  const t = document.getElementById("undoToast");
  if (t) {
    t.classList.remove("is-visible");
    setTimeout(() => t.remove(), 250);
  }
}

// ─── CSV Export ────────────────────────────────────────────────────────────────
function schedExportCSV() {
  const data = getActiveData();
  if (!data || !data.agents || !data.agents.length) {
    scheduleShowStatus("No data to export.", "err");
    return;
  }
  const agents   = schedFilteredAgents();
  const dates    = data.dates    || [];
  const dayNames = data.dayNames || [];

  let colDefs;
  if (state.scheduleView === "weekly" || state.activeType !== "shifts") {
    const ws = state.scheduleWeekStart || schedWeekMonday(new Date());
    colDefs  = buildWeekDays(ws, dates)
      .filter(({ colIdx }) => colIdx >= 0)
      .map(({ dayName, date, monthName, colIdx }) => ({ label: `${dayName} ${date}-${monthName}`, i: colIdx }));
  } else {
    const month = state.scheduleMonth;
    colDefs = dates
      .map((d, i) => ({ d, i, m: schedMonthFromDateStr(d) }))
      .filter(({ m }) => m === month)
      .map(({ d, i }) => ({ label: `${d} (${dayNames[i] || ""})`, i }));
  }

  const header = ["Agent", "Team", ...colDefs.map((c) => c.label)];
  const rows   = agents.map((a) => [a.name, a.team, ...colDefs.map(({ i }) => String(a.values[i] ?? ""))]);

  const csv  = [header, ...rows].map((row) =>
    row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
  ).join("\n");

  const blob = new Blob([csv], { type: "text/csv" });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement("a"), { href: url, download: `schedule-export.csv` });
  a.click();
  URL.revokeObjectURL(url);
  scheduleShowStatus("Exported ✓", "ok");
}

// ─── Hub init ─────────────────────────────────────────────────────────────────
function updateShiftFilterHint() {
  const hint = document.getElementById("shiftFilterHint");
  if (!hint) return;
  if (state.scheduleShiftFilter) {
    const matchCount = schedFilteredAgents().length;
    hint.textContent = `Filtering: ${state.scheduleShiftFilter.toUpperCase()} (${matchCount} agent${matchCount !== 1 ? "s" : ""}) — click again to clear`;
    hint.classList.remove("hidden");
  } else {
    hint.textContent = "";
    hint.classList.add("hidden");
  }
}

// ─── On Shift Now sidebar widget ──────────────────────────────────────────────
function updateOnShiftWidget() {
  const totalEl = document.getElementById("onShiftTotal");
  const chipsEl = document.getElementById("onShiftChips");
  if (!totalEl || !chipsEl) return;

  const data = state.scheduleData;
  if (!data?.agents?.length) {
    totalEl.textContent = "—";
    chipsEl.innerHTML   = '<span class="ons-placeholder">No data</span>';
    return;
  }

  const dates          = data.dates || [];
  const today          = etToday();
  const todayDayName   = SCHED_DAY_FULL[today.getDay()];
  const todayStr       = `${today.getDate()}-${SCHED_MONTH_NAMES[today.getMonth()]}`;
  const todayColIdx    = dates.findIndex((d) => d === todayStr);

  // Also check yesterday's column for overnight shift tails (e.g. 9PM–6AM still running)
  const yesterday      = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yestDayName    = SCHED_DAY_FULL[yesterday.getDay()];
  const yestStr        = `${yesterday.getDate()}-${SCHED_MONTH_NAMES[yesterday.getMonth()]}`;
  const yestColIdx     = dates.findIndex((d) => d === yestStr);

  let total = 0, amCount = 0, midCount = 0, nightCount = 0;

  for (const agent of data.agents) {
    const todayVal  = todayColIdx >= 0 ? String(agent.values[todayColIdx] || "").trim() : "";
    const yestVal   = yestColIdx  >= 0 ? String(agent.values[yestColIdx]  || "").trim() : "";

    const onToday   = todayVal && todayVal !== "OFF" && todayVal !== "VL"
                      && isShiftActiveNow(todayDayName, todayVal);
    // Only credit the overnight tail if today's shift isn't already counting this agent
    const onYest    = !onToday && yestVal && yestVal !== "OFF" && yestVal !== "VL"
                      && isShiftActiveNow(yestDayName, yestVal);

    if (onToday || onYest) {
      total++;
      const type = schedShiftType(onToday ? todayVal : yestVal);
      if (type === "am")    amCount++;
      else if (type === "mid")   midCount++;
      else if (type === "night") nightCount++;
    }
  }

  totalEl.textContent = total;
  // Mirror to the mobile-only header chip
  const mobileNumEl = document.getElementById("hubMobileOnShiftNum");
  if (mobileNumEl) mobileNumEl.textContent = total;

  const chips = [];
  if (amCount)    chips.push(`<span class="ons-chip ons-am">AM&nbsp;${amCount}</span>`);
  if (midCount)   chips.push(`<span class="ons-chip ons-mid">Mid&nbsp;${midCount}</span>`);
  if (nightCount) chips.push(`<span class="ons-chip ons-night">Night&nbsp;${nightCount}</span>`);
  chipsEl.innerHTML = chips.length
    ? chips.join("")
    : '<span class="ons-placeholder">No active shifts</span>';
}

// ─── On Break / Lunch Now sidebar widget ──────────────────────────────────────
function updateOnBreakWidget() {
  const totalEl = document.getElementById("onBreakTotal");
  const chipsEl = document.getElementById("onBreakChips");
  const listEl  = document.getElementById("onBreakList");
  if (!totalEl || !chipsEl || !listEl) return;

  const data = state.breaksData;
  if (!data?.agents?.length) {
    totalEl.textContent = "—";
    chipsEl.innerHTML   = "";
    listEl.innerHTML    = '<span class="ons-placeholder">No data</span>';
    return;
  }

  const JS_DAYS   = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const now       = new Date();
  const todayName = JS_DAYS[now.getDay()];
  const yestName  = JS_DAYS[(now.getDay() + 6) % 7];
  const LABELS    = ["1st Break", "Lunch", "2nd Break"];

  const agentGroups = groupAgentRows(data.agents);
  const onBreak = [];

  for (const group of agentGroups) {
    let added = false;
    for (const [dayName] of [[todayName], [yestName]]) {
      if (added) break;
      const row = group.rows.find(r => r.day.toLowerCase() === dayName.toLowerCase());
      if (!row) continue;
      const shiftTime = row.shiftLine || group.shiftLine || "";
      if (!isShiftActiveNow(dayName, shiftTime)) continue;
      row.values.forEach((val, i) => {
        if (added) return;
        const v = String(val || "").trim();
        if (!v || v.toUpperCase() === "OFF" || v.toUpperCase() === "N/A") return;
        if (!isInTimeRange(v)) return;
        added = true;
        onBreak.push({
          name:    group.name,
          label:   LABELS[i] || `Break ${i + 1}`,
          isLunch: i === 1,
          endTime: extractEndTime(v),
        });
      });
    }
  }

  totalEl.textContent = onBreak.length || "0";

  const breakCt = onBreak.filter(x => !x.isLunch).length;
  const lunchCt = onBreak.filter(x =>  x.isLunch).length;
  const chips = [];
  if (breakCt) chips.push(`<span class="ons-chip onb-chip-break">Break&nbsp;${breakCt}</span>`);
  if (lunchCt) chips.push(`<span class="ons-chip onb-chip-lunch">Lunch&nbsp;${lunchCt}</span>`);
  chipsEl.innerHTML = chips.join("");

  listEl.innerHTML = onBreak.length
    ? onBreak.map(({ name, label, isLunch, endTime }) =>
        `<div class="onb-agent">
          <span class="onb-name">${escapeHtml(name)}</span>
          <div class="onb-meta">
            <span class="onb-badge ${isLunch ? "onb-lunch" : "onb-break"}">${escapeHtml(label)}</span>
            ${endTime ? `<span class="onb-until">→ ${endTime}</span>` : ""}
          </div>
        </div>`
      ).join("")
    : '<span class="ons-placeholder">No active breaks</span>';
}

// ─── Team button counts ────────────────────────────────────────────────────────
function updateTeamBtnCounts() {
  const agents = getActiveData()?.agents || [];
  if (!agents.length) return;
  const seen = new Set();
  const teamCounts = {};
  for (const a of agents) {
    const key = `${a.name}||${a.team.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const t = a.team.toLowerCase();
    teamCounts[t] = (teamCounts[t] || 0) + 1;
  }
  const total = Object.values(teamCounts).reduce((s, c) => s + c, 0);
  document.querySelectorAll(".sched-team-btn[data-sched-team]").forEach(btn => {
    const t = btn.dataset.schedTeam;
    if (t === "all") {
      btn.textContent = total ? `All Teams (${total})` : "All Teams";
    } else {
      const n = teamCounts[t] || 0;
      btn.textContent = n ? `${t.toUpperCase()} (${n})` : t.toUpperCase();
    }
  });
}

// ─── B&L daily CSV export ──────────────────────────────────────────────────────
function blExportDailyCSV() {
  const DAYS = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
  const todayDayIdx = (() => { const d = etToday().getDay(); return d === 0 ? 6 : d - 1; })();
  const dayIdx = state.cardDayIdx < 0 ? todayDayIdx : state.cardDayIdx;
  const dayName = DAYS[dayIdx];
  const agentGroups = groupAgentRows(schedFilteredAgents());
  const rows = [["Agent","Team","Shift","1st Break","Lunch","2nd Break"]];
  for (const group of agentGroups) {
    const matchRow = group.rows.find(r => r.day.toLowerCase() === dayName.toLowerCase());
    if (!matchRow) continue;
    const v = String(matchRow.values[0] || "").trim().toUpperCase();
    if (!v || v === "OFF" || v === "VL") continue;
    const shift = matchRow.shiftLine || group.shiftLine || "";
    rows.push([
      group.name, group.team, shift,
      String(matchRow.values[0] || "").trim(),
      String(matchRow.values[1] || "").trim(),
      String(matchRow.values[2] || "").trim(),
    ]);
  }
  const csv  = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url  = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: `bl-${dayName.toLowerCase()}.csv` }).click();
  URL.revokeObjectURL(url);
}

// ─── Next Break ticker ─────────────────────────────────────────────────────────
function updateNextBreakWidget() {
  const el = document.getElementById("nextBreakContent");
  if (!el) return;
  const data = state.breaksData;
  if (!data?.agents?.length) {
    el.innerHTML = '<span class="ons-placeholder">No data</span>';
    return;
  }
  const JS_DAYS = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
  const now     = new Date();
  const nowMins = now.getHours() * 60 + now.getMinutes();
  const LABELS  = ["1st Break", "Lunch", "2nd Break"];
  const upcoming = [];

  for (const group of groupAgentRows(data.agents)) {
    for (const dayName of [JS_DAYS[now.getDay()], JS_DAYS[(now.getDay() + 6) % 7]]) {
      const row = group.rows.find(r => r.day.toLowerCase() === dayName.toLowerCase());
      if (!row) continue;
      const shiftTime = row.shiftLine || group.shiftLine || "";
      if (!isShiftActiveNow(dayName, shiftTime)) continue;
      row.values.forEach((val, i) => {
        const v = String(val || "").trim();
        if (!v || v.toUpperCase() === "OFF") return;
        const m = v.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/i);
        if (!m) return;
        let hr = parseInt(m[1], 10);
        const mn = m[2] ? parseInt(m[2], 10) : 0;
        const ap = m[3].toUpperCase();
        if (ap === "PM" && hr !== 12) hr += 12;
        if (ap === "AM" && hr === 12) hr = 0;
        let diff = (hr * 60 + mn) - nowMins;
        if (diff <= 0) diff += 24 * 60;
        if (diff > 8 * 60) return;
        if (isInTimeRange(v)) return; // already on break — shown in On Break widget
        upcoming.push({ name: group.name, label: LABELS[i] || `Break ${i+1}`, isLunch: i === 1, diff });
      });
    }
  }
  upcoming.sort((a, b) => a.diff - b.diff);

  if (!upcoming.length) {
    el.innerHTML = '<span class="ons-placeholder">No upcoming breaks</span>';
    return;
  }

  // Group into time buckets
  const BUCKETS = [
    { max:  5, label: "In < 5 min",  cls: "nb-bucket-urgent" },
    { max: 15, label: "In 5–15 min", cls: "nb-bucket-soon"   },
    { max: 30, label: "In 15–30 min",cls: "nb-bucket-soon"   },
    { max: 60, label: "In 30–60 min",cls: "nb-bucket-later"  },
    { max: 120,label: "In 1–2 hrs",  cls: "nb-bucket-later"  },
    { max: 480,label: "In 2–8 hrs",  cls: "nb-bucket-later"  },
  ];

  function timeFmt(mins) {
    const m = Math.round(mins);
    return m < 60 ? `${m}m` : `${Math.floor(m/60)}h ${m % 60}m`;
  }

  let html = `<div class="nb-list">`;
  let lastBucket = -1;
  for (const item of upcoming) {
    const bucketIdx = BUCKETS.findIndex(b => item.diff <= b.max);
    const bucket    = BUCKETS[bucketIdx] ?? BUCKETS[BUCKETS.length - 1];
    if (bucketIdx !== lastBucket) {
      lastBucket = bucketIdx;
      html += `<div class="nb-bucket-label ${bucket.cls}">${bucket.label}</div>`;
    }
    html += `
      <div class="nb-row">
        <span class="nb-row-name">${escapeHtml(item.name)}</span>
        <div class="nb-row-meta">
          <span class="onb-badge ${item.isLunch ? "onb-lunch" : "onb-break"}">${escapeHtml(item.label)}</span>
          <span class="nb-row-time">${timeFmt(item.diff)}</span>
        </div>
      </div>`;
  }
  html += `</div>`;
  el.innerHTML = html;
}

// ─── Auto-refresh countdown ────────────────────────────────────────────────────
function startAutoRefresh() {
  const INTERVAL = 30;
  let secsLeft = INTERVAL;
  function tick() {
    secsLeft--;
    const el = document.getElementById("autoRefreshCountdown");
    if (el) {
      el.textContent = `↻ ${secsLeft}s`;
    }
    if (secsLeft <= 0) {
      secsLeft = INTERVAL;
      // Always refresh both datasets so both tabs and all widgets stay fresh
      state.breaksLoaded   = false;
      state.breaksData     = null;
      state.scheduleLoaded = false;
      state.scheduleData   = null;
      loadBreaksForWidget();
      if (state.activeType === "shifts") {
        // User is on the Shifts tab — reload shift data and re-render
        loadActiveSchedule().then(() => { renderSchedule(); updateOnShiftWidget(); updateTeamBtnCounts(); });
      } else {
        // User is on the B&L tab — reload breaks and re-render; also refresh shift widget silently
        loadActiveSchedule().then(() => { renderSchedule(); updateOnShiftWidget(); updateOnBreakWidget(); updateTeamBtnCounts(); });
      }
    }
  }
  setInterval(tick, 1000);
  tick();
}

// Silently fetch breaks data in the background so the widget works on the Shifts tab
async function loadBreaksForWidget() {
  if (state.breaksLoaded) { updateOnBreakWidget(); updateNextBreakWidget(); return; }
  try {
    const res  = await fetch(BREAKS_API);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    state.breaksData        = data;
    state.breaksLoaded      = true;
    state.breaksLoadError   = null;
  } catch (e) {
    console.error("[breaks widget]", e.message);
    state.breaksLoadError = e.message;
    // Show retry button in the Next Break panel
    const nbEl = document.getElementById("nextBreakContent");
    if (nbEl) {
      nbEl.innerHTML = `<span class="ons-placeholder">Failed to load</span>
        <button class="nb-retry-btn" type="button">↻ Retry</button>`;
      nbEl.querySelector(".nb-retry-btn")?.addEventListener("click", () => {
        nbEl.innerHTML = '<span class="ons-placeholder">Loading…</span>';
        state.breaksLoaded = false;
        state.breaksLoadError = null;
        loadBreaksForWidget();
      });
    }
  }
  updateOnBreakWidget();
  updateNextBreakWidget();
}

function initHub() {
  document.querySelectorAll("[data-hub-type]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeType          = btn.dataset.hubType;
      state.cardDayIdx          = -1;
      state.scheduleShiftFilter = "";   // clear shift filter on tab switch
      // Only invalidate if there's no data yet — preserve fresh data across tab switches
      if (!isActiveLoaded()) {
        setActiveLoaded(false);
        setActiveData(null);
      }
      if (state.scheduleView === "vl" && state.activeType !== "shifts") {
        state.scheduleView = "monthly";
      }
      // Sync legend filter UI
      document.querySelectorAll("[data-shift-filter]").forEach((el) => el.classList.remove("is-active"));
      updateShiftFilterHint();
      document.querySelectorAll("[data-hub-type]").forEach((b) => {
        const isActive = b === btn;
        b.classList.toggle("is-active", isActive);
        b.setAttribute("aria-selected", isActive ? "true" : "false");
      });
      renderScheduleSection();
    });
  });

  // ── Sidebar legend shift-type filter ───────────────────────────────────────
  document.querySelectorAll("[data-shift-filter]").forEach((item) => {
    item.addEventListener("click", () => {
      if (state.activeType !== "shifts") return; // filter only applies to shifts view
      const filter = item.dataset.shiftFilter;
      state.scheduleShiftFilter = state.scheduleShiftFilter === filter ? "" : filter;
      document.querySelectorAll("[data-shift-filter]").forEach((el) =>
        el.classList.toggle("is-active", el.dataset.shiftFilter === state.scheduleShiftFilter)
      );
      updateShiftFilterHint();
      renderSchedule();
    });
    item.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); item.click(); } });
  });

  // ── Density toggle ──────────────────────────────────────────────────────────
  const _densityBtn = document.getElementById("schedDensityBtn");
  // Sync initial button label with the persisted density state
  if (_densityBtn) _densityBtn.textContent = state.scheduleDensity === "compact" ? "⊞ Comfortable view" : "⊞ Compact view";
  _densityBtn?.addEventListener("click", () => {
    state.scheduleDensity = state.scheduleDensity === "comfortable" ? "compact" : "comfortable";
    localStorage.setItem("scheduleDensity", state.scheduleDensity);
    const btn = document.getElementById("schedDensityBtn");
    if (btn) btn.textContent = state.scheduleDensity === "compact" ? "⊞ Comfortable view" : "⊞ Compact view";
    renderSchedule();
  });

  // ── Export CSV (Shifts) ─────────────────────────────────────────────────────
  document.getElementById("schedExportBtn")?.addEventListener("click", schedExportCSV);

  // ── Export CSV (B&L daily) ──────────────────────────────────────────────────
  document.addEventListener("click", (e) => {
    if (e.target.closest("#blDailyExportBtn")) blExportDailyCSV();
  });


  // ── Keyboard shortcuts ──────────────────────────────────────────────────────
  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName?.toLowerCase();
    // "/" focuses search from anywhere; Escape always blurs from an input
    if (tag === "input" || tag === "textarea") {
      if (e.key === "Escape") document.activeElement.blur();
      return;
    }
    if (e.key === "/") {
      e.preventDefault();
      document.getElementById("schedSearchInput")?.focus();
      return;
    }
    // ←/→ navigate days in B&L Daily view, months in Shifts Monthly/Weekly view
    if (state.activeType === "breaks") {
      // In B&L Weekly view, arrow keys do nothing useful — skip
      if (state.scheduleView === "weekly") return;
      const DAYS_KB = ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        const cur = state.cardDayIdx < 0 ? 0 : state.cardDayIdx;
        state.cardDayIdx = (cur - 1 + DAYS_KB.length) % DAYS_KB.length;
        renderSchedule();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        const cur = state.cardDayIdx < 0 ? 0 : state.cardDayIdx;
        state.cardDayIdx = (cur + 1) % DAYS_KB.length;
        renderSchedule();
      } else if (e.key === "t" || e.key === "T") {
        const d = etToday().getDay();
        state.cardDayIdx = d === 0 ? 6 : d - 1;
        renderSchedule();
      }
    } else if (state.activeType === "shifts") {
      // ←/→ navigate months in Monthly view; weeks in Weekly view
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        document.getElementById("schedPrevBtn")?.click();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        document.getElementById("schedNextBtn")?.click();
      } else if (e.key === "t" || e.key === "T") {
        document.getElementById("schedTodayBtn")?.click();
      }
    }
  });

  renderScheduleSection();
  startClocks();
  startAutoRefresh();
  loadBreaksForWidget();
  setInterval(updateOnShiftWidget,  30_000);
  setInterval(updateOnBreakWidget,  30_000);
  setInterval(updateNextBreakWidget, 30_000);
}

// ─── Live timezone clocks ──────────────────────────────────────────────────────
function startClocks() {
  const ET_TZ  = "America/New_York";
  const PHT_TZ = "Asia/Manila";

  // Cache DOM references once — these elements are static for the page lifetime
  const etTime  = document.getElementById("clockET-time");
  const etDate  = document.getElementById("clockET-date");
  const phtTime = document.getElementById("clockPHT-time");
  const phtDate = document.getElementById("clockPHT-date");
  if (!etTime) return;  // clocks not in DOM — bail out

  function fmtTime(tz) {
    return new Date().toLocaleTimeString("en-US", {
      timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true,
    });
  }
  function fmtDate(tz, label) {
    const d = new Date().toLocaleDateString("en-US", {
      timeZone: tz, weekday: "short", month: "short", day: "numeric", year: "numeric",
    });
    return `${d} ${label}`;
  }

  function tick() {
    etTime.textContent  = fmtTime(ET_TZ);
    etDate.textContent  = fmtDate(ET_TZ,  "ET");
    phtTime.textContent = fmtTime(PHT_TZ);
    phtDate.textContent = fmtDate(PHT_TZ, "PHT");
  }

  tick();                        // render immediately on load
  setInterval(tick, 1000);       // then update every second
}

document.addEventListener("DOMContentLoaded", initHub);
