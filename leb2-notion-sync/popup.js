"use strict";
const core = globalThis.LEB2Sync;
const $ = id => document.getElementById(id);
const intervalKeys = ["leb2IntervalMs", "notionIntervalMs"];
for (const key of intervalKeys) {
  for (const ms of core.REQUEST_INTERVALS) $(key).add(new Option(ms / 1000 + " วินาที", String(ms)));
  $(key).value = String(core.requestInterval());
}
let previewData = null;
let selectedKeys = new Set();
let visibleItems = [];
let hiddenByUser = {};
let hiddenRows = [];
let isBusy = false;
let activeOperation = "";
let boundTabId = null;
const views = ["course", "list", "calendar"];
let currentView = "course";
const collapsedCourses = new Set();
const courseControls = new Map();
let calendarMonth = null;
const coursePalette = ["#8571c9", "#4486bf", "#ce8045", "#329977", "#be6385", "#758a45", "#5770ce", "#96745d"];
const courseColors = new Map();

function markCourse(element, item) {
  element.classList.add("course-name");
  element.style.setProperty("--course", courseColors.get(String(item.classId)));
}
let scope = "pending";
let lastHidden = [];
const statusesTH = {pending:"ยังไม่ส่ง", submitted:"ส่งแล้ว", submitted_late:"ส่งช้า", overdue:"เลยกำหนด", unknown:"ไม่ทราบสถานะ"};
const quickButtons = [...document.querySelectorAll("[data-scope]")];
const statusInputs = [...document.querySelectorAll("[data-status]")];

// Scan snapshots contain counts only. Detailed descriptions and signed URLs
// stay in the source tab until specifically requested.
let journal = {entries:{}, runs:[]};
let journalId = "";
let newKeys = new Set();
let parked = new Set();
let restoredSelection = null;
let stopping = false;
const stateNames = {new:"งานใหม่", imported:"นำเข้าแล้ว", changed:"มีการเปลี่ยนแปลง", failed:"นำเข้าไม่สำเร็จ", untracked:"ยังไม่ได้นำเข้า"};
const tabKey = field => core.tabKey(boundTabId, field);

function stateOf(item) {
  const entry = journal.entries[item.key];
  if (entry?.result === "failed") return "failed";
  if (entry) return entry.hash === item.fingerprint ? "imported" : "changed";
  return newKeys.has(item.key) ? "new" : "untracked";
}

function stateBadge(item) {
  const span = document.createElement("span");
  span.className = "sync-state";
  span.dataset.sync = stateOf(item);
  span.textContent = stateNames[span.dataset.sync];
  span.title = "อ้างอิงจากประวัติของส่วนขยายบนเครื่องนี้";
  return span;
}

function currentJournal() {
  return core.journalKey(previewData.userId, previewData.semester, $("database").value.trim());
}

async function loadJournal() {
  if (!previewData) return;
  const id = currentJournal();
  if (id !== journalId) journal = {entries:{}, runs:[]};
  journalId = id;
  const stored = await chrome.storage.local.get([id]);
  if (id !== journalId || !stored[id]) return;
  journal = stored[id];
  if (!$("selected-dialog").open) applyFilters();
}

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => button.closest("dialog").close());
}

async function showTask(item) {
  const dialog = $("task-dialog");
  dialog.dataset.key = item.key;
  $("task-heading").textContent = item.title;
  const deadline = taskDate(item);
  $("task-meta").textContent = [item.className, statusesTH[item.submissionStatus], stateNames[stateOf(item)],
    deadline ? "กำหนดส่ง " + deadline.toLocaleDateString("th-TH", {day:"numeric", month:"short", year:"numeric"}) +
      (core.normalizedDate(item.dueDate).includes("T") ? " " + deadline.toLocaleTimeString("en-GB",{hour:"2-digit",minute:"2-digit"}) : "") : "ไม่มีกำหนดส่ง"].join(" · ");
  $("task-body").textContent = "กำลังอ่านรายละเอียด…";
  $("task-files").replaceChildren();
  $("task-warnings").textContent = "";
  const source = core.safeUrl(item.reference);
  $("task-source").hidden = !source;
  if (source) $("task-source").href = source;
  dialog.showModal();
  dialog.scrollTop = 0;
  try {
    const result = await chrome.tabs.sendMessage(previewData.sourceTabId, {type:"TASK_DETAILS", scanId:previewData.scanId, key:item.key});
    if (!dialog.open || dialog.dataset.key !== item.key) return;
    if (!result?.ok) throw new Error("expired");
    $("task-body").textContent = result.description || "ไม่มีคำอธิบายเพิ่มเติม";
    for (const file of result.attachments || []) {
      const url = core.safeUrl(file.url);
      if (!url) continue;
      const link = document.createElement("a");
      link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
      link.textContent = file.name + " ↗";
      $("task-files").append(link);
    }
    if (!$("task-files").childElementCount) $("task-files").textContent = "ไม่พบลิงก์ที่เปิดได้";
    $("task-warnings").textContent = item.unresolvedAttachments ? "มีไฟล์ที่ไม่มีลิงก์ " + item.unresolvedAttachments + " รายการ โปรดเปิดจาก LEB2" : (result.warnings || []).join(" ");
  } catch {
    if (dialog.dataset.key === item.key) $("task-body").textContent = "รายการนี้หมดอายุแล้ว สแกน LEB2 อีกครั้ง";
  }
}

function renderHistory() {
  const list = $("history-list");
  list.replaceChildren();
  if (!journal.runs.length) list.textContent = "ยังไม่มีประวัติการนำเข้า";
  const results = {created:"สร้างแล้ว", updated:"อัปเดตแล้ว", unchanged:"เหมือนเดิม", failed:"ไม่สำเร็จ"};
  const states = {partial:"ทำได้บางส่วน", stopped:"หยุดแล้ว", failed:"ไม่สำเร็จ", done:"สำเร็จ"};
  for (const [i, run] of journal.runs.entries()) {
    const block = document.createElement("details");
    block.open = i === 0;
    const heading = document.createElement("summary");
    const ok = run.rows.filter(row => row.result !== "failed").length;
    heading.textContent = new Date(run.at).toLocaleString("th-TH",{dateStyle:"medium", timeStyle:"short"}) + " · " + states[run.state] + " · " + ok + "/" + run.total + " งาน";
    block.append(heading);
    if (run.reason) {
      const text = document.createElement("p"); text.textContent = run.reason; block.append(text);
    }
    const retry = new Set();
    for (const row of run.rows) {
      const line = document.createElement("div"); line.className = "history-item";
      const label = document.createElement("b");
      label.textContent = results[row.result]; label.className = row.result;
      line.append(row.title, label); block.append(line);
      if (row.result === "failed" && journal.entries[row.key]?.runId === run.id) retry.add(row.key);
    }
    const hidden = core.hiddenAssignments(hiddenByUser, previewData.userId);
    const eligible = previewData.items.filter(item => retry.has(item.key) && !core.isHidden(hidden,item));
    if (eligible.length) {
      const button = document.createElement("button"); button.type = "button"; button.className = "primary";
      button.textContent = "ลองใหม่เฉพาะที่ไม่สำเร็จ (" + eligible.length + ")";
      button.disabled = isBusy;
      button.addEventListener("click", () => {
        $("history-dialog").close();
        $("search").value = "";
        $("course").value = "all";
        $("sync-filter").value = "failed";
        selectScope("all");
        selectedKeys = new Set(eligible.map(item => item.key));
        syncCheckboxes();
        void persistReview();
        $("review-selected").click();
        inform("ตรวจงานที่ไม่สำเร็จแล้วกดนำเข้า Notion อีกครั้ง");
      });
      block.append(button);
    }
    list.append(block);
  }
}

$("history-open").addEventListener("click", () => {
  renderHistory();
  $("history-dialog").showModal();
  $("history-dialog").scrollTop = 0;
});
$("sync-filter").addEventListener("change", filterChanged);
$("stop-run").addEventListener("click", async () => {
  stopping = true;
  $("stop-run").disabled = true;
  inform("กำลังหยุดหลังจบงานปัจจุบัน…");
  try {
    const reply = await chrome.tabs.sendMessage(boundTabId ?? previewData.sourceTabId, {type:"STOP_RUN"});
    if (!reply?.ok) throw new Error();
  } catch {
    stopping = false;
    $("stop-run").disabled = false;
    inform("ส่งคำขอหยุดไม่ได้ โปรดตรวจสอบแท็บ LEB2", "error");
  }
});

$("reminder").addEventListener("change", async () => {
  if ($("reminder").value === "0") return;
  if (!chrome.permissions) return;
  try {
    if (await chrome.permissions.request({permissions:["notifications"]})) return;
  } catch { /* The user can retry from the extension settings. */ }
  $("reminder").value = "0";
  inform("ยังไม่ได้รับสิทธิ์แจ้งเตือนจาก Chrome", "error");
});

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const paths = {
    down: "m6 9 6 6 6-6",
    clip: "m20 11-9 9a5.5 5.5 0 0 1-8-8l9-9a4 4 0 0 1 6 6l-9 9a2.1 2.1 0 0 1-3-3l9-9",
    book: "M3 5c4-2 6-1 9 1 3-2 5-3 9-1v15c-4-2-6-1-9 1-3-2-5-3-9-1zM12 6v15",
    hide: "M3 3l18 18M9.5 5.3Q10.7 5 12 5c6 0 10 7 10 7s-1.2 2.1-3.6 4.1M6.1 6.1C3.5 8 2 12 2 12s4 7 10 7c2.1 0 4-.8 5.4-1.6M10 10a3 3 0 0 0 4 4",
    external: "M6 18 18 6M7 6h11v11",
    clock: "M12 8v5l3 2",
    check: "m5 12 4 4L19 6",
    task: "M9 4h6v4H9zM9 6H5v15h14V6h-4M8 13h8M8 17h6",
    quiz: "M9 2h6M12 6v2M19 5l-2 2M12 12v4"
  };
  if (name === "clock" || name === "quiz") {
    const circle = document.createElementNS(svg.namespaceURI, "circle");
    circle.setAttribute("cx", "12"); circle.setAttribute("cy", name === "quiz" ? "14" : "12");
    circle.setAttribute("r", name === "quiz" ? "8" : "9"); svg.append(circle);
  }
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name] || paths.task); svg.append(path);
  return svg;
}

function showProgress(progress) {
  if (stopping) return;
  if (progress.total) {
    $("run-progress").max = progress.total;
    $("run-progress").value = progress.current;
  } else $("run-progress").removeAttribute("value");
  if (progress.phase === "importing" && progress.total) {
    inform("กำลังนำเข้า Notion · งานที่ " + progress.current + " จาก " + progress.total);
  } else {
    inform((progress.total ? progress.current + "/" + progress.total + " · " : "") + (progress.message || "").replace(/^Scanning assignments from /, "กำลังสแกนวิชา ")
      .replace(/^Checking assignments from /, "กำลังตรวจสอบวิชา ")
      .replace("LEB2 rate limit. Pausing before retry…", "LEB2 จำกัดความเร็ว กำลังรอก่อนลองใหม่…"));
  }
}

function inform(text, mode = "") {
  $("undo-hide").hidden = true;
  $("message").textContent = text;
  $("message").className = `message ${mode}`;
  $("connection-feedback").textContent = text;
  $("connection-feedback").hidden = !$("connection").open;
}

let savedFields = {};
function rememberSettings() {
  savedFields = Object.fromEntries([...intervalKeys, "token", "database", "reminder"].map(key => [key, $(key).value]));
}

function openSettings() {
  $("filter-menu").open = false;
  $("connection-feedback").hidden = true;
  rememberSettings();
  if (!$("connection").open) $("connection").showModal();
}

function closeSettings(saved = false) {
  if (saved !== true) {
    for (const [key, value] of Object.entries(savedFields)) $(key).value = value;
  }
  if ($("connection").open) $("connection").close();
  $("settings-toggle").focus();
}

function closePlanner() {
  if (window.parent !== window) window.parent.postMessage({type: "LEB2_PLANNER_CLOSE"}, "https://app.leb2.org");
  else window.close();
}

function renderHidden() {
  $("hidden-count").textContent = String(hiddenRows.length);
  if (!$("hidden-dialog").open) return;
  const rows = hiddenRows.map(item => {
    const row = document.createElement("div");
    row.className = "hidden-row";
    const name = document.createElement("strong");
    name.textContent = item.title;
    const course = document.createElement("span");
    course.textContent = item.className;
    markCourse(course, item);
    const restore = document.createElement("button");
    restore.type = "button";
    restore.className = "secondary";
    restore.textContent = "แสดงอีกครั้ง";
    restore.setAttribute("aria-label", "แสดงอีกครั้ง " + item.title);
    restore.disabled = isBusy;
    restore.addEventListener("click", () => changeVisibility([item.key], false));
    row.append(name, course, restore);
    return row;
  });
  $("hidden-list").replaceChildren(...rows);
  if (!rows.length) $("hidden-dialog").close();
}

function updateHidden(saved) {
  hiddenByUser = saved || {};
  if (!previewData) return;
  applyFilters();
  renderHidden();
}

async function changeVisibility(keys, hide) {
  if (isBusy || !keys.length || !previewData) return;
  const owner = previewData.userId;
  const saveVisibility = async () => {
    const {hiddenByUser: saved = {}} = await chrome.storage.local.get(["hiddenByUser"]);
    const hidden = core.hiddenAssignments(saved, owner);
    for (const key of keys) {
      if (hide) hidden.add(key);
      else hidden.delete(key);
    }
    const next = {...saved, ["user:" + owner]: [...hidden]};
    await chrome.storage.local.set({hiddenByUser: next});
    updateHidden(next);
  };
  busy(true, "visibility");
  try {
    if (navigator.locks) await navigator.locks.request("leb2-planner-visibility", saveVisibility);
    else await saveVisibility();
    const group = keys.length === 1 && keys[0].startsWith("course:");
    inform(hide ? (group ? "ซ่อนทั้งวิชาแล้ว" : "เอาออกแล้ว " + keys.length + " งาน") + " · กู้คืนได้ที่เมนูที่ซ่อน" : "นำงานกลับมาแล้ว เลือกอีกครั้งเพื่อนำเข้า", "ok");
    lastHidden = hide ? keys : [];
    $("undo-hide").hidden = !hide;
  } catch (error) {
    inform(errorMessage(error), "error");
    $("hidden-dialog").close();
  } finally { busy(false); }
}

$("undo-hide").addEventListener("click", () => changeVisibility(lastHidden, false));
$("show-hidden").prepend(icon("hide"));
$("hide-selected").prepend(icon("hide"));
$("hide-selected").addEventListener("click", () => changeVisibility([...selectedKeys], true));
$("show-hidden").addEventListener("click", () => {
  $("hidden-dialog").showModal();
  renderHidden();
});
$("restore-all").addEventListener("click", () => changeVisibility([...new Set(hiddenRows.flatMap(item => item.keys || [item.key]))], false));
for (const id of ["hidden-close", "hidden-done"]) $(id).addEventListener("click", () => $("hidden-dialog").close());

function selectedItems() {
  return visibleItems.filter(item => selectedKeys.has(item.key));
}

$("review-selected").addEventListener("click", () => {
  // Keep this snapshot stable so an unchecked job can be reselected before closing.
  const sections = [];
  let index = 0;
  for (const items of byCourse(selectedItems())) {
    const heading = document.createElement("h3");
    heading.textContent = items[0].className;
    markCourse(heading, items[0]);
    sections.push(heading);
    for (const item of items) sections.push(taskRow(item, "review-task-" + index++, "review"));
  }
  $("selected-list").replaceChildren(...sections);
  $("selected-dialog").showModal();
  $("selected-list").scrollTop = 0;
});
for (const id of ["selected-close", "selected-done"]) $(id).addEventListener("click", () => $("selected-dialog").close());
$("selected-dialog").addEventListener("close", () => {
  $("selected-list").replaceChildren();
  if (!selectedKeys.size) $("select-visible").focus();
});
function clearSelection() {
  selectedKeys.clear();
  syncCheckboxes();
  void persistReview();
}
$("clear-selection").addEventListener("click", clearSelection);
$("clear-partial").addEventListener("click", () => {
  clearSelection();
  $("select-visible").focus();
});

function selectionUI() {
  const count = selectedKeys.size;
  const courseCount = new Set(selectedItems().map(item => item.classId)).size;
  const summary = count + " งาน · " + courseCount + " วิชา";
  $("selection-count").textContent = count ? "เลือกแล้ว " + summary : "เลือกงานที่จะนำเข้า";
  $("review-selected").hidden = !count;
  $("review-selected").disabled = isBusy;
  $("selected-title").textContent = "เลือกแล้ว " + summary;
  $("clear-selection").disabled = isBusy || !count;
  for (const {items, checkbox, countLabel} of courseControls.values()) {
    const n = items.filter(item => selectedKeys.has(item.key)).length;
    checkbox.checked = n === items.length;
    checkbox.indeterminate = n > 0 && n < items.length;
    checkbox.disabled = isBusy;
    countLabel.textContent = "เลือก " + n + "/" + items.length + " งาน";
  }
  $("hide-selected").lastChild.textContent = count ? "เอาออก (" + count + ")" : "เอาออก";
  $("select-label").textContent = currentView === "calendar" ? "เลือกทุกเดือน" : "เลือกทั้งหมด";
  $("visible-count").textContent = visibleItems.length + " งาน" + (currentView === "course" && courseControls.size ? " · " + courseControls.size + " วิชา" : "");
  $("select-visible").checked = visibleItems.length > 0 && count === visibleItems.length;
  $("select-visible").indeterminate = count > 0 && count < visibleItems.length;
  $("clear-partial").hidden = !$("select-visible").indeterminate;
  $("clear-partial").disabled = isBusy;
  $("select-visible").disabled = isBusy || !visibleItems.length;
  $("hide-selected").disabled = isBusy || !count;
  $("show-hidden").disabled = isBusy || !hiddenRows.length;
  $("restore-all").disabled = isBusy || !hiddenRows.length;
  $("import").disabled = isBusy || !count || (!$("term-prompt").hidden && $("semester").value !== previewData?.semester);
  $("import-label").textContent = isBusy && activeOperation === "import" ? "กำลังนำเข้า…" :
    ($("token").value.trim() && $("database").value.trim() ? "นำเข้า Notion" : "เชื่อมต่อ Notion") + (count ? " (" + count + ")" : "");
  const filteredSync = $("sync-filter").value !== "all";
  $("filter-count").hidden = scope !== "custom" && !filteredSync;
  $("filter-count").textContent = String((scope === "custom" ? filters().statuses.length : 0) + Number(filteredSync));
  $("clear-filters").hidden = !(filteredSync || $("search").value || $("course").value !== "all" || scope === "custom");
}

function busy(flag, action = "") {
  isBusy = flag;
  activeOperation = flag ? action : "";
  $("run-controls").hidden = !flag || !["scan", "import"].includes(action);
  if (!flag) {
    stopping = false;
    $("stop-run").disabled = false;
    $("run-progress").removeAttribute("value");
  }
  for (const id of [...intervalKeys, "save", "test", "sync", "semester", "scan-term", "auto", "token", "database", "empty-scan", "search", "course", "sort", "history-open", "sync-filter", "reminder", "settings-toggle"]) $(id).disabled = flag;
  for (const input of document.querySelectorAll("[data-scope], #undo-hide, #clear-filters, [data-status], .task-checkbox, .hide-task, .hide-course, .hidden-row button")) input.disabled = flag;
  $("sync").classList.toggle("is-busy", flag && action === "scan");
  $("sync").setAttribute("aria-busy", String(flag && action === "scan"));
  $("sync-label").textContent = flag && action === "scan" ? "กำลังสแกน…" : "สแกนอีกครั้ง";
  $("empty-scan").textContent = flag && action === "scan" ? "กำลังสแกน…" : "สแกน LEB2";
  $("import").setAttribute("aria-busy", String(flag && action === "import"));
  selectionUI();
}

function stats(data) {
  $("results").hidden = !data;
  for (const key of ["created", "updated", "unchanged"]) $(key).textContent = data?.[key] ?? "—";
  $("import-notes").hidden = !(data?.warningCount > 0);
  $("notes-label").textContent = `หมายเหตุการนำเข้า (${data?.warningCount || 0})`;
  $("notes-list").replaceChildren();
  for (const note of data?.warnings || []) {
    const li = document.createElement("li"); li.textContent = note; $("notes-list").append(li);
  }
}

function completionMessage(data) {
  return "นำเข้าสำเร็จ · สร้าง " + data.created + " · อัปเดต " + data.updated + " · เหมือนเดิม " + data.unchanged +
    " · " + (data.attachments || 0) + " ลิงก์";
}

function showLastSync(value) {
  $("last").textContent = "นำเข้าล่าสุด · " + new Date(value).toLocaleString("en-GB", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZoneName: "short"
  });
}

function updateConnectionHint(configured) {
  $("settings-toggle").title = configured ? "ตั้งค่า Notion" : "เชื่อมต่อ Notion";
  $("connection-hint").textContent = configured ? "ตั้งค่า" : "เชื่อมต่อ Notion";
  $("settings-toggle").classList.toggle("configured", configured);
  selectionUI();
}

function filters() {
  return core.normalizeFilters({
    statuses: [...document.querySelectorAll("[data-status]:checked")].map(input => input.dataset.status),
    course: $("course").value, query: $("search").value
  });
}

function restoreFilters(value) {
  const saved = core.normalizeFilters(value);
  for (const input of document.querySelectorAll("[data-status]")) input.checked = saved.statuses.includes(input.dataset.status);
  $("search").value = saved.query;
  return saved;
}

function persistReview() {
  return chrome.storage.local.set({
    [tabKey("reviewFilters")]: filters(), [tabKey("reviewScope")]: scope, reviewLayout: currentView, reviewSort: $("sort").value,
    [tabKey("reviewSelection")]: previewData ? {scanId:previewData.scanId, userId:previewData.userId,
      semester:previewData.semester, keys:[...selectedKeys, ...parked], statuses: Object.fromEntries(
        previewData.items.filter(item => selectedKeys.has(item.key) || parked.has(item.key)).map(item => [item.key,item.submissionStatus]))} : null
  }).catch(error => inform(String(error.message || error), "error"));
}

function taskDate(item) {
  if (!item.dueDate) return null;
  try {
    const date = core.normalizedDate(item.dueDate);
    return new Date(date.includes("T") ? date : `${date}T12:00:00`);
  } catch { return null; }
}

function daysLeft(date) {
  const day = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return (day(date) - day(new Date())) / 86400000;
}

function dueInfo(item) {
  const due = document.createElement("span");
  due.className = "deadline";
  const date = taskDate(item);
  if (!date) { due.textContent = "ไม่มีกำหนด"; return due; }
  const days = daysLeft(date);
  const literal = date.toLocaleDateString("th-TH", {day:"numeric", month:"short",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : {year:"numeric"})});
  due.textContent = days === 0 ? "วันนี้" : days === 1 ? "พรุ่งนี้" : literal;
  due.title = literal;
  if (item.submissionStatus === "overdue") due.classList.add("overdue");
  if (item.submissionStatus === "pending" && days >= 0 && days <= 1) due.classList.add("urgent");
  if (core.normalizedDate(item.dueDate).includes("T")) {
    const time = document.createElement("small");
    time.textContent = date.toLocaleTimeString("en-GB", {hour:"2-digit", minute:"2-digit"}) + " น.";
    due.append(time);
  }
  return due;
}

function statusScope() {
  const checked = statusInputs.filter(input => input.checked);
  if (checked.length === statusInputs.length) return "all";
  return checked.length === 1 && checked[0].dataset.status === "pending" ? "pending" : "custom";
}

function selectScope(next) {
  scope = next;
  if (next === "new") $("sync-filter").value = "all";
  for (const input of statusInputs) input.checked = next === "all" || input.dataset.status === "pending";
  $("filter-menu").open = false;
  filterChanged();
}

for (const button of quickButtons) button.addEventListener("click", () => selectScope(button.dataset.scope));
$("clear-filters").addEventListener("click", () => {
  $("course").value = "all";
  $("search").value = "";
  $("sync-filter").value = "all";
  selectScope(scope === "custom" ? "pending" : scope);
});
$("filter-done").addEventListener("click", () => { $("filter-menu").open = false; });

function syncCheckboxes() {
  for (const input of document.querySelectorAll(".task-checkbox")) {
    input.checked = selectedKeys.has(input.dataset.key);
    input.closest(".task-row")?.classList.toggle("is-selected", input.checked);
  }
  selectionUI();
}

function taskCheckbox(item, id) {
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox"; checkbox.id = id; checkbox.className = "task-checkbox";
  checkbox.dataset.key = item.key; checkbox.checked = selectedKeys.has(item.key); checkbox.disabled = isBusy;
  checkbox.setAttribute("aria-label", `เลือก ${item.title} (${item.className})`);
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) selectedKeys.add(item.key); else selectedKeys.delete(item.key);
    syncCheckboxes();
    void persistReview();
  });
  return checkbox;
}

function taskRow(item, id, mode = "list") {
  const row = document.createElement("article");
  row.className = `task-row${selectedKeys.has(item.key) ? " is-selected" : ""}`;
  const checkbox = taskCheckbox(item, id);
  const label = document.createElement("label"); label.htmlFor = id; label.className = "task-content";
  const title = document.createElement("span"); title.className = "task-title"; title.textContent = item.title;
  const details = document.createElement("span");
  details.className = "task-course";
  if (mode === "list") {
    const course = document.createElement("span");
    markCourse(course, item);
    course.textContent = item.className;
    details.append(course);
  }
  if (item.type === "QUZ") {
    const quiz = document.createElement("span");
    quiz.textContent = "แบบทดสอบ";
    details.append(quiz);
  }
  if (item.attachmentCount) {
    const links = document.createElement("span");
    links.className = "attachment-count";
    links.append(icon("clip"), item.attachmentCount + " ลิงก์");
    details.append(links);
  }
  if (mode === "review" || scope === "all" || scope === "custom") {
    const status = document.createElement("span");
    status.className = "status-badge";
    status.dataset.state = item.submissionStatus;
    status.textContent = statusesTH[item.submissionStatus] || statusesTH.unknown;
    details.append(status);
  }
  details.append(stateBadge(item));
  label.append(title, details, dueInfo(item));
  row.append(checkbox, label);
  if (mode === "review") return row;
  const open = document.createElement("button");
  open.type = "button"; open.className = "icon-button details-task";
  open.title = "ดูรายละเอียดและไฟล์แนบ";
  open.setAttribute("aria-label", "ดูรายละเอียด " + item.title);
  open.append(icon("task"));
  open.addEventListener("click", () => showTask(item));
  row.append(open);
  const hide = document.createElement("button");
  hide.type = "button";
  hide.className = "hide-task";
  hide.title = "ซ่อนงานนี้";
  hide.setAttribute("aria-label", "ซ่อน " + item.title + " (" + item.className + ")");
  hide.append(icon("hide"));
  hide.disabled = isBusy;
  hide.addEventListener("click", () => changeVisibility([item.key], true));
  row.append(hide);
  const url = core.safeUrl(item.reference);
  if (url) {
    const link = document.createElement("a");
    link.title = "เปิดใน LEB2"; link.className = "task-open"; link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer"; link.append(icon("external"));
    link.setAttribute("aria-label", `เปิด ${item.title} ใน LEB2`); row.append(link);
  }
  return row;
}

function sortedItems(items) {
  return [...items].sort((a, b) => {
    if ($("sort").value === "title") return a.title.localeCompare(b.title);
    const aDate = taskDate(a), bDate = taskDate(b);
    if (!aDate) return bDate ? 1 : 0;
    if (!bDate) return -1;
    return ($("sort").value === "due-desc" ? -1 : 1) * (aDate - bDate);
  });
}

const courseNames = new Intl.Collator("th", {numeric:true, sensitivity:"base"});

function byCourse(items) {
  const groups = new Map();
  for (const item of sortedItems(items)) {
    const key = String(item.classId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  // Keep course positions stable when changing the order of assignments.
  return [...groups.values()].sort((a, b) => courseNames.compare(a[0].className, b[0].className));
}

function updateGroups() {
  let expanded = 0;
  for (const [id, {toggle, tasks}] of courseControls) {
    tasks.hidden = collapsedCourses.has(id);
    toggle.setAttribute("aria-expanded", String(!tasks.hidden));
    if (!tasks.hidden) expanded++;
  }
  $("toggle-groups").hidden = currentView !== "course" || courseControls.size < 2;
  $("toggle-groups").textContent = expanded ? "ย่อทุกวิชา" : "ขยายทุกวิชา";
}

$("toggle-groups").addEventListener("click", () => {
  const collapse = [...courseControls.values()].some(group => !group.tasks.hidden);
  for (const id of courseControls.keys()) {
    if (collapse) collapsedCourses.add(id); else collapsedCourses.delete(id);
  }
  updateGroups();
  $("workspace-main").scrollTop = 0;
});

function renderList() {
  courseControls.clear();
  const fragment = document.createDocumentFragment();
  if (currentView === "list") {
    sortedItems(visibleItems).forEach((item, i) => fragment.append(taskRow(item, "list-task-" + i)));
  } else if (currentView === "course") {
    let index = 0;
    for (const items of byCourse(visibleItems)) {
      const classId = String(items[0].classId);
      const name = items[0].className;
      const group = document.createElement("section");
      group.className = "course-group";
      group.setAttribute("aria-label", name);
      group.dataset.course = classId;
      const info = document.createElement("div");
      info.className = "course-info";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "course-checkbox";
      checkbox.setAttribute("aria-label", "เลือกทุกงานที่แสดงใน " + name);
      checkbox.title = "เลือกหรือยกเลิกเฉพาะงานที่แสดงในวิชานี้";
      checkbox.addEventListener("change", () => {
        for (const item of items) {
          if (checkbox.checked) selectedKeys.add(item.key); else selectedKeys.delete(item.key);
        }
        syncCheckboxes();
        void persistReview();
      });
      const heading = document.createElement("h3");
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "course-toggle";
      toggle.title = "ย่อหรือขยายรายวิชา";
      const book = icon("book");
      book.style.color = courseColors.get(classId);
      const title = document.createElement("span");
      title.textContent = name;
      const countLabel = document.createElement("span");
      countLabel.className = "course-count";
      toggle.append(book, title, countLabel, icon("down"));
      heading.append(toggle);
      const hideCourse = document.createElement("button");
      hideCourse.className = "icon-button hide-course";
      hideCourse.type = "button";
      hideCourse.title = "ซ่อนทั้งวิชา รวมงานใหม่ในอนาคต";
      hideCourse.setAttribute("aria-label", "ซ่อนทั้งวิชา " + name);
      hideCourse.append(icon("hide"));
      hideCourse.disabled = isBusy;
      hideCourse.addEventListener("click", () => changeVisibility(["course:" + classId], true));
      info.append(checkbox, heading, hideCourse);
      const tasks = document.createElement("div");
      tasks.className = "course-tasks";
      tasks.id = "course-tasks-" + courseControls.size;
      toggle.setAttribute("aria-controls", tasks.id);
      toggle.addEventListener("click", () => {
        if (tasks.hidden) collapsedCourses.delete(classId); else collapsedCourses.add(classId);
        updateGroups();
      });
      for (const item of items) tasks.append(taskRow(item, "list-task-" + index++, "course"));
      courseControls.set(classId, {items, checkbox, countLabel, toggle, tasks});
      group.append(info, tasks);
      fragment.append(group);
    }
  }
  $("task-list").replaceChildren(fragment);
  updateGroups();
}

const dayKey = date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

function renderCalendar() {
  if (!calendarMonth) {
    const dates = visibleItems.map(taskDate).filter(Boolean).sort((a, b) => a - b);
    const base = dates[0] || new Date();
    calendarMonth = new Date(base.getFullYear(), base.getMonth(), 1);
  }
  $("calendar-month").textContent = calendarMonth.toLocaleDateString("th-TH", {month: "long", year: "numeric"});
  const first = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const count = Math.ceil((offset + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7) * 7;
  const buckets = new Map(), undated = [];
  for (const item of sortedItems(visibleItems)) {
    const date = taskDate(item);
    if (!date) { undated.push(item); continue; }
    const key = dayKey(date);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(item);
  }
  const fragment = document.createDocumentFragment();
  const today = dayKey(new Date());
  for (let index = 0; index < count; index++) {
    const date = new Date(first.getFullYear(), first.getMonth(), 1 - offset + index);
    const cell = document.createElement("div");
    cell.className = "calendar-day" + (date.getMonth() !== first.getMonth() ? " outside-month" : "") + (dayKey(date) === today ? " today" : "");
    cell.setAttribute("aria-label", date.toLocaleDateString("th-TH", {day: "numeric", month: "long", year: "numeric"}));
    const number = document.createElement("span"); number.className = "day-number"; number.textContent = String(date.getDate()); cell.append(number);
    for (const [taskIndex, item] of (buckets.get(dayKey(date)) || []).entries()) {
      const card = document.createElement("div"); card.className = "calendar-task";
      const id = `calendar-task-${index}-${taskIndex}`;
      const label = document.createElement("label"); label.htmlFor = id; label.append(document.createTextNode(item.title));
      const course = document.createElement("span"); course.textContent = item.className; markCourse(course, item); label.append(course);
      label.append(stateBadge(item));
      card.append(taskCheckbox(item, id), label); cell.append(card);
    }
    fragment.append(cell);
  }
  $("calendar-grid").replaceChildren(fragment);
  $("undated-section").hidden = !undated.length;
  $("calendar-undated").hidden = !undated.length;
  $("calendar-undated").textContent = `${undated.length} งานไม่มีกำหนด`;
  $("undated-tasks").replaceChildren(...undated.map((item, index) => taskRow(item, `undated-task-${index}`)));
}

function renderRows() {
  renderList();
  if (currentView === "calendar") renderCalendar();
  else {
    $("calendar-grid").replaceChildren();
    $("undated-tasks").replaceChildren();
  }
  $("empty-list").hidden = visibleItems.length > 0;
  if (!visibleItems.length) {
    const filtered = $("search").value || $("course").value !== "all" || $("sync-filter").value !== "all" || scope === "custom";
    const [title, hint] = !previewData?.items.length
      ? ["ไม่พบงานในเทอมนี้", "ตรวจสอบเทอมที่หน้า Class แล้วลองสแกนอีกครั้ง"]
      : previewData.items.every(item => core.isHidden(core.hiddenAssignments(hiddenByUser, previewData.userId),item))
      ? ["ซ่อนงานทั้งหมดไว้แล้ว", "เปิด “ที่ซ่อน” เพื่อเลือกงานที่ต้องการแสดงอีกครั้ง"]
      : filtered
      ? ["ไม่พบงานที่ตรงกับตัวกรอง", "ลองเปลี่ยนคำค้นหาหรือกด “ล้างตัวกรอง”"]
      : [({new:"ไม่มีงานใหม่ที่ยังไม่ส่งในการสแกนนี้", soon:"ไม่มีงานใกล้ส่งใน 7 วันนี้", undated:"ไม่มีงานที่ไม่มีกำหนดส่ง", pending:"ไม่มีงานค้างส่งในกลุ่มนี้"})[scope] || "ไม่พบงานในกลุ่มนี้",
        "ดูงานทุกสถานะได้ที่ “ทั้งหมด”" + (hiddenRows.length ? " หรือเปิด “ที่ซ่อน” เพื่อกู้คืนงาน" : "")];
    $("empty-list").querySelector("h2").textContent = title;
    $("empty-list").querySelector("p").textContent = hint;
  }
  $("list-view").hidden = currentView === "calendar" || !visibleItems.length;
  $("calendar-view").hidden = currentView !== "calendar" || !visibleItems.length;
  selectionUI();
}

function switchView(view) {
  $("workspace-main").scrollTop = 0;
  currentView = view;
  updateViewTabs();
  if (previewData) renderRows();
  void persistReview();
}

function updateViewTabs() {
  document.body.classList.toggle("is-calendar", currentView === "calendar");
  $("list-view").setAttribute("aria-labelledby", currentView === "course" ? "course-tab" : "list-tab");
  for (const name of views) {
    $(`${name}-tab`).setAttribute("aria-selected", String(name === currentView));
    $(`${name}-tab`).tabIndex = name === currentView ? 0 : -1;
  }
}

function applyFilters(selectAll = false) {
  $("selected-dialog").close();
  const all = previewData?.items || [];
  const hidden = core.hiddenAssignments(hiddenByUser, previewData?.userId);
  hiddenRows = all.filter(item => hidden.has(item.key) && !hidden.has("course:" + item.classId));
  for (const items of byCourse(all.filter(item => hidden.has("course:" + item.classId)))) {
    const key = "course:" + items[0].classId;
    hiddenRows.push({...items[0], key, keys:[key, ...items.map(item => item.key)], title:"ทั้งวิชา · " + items.length + " งาน"});
  }
  $("hidden-count").textContent = String(hiddenRows.length);
  const syncFilter = $("sync-filter").value;
  const available = all.filter(item => !core.isHidden(hidden,item) && (syncFilter === "all" || stateOf(item) === syncFilter));
  const base = core.filterItems(available, {...filters(), statuses: Object.keys(statusesTH)});
  const pending = base.filter(item => item.submissionStatus === "pending");
  const groups = {all:base, pending, new:pending.filter(item => stateOf(item) === "new"), undated:pending.filter(item => !item.dueDate),
    soon:pending.filter(item => {
      const date = taskDate(item);
      const days = date && daysLeft(date);
      return days !== null && days >= 0 && days < 7;
    })};
  for (const button of quickButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.scope === scope));
    button.querySelector("span").textContent = groups[button.dataset.scope].length;
  }
  visibleItems = groups[scope] ?? core.filterItems(available, filters());
  const keys = new Set(visibleItems.map(item => item.key));
  // Search temporarily parks non-matching selections. Only visible keys can import.
  const candidates = new Set([...selectedKeys, ...parked]);
  const outsideSearch = $("search").value ? core.filterItems(available, {...filters(),query:""}) : [];
  parked = new Set(outsideSearch.filter(item => candidates.has(item.key) && !keys.has(item.key)).map(item => item.key));
  selectedKeys = selectAll ? new Set(visibleItems.filter(item => item.submissionStatus === "pending").map(item => item.key)) :
    new Set([...candidates].filter(key => keys.has(key)));
  renderRows(); void persistReview();
}

function previewMessage() {
  if (previewData?.requiresReview) return "ข้อมูลเปลี่ยนไป กรุณาเลือกงานอีกครั้ง";
  return "";
}

function acceptPreview(value, savedSelection = null) {
  if (!value || !Array.isArray(value.items) || !Number.isSafeInteger(value.sourceTabId)) return;
  if (boundTabId !== null && value.sourceTabId !== boundTabId) return;
  if (previewData?.scanId === value.scanId) return;
  const prior = previewData || restoredSelection;
  const changedTerm = prior && (value.semester !== prior.semester || value.userId !== prior.userId);
  const previous = previewData;
  if (!previous && !savedSelection) savedSelection = restoredSelection;
  restoredSelection = null;
  const previousKeys = new Set([...selectedKeys, ...parked]);
  parked.clear();
  if (changedTerm) {
    $("search").value = "";
    restoreFilters({});
    $("sync-filter").value = "all";
    scope = "pending";
  }
  const courseValue = changedTerm ? "all" : $("course").value;
  $("hidden-dialog").close();
  lastHidden = [];
  collapsedCourses.clear();
  $("workspace-main").scrollTop = 0;
  showTerms(value.semesterChoices, value.semester);
  $("scan-info").textContent = (value.semester ? "เทอม " + value.semester : "วิชาที่แสดงบนหน้า Class") + "  ·  พบ " + value.items.length + " งาน  ·  สแกนล่าสุด " +
    new Date(value.scannedAt || Date.now()).toLocaleTimeString("en-GB", {hour:"2-digit", minute:"2-digit"}) + " น.";
  $("task-dialog").close();
  $("history-dialog").close();
  $("history-open").hidden = false;
  previewData = value;
  newKeys = new Set(value.newKeys || value.items.map(item => item.key));
  void loadJournal();
  calendarMonth = null;
  $("review").hidden = false; $("empty-state").hidden = true;
  const courses = new Map(value.items.map(item => [String(item.classId), item.className]));
  courseColors.clear();
  [...courses.keys()].sort().forEach((id, index) => courseColors.set(id, coursePalette[index % coursePalette.length]));
  const options = document.createDocumentFragment();
  const all = document.createElement("option"); all.value = "all"; all.textContent = "ทุกวิชา"; options.append(all);
  for (const [id, name] of [...courses].sort((a,b) => courseNames.compare(a[1], b[1]))) {
    const option = document.createElement("option"); option.value = id; option.textContent = name; options.append(option);
  }
  $("course").replaceChildren(options); $("course").value = courses.has(courseValue) ? courseValue : "all";
  const unknown = value.items.filter(item => item.submissionStatus === "unknown").length;
  $("unknown-note").hidden = !unknown;
  $("unknown-note").textContent = "มี " + unknown + " งานที่ไม่ทราบสถานะ ดูได้ในแท็บทั้งหมด";
  const savedMatch = savedSelection && Array.isArray(savedSelection.keys) &&
    (savedSelection.scanId === value.scanId || (savedSelection.userId === value.userId && savedSelection.semester === value.semester));
  const keep = previous && !changedTerm;
  const original = keep ? new Map(previous.items.map(item => [item.key,item.submissionStatus])) : null;
  const remembered = keep ? previousKeys : new Set(savedMatch ? savedSelection.keys : []);
  selectedKeys = new Set(value.items.filter(item => {
    const status = original ? original.get(item.key) : savedSelection?.statuses?.[item.key];
    return remembered.has(item.key) && (!status || status === item.submissionStatus);
  }).map(item => item.key));
  if (value.requiresReview && savedSelection?.scanId !== value.scanId) selectedKeys.clear();
  applyFilters(!value.requiresReview && !keep && !savedMatch);
  inform(previewMessage());
}

function errorMessage(error) {
  const message = String(error.message || error);
  if (message.includes("หยุดการนำเข้าแล้ว")) {
    const count = message.match(/(\d+\/\d+) completed/);
    return "หยุดแล้ว" + (count ? " · สำเร็จ " + count[1] + " งาน" : "") + " · งานที่นำเข้าสำเร็จยังอยู่ใน Notion";
  }
  return /Receiving end does not exist|Could not establish connection|No tab with id|message port closed/i.test(message) ?
    "รีเฟรชแท็บ LEB2 หลังโหลดส่วนขยายใหม่ แล้วสแกนอีกครั้ง" : message;
}

async function load() {
  const context = await chrome.runtime.sendMessage({type: "GET_UI_CONTEXT"}).catch(() => null);
  if (context?.ok && Number.isSafeInteger(context.sourceTabId)) boundTabId = context.sourceTabId;
  const localFields = ["syncProgress","lastResult","lastSync","lastError","reviewSelection"];
  const saved = await chrome.storage.local.get([...localFields.map(tabKey), "reminderMinutes",

    ...intervalKeys, "hiddenByUser", "notionToken", "dataSourceId", "autoSync", "latestPreview", tabKey("reviewFilters"), tabKey("reviewScope"), "reviewLayout", "reviewSort"]);
  for (const field of localFields) saved[field] = saved[tabKey(field)];
  restoredSelection = saved.reviewSelection;
  hiddenByUser = saved.hiddenByUser || {};
  $("reminder").value = String(saved.reminderMinutes || 0);
  $("token").value = saved.notionToken || ""; $("database").value = saved.dataSourceId || "";
  $("auto").checked = !!saved.autoSync;
  for (const key of intervalKeys) $(key).value = String(core.requestInterval(saved[key]));
  updateConnectionHint(!!(saved.notionToken && saved.dataSourceId));
  const savedFilters = restoreFilters(saved[tabKey("reviewFilters")]);
  const savedScope = saved[tabKey("reviewScope")];
  scope = ["soon", "undated", "new"].includes(savedScope) ? savedScope : statusScope();
  if (["due-asc", "due-desc", "title"].includes(saved.reviewSort)) $("sort").value = saved.reviewSort;
  currentView = views.includes(saved.reviewLayout) ? saved.reviewLayout : "course";
  updateViewTabs();
  stats(saved.lastResult); selectionUI();
  if (saved.lastSync) showLastSync(saved.lastSync);
  const sourceId = boundTabId ?? saved.latestPreview?.sourceTabId;
  if (Number.isSafeInteger(sourceId) && !previewData) {
    try {
      const response = await chrome.tabs.sendMessage(sourceId, {type: "GET_PREVIEW"});
      if (response?.ok && response.preview) {
        $("course").append(new Option("", savedFilters.course)); $("course").value = savedFilters.course;
        acceptPreview({...response.preview, sourceTabId: sourceId}, saved.reviewSelection);
      } else if (saved.latestPreview?.sourceTabId === sourceId) inform("รายการเดิมหมดอายุแล้ว กดสแกน LEB2 อีกครั้ง");
    } catch { if (saved.latestPreview) inform("ไม่พบรายการเดิม กรุณาสแกน LEB2 อีกครั้ง"); }
  }
  if (saved.syncProgress && Date.now() - saved.syncProgress.at < 10 * 60 * 1000) {
    const tabs = boundTabId !== null ? [{id: boundTabId}] : await chrome.tabs.query({url: "https://app.leb2.org/*"});
    const statuses = await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, {type: "IMPORT_STATUS"})));
    const running = statuses.find(status => status.status === "fulfilled" && status.value?.running)?.value;
    busy(!!running, running?.operation || "import");
    if (running) showProgress(saved.syncProgress);
    else inform("การทำงานครั้งก่อนถูกขัดจังหวะ กดสแกนอีกครั้งเพื่อเริ่มใหม่");
    if (!running) await chrome.storage.local.set({[tabKey("syncProgress")]: null});
  } else if (saved.lastError) inform(errorMessage(saved.lastError), "error");
}

async function save(announce = true) {
  const notionToken = $("token").value.trim(), dataSourceId = $("database").value.trim();
  const intervals = Object.fromEntries(intervalKeys.map(key => [key, core.requestInterval($(key).value)]));
  await chrome.storage.local.set({notionToken, dataSourceId, autoSync: $("auto").checked, reminderMinutes:Number($("reminder").value), ...intervals});
  rememberSettings();
  updateConnectionHint(!!(notionToken && dataSourceId));
  if (announce) inform("บันทึกการตั้งค่าแล้ว", "ok");
}

function showTerms(terms, selected) {
  $("term-prompt").hidden = !terms?.length;
  $("semester").replaceChildren(...(terms || []).map(term => new Option(term, term)));
  if (selected) $("semester").value = selected;
}
$("semester").addEventListener("change", selectionUI);
$("scan-term").addEventListener("click", scan);

async function scan() {
  busy(true, "scan"); $("filter-menu").open = false;
  inform("กำลังค้นหางานจาก LEB2…");
  try {
    let sourceId = boundTabId;
    if (sourceId === null) {
      const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
      if (!tab?.url?.startsWith("https://app.leb2.org/")) throw new Error("Open your LEB2 course list and sign in, then select Scan LEB2.");
      sourceId = tab.id;
    }
    const response = await chrome.tabs.sendMessage(sourceId, {type: "SCAN_LEB2", semester: $("semester").value});
    if (response?.terms?.length) showTerms(response.terms);
    if (!response?.ok) throw new Error(response?.error || "Could not scan LEB2.");
    acceptPreview({...response.preview, sourceTabId: sourceId});
  } catch (error) { inform(errorMessage(error), "error"); }
  finally { busy(false); }
}

$("save").addEventListener("click", async () => {
  busy(true);
  try { await save(); closeSettings(true); } catch (error) { inform(errorMessage(error), "error"); }
  finally { busy(false); }
});
$("auto").addEventListener("change", async () => {
  const enabled = $("auto").checked; $("auto").disabled = true;
  try {
    await chrome.storage.local.set({autoSync: enabled});
    inform(enabled ? "เปิดการสแกนอัตโนมัติแล้ว" : "ปิดการสแกนอัตโนมัติแล้ว", "ok");
  } catch (error) { $("auto").checked = !enabled; inform(errorMessage(error), "error"); }
  finally { $("auto").disabled = false; }
});
$("test").addEventListener("click", async () => {
  busy(true); inform("กำลังตรวจสอบการเชื่อมต่อ Notion…");
  try {
    const draft = {notionToken:$("token").value.trim(), dataSourceId:$("database").value.trim()};
    const response = await chrome.runtime.sendMessage({type:"TEST_NOTION", draft});
    if (!response?.ok) throw new Error(response?.error || "Could not connect to Notion.");
    if (!$("connection").open || draft.notionToken !== $("token").value.trim() || draft.dataSourceId !== $("database").value.trim()) return;
    await save(false);
    closeSettings(true); inform(`เชื่อมต่อกับ ${response.name} แล้ว เลือกงานเพื่อนำเข้าได้เลย`, "ok");
  } catch (error) { inform(errorMessage(error), "error"); }
  finally { busy(false); }
});
$("sync").addEventListener("click", scan);
$("empty-scan").addEventListener("click", scan);
$("settings-toggle").addEventListener("click", openSettings);
$("settings-close").addEventListener("click", () => closeSettings());
$("close-planner").addEventListener("click", closePlanner);
$("connection").addEventListener("cancel", event => { event.preventDefault(); closeSettings(); });
$("connection").addEventListener("click", event => {
  if (event.target !== $("connection")) return;
  const bounds = $("connection").getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closeSettings();
});

$("import").addEventListener("click", async () => {
  const items = selectedItems();
  if (!items.length || !previewData) return;
  if (isBusy || $("import").disabled) return;
  if (!$("token").value.trim() || !$("database").value.trim()) {
    openSettings(); inform("เชื่อมต่อ Notion ก่อนนำเข้า ระบบเก็บงานที่เลือกไว้แล้ว", "error"); return;
  }
  busy(true, "import"); $("filter-menu").open = false;
  inform("กำลังตรวจสถานะล่าสุดก่อนนำเข้า…");
  try {
    const response = await chrome.tabs.sendMessage(previewData.sourceTabId, {
      type: "IMPORT_SELECTED", dataSourceId: $("database").value.trim(), scanId: previewData.scanId, keys: items.map(item => item.key), filters: filters()
    });
    if (response?.terms?.length) showTerms(response.terms);
    if (!response?.ok) throw new Error(response?.error || "Import failed. Please try again.");
    stats(response); showLastSync(new Date()); inform(completionMessage(response), "ok");
  } catch (error) { inform(errorMessage(error), "error"); }
  finally { busy(false); }
});

function filterChanged() {
  calendarMonth = null;
  collapsedCourses.clear();
  $("workspace-main").scrollTop = 0;
  applyFilters();
}
for (const input of statusInputs) input.addEventListener("change", () => {
  scope = statusScope();
  filterChanged();
});
$("course").addEventListener("change", filterChanged);
$("search").addEventListener("input", filterChanged);
$("sort").addEventListener("change", () => {
  $("workspace-main").scrollTop = 0;
  renderRows();
  void persistReview();
});
$("select-visible").addEventListener("change", () => {
  selectedKeys = $("select-visible").checked ? new Set(visibleItems.map(item => item.key)) : new Set();
  syncCheckboxes(); void persistReview();
});
for (const view of views) {
  $(`${view}-tab`).addEventListener("click", () => switchView(view));
  $(`${view}-tab`).addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const next = views[(views.indexOf(view) + step + views.length) % views.length];
    switchView(next);
    $(next + "-tab").focus();
  });
}
$("calendar-prev").addEventListener("click", () => { calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1); renderCalendar(); });
$("calendar-next").addEventListener("click", () => { calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1); renderCalendar(); });
$("calendar-today").addEventListener("click", () => { const now = new Date(); calendarMonth = new Date(now.getFullYear(), now.getMonth(), 1); renderCalendar(); });
$("calendar-undated").addEventListener("click", () => $("undated-section").scrollIntoView({block: "start", behavior: "smooth"}));
document.addEventListener("pointerdown", event => { if (!$("filter-menu").contains(event.target)) $("filter-menu").open = false; });
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" && !(event.altKey && event.code === "KeyA")) return;
  event.preventDefault();
  if ($("task-dialog").open) $("task-dialog").close();
  else if ($("history-dialog").open) $("history-dialog").close();
  else if ($("selected-dialog").open) $("selected-dialog").close();
  else if ($("hidden-dialog").open) $("hidden-dialog").close();
  else if ($("connection").open) closeSettings();
  else if ($("filter-menu").open) $("filter-menu").open = false;
  else closePlanner();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const key of intervalKeys) {
    if (changes[key]) savedFields[key] = $(key).value = String(core.requestInterval(changes[key].newValue));
  }
  if (changes.hiddenByUser) updateHidden(changes.hiddenByUser.newValue);
  if (changes.autoSync) $("auto").checked = !!changes.autoSync.newValue;
  if (changes.notionToken || changes.dataSourceId) {
    if (changes.notionToken) savedFields.token = $("token").value = changes.notionToken.newValue || "";
    if (changes.dataSourceId) savedFields.database = $("database").value = changes.dataSourceId.newValue || "";
    updateConnectionHint(!!($("token").value && $("database").value));
  }
  if (changes.dataSourceId && previewData) {
    $("history-dialog").close();
    void loadJournal();
    applyFilters();
  }
  if (changes[journalId]?.newValue) {
    journal = changes[journalId].newValue;
    if (previewData) applyFilters();
    if ($("history-dialog").open) renderHistory();
  }
  if (changes.latestPreview?.newValue) acceptPreview(changes.latestPreview.newValue);
  if (changes[tabKey("syncProgress")]) {
    const progress = changes[tabKey("syncProgress")].newValue;
    busy(!!progress, progress?.operation || (progress?.phase === "importing" ? "import" : "scan"));
    if (progress) showProgress(progress);
  }
  if (changes[tabKey("lastResult")]?.newValue) { stats(changes[tabKey("lastResult")].newValue); inform(completionMessage(changes[tabKey("lastResult")].newValue), "ok"); }
  if (changes[tabKey("lastSync")]?.newValue) showLastSync(changes[tabKey("lastSync")].newValue);
  if (changes[tabKey("lastError")]?.newValue) inform(errorMessage(changes[tabKey("lastError")].newValue), "error");
});
// Measure content independently of iframe height so short lists shrink.
if (window.parent !== window) {
  const main = $("workspace-main");
  let lastHeight = 0;
  function resizePlanner() {
    const padding = parseFloat(getComputedStyle(main).paddingBlockStart) + parseFloat(getComputedStyle(main).paddingBlockEnd);
    const panel = previewData ? $("review") : $("empty-state");
    const chromeHeight = [...document.querySelectorAll(".workspace-header,#term-prompt,.workspace-toolbar,.selection-toolbar,.workspace-footer")]
      .reduce((total, el) => total + el.offsetHeight, 0);
    const height = Math.ceil(Math.max(previewData ? 700 : chromeHeight + panel.offsetHeight + padding,
      $("connection").open ? 740 : $("hidden-dialog").open ? 540 : $("filter-menu").open ? 440 : 320));
    if (lastHeight === height) return;
    lastHeight = height;
    window.parent.postMessage({type: "LEB2_PLANNER_SIZE", height}, "https://app.leb2.org");
  }
  const observer = new ResizeObserver(resizePlanner);
  for (const el of document.querySelectorAll(".workspace-header,#term-prompt,.workspace-toolbar,.selection-toolbar,.workspace-footer,#review,#empty-state,#connection,#hidden-dialog,.filter-panel")) observer.observe(el);
  $("filter-menu").addEventListener("toggle", resizePlanner);
}
load().catch(error => inform(errorMessage(error), "error"));
