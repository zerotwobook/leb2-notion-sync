async (page) => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  await page.route("http://127.0.0.1:4179/**", async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "favicon.ico") return route.fulfill({status: 204, body: ""});
    if (!["popup.html", "popup.js", "sync-core.js", "style.css", "fonts/plus-jakarta-sans.woff2", "fonts/noto-sans-thai.woff2"].includes(name)) return route.abort();
    return route.fulfill({path: name, contentType: name.endsWith(".woff2") ? "font/woff2" : name.endsWith(".html") ? "text/html" : name.endsWith(".css") ? "text/css" : "text/javascript"});
  });
  await page.addInitScript(() => {
    const seed = {notionToken: "preview-only", dataSourceId: "00000000-0000-4000-8000-000000000001"};
    window.__ui = {store: JSON.parse(sessionStorage.getItem("plannerFixtureV4") || "null") || seed, listeners: []};
    const tasks = [
      ["Worksheet 1", "101", "Math", "pending", "ASM"],
      ["Lab report", "202", "Physics", "pending", "ASM"],
      ["Practice quiz", "101", "Math", "pending", "QUZ"],
      ["Submitted report", "101", "Math", "submitted", "ASM"],
      ["Late report", "101", "Math", "submitted_late", "ASM"],
      ["Overdue report", "101", "Math", "overdue", "ASM"],
      ["Unknown report", "202", "Physics", "unknown", "ASM"]
    ].map(([title, classId, className, submissionStatus, type], index) => ({
      key: `leb2:${classId}:${type}:${index + 1}`, classId, className, title, submissionStatus, type,
      reference: `https://app.leb2.org/class/${classId}/${type === "QUZ" ? "quiz" : "activity"}/${index + 1}`,
      startDate: type === "QUZ" ? "" : "2099-01-01 09:00:00", dueDate: type === "QUZ" ? "" : "2099-01-08 23:59:00", attachmentCount: index === 0 ? 2 : 0
    }));
    Object.assign(window.chrome ||= {}, {
      storage: {
        local: {
          get: async () => ({...window.__ui.store}),
          set: async values => {
            const changes = Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, {oldValue: window.__ui.store[key], newValue}]));
            Object.assign(window.__ui.store, values);
            sessionStorage.setItem("plannerFixtureV4", JSON.stringify(window.__ui.store));
            for (const listener of window.__ui.listeners) listener(changes, "local");
          }
        },
        onChanged: {addListener: fn => window.__ui.listeners.push(fn)}
      },
      runtime: {sendMessage: async message => message.type === "GET_UI_CONTEXT" ? {ok: true, sourceTabId: 17} : {ok: true, name: "Student Planner"}},
      tabs: {
        query: async () => [{id: 99, url: "https://example.com/"}],
        sendMessage: async (id, message) => {
          if (id !== 17) throw new Error("Planner must stay bound to its source tab");
          if (message.type === "IMPORT_STATUS") return {running: !!window.__ui.store.fixtureRunning, operation: window.__ui.store.fixtureOperation || "import"};
          if (message.type === "GET_PREVIEW") return {ok: true, preview: window.__ui.store.fixtureExpired ? null : window.__ui.store.latestPreview};
          if (message.type === "SCAN_LEB2") {
            if (window.__ui.choose && !message.semester) return {ok:false,terms:["1/2026","2/2025"],error:"เลือกเทอม"};
            const preview = {scanId: crypto.randomUUID(), sourceTabId: 17, scannedAt: Date.now(), userId: "42", semester:message.semester || "1/2026", semesterChoices:window.__ui.choose ? ["1/2026","2/2025"] : [], items: tasks};
            await chrome.storage.local.set({latestPreview: preview, reviewSelection: null, "tab:17:syncProgress": null, "tab:17:lastError": ""});
            return {ok: true, preview};
          }
          if (message.type !== "IMPORT_SELECTED") throw new Error("Unexpected UI message");
          const selected = tasks.filter(item => message.keys.includes(item.key));
          await chrome.storage.local.set({importCalls: [...(window.__ui.store.importCalls || []), message]});
          const warnings = selected.some(item => item.title === "Worksheet 1") ? ["Worksheet 1: One attachment has no downloadable URL."] : [];
          const result = {ok: true, total: selected.length, created: selected.length, updated: 0, unchanged: 0,
            attachments: selected.reduce((sum, item) => sum + item.attachmentCount, 0), undated: selected.filter(item => !item.dueDate).length,
            warnings, warningCount: warnings.length};
          await chrome.storage.local.set({"tab:17:lastResult": result, "tab:17:lastSync": new Date().toISOString(), "tab:17:syncProgress": null, "tab:17:lastError": ""});
          return result;
        }
      }
    });
  });
  await page.setViewportSize({width: 1120, height: 820});
  await page.goto("http://127.0.0.1:4179/popup.html");
  await page.evaluate(() => sessionStorage.removeItem("plannerFixtureV4"));
  await page.reload();
  const setStatus = async (name, checked) => {
    if (!(await page.locator("#filter-menu").evaluate(el => el.open))) await page.locator("#filter-menu > summary").click();
    await page.getByRole("checkbox", {name, exact: true}).setChecked(checked);
  };
  check(await page.locator("#empty-state").isVisible(), "Initial workspace must explain scanning");
  await page.screenshot({path: "output/playwright/workspace-v8-empty.png", fullPage: true});
  await page.getByRole("button", {name: "สแกน LEB2", exact: true}).click();
  check(await page.getByRole("button", {name: "นำเข้า Notion (3)", exact: true}).isEnabled(), "Default pending selection must contain three tasks");
  check(await page.locator("#task-list .task-row").count() === 3, "Submitted, overdue, late and unknown tasks must be hidden by default");
  check(await page.locator("#course-tab").getAttribute("aria-selected") === "true", "New planner opens grouped by course");
  check(await page.locator(".course-group").count() === 2, "Assignments should be grouped by course");
  await page.locator("#sort").selectOption("title");
  check(await page.locator(".course-group").count() === 2, "Sorting must preserve course groups");
  await page.locator("#sort").selectOption("due-asc");
  const math = page.locator('.course-group[data-course="101"]');
  const physics = page.locator('.course-group[data-course="202"]');
  const mathSelect = math.locator(".course-checkbox");
  const mathTasks = math.locator(".course-tasks");
  await mathSelect.uncheck();
  check(await math.locator(".task-checkbox:checked").count() === 0 && await physics.locator(".course-checkbox").isChecked(), "Course checkbox affects only that course");
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (1)", "Course selection updates import count");
  await page.locator("#sync").click();
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (1)", "Rescan must remember selected keys");
  await mathTasks.locator(".task-checkbox").first().check();
  check(await mathSelect.evaluate(el => el.indeterminate) && (await math.locator(".course-count").innerText()).includes("1/2"), "A partial course must show its selection count");
  await page.locator("#clear-partial").click();
  check(await page.locator("#import").isDisabled(), "Clearing the selection must not hide assignments");
  await mathSelect.check();
  await math.locator(".course-toggle").click();
  check(await mathTasks.isHidden() && await math.locator(".course-toggle").getAttribute("aria-expanded") === "false", "Individual course must fold");
  await page.locator("#review-selected").click();
  const review = page.locator("#selected-dialog");
  check(await review.locator("h3").count() === 1 && await review.locator(".task-checkbox").count() === 2, "Include checked tasks from a collapsed course only");
  await review.locator(".task-checkbox").first().uncheck();
  check((await review.locator("h2").innerText()).includes("1 งาน"), "Review count must update immediately");
  await page.screenshot({path:"output/playwright/review-selected.png",animations:"disabled"});
  await page.keyboard.press("Escape");
  check(await review.isHidden() && await mathSelect.evaluate(el => el.indeterminate), "Review changes must update folded groups");
  await page.locator("#toggle-groups").click();
  check(await page.locator(".course-tasks:visible").count() === 0, "Fold all courses");
  await page.locator("#toggle-groups").click();
  check(await page.locator(".course-tasks:visible").count() === 2, "Expand all courses");
  await page.locator("#course-tab").press("ArrowRight");
  check(await page.locator("#list-tab").getAttribute("aria-selected") === "true" && await page.locator(".course-group").count() === 0, "Keyboard switches to flat list");
  await page.reload();
  await page.locator("#list-tab[aria-selected=true]").waitFor({timeout:3000});
  check(await page.locator("#task-list .task-checkbox:checked").count() === 1, "Remember the chosen layout and selection");
  await page.locator("#calendar-tab").click();
  await page.locator("#review-selected").click();
  await page.locator("#clear-selection").click();
  check(await page.locator("#import").isDisabled(), "Review clears calendar selection too");
  await page.locator("#selected-done").click();
  await page.locator("#course-tab").click();
  await page.locator("#search").fill("Worksheet");
  await mathSelect.check();
  await page.locator("#search").fill("");
  check(await page.locator("#task-list .task-checkbox:checked").count() === 1, "Group selection respects search results");
  await page.locator("#select-visible").check();
  check(await page.evaluate(() => !(window.__ui.store.importCalls || []).length), "Scanning must not import");
  check((await page.locator("#unknown-note").textContent()).includes("ไม่ทราบสถานะ"), "Unknown source statuses must be explained");
  const action = await page.locator("#import").boundingBox();
  check(action.y >= 0 && action.y + action.height <= 820, "Import action must stay visible");

  await page.getByRole("checkbox", {name: "เลือก Worksheet 1 (Math)", exact: true}).uncheck();
  await page.reload();
  await page.waitForFunction(() => document.getElementById("import-label").textContent === "นำเข้า Notion (2)");
  check(!(await page.getByRole("checkbox", {name: "เลือก Worksheet 1 (Math)", exact: true}).isChecked()), "Individual choices must survive closing/reopening the popup");
  await page.getByRole("button", {name: "นำเข้า Notion (2)", exact: true}).click();
  const imported = await page.evaluate(() => window.__ui.store.importCalls.at(-1));
  check(imported.dataSourceId === "00000000-0000-4000-8000-000000000001", "Pin the selected Notion destination on import");
  check(imported.keys.length === 2 && !imported.keys.includes("leb2:101:ASM:1"), "Unchecked task was imported");
  check(imported.filters.statuses.length === 1 && imported.filters.statuses[0] === "pending", "Default import must keep the pending-only policy");
  check(await page.locator("#created").textContent() === "2", "Selected import counts are incorrect");
  check(await page.locator("#review").isVisible(), "Assignments should remain available after import");
  await setStatus("ส่งแล้ว", true);
  check(await page.getByRole("checkbox", {name: "เลือก Submitted report (Math)", exact: true}).isVisible(), "Explicitly enabled status must be shown");
  check(!(await page.getByRole("checkbox", {name: "เลือก Submitted report (Math)", exact: true}).isChecked()), "A newly visible submitted task must not be auto-selected");
  await page.getByRole("checkbox", {name: "เลือก Submitted report (Math)", exact: true}).check();
  await setStatus("ส่งแล้ว", false);
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (2)", "Hidden selections must be removed");
  await page.locator("#course").selectOption("202");
  check(await page.locator("#task-list .task-row").count() === 1, "Course filter must show only Physics");
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (1)", "Course changes must remove hidden selections");
  await page.locator("#course").selectOption("all");
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (1)", "Clearing a filter must not secretly restore hidden selections");
  await page.getByRole("checkbox", {name: "เลือกทั้งหมด", exact: true}).check();
  await page.getByRole("searchbox", {name: "ค้นหางานหรือวิชา"}).fill("Practice");
  check(await page.locator("#task-list .task-row").count() === 1, "Search filter missing");
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (1)", "Search must remove non-visible selections");
  await page.getByRole("checkbox", {name: "เลือกทั้งหมด", exact: true}).uncheck();
  check(await page.locator("#import").isDisabled(), "An empty selection must disable import");

  await page.getByRole("searchbox", {name: "ค้นหางานหรือวิชา"}).fill("");
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (2)", "Clearing search should restore parked selections");
  await setStatus("ยังไม่ส่ง", false);
  check(await page.locator("#empty-list").isVisible(), "No status filters must show an empty state");
  check(await page.locator("#import").isDisabled(), "No active statuses must never import");
  await setStatus("ยังไม่ส่ง", true);
  await page.getByRole("checkbox", {name: "เลือกทั้งหมด", exact: true}).check();

  const callsBefore = await page.evaluate(() => (window.__ui.store.importCalls || []).length);
  await page.evaluate(() => chrome.storage.local.set({latestPreview: {...window.__ui.store.latestPreview, scanId: crypto.randomUUID()}, reviewSelection: null, "tab:17:syncProgress": null}));
  check(await page.evaluate(() => (window.__ui.store.importCalls || []).length) === callsBefore, "Auto preview must never import");
  await page.screenshot({path: "output/playwright/workspace-v8-list.png", fullPage: true});
  await page.getByRole("tab", {name: "ปฏิทิน", exact: true}).click();
  check(await page.locator("#calendar-grid .calendar-day").count() >= 28, "Calendar grid must be complete");
  check(await page.locator("#undated-section").isVisible(), "Calendar must preserve undated assignments");
  await page.getByRole("checkbox", {name: "เลือก Lab report (Physics)", exact: true}).uncheck();
  await page.getByRole("tab", {name: "รายการ", exact: true}).click();
  check(!(await page.getByRole("checkbox", {name: "เลือก Lab report (Physics)", exact: true}).isChecked()), "Calendar and list selections must stay in sync");
  await page.getByRole("tab", {name: "ปฏิทิน", exact: true}).click();
  const month = await page.locator("#calendar-month").textContent();
  await page.getByRole("button", {name: "เดือนถัดไป", exact: true}).click();
  check(await page.locator("#calendar-month").textContent() !== month, "Calendar navigation must change month");
  await page.getByRole("button", {name: "เดือนก่อนหน้า", exact: true}).click();
  await page.screenshot({path: "output/playwright/workspace-v8-calendar.png", fullPage: true});
  await page.getByRole("tab", {name: "รายการ", exact: true}).click();

  await page.evaluate(() => chrome.storage.local.set({"tab:17:syncProgress": {phase: "collecting", operation: "import", message: "Checking selected assignments…", at: Date.now()}}));
  check(await page.getByRole("button", {name: "กำลังนำเข้า…", exact: true}).isDisabled(), "Import progress must disable selection");
  check(await page.locator("[data-status=pending]").isDisabled(), "Filters must not change during import");
  await page.evaluate(() => chrome.storage.local.set({"tab:17:syncProgress": null, "tab:17:lastError": "Status changed. Nothing was imported. Review the refreshed list."}));
  check(await page.locator("#import").isEnabled(), "Failure must restore the import button");

  await page.evaluate(() => {
    const state = {...window.__ui.store, "tab:17:syncProgress": {message: "Old scan", at: Date.now()}, fixtureRunning: false};
    sessionStorage.setItem("plannerFixtureV4", JSON.stringify(state));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById("message").textContent.includes("ถูกขัดจังหวะ"));
  check(await page.getByRole("button", {name: "สแกนอีกครั้ง", exact: true}).isEnabled(), "Stale progress must not lock the popup");
  await page.evaluate(() => {
    const state = {...window.__ui.store, "tab:17:syncProgress": {message: "Importing 1 of 3", at: Date.now()}, fixtureRunning: true};
    sessionStorage.setItem("plannerFixtureV4", JSON.stringify(state));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById("message").textContent.includes("1 of 3"));
  check(await page.getByRole("button", {name: "กำลังนำเข้า…", exact: true}).isDisabled(), "Reopened popup must detect a running source tab");

  await page.evaluate(() => {
    const state = {...window.__ui.store, fixtureRunning: false, fixtureExpired: true, "tab:17:syncProgress": null, "tab:17:lastError": ""};
    sessionStorage.setItem("plannerFixtureV4", JSON.stringify(state));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById("message").textContent.includes("หมดอายุ"));
  check(await page.locator("#review").isHidden(), "Expired previews must not remain importable");

  await page.evaluate(() => sessionStorage.setItem("plannerFixtureV4", JSON.stringify({notionToken: "", dataSourceId: "00000000-0000-4000-8000-000000000001"})));
  await page.reload();
  await page.getByRole("button", {name: "ตั้งค่า Notion", exact: true}).click();
  await page.waitForFunction(() => document.getElementById("connection").open);
  const settings = await page.locator("#connection").boundingBox();
  check(Math.abs(settings.x + settings.width / 2 - 560) < 2, "Settings dialog must be centered");
  await page.screenshot({path: "output/playwright/workspace-v8-settings.png", fullPage: true});
  check(await page.locator("#leb2IntervalMs").inputValue() === "1000", "Missing scan interval default");
  await page.locator("#leb2IntervalMs").selectOption("2000");
  await page.locator("#notionIntervalMs").selectOption("1500");
  await page.locator("#token").fill("preview-only");
  await page.getByRole("button", {name: "ทดสอบการเชื่อมต่อ", exact: true}).click();
  await page.getByRole("button", {name: "สแกน LEB2", exact: true}).click();
  check(await page.evaluate(() => window.__ui.store.leb2IntervalMs === 2000 && window.__ui.store.notionIntervalMs === 1500), "Saved pacing preferences missing");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Selection must not overflow horizontally");
  await page.screenshot({path: "output/playwright/workspace-v8-list.png", fullPage: true});
  await page.setViewportSize({width: 390, height: 760});
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Mobile workspace must not overflow horizontally");
  const mobileAction = await page.locator("#import").boundingBox();
  check(mobileAction.y + mobileAction.height <= 760, "Mobile import action must stay visible");
  await page.screenshot({path: "output/playwright/workspace-v8-mobile.png", fullPage: true});
  await page.setViewportSize({width: 1120, height: 820});
  await page.evaluate(() => chrome.storage.local.set({latestPreview: {...window.__ui.store.latestPreview,
    scanId: crypto.randomUUID(), requiresReview: true}, reviewSelection: null}));
  check(await page.locator("#import").isDisabled(), "An invalidated selection cannot be replaced with all visible assignments");
  check(await page.locator("#task-list .task-checkbox:checked").count() === 0, "Require manual review after source changes");
  await page.locator("#sync").click();
  check(await page.locator("#import").isDisabled(), "Rescanning an empty selection must not select other tasks");
  await page.locator("#select-visible").check();
  await page.getByRole("button", {name:"ซ่อน Worksheet 1 (Math)", exact:true}).click();
  await page.waitForFunction(() => document.getElementById("hidden-count").textContent === "1", null, {timeout:3000});
  check(await page.locator("#import-label").textContent() === "นำเข้า Notion (2)", "Hiding must deselect an assignment");
  await page.reload();
  await page.locator("#show-hidden").waitFor();
  await page.locator("#sync").click();
  check(await page.locator("#task-list .task-row").count() === 2, "Hidden assignments must survive reload and scan");
  await page.locator("#calendar-tab").click();
  check(!(await page.locator("#calendar-view").innerText()).includes("Worksheet 1"), "Hidden items must leave the calendar");
  await page.locator("#hide-selected").click();
  await page.waitForFunction(() => document.getElementById("hidden-count").textContent === "3");
  check(await page.locator("#import").isDisabled(), "Hidden tasks cannot be imported");
  await page.locator("#show-hidden").click();
  await page.screenshot({path:"output/playwright/hidden-v8.png", animations:"disabled"});
  await page.getByRole("button", {name:"แสดงอีกครั้ง Worksheet 1", exact:true}).click();
  await page.waitForFunction(() => document.getElementById("hidden-count").textContent === "2");
  await page.locator("#restore-all").click();
  await page.locator("#hidden-dialog").waitFor({state:"hidden"});
  await page.locator("#list-tab").click();
  check(await page.locator("#task-list .task-row").count() === 3 && await page.locator("#import").isDisabled(), "Restored assignments must be unchecked");
  await page.locator("#task-list .hide-task").first().click();
  await page.waitForFunction(() => document.getElementById("hidden-count").textContent === "1");
  await page.evaluate(() => chrome.storage.local.set({latestPreview: {...window.__ui.store.latestPreview, userId:"43", scanId:crypto.randomUUID()}}));
  check(await page.locator("#task-list .task-row").count() === 3, "Hidden preferences must be scoped to the account");
  await page.locator('[data-scope="undated"]').click();
  check(await page.locator("#task-list .task-row").count() === 1, "Undated quick filter");
  await page.locator('[data-scope="all"]').click();
  check(await page.locator("#task-list .task-row").count() === 7, "All statuses must be reachable");
  await page.locator("#sync").click();
  await page.waitForFunction(() => document.querySelectorAll("#task-list .task-checkbox:checked").length === 2, null, {timeout:3000});
  check(await page.locator("#hidden-count").textContent() === "1", "Scan switches back to fixture account 42");
  await page.locator("#show-hidden").click();
  await page.locator("#restore-all").click();
  await page.locator("#hidden-dialog").waitFor({state:"hidden"});
  await page.locator("#sync").click();
  check(await page.locator("#task-list .task-checkbox:checked").count() === 2, "Repeated scans must preserve unchecked items");
  await page.locator('[data-scope="soon"]').click();
  check(await page.locator("#empty-list").isVisible(), "Far future work is not due this week");
  await page.locator('[data-scope="pending"]').click();
  await page.locator("#search").fill("zzzz");
  await page.locator("#clear-filters").click();
  check(await page.locator("#task-list .task-row").count() === 3, "Reset restores the list");
  await page.locator("#task-list .hide-task").first().click();
  await page.locator("#undo-hide").click();
  await page.waitForFunction(() => document.querySelectorAll("#task-list .task-row").length === 3);
  check(await page.locator("#import").isDisabled(), "Undo cannot silently select items");
  await page.evaluate(() => { window.__ui.choose = true; });
  await page.locator("#sync").click();
  await page.locator("#semester").selectOption("2/2025");
  check(await page.locator("#import").isDisabled(), "Old term must not import");
  await page.locator("#scan-term").click();
  check((await page.locator("#scan-info").innerText()).includes("2/2025"), "Show chosen semester");
  await page.locator('[data-scope="all"]').click();
  await page.locator("#select-visible").check();
  check(await page.locator("#task-list .task-checkbox:checked").count() === 7, "Select all statuses");
  await page.locator("#hide-selected").click();
  await page.waitForFunction(() => document.getElementById("hidden-count").textContent === "7", null, {timeout:4000});
  check(await page.locator("#import").isDisabled(), "Removed work must not import");
  await page.locator("#undo-hide").click();
  await page.waitForFunction(() => document.querySelectorAll("#task-list .task-row").length === 7, null, {timeout:4000});
  await page.locator("#course-tab").click();
  await page.locator("#select-visible").check();
  await page.evaluate(async()=>{
    const {items}=window.__ui.store.latestPreview;
    const key=LEB2Sync.journalKey("42","2/2025",window.__ui.store.dataSourceId);
    const runs=[{id:"test",at:Date.now(),total:2,state:"failed",rows:items.slice(0,2).map((item,i)=>({key:item.key,title:item.title,result:i?"failed":"updated"}))}];
    await chrome.storage.local.set({[key]:{entries:{[items[0].key]:{result:"updated",runId:"test",hash:"old"},[items[1].key]:{result:"failed",runId:"test"}},runs}});
  });
  check(await page.locator('[data-sync="changed"]').count()===1 && await page.locator('[data-sync="failed"]').count()===1, "Changed and failed rows should be distinguished");
  await page.locator("#history-open").click();
  await page.locator("#history-list button").click({timeout:3000});
  check(await page.locator("#selected-dialog .task-row").count()===1 && (await page.locator("#selected-dialog").innerText()).includes("Lab report"),"Retry selects only the failed item");
  await page.locator("#selected-done").click();
  await page.locator("#import").click();
  check(await page.evaluate(()=>window.__ui.store.importCalls.at(-1).keys.join()==="leb2:202:ASM:2"),"Retry must never send other assignments");
  await page.locator("#clear-filters").click();
  await page.evaluate(() => chrome.storage.local.set({latestPreview: {...window.__ui.store.latestPreview,
    scanId: crypto.randomUUID(), items: window.__ui.store.latestPreview.items.map(item => ({...item, className: item.className.repeat(15), title:item.title.repeat(9)}))}}));
  for (const width of [916, 850, 690, 390, 320]) {
    await page.setViewportSize({width, height: 690});
    const fits = await page.evaluate(() => ["body", ".workspace-toolbar", "#workspace-main", ".workspace-footer"].every(selector => {
      const el = document.querySelector(selector);
      return el.scrollWidth <= el.clientWidth + 1;
    }));
    check(fits, "Long names overflow at " + width);
  }
  await page.locator("#select-visible").check();
  await page.locator("#review-selected").click();
  check(await page.locator("#selected-list").evaluate(el => el.scrollWidth <= el.clientWidth + 1), "Review must wrap long names");
  await page.locator("#selected-done").click();
  return {passed: ["history and targeted retry", "rescan retention", "course selection", "partial selection", "collapse and expand", "grouped review", "view memory", "long names", "semester picker", "remove all and undo", "quick scopes", "reset filters", "undo", "hide / restore", "hidden calendar and rescan", "separate accounts", "scan without writes", "pending-only defaults", "individual selection", "selection recovery", "hidden-selection removal",
    "course/search filters", "select visible", "empty selection", "auto preview without writes", "live progress", "interrupted-run recovery", "expired preview", "List/Calendar sync", "centered settings", "responsive layout"]};
}
