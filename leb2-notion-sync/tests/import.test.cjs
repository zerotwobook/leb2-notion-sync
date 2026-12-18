const {test} = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const core = require("../sync-core.js");
const root = path.resolve(__dirname, "..");
const dataSourceId = "00000000-0000-4000-8000-000000000001";
const assignment = (overrides = {}) => ({key: "leb2:101:ASM:1", type: "ASM", className: "Math",
  title: "Worksheet 1", reference: "https://app.leb2.org/class/101/activity/1",
  startDate: "2026-10-01 09:00:00", dueDate: "2026-10-08 23:59:00",
  description: "Solve all questions.\nShow your work.", attachments: [], ...overrides});

function harness(options = {}) {
  const store = {notionToken: "test-token-only", dataSourceId};
  const pages = new Map(), children = new Map(), requests = [];
  let sequence = 0, listener, actionListener;
  const tabCalls = [], injections = [];
  const schema = {properties: Object.fromEntries(Object.entries({Name: "title", Date: "date", Status: "select",
    Type: "select", Details: "rich_text", Reference: "url", "LEB2 Event ID": "rich_text"}).map(([name, type]) => [name, {type}]))};
  const clone = (value) => structuredClone(value);
  const reply = (value, status = 200) => new Response(JSON.stringify(value), {status, headers: {"Content-Type": "application/json"}});
  const pageList = (list, cursor) => {
    const start = Number(cursor || 0);
    return {results: clone(list.slice(start, start + 100)), has_more: start + 100 < list.length,
      next_cursor: start + 100 < list.length ? String(start + 100) : null};
  };
  const context = vm.createContext({console, URL, URLSearchParams, AbortSignal, Date,
    setTimeout: (fn, ms) => { options.waits?.push(ms); queueMicrotask(fn); return 0; },
    chrome: {storage: {local: {
      get: async () => clone(store), set: async values => { Object.assign(store, clone(values)); }
    }}, runtime: {id: "test-extension", getURL: name => `chrome-extension://test-extension/${name}`, onMessage: {addListener: fn => { listener = fn; }}},
      action: {onClicked: {addListener: fn => { actionListener = fn; }}},
      scripting: {executeScript: async details => { injections.push(clone(details)); }},
      tabs: {
        query: async query => { tabCalls.push({type: "query", query}); return options.tabs || []; },
        update: async (id, value) => { tabCalls.push({type: "update", id, value}); },
        create: async value => { tabCalls.push({type: "create", value}); return {id: 99, ...value}; },
        sendMessage: async (id, msg) => {
          tabCalls.push({type: "message", id, msg});
          if (msg.type === "TOGGLE_PLANNER" && options.missingContentOnce) { options.missingContentOnce = false; throw new Error("No receiver"); }
          return msg.type === "TOGGLE_PLANNER" ? {ok: true, open: true} : {running: false};
        }
      }},
    fetch: async (url, config = {}) => {
      const parsed = new URL(url), method = config.method || "GET";
      assert.equal(parsed.origin, "https://api.notion.com");
      const body = config.body ? JSON.parse(config.body) : null;
      requests.push({path: parsed.pathname, method, body});
      if (options.intercept) {
        const response = options.intercept({parsed, method, body, requests});
        if (response) return response;
      }
      if (parsed.pathname === `/v1/data_sources/${dataSourceId}`) return reply(schema);
      if (parsed.pathname.endsWith("/query")) return reply(pageList([...pages.values()], body?.start_cursor));
      if (parsed.pathname === "/v1/pages" && method === "POST") {
        const page = {id: `page-${++sequence}`, properties: clone(body.properties)};
        pages.set(page.id, page); children.set(page.id, []);
        if (options.failCreateOnce) { options.failCreateOnce = false; return reply({message: "Temporary write failure"}, 503); }
        return reply(page);
      }
      const pageMatch = /^\/v1\/pages\/([^/]+)$/.exec(parsed.pathname);
      if (pageMatch && method === "PATCH") {
        const page = pages.get(pageMatch[1]);
        Object.assign(page.properties, clone(body.properties));
        return reply(page);
      }
      const childMatch = /^\/v1\/blocks\/([^/]+)\/children$/.exec(parsed.pathname);
      if (childMatch) {
        const id = childMatch[1];
        if (method === "GET") return reply(pageList(children.get(id) || [], parsed.searchParams.get("start_cursor")));
        if (method === "PATCH") {
          assert.ok(body.children.length <= 100, "Notion accepts at most 100 children per append");
          const added = body.children.map(block => ({...clone(block), id: `block-${++sequence}`, has_children: false}));
          for (const block of added) children.set(block.id, []);
          children.set(id, [...(children.get(id) || []), ...added]);
          if (options.failAppendOnce && added[0]?.type === "paragraph") {
            options.failAppendOnce = false;
            return reply({message: "Temporary append failure"}, 503);
          }
          return reply({results: added});
        }
      }
      const blockMatch = /^\/v1\/blocks\/([^/]+)$/.exec(parsed.pathname);
      if (blockMatch) {
        for (const [parent, blocks] of children) {
          const found = blocks.find(block => block.id === blockMatch[1]);
          if (!found) continue;
          if (method === "DELETE") { children.set(parent, blocks.filter(block => block !== found)); return reply({archived: true}); }
          if (method === "PATCH") { Object.assign(found, clone(body)); return reply(found); }
        }
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }
  });
  context.importScripts = filename => vm.runInContext(fs.readFileSync(path.join(root, filename), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "background.js"), "utf8"), context);
  const send = (items, batch, tabId) => new Promise(resolve => listener({type: "SYNC_LEB2_ITEMS", items, ...(batch ? {batch} : {})},
    {url: "https://app.leb2.org/class", ...(tabId === undefined ? {} : {tab: {id: tabId}})}, resolve));
  const message = (msg, sender = {url: "https://app.leb2.org/class", tab: {id: 17}}) => new Promise(resolve => listener(msg, sender, resolve));
  return {store, pages, children, requests, schema, send, message, context, tabCalls, injections,
    openPlanner: tab => context.openPlanner(tab), hasActionListener: () => typeof actionListener === "function"};
}

test("maps Bangkok times, date ranges, missing dates, and invalid ranges", () => {
  assert.deepEqual(core.schedule(assignment()).date, {start: "2026-10-01T09:00:00+07:00", end: "2026-10-08T23:59:00+07:00"});
  assert.equal(core.schedule(assignment({startDate: "", dueDate: ""})).date, null);
  assert.deepEqual(core.schedule(assignment({startDate: "", dueDate: "2026-10-08"})).date, {start: "2026-10-08", end: null});
  assert.deepEqual(core.schedule(assignment({startDate: "2026-10-01", dueDate: "2026-10-08 10:00"})).date,
    {start: "2026-10-01T00:00:00+07:00", end: "2026-10-08T10:00:00+07:00"});
  const reversed = core.normalizeItem(assignment({startDate: "2026-11-01"}));
  assert.equal(core.schedule(reversed).date.end, null);
  assert.equal(reversed.warnings.length, 1);
  assert.equal(core.normalizeItem(reversed).warnings.length, 1, "normalization must not duplicate notes");
  assert.throws(() => core.normalizedDate("2026-02-30"), /Invalid/);
  assert.throws(() => core.normalizedDate("2026-10-01 25:00:00"), /Invalid/);
});

test("resolves scoped attachment metadata, nested files and relative links without inventing downloads", () => {
  const result = core.fileLinks({id: 1, fileactivities: [7, 8, 9]}, {
    fileactivities: [{id: 7, activity_id: 1, display_name: "Worksheet.pdf", download_url: "/files/worksheet.pdf"},
      {id: 8, activity_id: 1, file_id: 42}, {id: 66, activity_id: 2, url: "/private-unrelated.pdf"}],
    files: [{id: 42, name: "Data.csv", url: "https://cdn.example.com/data.csv"}]
  }, assignment().reference);
  assert.deepEqual(result.attachments.map(file => file.name), ["Worksheet.pdf", "Data.csv"]);
  assert.equal(result.attachments[0].url, "https://app.leb2.org/files/worksheet.pdf");
  assert.equal(result.unresolvedAttachments, 1);
  assert.equal(core.safeUrl("javascript:alert(1)"), null);
  assert.equal(core.safeUrl("https://user:password@example.com/file"), null);
  const storageOnly = core.fileLinks({id: 1, fileactivities: [{id: 10, path: "uploads/private-file.pdf"}]}, {}, assignment().reference);
  assert.equal(storageOnly.attachments.length, 0, "A raw storage key must not be fabricated into a download link");
  assert.equal(storageOnly.unresolvedAttachments, 1);
});

test("imports dated and undated assignments, preserves links and makes repeated imports unchanged", async () => {
  const h = harness();
  const first = assignment({attachments: [{name: "Worksheet.pdf", url: "https://example.com/worksheet.pdf"}]});
  const undated = assignment({key: "leb2:101:ASM:2", title: "Read chapter 2", reference: "https://app.leb2.org/class/101/activity/2", startDate: "", dueDate: ""});
  const result = await h.send([first, undated]);
  assert.equal(result.ok, true, result.error);
  assert.equal(result.created, 2); assert.equal(result.attachments, 1); assert.equal(result.undated, 1);
  const pages = [...h.pages.values()];
  assert.equal(pages[1].properties.Date.date, null);
  assert.equal(pages[0].properties.Date.date.end, "2026-10-08T23:59:00+07:00");
  const section = h.children.get(pages[0].id)[0];
  assert.ok(h.children.get(section.id).some(block => block.paragraph.rich_text.some(part => part.text.link?.url === first.attachments[0].url)));
  const writes = h.requests.filter(request => request.method !== "GET" && !request.path.endsWith("/query")).length;
  const again = await h.send([first, undated]);
  assert.equal(again.ok, true, again.error); assert.equal(again.unchanged, 2); assert.equal(h.pages.size, 2);
  assert.equal(h.requests.filter(request => request.method !== "GET" && !request.path.endsWith("/query")).length, writes);
});

test("refreshes imported descriptions, dates and attachments while preserving personal properties and blocks", async () => {
  const h = harness();
  await h.send([assignment()]);
  const page = [...h.pages.values()][0];
  page.properties.Details = {rich_text: core.rich("My personal notes")};
  page.properties.Status = {select: {name: "Done"}};
  page.properties.Priority = {select: {name: "High"}};
  page.properties.Type = {select: {name: "Project"}};
  h.children.get(page.id).push({id: "personal", type: "paragraph", paragraph: {rich_text: core.rich("Keep my notes")}});
  const result = await h.send([assignment({description: "Updated instructions", startDate: "", dueDate: "", attachments: [{name: "New.pdf", url: "https://example.com/new.pdf"}]})]);
  assert.equal(result.ok, true, result.error); assert.equal(result.updated, 1);
  assert.equal(page.properties.Date.date, null);
  assert.equal(core.plain(page.properties.Details), "My personal notes");
  assert.equal(page.properties.Status.select.name, "Done");
  assert.equal(page.properties.Priority.select.name, "High"); assert.equal(page.properties.Type.select.name, "Project");
  assert.ok(h.children.get(page.id).some(block => block.id === "personal"));
  const imported = h.children.get(h.children.get(page.id)[0].id).map(block => core.plain(block.paragraph)).join("\n");
  assert.ok(imported.includes("Updated instructions")); assert.ok(!imported.includes("Show your work."));
});

test("upgrades a prototype page by Reference URL and replaces its generated Details placeholder", async () => {
  const h = harness();
  const page = {id: "legacy", properties: {Reference: {url: assignment().reference}, Details: {rich_text: core.rich("Imported from LEB2; course: Math")}}};
  h.pages.set(page.id, page); h.children.set(page.id, []);
  const result = await h.send([assignment()]);
  assert.equal(result.ok, true, result.error); assert.equal(result.created, 0); assert.equal(result.updated, 1);
  assert.equal(h.pages.size, 1); assert.equal(core.plain(page.properties.Details), assignment().description);
});

for (const failure of ["failCreateOnce", "failAppendOnce"]) {
  test(`recovers from an ambiguous ${failure} without duplicate pages or source blocks`, async () => {
    const h = harness({[failure]: true});
    const failed = await h.send([assignment()]);
    assert.equal(failed.ok, false); assert.match(failed.error, /retry to resume/);
    assert.equal(h.pages.size, 1);
    const result = await h.send([assignment()]);
    assert.equal(result.ok, true, result.error); assert.equal(h.pages.size, 1);
    const page = [...h.pages.values()][0];
    const sections = h.children.get(page.id);
    assert.equal(sections.length, 1);
    assert.equal(h.children.get(sections[0].id).length, core.contentBlocks(core.normalizeItem(assignment())).length);
    assert.equal((await h.send([assignment()])).unchanged, 1);
  });
}

test("validates the full batch and schema before writing pages", async () => {
  const h = harness();
  const result = await h.send([assignment(), assignment({reference: "https://example.com/"})]);
  assert.equal(result.ok, false); assert.equal(h.pages.size, 0); assert.equal(h.requests.length, 0);
  h.schema.properties.Date.type = "rich_text";
  assert.equal((await h.send([assignment()])).ok, false); assert.equal(h.pages.size, 0);
});

test("supports native Status properties and reports unresolved attachments", async () => {
  const h = harness();
  h.schema.properties.Status = {type: "status", status: {options: [{name: "Not Started"}]}};
  const result = await h.send([assignment({unresolvedAttachments: 2})]);
  assert.equal(result.ok, true, result.error); assert.equal(result.warningCount, 1);
  assert.equal([...h.pages.values()][0].properties.Status.status.name, "Not Started");
  assert.match(result.warnings[0], /no downloadable URL/);
});

test("keeps long Unicode descriptions intact and paginates Notion block reads and appends", async () => {
  const h = harness();
  const description = "คำอธิบาย 🙂\n".repeat(19000);
  const item = assignment({description});
  const result = await h.send([item]);
  assert.equal(result.ok, true, result.error);
  const page = [...h.pages.values()][0], section = h.children.get(page.id)[0];
  const descriptionBlocks = h.children.get(section.id).slice(4, 4 + core.chunks(description.trim()).length);
  assert.equal(descriptionBlocks.map(block => core.plain(block.paragraph)).join(""), description.trim());
  assert.ok(h.children.get(section.id).length > 100);
  for (const block of descriptionBlocks) for (const part of block.paragraph.rich_text) assert.ok(part.text.content.length <= 2000);
  assert.equal((await h.send([item])).unchanged, 1);
  assert.ok(h.requests.some(request => request.path.includes("/children") && request.method === "PATCH" && request.body.children.length === 40));
});

test("accumulates results across small import batches and only publishes a completed run", async () => {
  const h = harness(), runId = "12345678-1234-1234-1234-123456789abc";
  const first = await h.send([assignment()], {runId, offset: 0, total: 2});
  assert.equal(first.ok, true, first.error); assert.equal(first.created, 1);
  assert.equal(h.store.lastResult, undefined);
  assert.equal(h.store.importSession.nextOffset, 1);
  const blocked = await h.send([assignment()], {runId: "98765432-1234-1234-1234-123456789abc", offset: 0, total: 1});
  assert.equal(blocked.ok, false);
  assert.equal(h.store.importSession.runId, runId);
  const second = await h.send([assignment({key: "leb2:101:ASM:2", reference: "https://app.leb2.org/class/101/activity/2"})], {runId, offset: 1, total: 2});
  assert.equal(second.ok, true, second.error); assert.equal(second.created, 2); assert.equal(second.total, 2);
  assert.equal(h.store.lastResult.created, 2); assert.equal(h.store.importSession, null);
});

test("can restart an interrupted run after refreshing its source tab without duplicating pages", async () => {
  const h = harness();
  await h.send([assignment()], {runId: "12345678-1234-1234-1234-123456789abc", offset: 0, total: 2}, 17);
  const restarted = await h.send([assignment()], {runId: "98765432-1234-1234-1234-123456789abc", offset: 0, total: 1}, 17);
  assert.equal(restarted.ok, true, restarted.error);
  assert.equal(restarted.unchanged, 1); assert.equal(h.pages.size, 1); assert.equal(h.store.importSession, null);
});

test("distinguishes pending, overdue, submitted and late statuses without assuming missing fields mean unsubmitted", () => {
  const now = Date.parse("2026-10-29T12:00:00+07:00");
  const future = {type: "ASM", due_date: "2026-10-30 23:59:00", activity_submission_id: 0};
  assert.equal(core.submissionStatus(future, now), "pending");
  assert.equal(core.submissionStatus({...future, due_date: "2026-10-28 23:59:00"}, now), "overdue");
  assert.equal(core.submissionStatus({...future, due_date_exceed: "1"}, now), "overdue");
  assert.equal(core.submissionStatus({...future, activity_submission_id: 19}, now), "submitted");
  assert.equal(core.submissionStatus({...future, activity_submission_id: "19", activity_submission_is_late: "1"}, now), "submitted_late");
  assert.equal(core.submissionStatus({type: "ASM", due_date: future.due_date}, now), "unknown");
  assert.equal(core.submissionStatus({...future, activity_submission_id: undefined}, now), "unknown");
  assert.equal(core.submissionStatus({...future, due_date: "2026-10-29"}, now), "pending", "Date-only deadlines remain open through the Bangkok calendar day");
});

test("unfinalized quizzes remain pending or overdue even when they have a submission ID", () => {
  const quiz = {type: "QUZ", activity_submission_id: 99, quiz_submission_is_submitted: 0, due_date: "2099-01-01 12:00:00"};
  assert.equal(core.submissionStatus(quiz), "pending");
  assert.equal(core.submissionStatus({...quiz, due_date_exceed: true}), "overdue");
  assert.equal(core.submissionStatus({...quiz, activity_submission_is_late: true}), "overdue", "A source late flag must not become an on-time pending task");
  assert.equal(core.submissionStatus({...quiz, quiz_submission_is_submitted: 1}), "submitted");
  assert.equal(core.submissionStatus({...quiz, quiz_submission_is_submitted: 1, activity_submission_is_late: true}), "submitted_late");
});

test("default selection eligibility excludes every submitted, late, overdue and unknown item", () => {
  const items = ["pending", "overdue", "submitted", "submitted_late", "unknown"].map((submissionStatus, index) =>
    core.normalizeItem(assignment({key: `leb2:101:ASM:${index + 1}`, reference: `https://app.leb2.org/class/101/activity/${index + 1}`, submissionStatus})));
  assert.deepEqual(core.filterItems(items).map(item => item.submissionStatus), ["pending"]);
  assert.equal(core.filterItems(items, {statuses: []}).length, 0);
  assert.deepEqual(core.filterItems(items, {statuses: ["submitted_late"]}).map(item => item.submissionStatus), ["submitted_late"]);
  assert.deepEqual(core.normalizeFilters(null).statuses, ["pending"]);
  assert.equal(core.filterItems(items, {statuses: ["pending"], course: "999"}).length, 0);
  assert.equal(core.filterItems(items, {statuses: ["pending"], course: "101", query: "WORKSHEET"}).length, 1);
});

test("caches a source-tab preview without any Notion request or changing previous import results", async () => {
  const h = harness();
  h.store.lastResult = {created: 7};
  const preview = {scanId: "12345678-1234-1234-1234-123456789abc", scannedAt: Date.now(), userId: "42", items: []};
  const result = await h.message({type: "PREVIEW_READY", preview});
  assert.equal(result.ok, true); assert.equal(h.store.latestPreview.sourceTabId, 17);
  assert.equal(h.requests.length, 0); assert.equal(h.pages.size, 0);
  assert.equal(h.store.lastResult.created, 7);
  assert.equal(h.store["tab:17:syncProgress"], null);
  const rejected = await h.message({type: "PREVIEW_READY", preview}, {url: "https://example.com/", tab: {id: 1}});
  assert.equal(rejected.ok, false);
});

test("toolbar action opens the in-page planner instead of a toolbar popup", async () => {
  const h = harness();
  assert.equal(h.hasActionListener(), true);
  await h.openPlanner({id: 17, url: "https://app.leb2.org/class"});
  assert.equal(h.tabCalls[0].msg.type, "TOGGLE_PLANNER");
  assert.equal(h.tabCalls[0].id, 17); assert.equal(h.injections.length, 0); assert.equal(h.requests.length, 0);
});

test("toolbar action injects missing content scripts once on a pre-existing LEB2 tab", async () => {
  const h = harness({missingContentOnce: true});
  await h.openPlanner({id: 17, url: "https://app.leb2.org/class"});
  assert.deepEqual(h.injections[0], {target: {tabId: 17}, files: ["sync-core.js", "overlay.js", "content.js"]});
  assert.equal(h.tabCalls.filter(call => call.type === "message").length, 2);
});

test("toolbar action activates an existing LEB2 tab or opens the course list", async () => {
  const existing = harness({tabs: [{id: 17, url: "https://app.leb2.org/class"}]});
  await existing.openPlanner({id: 1, url: "https://example.com"});
  assert.equal(existing.tabCalls.find(call => call.type === "update").id, 17);
  assert.equal(existing.tabCalls.find(call => call.type === "message").id, 17);
  const fresh = harness();
  await fresh.openPlanner({id: 1, url: "https://example.com"});
  assert.equal(fresh.tabCalls.find(call => call.type === "create").value.url, "https://app.leb2.org/class?leb2_notion_planner=1");
});

test("planner iframe context is bound to its LEB2 tab and denied to website senders", async () => {
  const h = harness();
  const context = await h.message({type: "GET_UI_CONTEXT"}, {id: "test-extension", url: "chrome-extension://test-extension/popup.html?embedded=1", tab: {id: 17, url: "https://app.leb2.org/class"}});
  assert.equal(context.sourceTabId, 17);
  const rejected = await h.message({type: "GET_UI_CONTEXT"});
  assert.equal(rejected.ok, false); assert.equal(h.requests.length, 0);
});

test("teacher file names and actual download links reach Notion, with a fallback for IDs", async () => {
  const h = harness();
  const links = core.fileLinks({id: 1, fileactivities: [{id: 10, original_filename: "ใบงาน.pdf"}, 11],
    file_activity_submissions: [{url: "/student-answer.pdf"}]}, {
    fileactivities: [{id: 10, activity_id: 1, file_id: 70, url: "/preview"},
      {id: 11, activity_id: 2, url: "/other-course"}],
    files: [{id: 70, signed_url: "https://cdn.example.com/file?signature=demo"}]
  }, assignment().reference);
  assert.deepEqual(links.attachments, [{name: "ใบงาน.pdf", url: "https://cdn.example.com/file?signature=demo"}]);
  assert.equal(links.unresolvedAttachments, 1);
  const imported = await h.send([assignment(links)]);
  assert.equal(imported.created, 1);
  const section = h.children.get("page-1")[0];
  const parts = h.children.get(section.id).flatMap(block => block.paragraph.rich_text);
  assert.ok(parts.some(p => p.text.content === "ใบงาน.pdf" && p.text.link.url === links.attachments[0].url));
  assert.ok(parts.some(p => p.text.content.includes("remaining attachments") && p.text.link.url === assignment().reference));
  assert.equal((await h.send([assignment(links)])).unchanged, 1);
});

test("Notion observes the saved interval and Retry-After before retrying", async () => {
  const waits = [];
  const h = harness({waits, intercept: ({requests}) => requests.length === 1 ?
    new Response("{}", {status: 429, headers: {"Retry-After": "4"}}) : null});
  h.store.notionIntervalMs = 1500;
  assert.equal((await h.send([assignment()])).ok, true);
  assert.ok(waits[0] > 3700 && waits[0] <= 4000);
  assert.equal(core.requestInterval(-1), 1000);
  assert.equal(core.requestInterval("500"), 500);
  assert.equal(core.retryDelay(null, 2), 8000);
  assert.ok(core.retryDelay(new Date(Date.now() + 60000).toUTCString(), 0) > 58000);
  const regular = [];
  const paced = harness({waits: regular});
  paced.store.notionIntervalMs = 3000;
  await paced.send([assignment()]);
  assert.ok(regular.length > 2 && regular.every(ms => ms > 2700 && ms <= 3000));
});

test("long cooldowns stop the batch and prevent an immediate second attempt", async () => {
  const h = harness({intercept: () => new Response("{}", {status: 429, headers: {"Retry-After": "120"}})});
  assert.match((await h.send([assignment()])).error, /120 seconds/);
  assert.equal((await h.send([assignment()])).ok, false);
  assert.equal(h.requests.length, 1);
  assert.equal(h.pages.size, 0);
});

test("keeps direct file IDs separate from attachment IDs and ignores unrelated records", () => {
  const result = core.fileLinks({id: 1, files: [7], fileactivities: [7, 8]}, {
    files: [{id: 7, name: "notes.pdf", url: "/notes.pdf"}],
    fileactivities: [{id: 7, activity_id: 1, name: "worksheet.pdf", url: "/worksheet.pdf"},
      {id: 8, activity_id: 1, file: {id: 40, activity_id: 2, url: "/other.pdf"}}]
  }, assignment().reference);
  assert.deepEqual(result.attachments.map(file => file.name).sort(), ["notes.pdf", "worksheet.pdf"]);
  assert.equal(result.unresolvedAttachments, 1);
});

test("conflicting or duplicated Notion identifiers stop the whole batch before writes", async () => {
  const ref = assignment().reference;
  for (const rows of [
    [["another-event", ref]],
    [[assignment().key, ref], [assignment().key, null]],
    [["", ref], ["", ref]],
    [[assignment().key, null], ["", ref]]
  ]) {
    const h = harness();
    for (const [marker, url] of rows) {
      const id = "existing-" + h.pages.size;
      h.pages.set(id, {id, properties: {"LEB2 Event ID": {rich_text: core.rich(marker)}, Reference: {url}}});
      h.children.set(id, []);
    }
    const result = await h.send([assignment({key:"leb2:101:ASM:5",reference:ref.slice(0,-1)+"5"}), assignment()]);
    assert.equal(result.ok, false);
    assert.match(result.error, /conflict|duplicate/i);
    assert.equal(h.requests.some(req => req.method !== "GET" && !req.path.endsWith("/query")), false);
  }
});

test("rejects malformed Notion lists and repeated cursors before creating duplicate pages", async () => {
  for (const body of [{}, {results: [], has_more: true, next_cursor: "repeat"}]) {
    const h = harness({intercept: ({parsed, requests}) => {
      if (!parsed.pathname.endsWith("/query")) return;
      if (requests.length > 4) throw new Error("cursor loop");
      return new Response(JSON.stringify(body));
    }});
    const result = await h.send([assignment()]);
    assert.equal(result.ok, false);
    assert.match(result.error, /incomplete|invalid/i);
    assert.equal(h.pages.size, 0);
  }
});

test("a later batch cannot move to a different destination or source tab", async () => {
  const h = harness(), runId = "12345678-1234-1234-1234-123456789abc";
  assert.equal((await h.send([assignment()], {runId, offset: 0, total: 2}, 17)).ok, true);
  const next = {runId, offset: 1, total: 2};
  const other = assignment({key: "leb2:101:ASM:2", reference: "https://app.leb2.org/class/101/activity/2"});
  const requests = h.requests.length;
  assert.equal((await h.send([other], next, 18)).ok, false);
  h.store.dataSourceId = "11111111-1234-1234-1234-123456789abc";
  assert.match((await h.send([other], next, 17)).error, /destination/i);
  assert.equal(h.requests.length, requests);
});

test("date-only deadlines last through the day when start includes a time", () => {
  const event = core.schedule(assignment({dueDate: "2026-10-01"}));
  assert.equal(event.date.start, "2026-10-01T09:00:00+07:00");
  assert.equal(event.date.end, "2026-10-01T23:59:59+07:00");
  assert.equal(event.warnings.length, 0);
});

test("the destination selected before rechecking LEB2 also applies to the first batch", async () => {
  const h = harness();
  const result = await h.send([assignment()], {runId: "12345678-1234-1234-1234-123456789abc",
    offset: 0, total: 1, dataSourceId: "11111111-1234-1234-1234-123456789abc"}, 17);
  assert.match(result.error, /destination/i);
  assert.equal(h.requests.length, 0);
});


const plannerBatch = {userId:"42", semester:"1/2026", dataSourceId, offset:0, total:1, runId:"12345678-1234-1234-1234-123456789abc"};
const journalId = core.journalKey("42","1/2026",dataSourceId);

test("keep previous teacher URLs, protect manual paragraphs and journal changes", async () => {
  const h = harness();
  const file = {name:"Lab.pdf",url:"https://example.org/lab.pdf"};
  const first = await h.send([assignment({attachments:[file]})],plannerBatch,17);
  assert.equal(first.created,1);
  const section = h.children.get([...h.pages.keys()][0])[0];
  const blocks = () => h.children.get(section.id);
  const fallback = assignment({unresolvedAttachments:1});
  const second = await h.send([fallback],{...plannerBatch,runId:"22345678-1234-1234-1234-123456789abc"},17);
  assert.equal(second.ok,true,second.error);
  assert.ok(JSON.stringify(blocks()).includes(file.url));
  assert.equal(h.store[journalId].runs.length,2);
  assert.equal(h.store[journalId].entries[fallback.key].result,"updated");
  assert.equal(h.store[journalId].entries[fallback.key].hash,core.fingerprint(core.normalizeItem(fallback)));
  assert.equal(h.store["tab:17:lastResult"].updated,1);
  assert.equal(h.store["tab:18:lastResult"],undefined);
  blocks().push({id:"note",type:"paragraph",paragraph:{rich_text:core.rich("personal")}});
  assert.equal((await h.send([fallback])).unchanged,1);
  assert.equal(core.plain(blocks().at(-1).paragraph),"personal");
  blocks()[4].paragraph.rich_text=core.rich("student edit");
  const blocked = await h.send([fallback]);
  assert.equal(blocked.ok,false);
  assert.equal(core.plain(blocks()[4].paragraph),"student edit");
});

test("failed items and retries are recorded separately and cancellation stops before the next task", async () => {
  const h = harness({failCreateOnce:true});
  const r=await h.send([assignment()],plannerBatch,17);
  assert.equal(r.ok,false);
  assert.equal(h.store[journalId].entries[assignment().key].result,"failed");
  const retry=await h.send([assignment()],{...plannerBatch,runId:"22345678-1234-1234-1234-123456789abc"},17);
  assert.equal(retry.ok,true);
  assert.equal(h.store[journalId].runs.length,2);
  assert.notEqual(h.store[journalId].entries[assignment().key].result,"failed");
  assert.equal(h.pages.size,1);
  const stop = harness({intercept:({parsed,method})=>{
    if(parsed.pathname==="/v1/pages" && method==="POST")stop.store["tab:17:stop"]=plannerBatch.runId;
  }});
  const stopped=await stop.send([assignment(),assignment({key:"leb2:101:ASM:2",reference:"https://app.leb2.org/class/101/activity/2"})],
    {...plannerBatch,total:2},17);
  assert.equal(stopped.ok,false);
  assert.equal(stop.pages.size,1);
  assert.equal(stop.store[journalId].runs[0].state,"stopped");
  assert.equal(stop.store[journalId].runs[0].rows.length,1);
  assert.equal(stop.store.importSession,null);
});

test("failed draft test does not replace saved credentials",async()=>{
  const h=harness();
  const reply=await h.message({type:"TEST_NOTION", draft:{notionToken:"invalid",dataSourceId:"invalid"}},{url:"chrome-extension://test-extension/popup.html?embedded=1"});
  assert.equal(reply.ok,false);
  assert.equal(h.store.notionToken,"test-token-only");
  assert.equal(h.store.dataSourceId,dataSourceId);
  assert.equal(h.requests.length,0);
});

test("new keys compare scans per student and term without clearing other tabs",async()=>{
  const h=harness();
  h.store["tab:18:syncProgress"]={current:5};
  const preview={userId:"42",scanId:plannerBatch.runId,semester:"1/2026",items:[{key:"a"}]};
  const publish=async p=>[...(await h.message({type:"PREVIEW_READY",preview:p})).preview.newKeys];
  assert.deepEqual(await publish(preview),["a"]);
  assert.deepEqual(await publish({...preview,items:[{key:"a"},{key:"b"}]}),["b"]);
  assert.deepEqual(await publish({...preview,userId:"43"}),["a"]);
  assert.deepEqual(await publish({...preview,semester:"2/2026"}),["a"]);
  assert.equal(h.store["tab:18:syncProgress"].current,5);
});

test("reminders skip hidden courses, submitted and undated work and fire once per deadline", async()=>{
  const h=harness();
  const sent=[];
  h.context.chrome.notifications={create:async(id,msg)=>sent.push(msg)};
  h.context.chrome.permissions={contains:async()=>true};
  const task={key:"a",classId:"101",className:"Math",title:"Lab",submissionStatus:"pending",dueDate:new Date(Date.now()+600000).toISOString()};
  h.store.latestPreview={userId:"42",items:[task,{...task,key:"b",classId:"202"},{...task,key:"c",submissionStatus:"submitted"},{...task,key:"d",dueDate:""}]};
  h.store.hiddenByUser={"user:42":["course:202"]};
  await h.context.checkReminders();
  assert.equal(sent.length,0);
  h.store.reminderMinutes=15;
  await h.context.checkReminders();
  await h.context.checkReminders();
  assert.equal(sent.length,1);
  assert.match(sent[0].title,/1 งาน/);
  task.dueDate=new Date(Date.now()+700000).toISOString();
  await h.context.checkReminders();
  assert.equal(sent.length,2);
});
