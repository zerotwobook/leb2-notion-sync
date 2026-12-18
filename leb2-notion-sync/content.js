/* Inspired by assign-watch (MIT): https://github.com/thrxpt/assign-watch
 * Reads LEB2's authenticated, same-origin student assessment API.
 * Does NOT access Notion credentials.
 */
(() => {
  "use strict";
  if (globalThis.__LEB2NotionCollector) return;
  globalThis.__LEB2NotionCollector = {expireStalePreview};
  const core = globalThis.LEB2Sync;
  const AUTO_DELAY_MS = 2500;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const get = (keys) => chrome.storage.local.get(keys);
  const set = (obj) => chrome.storage.local.set(obj);
  const clean = (text) => (text || "").trim();
  let sourceTabId;
  let runId = "";
  let stopped = false;
  function checkStop() {
    if (stopped) throw new Error("หยุดแล้ว งานที่นำเข้าสำเร็จยังอยู่ใน Notion");
  }
  async function tabState(values) {
    if (sourceTabId === undefined) {
      const context = await chrome.runtime.sendMessage({type: "SOURCE_TAB"});
      sourceTabId = context.sourceTabId;
    }
    return set(Object.fromEntries(Object.entries(values).map(([key, value]) => [core.tabKey(sourceTabId, key), value])));
  }
  let importing = false;
  let operation = "scan";
  let scanned = null;
  let collectedUserId = "";

  let collectedScope = null;
  const onClasses = () => /^\/class\/?$/.test(location.pathname);
  const visible = el => !el.closest('[hidden], [aria-hidden="true"]') &&
    el.checkVisibility({visibilityProperty: true});

  function semesterOf(text) {
    const match = /(?:^|[^\d/])([1-4])\s*\/\s*((?:20|25)\d\d)(?!\d)/.exec(text || "");
    if (!match) return "";
    const year = Number(match[2]);
    return match[1] + "/" + (year >= 2500 ? year - 543 : year);
  }

  function selectedSemester() {
    const controls = document.querySelectorAll(
      'select, .dropdown-toggle, [aria-haspopup="listbox"], [data-selected-semester], button, [role="combobox"]');
    const terms = new Set();
    for (const el of controls) {
      if (!visible(el) || el.closest(".class-card")) continue;
      const label = el.dataset.selectedSemester || (el.tagName === "SELECT" ?
        el.selectedOptions[0]?.textContent : el.textContent);
      const term = semesterOf(label);
      if (term) terms.add(term);
    }
    return terms.size === 1 ? [...terms][0] : "";
  }

  function scrapeClasses() {
    const classes = [];
    for (const card of document.querySelectorAll(".class-card")) {
      if (!visible(card)) continue;
      const neighbor = card.nextElementSibling;
      if (neighbor?.tagName === "UL" &&
          neighbor.querySelector("li > div > div.icon-setting-2.fix-oncard-btn")) continue;
      const id = Number(card.getAttribute("name")?.split("-")[1]);
      if (!Number.isSafeInteger(id) || id <= 0) return [];
      const wrapper = card.parentElement;
      const local = wrapper && wrapper.querySelectorAll(".class-card").length === 1 ? wrapper : card;
      const title = clean(card.querySelector("#font-color-main-card p")?.textContent ||
        local.querySelector("#font-color-main-card p")?.textContent) || "Class " + id;
      const footer = card.querySelector(".card-footer") || local.querySelector(".card-footer");
      const semester = semesterOf(card.dataset.semester) ||
        semesterOf(footer?.querySelector("span:nth-child(2) > p.h5")?.textContent) ||
        semesterOf(footer?.innerText) || semesterOf(card.querySelector(".semester")?.textContent);
      classes.push({id, title, semester});
    }
    return classes;
  }

  function readScope(requested) {
    const cards = scrapeClasses();
    if (!cards.length) return null;
    const terms = [...new Set(cards.map(cls => cls.semester).filter(Boolean))];
    const selected = selectedSemester();
    if (terms.length && cards.some(cls => !cls.semester)) return null;
    const needsChoice = !selected && terms.length > 1;
    if (needsChoice && !terms.includes(requested)) {
      const error = new Error("พบหลายเทอม เลือกเทอมที่ต้องการแล้วกดสแกนอีกครั้ง");
      error.terms = terms;
      throw error;
    }
    const semester = selected || (needsChoice ? requested : terms[0]) || "";
    const matching = terms.length ? cards.filter(cls => cls.semester === semester) : cards;
    if (!matching.length) return null;
    const classes = [...new Map(matching.map(cls => [cls.id, cls])).values()];
    const signature = JSON.stringify([semester, classes.map(cls => cls.id).sort()]);
    return {classes, semester, signature, choices: needsChoice ? terms : []};
  }

  function checkScope(scope) {
    const now = onClasses() && readScope(scope.semester);
    if (!now || now.signature !== scope.signature) {
      throw new Error("เทอมหรือรายวิชาเปลี่ยนไป กรุณาสแกนใหม่");
    }
  }

  async function resolveIdentity(requested) {
    if (!onClasses()) throw new Error("เปิดหน้า Class ของ LEB2 แล้วเลือกเทอมก่อนสแกน");
    // Never reuse a previous tab's course list while the new semester is loading.
    for (let i = 0; i < 16; i++) {
      const userId = clean(document.querySelector("[data-userid]")?.getAttribute("data-userid"));
      const scope = readScope(requested);
      if (scope && userId) return {scope, userId};
      await sleep(400);
    }
    throw new Error("ยังอ่านรายวิชาของเทอมนี้ไม่ครบ รอให้หน้า Class โหลดเสร็จแล้วสแกนอีกครั้ง");
  }

  function assessmentUrl(classId, userId, includeFiles = true) {
    const u = new URL("/api/get/assessment-activities/student", location.origin);
    const q = u.searchParams;
    q.append("class_id", String(classId));
    q.append("student_id", String(userId));
    q.append("filter_groups[0][filters][0][key]", "class_id");
    q.append("filter_groups[0][filters][0][value]", String(classId));
    q.append("sort[]", "sequence"); q.append("sort[]", "id");
    q.append("select[]", "activities:id,user_id,class_id,adv_starred,group_type,type,peer_assessment,is_allow_repeat,title,description,start_date,due_date,edit_group_mode,created_at");
    q.append("select[]", "user:id,firstname_en,lastname_en,firstname_th,lastname_th");
    q.append("includes[]", "user:sideload");
    q.append("includes[]", includeFiles ? "fileactivities:sideload" : "fileactivities:ids");
    q.append("includes[]", "questions:ids");
    return u.toString();
  }

  function descriptionContent(value, reference) {
    const doc = new DOMParser().parseFromString(String(value || ""), "text/html");
    doc.querySelectorAll("script, style, iframe, object, embed, form, template").forEach(node => node.remove());
    const links = new Map();
    for (const node of doc.querySelectorAll("a[href], img[src]")) {
      const image = node.tagName === "IMG";
      const url = core.safeUrl(node.getAttribute(image ? "src" : "href"), reference);
      const name = clean(image ? node.getAttribute("alt") : node.textContent);
      if (url) {
        links.set(url, {url, name: name || (image ? "Attached image" : "Open link")});
        node.replaceWith(doc.createTextNode(`${name || (image ? "Attached image" : url)}${name && name !== url ? ` (${url})` : ""}`));
      } else if (image) node.remove();
    }
    doc.querySelectorAll("br").forEach(node => node.replaceWith(doc.createTextNode("\n")));
    doc.querySelectorAll("li").forEach(node => node.prepend(doc.createTextNode("• ")));
    doc.querySelectorAll("p, div, li, ul, ol, h1, h2, h3, h4, blockquote, tr, pre").forEach(node => node.append(doc.createTextNode("\n")));
    const description = (doc.body.textContent || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return {description, links: [...links.values()]};
  }

  let lastLEB2Request = 0;
  async function fetchActivities(url, interval) {
    for (let attempt = 0; ; attempt++) {
      const {leb2RetryAt = 0} = await get(["leb2RetryAt"]);
      const wait = Math.max(lastLEB2Request + interval, leb2RetryAt) - Date.now();
      if (wait > 20000) throw new Error("LEB2 rate limit. Try again in " + Math.ceil(wait / 1000) + " seconds.");
      if (wait > 0) await sleep(wait);
      checkStop();
      lastLEB2Request = Date.now();
      const response = await fetch(url, {signal: AbortSignal.timeout(25000), credentials: "include", headers: {Accept: "application/json"}});
      if (response.status !== 429) return response;
      const delay = core.retryDelay(response.headers.get("Retry-After"), attempt);
      await set({leb2RetryAt: Date.now() + delay});
      if (attempt >= 2 || delay > 20000) {
        throw new Error("LEB2 rate limit (429). Wait at least " + Math.ceil(delay / 1000) + " seconds before scanning again.");
      }
      await tabState({syncProgress: {phase: "collecting", operation, message: "LEB2 rate limit. Pausing before retry…", at: Date.now()}});
    }
  }

  async function classActivities(cls, userId, interval) {
    let url = assessmentUrl(cls.id, userId);
    let fallback = false;
    const visited = new Set(), pages = [];
    let expected = 0, received = 0;
    while (url) {
      if (visited.has(url) || visited.size >= 500) throw new Error(`LEB2 pagination did not finish for ${cls.title}. Import stopped to avoid missing assignments.`);
      visited.add(url);
      let response = await fetchActivities(url, interval);
      // Older LEB2 deployments may only support attachment IDs.
      if (!pages.length && !fallback && [400, 422].includes(response.status)) {
        fallback = true;
        url = assessmentUrl(cls.id, userId, false);
        response = await fetchActivities(url, interval);
      }
      if (!response.ok) throw new Error(`LEB2 could not load ${cls.title} (HTTP ${response.status}). Check that you are signed in.`);
      const data = await response.json().catch(() => {
        throw new Error(`LEB2 did not return assignment data for ${cls.title}. Sign in again and refresh the course list.`);
      });
      if (!Array.isArray(data.activities)) throw new Error(`Unexpected LEB2 response for ${cls.title}. The API format may have changed.`);
      pages.push(data);
      received += data.activities.length;
      const total = Number(data.total ?? data.meta?.total);
      if (Number.isFinite(total)) expected = Math.max(expected, total);
      const next = data.next_page_url || data.links?.next || data.meta?.next_page_url;
      if (next) {
        const nextUrl = new URL(next, url);
        if (nextUrl.origin !== location.origin || nextUrl.pathname !== new URL(url).pathname) throw new Error("LEB2 returned an unexpected pagination link.");
        for (const [key, expectedValue] of [["class_id", cls.id], ["student_id", userId]]) {
          if (nextUrl.searchParams.getAll(key).some(value => value !== String(expectedValue))) {
            throw new Error("LEB2 pagination changed the course or student. Scan again.");
          }
        }
        url = nextUrl.href;
      } else {
        if (data.has_more === true || data.meta?.has_more === true || received < expected) {
          throw new Error(`LEB2 returned only part of ${cls.title}. No next-page link was provided.`);
        }
        url = null;
      }
    }
    return pages;
  }

  async function collect(requested) {
    const {scope, userId} = await resolveIdentity(requested);
    collectedScope = scope;
    const {classes} = scope;
    const interval = core.requestInterval((await get(["leb2IntervalMs"])).leb2IntervalMs);
    collectedUserId = String(userId);
    const items = new Map();
    for (const [index, cls] of classes.entries()) {
      checkStop();
      await tabState({syncProgress: {phase: "collecting", operation, current: index + 1, total: classes.length, message: `${operation === "import" ? "Checking" : "Scanning"} assignments from ${cls.title}…`, at: Date.now()}});
      verifyOwner(collectedUserId);
      checkScope(scope);
      const pages = await classActivities(cls, userId, interval);
      for (const data of pages) for (const activity of data.activities) {
        if (!["ASM", "QUZ"].includes(activity?.type)) continue;
        if (!/^[1-9]\d*$/.test(String(activity.id)) || !Number.isSafeInteger(Number(activity.id))) {
          throw new Error("Missing or invalid assignment ID in " + cls.title + ". Scan again.");
        }
        if (activity.class_id != null && String(activity.class_id) !== String(cls.id)) {
          throw new Error("LEB2 returned an assignment from a different course. Refresh the course list.");
        }
        const typePath = activity.type === "QUZ" ? "quiz" : "activity";
        const key = `leb2:${cls.id}:${activity.type}:${activity.id}`;
        const reference = `https://app.leb2.org/class/${cls.id}/${typePath}/${activity.id}`;
        const details = descriptionContent(activity.description, reference);
        const files = core.fileLinks(activity, data, reference);
        const attachments = [...new Map([...details.links, ...files.attachments].map(file => [file.url, file])).values()];
        items.set(key, core.normalizeItem({
          key,
          className: cls.title,
          title: clean(activity.title) || "Untitled assignment",
          startDate: activity.start_date || "",
          dueDate: activity.due_date || "",
          description: details.description,
          attachments,
          unresolvedAttachments: files.unresolvedAttachments,
          type: activity.type,
          submissionStatus: core.submissionStatus(activity),
          reference
        }));
      }
    }
    checkStop();
    verifyOwner(collectedUserId);
    checkScope(scope);
    return [...items.values()];
  }

  function verifyOwner(owner) {
    const live = document.querySelector("[data-userid]")?.getAttribute("data-userid");
    if (!live || live.trim() !== owner) {
      scanned = null;
      throw new Error("The LEB2 account changed during this operation. Scan again.");
    }
  }

  async function importItems(items, dataSourceId) {
    runId = crypto.randomUUID();
    let result;
    // Each message finishes a small batch so Chrome can renew the service worker
    // event lifetime while importing courses with many assignments.
    const interval = core.requestInterval((await get(["notionIntervalMs"])).notionIntervalMs);
    // Keep batches short at slower settings (roughly five Notion calls per new page).
    const batchSize = Math.min(10, Math.floor(100000 / (5 * interval)));
    for (let offset = 0; offset < items.length; offset += batchSize) {
      checkStop();
      verifyOwner(collectedUserId);
      checkScope(collectedScope);
      const {hiddenByUser} = await get(["hiddenByUser"]);
      const hidden = core.hiddenAssignments(hiddenByUser, collectedUserId);
      if (items.slice(offset).some(item => core.isHidden(hidden, item))) {
        throw new Error("A selected assignment is hidden. Review your selection before importing again.");
      }
      result = await chrome.runtime.sendMessage({type: "SYNC_LEB2_ITEMS", items: items.slice(offset, offset + batchSize),
        batch: {runId, offset, total: items.length, dataSourceId, userId: collectedUserId, semester: collectedScope.semester}});
      if (!result?.ok) throw new Error(result?.error || "Import failed. Please try again.");
    }
    return result;
  }

  function expireStalePreview() {
    if (!scanned || importing) return false;
    try {
      checkScope(scanned.scope);
      verifyOwner(scanned.userId);
      return false;
    } catch {
      scanned = null;
      return true;
    }
  }

  function preview() {
    if (!scanned) return null;
    return {newKeys: scanned.newKeys, semester: scanned.scope.semester, semesterChoices: scanned.scope.choices,
      requiresReview: scanned.requiresReview, scanId: scanned.scanId, scannedAt: scanned.scannedAt, userId: scanned.userId,
      items: scanned.items.map(item => ({key: item.key, classId: item.classId, className: item.className,
        title: item.title, type: item.type, reference: item.reference, startDate: item.startDate,
        dueDate: item.dueDate, submissionStatus: item.submissionStatus,
        fingerprint: core.fingerprint(item), unresolvedAttachments: item.unresolvedAttachments, attachmentCount: item.attachments.length}))};
  }

  async function publishPreview(items, requiresReview = false) {
    scanned = {scope: collectedScope, requiresReview, scanId: crypto.randomUUID(), scannedAt: Date.now(), userId: collectedUserId, items};
    const result = await chrome.runtime.sendMessage({type: "PREVIEW_READY", preview: preview()});
    if (!result?.ok) throw new Error(result?.error || "Could not save the assignment preview.");
    scanned.newKeys = result.preview.newKeys;
    return result.preview;
  }

  async function importSelected(message) {
    if (!scanned || message.scanId !== scanned.scanId) throw new Error("This preview has expired. Scan LEB2 again before selecting assignments.");
    if (!Array.isArray(message.keys) || !message.keys.length || message.keys.length > 5000) throw new Error("Select at least one assignment to import.");
    const filters = core.normalizeFilters(message.filters);
    const selected = new Set(message.keys);
    const eligible = core.filterItems(scanned.items, filters).filter(item => selected.has(item.key));
    if (eligible.length !== selected.size) throw new Error("Some selected assignments are outside the current filters. Review your selection and try again.");
    const owner = scanned.userId;
    const fresh = await collect(scanned.scope.semester);
    if (scanned.scope.signature !== collectedScope.signature) {
      await publishPreview(fresh, true);
      throw new Error("เทอมหรือรายวิชาเปลี่ยนไป กรุณาตรวจงานและเลือกใหม่ ยังไม่ได้นำเข้า");
    }
    if (collectedUserId !== owner) {
      await publishPreview(fresh, true);
      throw new Error("The LEB2 account changed. Review the new account's assignments before importing.");
    }
    const current = core.filterItems(fresh, filters).filter(item => selected.has(item.key));
    const previousStatuses = new Map(eligible.map(item => [item.key, item.submissionStatus]));
    if (current.length !== selected.size || current.some(item => previousStatuses.get(item.key) !== item.submissionStatus)) {
      await publishPreview(fresh, true);
      throw new Error("Some selected assignments changed status or are no longer available. Nothing was imported. Review the refreshed list and select again.");
    }
    const original = new Map(eligible.map(item => [item.key, core.fingerprint(item)]));
    if (current.some(item => original.get(item.key) !== core.fingerprint(item))) {
      await publishPreview(fresh, true);
      throw new Error("รายละเอียดงานเปลี่ยนไป กรุณาตรวจสอบและเลือกงานใหม่");
    }
    checkStop();
    return importItems(current, message.dataSourceId);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "STOP_RUN") {
      if (importing) stopped = true;
      if (runId && importing) {
        set({[core.tabKey(sourceTabId, "stop")]: runId}).then(() => sendResponse({ok:true}));
        return true;
      }
      sendResponse({ok:true});
      return;
    }
    if (msg?.type === "TASK_DETAILS") {
      expireStalePreview();
      const item = scanned && scanned.scanId === msg.scanId && scanned.items.find(row => row.key === msg.key);
      sendResponse(item ? {ok:true, description:item.description, attachments:item.attachments, warnings:item.warnings} : {ok:false});
      return;
    }
    if (msg?.type === "IMPORT_STATUS") { sendResponse({running: importing, operation}); return; }
    if (msg?.type === "GET_PREVIEW") {
      expireStalePreview();
      sendResponse({ok: true, preview: preview()});
      return;
    }
    if (!["SCAN_LEB2", "IMPORT_SELECTED"].includes(msg?.type)) return;
    if (importing) { sendResponse({ok: false, error: "This LEB2 tab is already importing. Please wait for it to finish."}); return; }
    importing = true; stopped = false; runId = "";
    operation = msg.type === "IMPORT_SELECTED" ? "import" : "scan";
    (operation === "import" ? importSelected(msg) : collect(msg.semester).then(publishPreview).then(value => ({ok: true, preview: value})))
      .then((result) => sendResponse(result))
      .catch(async (error) => {
        await tabState({lastError: String(error.message || error), syncProgress: null});
        sendResponse({ok: false, terms: error.terms, error: String(error.message || error)});
      }).finally(() => { importing = false; });
    return true;
  });

  async function maybeAutoSync() {
    if (!onClasses() || importing || scanned) return;
    const claim = await chrome.runtime.sendMessage({type: "AUTO_SYNC_CLAIM"});
    if (!claim?.run || importing || scanned) return;
    importing = true; stopped = false; runId = "";
    operation = "scan";
    try {
      const items = await collect();
      await publishPreview(items);
    } catch (e) {
      console.warn("LEB2 → Notion automatic scan:", String(e.message || e));
      await tabState({lastError: String(e.message || e), syncProgress: null});
    } finally { importing = false; }
  }
  setTimeout(() => { void maybeAutoSync(); }, AUTO_DELAY_MS);
})();
