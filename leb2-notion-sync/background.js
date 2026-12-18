"use strict";
importScripts("sync-core.js");
const core = globalThis.LEB2Sync;
const NOTION_VERSION = "2025-09-03";
const AUTO_THROTTLE_MS = 10 * 60 * 1000;
const API_ROOT = "https://api.notion.com/v1";
const REQUIRED = {Name: ["title"], Date: ["date"], Status: ["select", "status"], Type: ["select"],
  Details: ["rich_text"], Reference: ["url"], "LEB2 Event ID": ["rich_text"]};
let syncing = false;
let autoClaiming = false;
let requestQueue = Promise.resolve();
let lastRequestAt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function paceRequest() {
  const previous = requestQueue;
  let release;
  requestQueue = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    const {notionIntervalMs, notionRetryAt = 0} = await chrome.storage.local.get(["notionIntervalMs", "notionRetryAt"]);
    const wait = Math.max(lastRequestAt + core.requestInterval(notionIntervalMs), notionRetryAt) - Date.now();
    if (wait > 20000) throw new Error("Notion is busy. Try again in " + Math.ceil(wait / 1000) + " seconds.");
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();
  } finally { release(); }
}

async function notionRequest(token, path, method = "GET", body) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await paceRequest();
    const response = await fetch(`${API_ROOT}${path}`, {
      method, signal: AbortSignal.timeout(25000),
      headers: {"Authorization": `Bearer ${token}`, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json"},
      ...(body === undefined ? {} : {body: JSON.stringify(body)})
    });
    const json = await response.json().catch(() => ({}));
    if (response.ok) return json;
    // Do not blindly retry page creation or block appends after an ambiguous 5xx.
    // The next import reads existing pages/blocks before resuming.
    const retryable = ([429, 529].includes(response.status) && json.additional_data?.rate_limit_reason !== "public_api_request_blocked") ||
      (method === "GET" && [500, 502, 503, 504].includes(response.status));
    if (retryable) {
      const delay = core.retryDelay(response.headers.get("Retry-After") || json.additional_data?.retry_after, attempt);
      await chrome.storage.local.set({notionRetryAt: Date.now() + delay});
      if (delay > 20000 || attempt === 3) {
        throw new Error("Notion HTTP " + response.status + ". Wait at least " + Math.ceil(delay / 1000) + " seconds before retrying.");
      }
      continue;
    }
    throw new Error(`Notion HTTP ${response.status}: ${json.message || response.statusText}`);
  }
}

async function settings(draft) {
  const value = draft || await chrome.storage.local.get(["notionToken", "dataSourceId", "autoSync"]);
  if (!value.notionToken || !/^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value.dataSourceId || "")) {
    throw new Error("Save your Notion integration token and a valid data source ID in Settings first.");
  }
  return value;
}

async function validateSchema(token, id) {
  const schema = await notionRequest(token, `/data_sources/${encodeURIComponent(id)}`);
  for (const [name, types] of Object.entries(REQUIRED)) {
    const property = schema.properties?.[name];
    if (!property) throw new Error(`Add a "${name}" property to your existing Notion database (${types.join(" or ")}).`);
    if (!types.includes(property.type)) throw new Error(`"${name}" must be a ${types.join(" or ")} property; found ${property.type}.`);
  }
  if (schema.properties.Status.type === "status" &&
      !schema.properties.Status.status?.options?.some(option => option.name === "Not Started")) {
    throw new Error('Add a "Not Started" option to your Notion Status property before importing.');
  }
  return schema;
}

async function readNotionList(fetchPage) {
  const rows = [], cursors = new Set();
  let cursor = null;
  while (true) {
    const result = await fetchPage(cursor);
    if (!Array.isArray(result?.results) || typeof result.has_more !== "boolean" ||
        result.results.some(row => !row?.id)) {
      throw new Error("Invalid Notion list response. Retry to avoid creating duplicates.");
    }
    rows.push(...result.results);
    if (!result.has_more) return rows;
    cursor = result.next_cursor;
    if (typeof cursor !== "string" || !cursor || cursors.has(cursor)) {
      throw new Error("Notion returned an incomplete list. Please retry.");
    }
    cursors.add(cursor);
  }
}

function findAllItems(token, id) {
  return readNotionList(cursor => notionRequest(token, "/data_sources/" + encodeURIComponent(id) + "/query", "POST",
    {page_size: 100, ...(cursor ? {start_cursor: cursor} : {})}));
}

function blockChildren(token, id) {
  return readNotionList(cursor => {
    const query = new URLSearchParams({page_size: "100", ...(cursor ? {start_cursor: cursor} : {})});
    return notionRequest(token, "/blocks/" + encodeURIComponent(id) + "/children?" + query);
  });
}

// Resolve every match before the first write. A legacy page may lack an ID,
// but a URL must never override another assignment's existing ID.
function matchPages(items, pages) {
  const byKey = new Map(), byRef = new Map();
  function index(map, key, page) {
    if (key) map.set(key, map.has(key) ? null : page);
  }
  for (const page of pages) {
    if (!page.properties) throw new Error("Invalid Notion page properties.");
    index(byKey, core.plain(page.properties["LEB2 Event ID"]), page);
    index(byRef, page.properties.Reference?.url, page);
  }
  return items.map(item => {
    const keyed = byKey.get(item.key), linked = byRef.get(item.reference);
    const marker = core.plain(linked?.properties?.["LEB2 Event ID"]);
    if (keyed === null || linked === null || (keyed && linked && keyed.id !== linked.id) ||
        (marker && marker !== item.key)) {
      throw new Error(item.title + ": duplicate or conflicting Notion pages. Check LEB2 Event ID and Reference.");
    }
    return keyed || linked;
  });
}

async function syncContent(token, pageId, item) {
  const pageBlocks = await blockChildren(token, pageId);
  let section = pageBlocks.find(block => core.isManagedSection(block, item));
  let changed = false;
  if (!section) {
    const result = await notionRequest(token, `/blocks/${encodeURIComponent(pageId)}/children`, "PATCH",
      {children: [core.managedSection(item)]});
    section = result.results?.[0];
    if (!section?.id) throw new Error("Notion did not return the imported details section.");
    changed = true;
  }
  const blocks = await blockChildren(token, section.id);
  // Never interpret extra personal paragraphs after the imported status as stale content.
  const end = blocks.findLastIndex(b => /^LEB2 submission status: /.test(core.plain(b.paragraph)));
  const old = end < 0 ? blocks : blocks.slice(0, end + 1);
  const previous = [];
  const linksStart = old.findLastIndex(b => core.plain(b.paragraph) === "Links & attachments" && b.paragraph?.rich_text?.[0]?.annotations?.bold);
  if (linksStart >= 0) {
    const urls = new Set([item.reference, ...item.attachments.map(file => file.url)]);
    for (const block of old.slice(linksStart + 1)) {
      for (const part of block.paragraph?.rich_text || []) {
        const url = core.safeUrl(part.text?.link?.url || part.href);
        if (!url || urls.has(url)) continue;
        const name = part.plain_text ?? part.text?.content ?? "Attachment";
        if (item.attachments.some(f => f.name === name && f.url.split("?")[0] === url.split("?")[0])) continue;
        urls.add(url);
        previous.push({name, url});
      }
    }
  }
  if (previous.length) item.warnings.push("เก็บลิงก์เดิม " + previous.length + " รายการที่ไม่พบในการสแกนล่าสุดไว้ โปรดตรวจสอบกับ LEB2");
  const desired = core.contentBlocks({...item, previous});
  // Refuse to overwrite a modified managed section. A partial write may contain
  // either the prior or the intended version of each paragraph.
  const marker = "managed:" + section.id;
  const saved = (await chrome.storage.local.get([marker]))[marker];
  const hashes = desired.map(core.paragraphHash);
  if (saved && old.some((block,i) => {
    const hash = core.paragraphHash(block);
    return hash !== saved.before[i] && hash !== saved.after[i];
  })) throw new Error("พบการแก้ไขใน LEB2 assignment details กรุณาย้ายบันทึกส่วนตัวออกก่อนนำเข้า");
  const before = old.map(core.paragraphHash);
  await chrome.storage.local.set({[marker]: {before, after:hashes}});
  // This section belongs to the importer. Notes elsewhere on the page are untouched.
  // Avoid deleting nested/manual content if someone has restructured this section.
  if (old.some(block => block.type !== "paragraph" || block.has_children)) {
    throw new Error('The "LEB2 assignment details" section contains custom blocks. Move them outside that section, then import again.');
  }
  for (let index = 0; index < Math.min(old.length, desired.length); index++) {
    if (!core.sameParagraph(old[index], desired[index])) {
      await notionRequest(token, `/blocks/${encodeURIComponent(old[index].id)}`, "PATCH",
        {paragraph: desired[index].paragraph});
      changed = true;
    }
  }
  let after = old.at(-1)?.id;
  for (let index = old.length; index < desired.length; index += 40) {
    const appended = await notionRequest(token, `/blocks/${encodeURIComponent(section.id)}/children`, "PATCH",
      {children: desired.slice(index, index + 40), ...(after && blocks.length > old.length ? {after} : {})});
    after = appended.results?.at(-1)?.id;
    changed = true;
  }
  for (const block of old.slice(desired.length).reverse()) {
    await notionRequest(token, `/blocks/${encodeURIComponent(block.id)}`, "DELETE");
    changed = true;
  }
  await chrome.storage.local.set({[marker]: {before: [], after:hashes}});
  return changed;
}

// Store local outcomes per student, semester and destination. No links, tokens
// or assignment descriptions are kept in the journal.
async function recordBatch(batch, outcomes, state, reason = "") {
  if (!batch?.userId || !batch.dataSourceId) return;
  const key = core.journalKey(batch.userId, batch.semester, batch.dataSourceId);
  const journal = (await chrome.storage.local.get([key]))[key] || {entries:{}, runs:[]};
  let run = journal.runs.find(r => r.id === batch.runId);
  if (!run) {
    run = {id:batch.runId, total:batch.total, rows:[]};
    journal.runs.unshift(run);
  }
  run.at = Date.now();
  run.state = state;
  run.reason = reason.slice(0, 240);
  for (const {item, result} of outcomes) {
    const row = {key:item.key, result, title:item.title.slice(0,100)};
    run.rows.push(row);
    journal.entries[item.key] = {result, at:run.at, hash:core.fingerprint(item), runId:run.id};
  }
  journal.runs = journal.runs.slice(0, 15);
  while (journal.runs.length > 1 && journal.runs.reduce((n, r) => n + r.rows.length, 0) > 5000) journal.runs.pop();
  await chrome.storage.local.set({[key]: journal});
}

async function syncAll(rawItems, batch = null) {
  if (syncing) throw new Error("An import is already in progress. Please wait for it to finish.");
  syncing = true;
  let counts = {created: 0, updated: 0, unchanged: 0, total: 0, attachments: 0, undated: 0, warningCount: 0, warnings: []};
  let accepted = !batch;
  let expectedDestination;
  const outcomes = [];
  const tab = field => core.tabKey(batch?.sourceTabId, field);
  const checkStop = async () => {
    if (batch && (await chrome.storage.local.get([tab("stop")]))[tab("stop")] === batch.runId) {
      throw new Error("หยุดการนำเข้าแล้ว");
    }
  };
  try {
    if (batch) {
      const saved = await chrome.storage.local.get(["importSession"]);
      const session = saved.importSession;
      const active = session && Date.now() - session.at < 10 * 60 * 1000;
      if (active && session.runId !== batch.runId) {
        let canRestart = session.sourceTabId !== undefined && session.sourceTabId === batch.sourceTabId;
        if (!canRestart && session.sourceTabId !== undefined) {
          const status = await chrome.tabs.sendMessage(session.sourceTabId, {type: "IMPORT_STATUS"}).catch(() => null);
          canRestart = !status?.running;
        }
        if (!canRestart) throw new Error("Another import is already running in an LEB2 tab.");
      }
      if (session?.runId === batch.runId) {
        if (session.sourceTabId !== batch.sourceTabId) throw new Error("Import source tab changed. Scan again.");
        expectedDestination = session.dataSourceId;
        if (session.nextOffset !== batch.offset || session.counts.total !== batch.total) throw new Error("Import batch is out of order. Please start a new import.");
        counts = session.counts;
      } else if (batch.offset !== 0) throw new Error("The previous import batch could not be recovered. Please import again.");
      accepted = true;
    }
    // Validate the complete batch before writing any pages.
    const items = [...new Map(rawItems.map(item => {
      const normalized = core.normalizeItem(item);
      return [normalized.key, normalized];
    })).values()];
    counts.total = batch?.total ?? items.length;
    const {notionToken: token, dataSourceId: id} = await settings();
    if ((expectedDestination && expectedDestination !== id) || (batch?.dataSourceId && batch.dataSourceId !== id)) throw new Error("Notion destination changed. Check settings and start a new import.");
    await checkStop();
    const schema = await validateSchema(token, id);
    const pages = await findAllItems(token, id);
    const matches = matchPages(items, pages);
    for (const [index, item] of items.entries()) {
      await checkStop();
      const current = (batch?.offset || 0) + index + 1;
      await chrome.storage.local.set({[tab("syncProgress")]: {phase: "importing", current, total: counts.total,
        message: `Importing ${current} of ${counts.total}: ${item.title}`, at: Date.now()}});
      try {
        let page = matches[index];
        const create = !page;
        const properties = core.incomingProperties(item, schema, create, page);
        let changed = create;
        if (create) {
          page = await notionRequest(token, "/pages", "POST", {
            parent: {type: "data_source_id", data_source_id: id}, properties
          });
        }
        if (!page?.id) throw new Error("Notion did not return an assignment page.");
        changed = await syncContent(token, page.id, item) || changed;
        if (!create && !core.propertiesMatch(page, properties)) {
          await notionRequest(token, `/pages/${encodeURIComponent(page.id)}`, "PATCH", {properties});
          changed = true;
        }
        outcomes.push({item, result:create ? "created" : changed ? "updated" : "unchanged"});
        if (create) counts.created++;
        else if (changed) counts.updated++;
        else counts.unchanged++;
        counts.attachments += item.attachments.length;
        if (!item.startDate && !item.dueDate) counts.undated++;
        counts.warningCount += item.warnings.length;
        for (const warning of item.warnings) {
          if (counts.warnings.length < 20) counts.warnings.push(`${item.title}: ${warning}`);
        }
      } catch (error) {
        outcomes.push({item, result:"failed"});
        throw new Error(`${item.title}: ${String(error.message || error)}`);
      }
    }
    const nextOffset = (batch?.offset || 0) + items.length;
    await recordBatch(batch, outcomes, nextOffset < counts.total ? "partial" : "done");
    outcomes.length = 0;
    if (batch && nextOffset < batch.total) {
      await chrome.storage.local.set({importSession: {runId: batch.runId, dataSourceId: id, sourceTabId: batch.sourceTabId, nextOffset, counts, at: Date.now()}, partialResult: counts});
    } else {
      await chrome.storage.local.set({[tab("lastSync")]: new Date().toISOString(), [tab("lastResult")]: counts,
        [tab("lastError")]: "", [tab("syncProgress")]: null, partialResult: null, importSession: null});
    }
    return counts;
  } catch (error) {
    if (!accepted) throw error;
    const completed = counts.created + counts.updated + counts.unchanged;
    const message = `Import stopped (${completed}/${counts.total} completed). ${String(error.message || error)} Already imported pages are kept; retry to resume.`;
    const stopped = error.message === "หยุดการนำเข้าแล้ว";
    if (!stopped && !outcomes.length && rawItems.every(item => item?.key && typeof item.title === "string")) {
      for (const raw of rawItems) outcomes.push({item:{...raw, attachments:raw.attachments || []}, result:"failed"});
    }
    await recordBatch(batch, outcomes, stopped ? "stopped" : "failed", String(error.message || error)).catch(console.warn);
    await chrome.storage.local.set({[tab("lastError")]: message, [tab("syncProgress")]: null, partialResult: counts, importSession: null});
    throw new Error(message);
  } finally { syncing = false; }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fromLEB2 = sender.url?.startsWith("https://app.leb2.org/");
  const tab = field => core.tabKey(sender.tab?.id, field);
  if (msg?.type === "SOURCE_TAB" && fromLEB2) {
    sendResponse({sourceTabId:sender.tab?.id});
    return;
  }
  if (msg?.type === "GET_UI_CONTEXT") {
    const ownPage = chrome.runtime.getURL("popup.html");
    if (sender.id !== chrome.runtime.id || sender.url?.split("?")[0] !== ownPage) {
      sendResponse({ok: false, error: "Invalid planner context."});
      return;
    }
    sendResponse({ok: true, sourceTabId: sender.tab?.url?.startsWith("https://app.leb2.org/") ? sender.tab.id : null});
    return;
  }
  if (msg?.type === "PREVIEW_READY") {
    if (!fromLEB2 || !msg.preview || !Array.isArray(msg.preview.items) || msg.preview.items.length > 5000 ||
        !/^[a-f\d-]{36}$/i.test(msg.preview.scanId || "") || !Number.isSafeInteger(sender.tab?.id)) {
      sendResponse({ok: false, error: "Invalid assignment preview."});
      return;
    }
    const preview = {...msg.preview, sourceTabId: sender.tab.id};
    (async () => {
      const seenKey = "seen:" + JSON.stringify([preview.userId, preview.semester || ""]);
      const seen = new Set((await chrome.storage.local.get([seenKey]))[seenKey] || []);
      const keys = preview.items.map(item => item.key);
      preview.newKeys = keys.filter(key => !seen.has(key));
      await chrome.storage.local.set({[seenKey]:keys, latestPreview:preview,
        [tab("syncProgress")]:null, [tab("lastError")]:""});
      sendResponse({ok:true, preview});
    })().catch(error => sendResponse({ok:false, error:String(error.message || error)}));
    return true;
  }
  if (msg?.type === "AUTO_SYNC_CLAIM") {
    (async () => {
      if (!fromLEB2 || autoClaiming) return {run: false};
      autoClaiming = true;
      try {
        const p = await chrome.storage.local.get(["autoSync", "lastAutoAttempt", "importSession"]);
        if (!p.autoSync || syncing ||
            Date.now() - (p.lastAutoAttempt || 0) < AUTO_THROTTLE_MS ||
            p.importSession && Date.now() - p.importSession.at < 10 * 60 * 1000) return {run: false};
        await chrome.storage.local.set({lastAutoAttempt: Date.now()});
        return {run: true};
      } finally { autoClaiming = false; }
    })().then(sendResponse).catch(error => sendResponse({run: false, error: String(error.message || error)}));
    return true;
  }
  if (msg?.type === "AUTO_SYNC_FAILED") {
    if (fromLEB2) void chrome.storage.local.set({[tab("lastError")]: String(msg.error || "Automatic scan failed."), [tab("syncProgress")]: null});
    return;
  }
  if (msg?.type === "TEST_NOTION") {
    (async () => {
      if (sender.url?.split("?")[0] !== chrome.runtime.getURL("popup.html")) throw new Error("Invalid planner context");
      const p = await settings(msg.draft);
      const schema = await validateSchema(p.notionToken, p.dataSourceId);
      return {name: schema.title?.map(part => part.plain_text ?? part.text?.content ?? "").join("") || "Student Planner"};
    })().then(data => sendResponse({ok: true, ...data})).catch(error => sendResponse({ok: false, error: String(error.message || error)}));
    return true;
  }
  if (msg?.type === "SYNC_LEB2_ITEMS") {
    if (!fromLEB2 || !Array.isArray(msg.items) || msg.items.length > 5000) {
      sendResponse({ok: false, error: "Invalid sender or assignment batch. Maximum: 5,000 assignments."});
      return;
    }
    const batch = msg.batch;
    if (batch && (typeof batch.runId !== "string" || !/^[a-f\d-]{36}$/i.test(batch.runId) ||
        !Number.isSafeInteger(batch.offset) || !Number.isSafeInteger(batch.total) || batch.offset < 0 || batch.total < 0 || batch.total > 5000 ||
        batch.offset + msg.items.length > batch.total || msg.items.length > 10 || (batch.total > 0 && !msg.items.length))) {
      sendResponse({ok: false, error: "Invalid import batch. Please start a new import."});
      return;
    }
    syncAll(msg.items, batch ? {...batch, sourceTabId: sender.tab?.id} : null).then(data => sendResponse({ok: true, ...data}))
      .catch(error => sendResponse({ok: false, error: String(error.message || error)}));
    return true;
  }
});

async function openPlanner(tab) {
  let target = tab;
  if (!target?.url?.startsWith("https://app.leb2.org/")) {
    const existing = await chrome.tabs.query({url: "https://app.leb2.org/*", currentWindow: true});
    if (!existing.length) {
      await chrome.tabs.create({url: "https://app.leb2.org/class?leb2_notion_planner=1"});
      return;
    }
    target = existing[0];
    await chrome.tabs.update(target.id, {active: true});
  }
  try {
    await chrome.tabs.sendMessage(target.id, {type: "TOGGLE_PLANNER"});
  } catch {
    // Also works on an LEB2 tab that was open when the extension was reloaded.
    await chrome.scripting.executeScript({target: {tabId: target.id}, files: ["sync-core.js", "overlay.js", "content.js"]});
    await chrome.tabs.sendMessage(target.id, {type: "TOGGLE_PLANNER"});
  }
}

chrome.tabs.onRemoved?.addListener(id => {
  void chrome.storage.local.remove(["syncProgress","lastSync","lastResult","lastError","stop","reviewSelection","reviewFilters","reviewScope"].map(field => core.tabKey(id,field)));
});

chrome.action.onClicked.addListener(tab => {
  void openPlanner(tab).catch(error => chrome.storage.local.set({lastError: `Could not open the planner. Refresh LEB2 and try again. ${String(error.message || error)}`}));
});


// Notifications use only the latest successful scan. No background login or polling LEB2.
const reminderAlarm = "leb2-deadlines";
let checkingReminders = false;
async function checkReminders() {
  if (checkingReminders) return;
  checkingReminders = true;
  try {
    const {reminderMinutes, latestPreview: preview, hiddenByUser, notified = {}} =
      await chrome.storage.local.get(["reminderMinutes", "latestPreview", "hiddenByUser", "notified"]);
    if (!preview || !reminderMinutes || !chrome.notifications ||
        !await chrome.permissions.contains({permissions:["notifications"]})) return;
    const now = Date.now();
    const sent = Object.fromEntries(Object.entries(notified).filter(([, due]) => due > now));
    const hidden = core.hiddenAssignments(hiddenByUser, preview.userId);
    const dueSoon = [];
    for (const item of preview.items) {
      if (item.submissionStatus !== "pending" || core.isHidden(hidden, item)) continue;
      const due = core.dueMillis(item);
      const id = preview.userId + ":" + item.key;
      if (due > now && due - now <= reminderMinutes * 60000 && sent[id] !== due) {
        dueSoon.push({item,due});
        sent[id] = due;
      }
    }
    if (!dueSoon.length) return;
    const {item, due} = dueSoon.sort((a,b) => a.due - b.due)[0];
    const when = new Date(due).toLocaleString("th-TH",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Asia/Bangkok"});
    await chrome.notifications.create("leb2-reminder", {type:"basic", iconUrl:chrome.runtime.getURL("reminder.png"),
      title:"งานใกล้ส่ง " + dueSoon.length + " งาน · LEB2",
      message:item.className + " · " + item.title + " · " + when + " น." + (dueSoon.length > 1 ? " และอีก " + (dueSoon.length-1) + " งาน" : "")});
    await chrome.storage.local.set({notified:sent});
  } finally { checkingReminders = false; }
}

async function scheduleReminders() {
  const {reminderMinutes} = await chrome.storage.local.get(["reminderMinutes"]);
  if (!reminderMinutes) return chrome.alarms.clear(reminderAlarm);
  await chrome.alarms.create(reminderAlarm, {periodInMinutes: 1});
  await checkReminders();
}
if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === reminderAlarm) void checkReminders().catch(console.warn);
  });
  chrome.runtime.onStartup.addListener(() => void scheduleReminders().catch(console.warn));
  chrome.runtime.onInstalled.addListener(() => void scheduleReminders().catch(console.warn));
  chrome.storage.onChanged.addListener((changes,area) => {
    if (area !== "local") return;
    if (changes.reminderMinutes) void scheduleReminders().catch(console.warn);
    else if (changes.latestPreview || changes.hiddenByUser) void checkReminders().catch(console.warn);
  });
  chrome.notifications?.onClicked.addListener(id => {
    if (id === "leb2-reminder") void chrome.tabs.create({url:"https://app.leb2.org/class?leb2_notion_planner=1"});
  });
}
