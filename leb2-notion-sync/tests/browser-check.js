async (page) => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  let mode = "normal";
  const apiRequests = [], times = [];
  const activity = (id, overrides = {}) => ({id, type: "ASM", title: `Assignment ${id}`, description: "Read the instructions.",
    start_date: "2099-01-01 09:00:00", due_date: "2099-01-08 23:59:00", fileactivities: [],
    activity_submission_id: 0, activity_submission_is_late: false, ...overrides});
  const html = '<!doctype html><html><body><div data-userid="42"></div><div class="class-card" name="class-101"><div id="font-color-main-card"><p>Math</p><p>Section 1</p></div></div></body></html>';
  await page.route("https://app.leb2.org/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/class") return route.fulfill({contentType: "text/html", body: html});
    if (url.pathname !== "/api/get/assessment-activities/student") return route.abort();
    apiRequests.push(url.href);
    times.push(Date.now());
    if (mode === "limited") {
      mode = "normal";
      return route.fulfill({status: 429, headers: {"Retry-After": "1"}, json: {}});
    }
    if (mode === "badId") return route.fulfill({json: {activities: [activity(null)]}});
    if (mode === "wrongClass") return route.fulfill({json: {activities: [activity(1, {class_id: 202})]}});
    if (mode === "unauthorized") return route.fulfill({status: 401, json: {}});
    if (mode === "incomplete") return route.fulfill({json: {activities: [activity(1)], has_more: true}});
    if (mode === "fallback") {
      if (url.searchParams.getAll("includes[]").includes("fileactivities:sideload")) return route.fulfill({status: 422, json: {}});
      return route.fulfill({json: {activities: [activity(1, {fileactivities: [90]})]}});
    }
    if (url.searchParams.get("page") === "2") {
      return route.fulfill({json: {activities: [
        activity(3, {activity_submission_id: 33}),
        activity(4, {activity_submission_id: 44, activity_submission_is_late: true}),
        activity(5, {due_date: "2000-01-01 12:00:00", due_date_exceed: true}),
        activity(6, {activity_submission_id: undefined}),
        activity(7, {type: "QUZ", activity_submission_id: 77, quiz_submission_is_submitted: 0}),
        ...Array.from({length: 6}, (_, index) => activity(index + 8))
      ]}});
    }
    return route.fulfill({json: {
      activities: [
        activity(1, {fileactivities: [7, 8],
          ...(mode === "changed" ? {activity_submission_id: 22} : {}),
          ...(mode === "overdue" ? {due_date: "2000-01-01 12:00:00", due_date_exceed: true} : {}),
          description: '<script>window.pwned=true</script><p>Complete <b>all</b> problems.</p><p><a href="/files/guide.pdf">Guide</a></p><ul><li>Show steps</li></ul><img src="javascript:alert(1)" onerror="window.pwned=true">'}),
        activity(2, {type: "QUZ", quiz_submission_is_submitted: 0, start_date: null, due_date: null}),
        activity(99, {type: "SUR"})
      ],
      fileactivities: [{id: 7, activity_id: 1, display_name: "Worksheet.pdf", download_url: "/files/worksheet.pdf"}],
      ...(mode === "missingPage" ? {total: 99} : {}),
      next_page_url: "/api/get/assessment-activities/student?page=2"
    }});
  });

  async function setup(auto = false) {
    await page.goto("https://app.leb2.org/class");
    await page.evaluate(autoRun => {
      window.__mock = {store: {leb2IntervalMs: 500}, items: [], batches: [], previews: [], autoRun};
      Object.assign(window.chrome ||= {}, {
        storage: {local: {get: async () => ({...window.__mock.store}), set: async value => Object.assign(window.__mock.store, value)}},
        runtime: {
          onMessage: {addListener: listener => { window.__source = listener; }},
          sendMessage: async message => {
            if (message.type === "SOURCE_TAB") return {sourceTabId:17};
            if (message.type === "AUTO_SYNC_CLAIM") return {run: window.__mock.autoRun};
            if (message.type === "PREVIEW_READY") {
              const preview = {...message.preview, sourceTabId: 17};
              window.__mock.previews.push(preview);
              Object.assign(window.__mock.store, {latestPreview: preview, "tab:17:syncProgress": null, lastError: ""});
              return {ok: true, preview};
            }
            if (message.type === "AUTO_SYNC_FAILED") { window.__mock.store.lastError = message.error; return; }
            if (message.type !== "SYNC_LEB2_ITEMS") throw new Error("Unexpected extension message");
            if (window.__mock.runId !== message.batch.runId) {
              window.__mock.runId = message.batch.runId;
              window.__mock.items = [];
            }
            window.__mock.batches.push(message);
            window.__mock.items.push(...message.items);
            return {ok: true, created: window.__mock.items.length, updated: 0, unchanged: 0, total: message.batch.total};
          }
        }
      });
    }, auto);
    await page.addScriptTag({path: "sync-core.js"});
    await page.addScriptTag({path: "content.js"});
  }
  const send = message => page.evaluate(message => new Promise(resolve => window.__source(message, {}, resolve)), message);
  async function scan(checkBusy = false) {
    const pending = send({type: "SCAN_LEB2"});
    if (checkBusy) {
      await page.waitForFunction(() => window.__mock.store["tab:17:syncProgress"]?.phase === "collecting");
      check((await send({type: "IMPORT_STATUS"})).running, "Source must report scanning");
      check(!(await send({type: "SCAN_LEB2"})).ok, "Duplicate scan must be rejected");
    }
    return pending;
  }
  const key = id => `leb2:101:${id === 2 || id === 7 ? "QUZ" : "ASM"}:${id}`;
  const pendingFilters = {statuses: ["pending"], course: "all", query: ""};

  await setup();
  const scanned = await scan(true);
  check(scanned.ok && scanned.preview.items.length === 13, "Scan must collect all tasks without writing Notion");
  const preview = scanned.preview;
  check(await page.evaluate(() => window.__mock.batches.length === 0), "Scanning must never import");
  check(preview.items.filter(item => item.submissionStatus === "pending").length === 9, "Default eligibility should be nine pending tasks");
  for (const [id, state] of [[3, "submitted"], [4, "submitted_late"], [5, "overdue"], [6, "unknown"]]) {
    check(preview.items.find(item => item.key === key(id)).submissionStatus === state, `Incorrect state for ${id}`);
  }
  const snapshot = await send({type: "GET_PREVIEW"});
  check(snapshot.preview.scanId === preview.scanId, "Preview should survive closing the popup");
  const first = await page.evaluate(() => window.__mock.store.latestPreview.items[0]);
  check(first.attachmentCount === 2, "Both attachment metadata and description links must be retained");

  await page.evaluate(key => { window.__mock.store.hiddenByUser = {"user:42":[key]}; }, key(1));
  const blockedHidden = await send({type:"IMPORT_SELECTED", scanId:preview.scanId, keys:[key(1)], filters: pendingFilters});
  check(!blockedHidden.ok && blockedHidden.error.includes("hidden") && await page.evaluate(() => !window.__mock.batches.length), "A stale selection cannot import a hidden assignment");
  await page.evaluate(() => { window.__mock.store.hiddenByUser = {}; });
  const imported = await send({type: "IMPORT_SELECTED", scanId: preview.scanId, keys: [key(1), key(2)], filters: pendingFilters});
  check(imported.ok && imported.total === 2, "Only two checked tasks should import");
  const source = await page.evaluate(() => ({items: window.__mock.items, pwned: !!window.pwned, writes: window.__mock.batches.length}));
  check(source.items.length === 2 && source.items.every(item => [key(1), key(2)].includes(item.key)), "Unchecked tasks were imported");
  check(source.items[0].description.includes("Complete all problems.") && source.items[0].description.includes("• Show steps"), "Readable HTML description missing");
  check(!source.pwned && !source.items[0].description.includes("window.pwned"), "Unsafe HTML executed or leaked");
  check(source.items[1].dueDate === "", "Undated pending quiz must remain selectable");
  check(source.items[0].unresolvedAttachments === 1, "Unresolved attachment must remain visible");

  const hidden = await send({type: "IMPORT_SELECTED", scanId: preview.scanId, keys: [key(3)], filters: pendingFilters});
  check(!hidden.ok && hidden.error.includes("outside"), "A task outside the active filter must be rejected");
  check(!(await send({type: "IMPORT_SELECTED", scanId: preview.scanId, keys: [], filters: pendingFilters})).ok, "Empty selection must not import");
  check(!(await send({type: "IMPORT_SELECTED", scanId: "expired", keys: [key(1)], filters: pendingFilters})).ok, "Expired scan must not import");
  check(await page.evaluate(() => window.__mock.batches.length) === source.writes, "Invalid selections must not write");

  for (const state of ["changed", "overdue"]) {
    mode = "normal";
    await setup();
    const before = await scan();
    mode = state;
    const changed = await send({type: "IMPORT_SELECTED", scanId: before.preview.scanId, keys: [key(1)], filters: pendingFilters});
    check(!changed.ok && changed.error.includes("changed status"), "A newly submitted/overdue task must stop the import");
    check(await page.evaluate(() => window.__mock.batches.length === 0), "Status recheck must happen before any Notion writes");
    check(await page.evaluate(id => window.__mock.store.latestPreview.scanId !== id, before.preview.scanId), "Changed statuses must refresh the review list");
  }

  mode = "normal";
  await setup();
  const beforeChange = await scan();
  mode = "changed";
  const both = await send({type: "IMPORT_SELECTED", scanId: beforeChange.preview.scanId, keys: [key(1)],
    filters: {...pendingFilters, statuses: ["pending", "submitted"]}});
  check(!both.ok && both.error.includes("changed status"), "Status changes must stop even when both statuses are visible");
  check(await page.evaluate(() => !window.__mock.batches.length && window.__mock.store.latestPreview.requiresReview),
    "Changed statuses must require a fresh selection before writing");
  mode = "normal";
  await setup();
  const all = await scan();
  const allResult = await send({type: "IMPORT_SELECTED", scanId: all.preview.scanId, keys: all.preview.items.map(item => item.key),
    filters: {statuses: ["pending", "overdue", "submitted", "submitted_late", "unknown"]}});
  check(allResult.ok && allResult.total === 13, "Explicitly selected statuses must be supported");
  check(await page.evaluate(() => window.__mock.batches.length === 2 && window.__mock.batches[1].batch.offset === 10), "Selected imports must retain small batches");

  await page.evaluate(() => { window.__mock.store.notionIntervalMs = 5000; });
  const slow = await send({type: "IMPORT_SELECTED", scanId: all.preview.scanId, dataSourceId: "demo-id",
    keys: all.preview.items.map(item => item.key),
    filters: {statuses: ["pending", "overdue", "submitted", "submitted_late", "unknown"]}});
  check(slow.ok && await page.evaluate(() => window.__mock.items.length === 13 &&
    new Set(window.__mock.items.map(item => item.key)).size === 13 &&
    window.__mock.batches.slice(-4).every(msg => msg.items.length <= 4 && msg.batch.dataSourceId === "demo-id")),
    "Slow imports must preserve all selected tasks and the selected destination");
  await setup();
  const owner = await scan();
  await page.locator("[data-userid]").evaluate(node => node.setAttribute("data-userid", "43"));
  const switched = await send({type: "IMPORT_SELECTED", scanId: owner.preview.scanId, keys: [key(1)], filters: pendingFilters});
  check(!switched.ok && switched.error.includes("account changed"), "Account switch must invalidate the selection");
  check(await page.evaluate(() => window.__mock.batches.length === 0), "Account switch must not write");

  mode = "normal";
  await setup();
  await page.evaluate(() => {
    const card = document.querySelector(".class-card");
    card.insertAdjacentHTML("beforeend", '<div class="card-block card-footer flex-container f-jc-sb f-ai-c"><span>31</span><span><p class="h5">1/2569</p></span></div>');
    document.body.insertAdjacentHTML("beforeend", '<select id="term"><option>1/2026</option><option>2/2025</option></select><div class="class-card" name="class-202" data-semester="2/2025">Old</div><div hidden><div class="class-card" name="class-303" data-semester="1/2026">Hidden</div></div>');
    window.__mock.store.leb2Classes = [{id:404,title:"Cached term"}];
  });
  const start = apiRequests.length;
  const currentTerm = await scan();
  check(currentTerm.ok && currentTerm.preview.semester === "1/2026", "Detect selected semester and normalize Thai year");
  check(apiRequests.length === start + 2 && currentTerm.preview.items.every(item => item.classId === "101"), "Never request other terms, hidden cards or stale cache");
  await page.locator("#term").selectOption("2/2025");
  const changedTerm = await send({type:"IMPORT_SELECTED",scanId:currentTerm.preview.scanId,keys:[key(1)],filters:pendingFilters});
  check(!changedTerm.ok && await page.evaluate(() => window.__mock.batches.length === 0 &&
    window.__mock.store.latestPreview.semester === "2/2025" && window.__mock.store.latestPreview.requiresReview), "Changing term must stop stale imports");
  await page.locator("#term").evaluate(el => el.remove());
  const beforeChoice = apiRequests.length;
  const ambiguous = await scan();
  check(!ambiguous.ok && ambiguous.terms.length === 2 && beforeChoice === apiRequests.length, "Choose a semester before requesting multiple terms");
  const explicit = await send({type:"SCAN_LEB2",semester:"1/2026"});
  check(explicit.ok && explicit.preview.semester === "1/2026" && explicit.preview.items.every(item => item.classId === "101"), "Explicit semester must filter requests");
  await page.locator('[name="class-202"]').evaluate(el => el.style.display = "none");
  const single = await scan();
  check(single.ok && single.preview.semester === "1/2026", "One visible semester works without a selector");
  await page.evaluate(() => history.pushState(null, "", "/class/101/activity/1"));
  const beforeOffPage = apiRequests.length;
  check(!(await scan()).ok && beforeOffPage === apiRequests.length, "Do not use stale classes outside the class page");
  mode = "limited";
  await setup();
  check((await scan()).ok, "A short LEB2 rate limit must be retried");
  check(times.at(-2) - times.at(-3) >= 950, "LEB2 must respect Retry-After");
  check(times.at(-1) - times.at(-2) >= 450, "Pagination must use the scan interval");

  mode = "fallback";
  await setup();
  await page.evaluate(() => { window.__mock.store.leb2IntervalMs = 1500; });
  const fallback = await scan();
  check(times.at(-1) - times.at(-2) >= 1450, "Attachment fallback must use the saved interval");
  check(fallback.ok, "Older attachment responses must still scan");
  check(apiRequests.some(url => url.includes("fileactivities%3Aids")), "Attachment fallback missing");

  for (const state of ["incomplete", "unauthorized", "badId", "wrongClass", "missingPage"]) {
    mode = state;
    await setup();
    const failed = await scan();
    check(!failed.ok, "Incomplete or unauthorized source must fail");
    check(await page.evaluate(() => window.__mock.batches.length === 0 && window.__mock.store["tab:17:syncProgress"] === null), "Source failure must not import or leave busy progress");
  }

  mode = "normal";
  await setup(true);
  await page.waitForFunction(() => !!window.__mock.store.latestPreview, null, {timeout: 10000});
  check(await page.evaluate(() => window.__mock.batches.length === 0), "Auto scan must never write to Notion");
  await page.unroute("https://app.leb2.org/**");
  return {passed: ["active semester", "term switch", "semester picker", "no stale course cache", "scan without writes", "submission badges", "preview recovery", "individual selection", "hidden-task rejection",
    "fresh status recheck", "overdue exclusion", "small batches", "account switch", "safe descriptions and files", "API failures", "auto scan without writes"]};
}
