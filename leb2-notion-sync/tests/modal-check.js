async (page) => {
  const check = (value, message) => { if (!value) throw new Error(message); };
  const context = page.context();
  let worker = context.serviceWorkers().find(item => item.url().includes("/background.js"));
  if (!worker) worker = await context.waitForEvent("serviceworker", {timeout: 10000});
  const extensionOrigin = worker.url().replace("/background.js", "");
  const apiRequests = [];
  const fixture = `<!doctype html><html><head><title>LEB2 courses · fixture</title><style>
    *{box-sizing:border-box}body{margin:0;font:15px Arial;background:#eef2f6;color:#233343}
    header{background:#153e63;color:white;padding:22px 5%;display:flex;align-items:center;justify-content:space-between}
    nav{display:flex;gap:22px;align-items:center}nav button{color:white}main{padding:42px 7%}h1{font-size:28px}
    .courses{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:25px;margin-top:28px}
    .class-card{background:white;border-radius:12px;overflow:hidden;box-shadow:0 5px 15px #19354b0a}
    .banner{height:120px;background:linear-gradient(135deg,#31709b,#153e63)}.class-card:nth-child(2) .banner{background:linear-gradient(135deg,#528d88,#234f57)}
    .course-copy{padding:23px}.course-copy p:first-child{font-weight:bold;font-size:20px}.course-copy p:last-child{color:#7a8b99}
  </style></head><body><header><b>LEB2</b><nav class="nav navbar-nav page-menu flex-container fxf-rnw"><span>My courses</span></nav></header>
    <main><div data-userid="42"></div><h1>My courses</h1><p>Semester 1 · Your learning space</p>
    <div class="courses"><div class="class-card" name="class-101" data-semester="1/2026"><div class="banner"></div><div class="course-copy" id="font-color-main-card"><p>Mathematics</p><p>Calculus and its applications</p></div></div>
    <div class="class-card" name="class-202" data-semester="1/2026"><div class="banner"></div><div class="course-copy" id="font-color-main-card"><p>Physics</p><p>Experimental physics and lab work</p></div></div></div></main></body></html>`;
  const activity = (id, title, overrides = {}) => ({id, type: "ASM", title, description: "<p>Review the instructions and complete this assignment.</p>",
    start_date: "2099-01-01 09:00:00", due_date: "2099-01-08 23:59:00", activity_submission_id: 0, fileactivities: [], ...overrides});
  await context.route("https://app.leb2.org/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/class") return route.fulfill({contentType: "text/html", body: fixture});
    if (url.pathname !== "/api/get/assessment-activities/student") return route.abort();
    apiRequests.push(url.href);
    return route.fulfill({json: {activities: url.searchParams.get("class_id") === "101" ? [
      activity(1, "Integration techniques — Practice worksheet", {fileactivities:[{id:9,name:"Lecture.pdf",download_url:"/files/lecture.pdf"}]}),
      activity(3, "Knowledge check — Week 5", {type: "QUZ", quiz_submission_is_submitted: 0, start_date: null, due_date: null}),
      activity(4, "Previous assessment", {activity_submission_id: 44, activity_submission_is_late: true})
    ] : [
      activity(2, "Lab 04 — Motion & measurement"),
      activity(6, "Course reflection", {activity_submission_id: undefined})
    ]}});
  });
  await worker.evaluate(async () => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set({notionToken: "modal-fixture-token", dataSourceId: "00000000-0000-4000-8000-000000000001", autoSync: false});
  });
  await page.setViewportSize({width: 1440, height: 1000});
  await page.goto("https://app.leb2.org/class");
  await page.getByRole("button", {name: "Notion planner", exact: true}).waitFor();
  // The other extension may add Assignments after our content script.
  await page.evaluate(() => {
    const anchor = document.createElement("button");
    anchor.textContent = "Assignments ✨";
    document.querySelector(".page-menu").append(anchor, document.createElement("span"));
  });
  await page.locator('.page-menu button:has-text("Assignments") + [aria-label="Notion planner"]').waitFor();
  await page.evaluate(() => {
    const nav = document.querySelector(".page-menu");
    const replacement = nav.cloneNode(false);
    replacement.append(nav.firstElementChild, nav.querySelector("button:not([aria-label])"));
    nav.replaceWith(replacement);
  });
  await page.locator('.page-menu button:has-text("Assignments") + [aria-label="Notion planner"]').waitFor();
  const sourceTabId = await worker.evaluate(async () => (await chrome.tabs.query({url: "https://app.leb2.org/*"}))[0].id);
  await worker.evaluate(async id => openPlanner(await chrome.tabs.get(id)), sourceTabId);
  const modal = page.locator("#leb2-notion-planner-host").locator("dialog");
  await modal.waitFor({state: "visible"});
  const ui = page.frameLocator('iframe[title="LEB2 Notion planner"]');
  await ui.getByRole("heading", {name: "งานของฉัน", exact: true}).waitFor();
  const frame = page.frames().find(item => item.url().startsWith(extensionOrigin + "/popup.html"));
  check(!!frame, "The planner must run in the actual extension origin");
  const uiContext = await frame.evaluate(() => chrome.runtime.sendMessage({type: "GET_UI_CONTEXT"}));
  check(uiContext.ok && uiContext.sourceTabId === sourceTabId, "Actual iframe context must be bound to its LEB2 tab");
  await frame.evaluate(async () => {
    for (const name of ["Jakarta", "Noto Sans Thai"]) {
      const loaded = await document.fonts.load('14px "' + name + '"', "Example งาน");
      if (!loaded.length) throw new Error("Missing planner font " + name + " " + [...document.fonts].map(f => f.family + f.status));
    }
  });
  const bounds = await modal.boundingBox();
  check(Math.abs(bounds.x + bounds.width / 2 - 720) < 2 && Math.abs(bounds.y + bounds.height / 2 - 500) < 2, "Planner must be centered in both axes");
  check(await page.evaluate(() => {
    const frame = document.querySelector("#leb2-notion-planner-host").shadowRoot.querySelector("iframe");
    try { return !frame.contentDocument && !frame.contentWindow.document; } catch { return true; }
  }), "LEB2 must not be able to read the extension iframe");
  check(await ui.locator("#token").inputValue() === "modal-fixture-token", "Settings should load in the extension frame");
  check(!(await page.locator("body").innerText()).includes("modal-fixture-token"), "Token must not be exposed in the page DOM");

  await ui.getByRole("button", {name: "สแกน LEB2", exact: true}).click();
  await frame.waitForFunction(() => document.getElementById("import-label").textContent === "นำเข้า Notion (3)" && !document.getElementById("import").disabled);
  check(apiRequests.length === 2, "Actual content script must scan both courses");
  await ui.locator(".details-task").first().click();
  await ui.locator("#task-files a").waitFor({timeout:3500});
  check((await ui.locator("#task-body").innerText()).includes("Review the instructions"), "Task details should be read from the source");
  check(await ui.locator("#task-files a").getAttribute("href") === "https://app.leb2.org/files/lecture.pdf", "Attachment URL must resolve to the correct host");
  await ui.locator("#task-dialog [data-close]").click();
  await worker.evaluate(async () => chrome.storage.local.set({"tab:999:syncProgress":{phase:"importing",current:3,total:10,at:Date.now()}}));
  check(await ui.locator("#sync").isEnabled(), "Other tabs cannot lock this workspace");
  await ui.locator(".hide-course").first().click();
  await frame.waitForFunction(()=>document.querySelectorAll(".course-group").length===1,null,{timeout:3500});
  await ui.locator("#sync").click();
  await ui.locator('#sync[aria-busy="false"]').waitFor({timeout:5500});
  check(await ui.locator(".course-group").count()===1, "Hidden course must stay hidden after scanning");
  await ui.locator("#show-hidden").click();
  await ui.locator("#restore-all").click();
  await ui.locator("#hidden-dialog").waitFor({state:"hidden"});
  check(await ui.locator(".course-group").count()===2, "Restoring a course should show both courses");
  check(await ui.locator('[data-scope="new"] span').textContent()==="0","An unchanged scan should show no new work");
  await ui.locator("#select-visible").check();
  await ui.locator("#settings-toggle").click();
  await ui.locator("#token").fill("invalid-draft-only");
  await ui.locator("#database").fill("not-a-uuid");
  await ui.locator("#test").click();
  await ui.locator("#connection-feedback.error, #connection-feedback:not([hidden])").first().waitFor({timeout:3000});
  await frame.waitForFunction(()=>!document.getElementById("test").disabled,null,{timeout:3500});
  await ui.locator("#settings-close").click();
  check(await ui.locator("#token").inputValue()==="modal-fixture-token","Failed drafts must never replace working credentials");
  check((await worker.evaluate(async()=>chrome.storage.local.get("notionToken"))).notionToken==="modal-fixture-token","Failed test must not save draft");
  await ui.locator("#sync").click();
  await ui.locator("#stop-run").click();
  await frame.waitForFunction(()=>!document.getElementById("sync").disabled,null,{timeout:4000});
  check((await ui.locator("#message").innerText()).includes("หยุด"),"Stopping a scan should leave the preview available");
  check(await ui.locator("#course-tab").getAttribute("aria-selected") === "true", "New planner opens grouped by course");
  check(await ui.locator(".course-group").count() === 2, "Modal should group assignments by course");
  await ui.locator("#sort").selectOption("title");
  check(await ui.locator(".course-group").count() === 2, "Sorting must preserve course groups");
  await ui.locator("#sort").selectOption("due-asc");
  await page.screenshot({path: "output/playwright/modal-v8-list.png", fullPage: true, animations: "disabled"});
  await ui.getByRole("tab", {name: "ปฏิทิน", exact: true}).click();
  check(await ui.locator("#undated-section").isVisible(), "Undated assignments must remain available in calendar view");
  await page.screenshot({path: "output/playwright/modal-v8-calendar.png", fullPage: true, animations: "disabled"});
  await ui.getByRole("tab", {name: "รายการ", exact: true}).click();
  await ui.getByRole("checkbox", {name: "เลือก Lab 04 — Motion & measurement (Physics)", exact: true}).uncheck();
  await ui.getByRole("button", {name: "ปิดหน้าต่าง", exact: true}).click();
  await modal.waitFor({state: "hidden"});
  await page.getByRole("button", {name: "Notion planner", exact: true}).click();
  check(await ui.getByRole("button", {name: "นำเข้า Notion (2)", exact: true}).isEnabled(), "Hiding and reopening must keep the selection");

  await ui.getByRole("button", {name: "ตั้งค่า Notion", exact: true}).click();
  check(await ui.locator("#connection").evaluate(el => el.open), "Settings modal should open");
  await page.screenshot({path: "output/playwright/modal-v8-settings.png", fullPage: true, animations: "disabled"});
  await ui.locator("#token").press("Escape");
  check(!(await ui.locator("#connection").evaluate(el => el.open)), "Escape should close settings first");
  check(await modal.isVisible(), "Closing settings must keep the planner open");
  await page.evaluate(origin => {
    const frame = document.querySelector("#leb2-notion-planner-host").shadowRoot.querySelector("iframe");
    window.dispatchEvent(new MessageEvent("message", {origin, source: frame.contentWindow, data: {type: "LEB2_PLANNER_CLOSE"}}));
    window.postMessage({type: "LEB2_PLANNER_CLOSE"}, location.origin);
  }, extensionOrigin);
  check(await modal.isVisible(), "Untrusted page messages must not close the planner");
  await page.mouse.click(20, 20);
  await modal.waitFor({state: "hidden"});
  await page.keyboard.press("Alt+a");
  await modal.waitFor({state: "visible"});
  await ui.getByRole("button", {name: "สแกนอีกครั้ง", exact: true}).press("Escape");
  await modal.waitFor({state: "hidden"});

  await worker.evaluate(id => chrome.scripting.executeScript({target: {tabId: id}, files: ["sync-core.js", "overlay.js", "content.js"]}), sourceTabId);
  check(await page.getByRole("button", {name: "Notion planner", exact: true}).count() === 1, "On-demand injection must not duplicate launchers");
  await page.getByRole("button", {name: "Notion planner", exact: true}).click();
  check(await page.locator("#leb2-notion-planner-host").count() === 1, "On-demand injection must not duplicate modals");
  await ui.getByRole("button", {name:"ซ่อน Lab 04 — Motion & measurement (Physics)", exact:true}).click();
  await frame.waitForFunction(() => document.getElementById("hidden-count").textContent === "1", null, {timeout:4000});
  await ui.locator("#show-hidden").click();
  await ui.locator("#restore-all").click();
  await ui.locator("#hidden-dialog").waitFor({state:"hidden"});
  await page.setViewportSize({width: 390, height: 760});
  const mobile = await modal.boundingBox();
  check(mobile.width <= 375 && mobile.height <= 737 && mobile.x >= 0 && mobile.y >= 0, "Modal must fit small viewports");
  check(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "Mobile iframe must not overflow horizontally");
  await page.screenshot({path: "output/playwright/modal-v8-mobile.png", fullPage: true, animations: "disabled"});
  await page.setViewportSize({width: 1440, height: 1000});
  check(await worker.evaluate(async()=>!Object.keys(await chrome.storage.local.get(null)).some(k=>k.endsWith("lastResult"))), "Scanning and UI interactions must not write imports");
  await ui.locator("#close-planner").click();
  await modal.waitFor({state:"hidden"});
  await page.evaluate(() => document.querySelectorAll(".class-card").forEach(card => card.dataset.semester = "2/2026"));
  await page.getByRole("button", {name:"Notion planner",exact:true}).click();
  await ui.locator("#empty-scan").waitFor({state:"visible",timeout:5000});
  check(await ui.locator("#review").isHidden(), "Reopening on a new term must clear the old preview");
  await page.route("https://app.leb2.org/csp-test", route => route.fulfill({contentType: "text/html",
    headers: {"Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'"}, body: fixture}));
  await page.goto("https://app.leb2.org/csp-test");
  await page.getByRole("button", {name: "Notion planner", exact: true}).click();
  await page.frameLocator('iframe[title="LEB2 Notion planner"]').getByRole("heading", {name: "งานของฉัน", exact: true}).waitFor();
  return {extensionId: extensionOrigin.split("//")[1], bounds, passed: ["file drilldown", "course hide and restore", "new filter", "failed connection draft", "tab isolation", "stop scan", "term change on reopen", "actual extension iframe", "toolbar handler", "centered modal",
    "isolated settings", "source tab binding", "real scan with fixtures", "List/Calendar", "close/reopen selection",
    "Escape", "outside click", "Alt+A", "message origin checks", "duplicate injection guard", "responsive modal", "strict host CSP", "no Notion writes"]};
}
