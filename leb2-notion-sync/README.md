# LEB2 → Notion Student Planner Sync

Chrome Extension v0.11.0. Open a centered planner on LEB2, **สแกน LEB2**, review submission statuses, tick the assignments you want, then click **นำเข้า Notion** to send only those tasks to your existing Notion planner.

The import has been checked with mocked LEB2/Notion APIs and browser fixtures. **A live authenticated LEB2 + Notion import still needs verification.** LEB2's private API and attachment fields can vary.

## Centered planner

- Click the extension's toolbar icon on LEB2, the **N Notion** button next to **Assignments** (or at the end of the LEB2 menu when Assignments is absent), or press **Alt+A**.
- The planner opens in the center of the page with a dimmed backdrop, rather than as a small toolbar popup.
- The planner uses black and white controls. Small color markers distinguish courses, and accent colors highlight deadlines, submission statuses and feedback.
- The Thai planner uses quick filters for pending work (ยังไม่ส่ง), the next seven calendar days including today (ใกล้ส่ง), pending work without deadlines (ไม่มีกำหนด), all statuses (ทั้งหมด), and hidden assignments (ที่ซ่อน).
- **รายวิชา** is the default view after the update. Courses stay in name order. Sort by deadline or title within each course. Click a course heading to fold its tasks, or use **ย่อทุกวิชา** / **ขยายทุกวิชา**. Folding preserves selections.
- **รายการ** shows one sorted list across courses. **ปฏิทิน** shows a monthly calendar or an agenda on small screens, with a separate section for undated work. The planner remembers your last view. Switching views preserves checked tasks.
- Use the checkbox beside a course to select or clear just its matching tasks. A dash means some tasks are selected. A search, course filter or status change expands matching groups and deselects work outside the filter.
- Use **ตรวจรายการ** in the footer to review selected tasks grouped by course, including collapsed courses and other calendar months. Change any checkbox or use **ล้างการเลือก**. Changes apply immediately. Close the review and click **นำเข้า Notion** when ready.
- The toolbar has search, course and sorting controls. Open **ตัวกรอง** to combine submission statuses.
- Open **ตั้งค่า** for the integration token, destination ID and Auto scan setting.
- Close with **Esc**, the close button or a click outside the planner. Closing settings with Esc returns to the planner first.
- Closing/reopening keeps the selection and does not cancel an import that has already started. Refreshing the LEB2 page expires its preview.
- If you click the toolbar icon outside LEB2, the extension activates an LEB2 tab in the current window or opens the course list.

The interface is an extension-origin iframe, so credentials in its settings are isolated from the LEB2 page. Only the extension HTML entry point is made web-accessible, and only to the LEB2 origin. Plus Jakarta Sans and Noto Sans Thai are bundled locally under the SIL Open Font License. Include the fonts folder when packaging the extension.

## New work and import history

- **งานใหม่** shows pending work first seen on the latest scan compared with the preceding scan for this account and term. The first scan establishes a baseline. Untracked work can be marked new even if imported with an older version.
- Open **ตัวกรอง** and choose **สถานะใน Notion** to filter by local import state. Badges show new, imported, changed, failed or untracked work. They reflect this browser profile’s records for the selected student, term and Notion destination. They do not detect edits or deletions made directly in Notion.
- Open the clipboard button on a row to read the instructions and open file links from the active LEB2 tab. The crossed eye on a course header hides that whole course, including future assignments. Open **ที่ซ่อน** to restore it.
- **ประวัติ** lists up to 15 recent import attempts within a 5,000-row history budget. Retry prepares only currently available, unhidden failures from that run that have not since been retried. Review the selection and click **นำเข้า Notion** to write. Work left unattempted after an interruption can be selected separately.
- **หยุด** requests a stop at a safe boundary. A pending LEB2 request may finish and an in-progress Notion item can complete. Completed pages are retained. Separate tabs have independent progress and selections.
- **ทดสอบการเชื่อมต่อ** checks the draft credentials before saving them. A failed test keeps the previous settings. The separate Save button deliberately saves without testing.

## Due reminders

Reminders are off by default. Choose **ตั้งค่า → แจ้งเตือนก่อนกำหนดส่ง**, select a lead time from 15 minutes to two days, allow Chrome notifications and save. The extension uses a Chrome alarm to check the latest successful scan while Chrome runs. It skips hidden items and courses, undated work and non-pending work. It groups simultaneous alerts and remembers each notified deadline. Scan after submitting work or changing terms to keep that snapshot current. The system or browser may delay or suppress alerts. No Notion access is needed.

## Semester selection

Open the LEB2 Class page and select the semester you want. The extension reads the visible course cards, matches their semester to the active control when available, and requests assignments only for those courses. A single visible semester is selected automatically. If several terms are visible and the control cannot be identified, choose a term in the planner before scanning. The header shows the semester or “วิชาที่แสดงบนหน้า Class” if no semester metadata is available. In that fallback only currently visible course cards are used, without checking dates. Older cached class lists are never used. Check the visible courses when the site has no semester labels.

Changing terms invalidates a previous preview. To clear items locally, open **ทั้งหมด**, tick the desired work or **เลือกทั้งหมด** and choose **เอาออก (N)**. Restore using **ที่ซ่อน**. Existing Notion pages remain untouched.

## Choose what to import

Scanning never writes to Notion. It opens an assignment list with status badges and checkboxes.

- By default, only **Not submitted** tasks that have not passed their deadline are shown and selected.
- **Submitted**, **Submitted late**, **Overdue**, and **Unknown** are excluded by default. Enable those status filters only if you deliberately want to review them.
- Quiz drafts that have not been finalized count as not submitted; overdue drafts remain excluded.
- A source late/overdue flag or a deadline in the past excludes a task from the default selection. Date-only deadlines remain open through the end of that Bangkok calendar day.
- If LEB2 omits submission information, the task is **Unknown**. Missing fields are never assumed to mean not submitted.
- Tick individual tasks, use **เลือกทั้งหมด**, filter by course, or search by assignment/course name.
- Search temporarily excludes non-matching tasks from import and restores their selection when cleared. Other filters deselect excluded tasks. A first scan checks only visible pending tasks. Rescanning in the same tab preserves eligible choices for the same account and term, leaving new work unchecked. Use ล้างตัวกรอง to clear search and course filters.
- The footer shows the exact selected count and keeps the import button visible. With no selection, import is disabled.

The status badges are the selection tags requested for this version. They represent LEB2 submission state; they do not create or overwrite Notion tags or your personal Notion Status property.

Immediately before importing, the extension fetches the source again and checks the selected IDs against the current filters. If a selected task has been submitted, become overdue, disappeared, or belongs to a different signed-in account, the import stops before writing and clears the selection for review. This also applies if the new status is allowed by the current filter.

Selections survive closing/reopening the planner while the source LEB2 tab remains loaded. Refreshing or closing that tab expires its preview; scan again before importing. Previously imported Notion pages are kept even when their tasks are excluded from a later selection.

## Hide and restore assignments

Use the crossed-eye control next to a task in the course or list view or check several tasks and choose **เอาออก (N)**. Hidden assignments are excluded from the list, calendar, Select visible, future scans and imports. **ที่ซ่อน** lists hidden tasks from the current scan regardless of filters. Choose **แสดงอีกครั้ง** or **แสดงทั้งหมดอีกครั้ง** to bring them back. Use เลิกทำ immediately after hiding to undo. Restored items follow the current filters and stay unchecked until selected.

The extension remembers hidden IDs per LEB2 account in local Chrome storage. Hiding never deletes an LEB2 assignment or edits a previously imported Notion page.

## What selected tasks include

- Selected assignments (`ASM`) and quizzes (`QUZ`), including tasks without a deadline when their submission state matches your filters.
- Course and assignment title, with `[Quiz]` identifying quizzes.
- Start/availability date and deadline, including time. With both dates present, Notion's **Date** property becomes a range.
- Full readable description, converted from LEB2 HTML while retaining paragraphs, lists, and link destinations.
- Named attachment links from returned file metadata, plus links and images embedded in the description.
- A link back to the original assignment.
- The source submission status inside the imported details section.

No new database, view, calendar, or property is created automatically.

## First-time setup

1. Load this folder using Chrome → `chrome://extensions/` → **Developer mode** → **Load unpacked**.
2. Create your own Notion internal integration with **Read content**, **Insert content**, and **Update content** capabilities.
3. Share your existing planner database with that integration.
4. Check that the existing data source has these properties:

| Property | Type |
| --- | --- |
| Name | Title |
| Date | Date |
| Status | Select or Status, with a `Not Started` option |
| Type | Select, with a `Homework` option |
| Details | Text |
| Reference | URL |
| LEB2 Event ID | Text |

5. On an LEB2 tab, click the extension icon to open the planner. Open **ตั้งค่า**, enter your token and **Data Source ID**, then select **Save settings** or **Test connection**. Use the data source ID for your planner. New installations start with an empty destination.
6. Sign in to `https://app.leb2.org/class` and wait for the course cards to load.
7. Open the centered planner and click **สแกน LEB2**. Scanning does not require a Notion connection and does not write any pages.
8. Leave **Not submitted** checked to exclude submitted, late and overdue tasks. Review the checkboxes and optionally narrow the list by course or search.
9. Click **นำเข้า Notion (N)**. Keep the source LEB2 tab open while the latest statuses are checked and the selected tasks are imported.
10. Review the counts, import notes, and a few dates/file links in Notion.

After updating the extension, select **Reload** on `chrome://extensions/` and refresh the LEB2 tab so the new content scripts are loaded.

## Where to find the information in Notion

**Table/calendar properties**

- **Name**: `Course • Assignment title`.
- **Date**: availability → deadline; deadline only if no start date exists; start only if no deadline exists; empty if neither exists.
- **Details**: a short description preview on new imports. The full description is inside the page.
- **Reference**: the original LEB2 assignment.
- **LEB2 Event ID**: a stable identifier, e.g. `leb2:101:ASM:123`.
- New pages start as **Not Started / Homework**. Quizzes also use Homework.

**Inside each assignment page**

Expand **LEB2 assignment details** for the course, both source dates, full description, named file links, source submission status, and any import notes. The start date means the availability/start date provided by LEB2, rather than a personal work schedule.

Keep personal notes **outside** that imported section. This version preserves trailing paragraphs after the submission status and uses local paragraph checksums to detect edits after a tracked import. Older imports or a different browser profile may have no baseline for comparison.

## Repeated imports and existing data

- Match existing pages by **LEB2 Event ID**, with **Reference** URL as a fallback for unmarked legacy pages. Duplicate or conflicting matches stop that batch before writing. The source tab and selected destination must remain consistent across batches.
- Update Name, Date, Reference, and LEB2 Event ID when the source changes.
- Refresh only the imported details section; other page blocks remain intact.
- Preserve existing Status, Priority, Type, and personal Details text.
- Fill an empty Details field, or replace the old prototype's exact `Imported from LEB2; course: …` placeholder with a description preview.
- Keep tasks that disappear from LEB2; there is no automatic deletion of planner pages.
- Do not blindly repeat page creation or block appends after an ambiguous server error. A new attempt reads existing pages/blocks before continuing.
- Show **Unchanged** when both source properties and imported content already match.

## Dates, documents, and import notes

- Timestamps without a timezone are interpreted as Bangkok time (`UTC+07:00`). Explicit offsets are retained. If the start includes a time and the deadline is date-only, the range ends at 23:59:59 Bangkok time on the due date.
- If a deadline precedes the source start date, Date shows the deadline. Both original dates and an explanation remain inside the page.
- Tasks with no dates are still imported, with Date left empty.
- Documents are linked from LEB2, **not uploaded or copied into Notion**. Files may require an LEB2 login, and signed URLs can expire. Import again to refresh returned links. Prior links missing from a later response appear under **Previous links** with a warning. They may no longer work.
- The extension requests attachment metadata when the LEB2 endpoint supports it, falling back to attachment IDs on older responses. If LEB2 only returns IDs, it does not invent download URLs: **Import notes** identifies the affected task and the original assignment link provides access.
- Description formatting is converted to readable text. Complex HTML layouts are not reproduced.
- Explicit API next-page links are followed. A response that declares more results but supplies no supported next link stops the import rather than reporting an incomplete list as complete.

## Request intervals

In Notion settings, choose separate LEB2 scan and Notion import intervals (0.5, 1, 1.5, 2, 3 or 5 seconds). Save settings before scanning. The default is 1 second for each service. Intervals apply between request starts, not per assignment. LEB2 scans, automatic scans, fallback requests and pre-import checks use the same interval per tab. Notion requests share a queue in the extension. Avoid running simultaneous scans in multiple tabs.

HTTP 429 responses trigger a pause based on Retry-After or increasing delays. Long waits (over 20 seconds) stop the operation and show the wait time. A stored cooldown also applies to a new attempt. Direct attachment URLs appear under Links & attachments. When only IDs are returned, that section links to the original LEB2 assignment for the remaining files.

## Progress, failures, and auto scan

Selected assignments are checked before writing, then sent in batches of up to 10 (smaller at slow settings) to renew Chrome's service worker message lifetime. Progress and batch totals are saved locally. Up to 5,000 assignments can be scanned/imported in a run.

Keep the LEB2 tab open while importing. If a batch fails or the tab closes, previously written pages remain. Scan and select again to reconcile them; the extension reuses existing IDs.

Optional **Auto scan**, inside Notion settings, prepares a preview after the LEB2 Class page loads, with at least 10 minutes between automatic attempts. **It never imports automatically.** Open the planner, review the tasks, and click Import selected. The previous Auto sync setting is retained as the Auto scan preference, so upgrading no longer sends all tasks automatically. It does not run periodically on a tab left idle, or while the computer/browser is closed.

## Privacy

Your Notion token is stored in `chrome.storage.local` in this browser profile. The extension does not encrypt it separately. Its code sends that token only to Notion's API, and never includes it in LEB2 requests. Do not publish a token or use a shared token for distribution.

This is a personal extension, not an official LEB2, KMUTT, or Notion product.

## Development and checks

No build step or runtime packages are required. `sync-core.js` holds shared import rules; `content.js` collects LEB2 data; `overlay.js` manages the in-page dialog and isolated iframe; `popup.html` / `popup.js` / `style.css` implement its workspace. The service worker opens the dialog from the toolbar and writes selected items to Notion.

The `scripting` permission and LEB2 host access allow the toolbar to inject the content scripts into an already-open LEB2 tab. Injection guards prevent duplicate launchers and message handlers.

Run the automated regression suite with Node.js:

```sh
node --test tests/import.test.cjs
```

The suite covers date ranges, undated tasks, attachment resolution, safe links, repeat imports, personal notes, prototype migration, long Unicode descriptions, partial-write recovery, schema checks, cumulative batch results, submission states, pending-only defaults, and preview caching without Notion writes.

For browser checks, using Playwright CLI from the project directory:

```sh
npx --package @playwright/cli playwright-cli -s=import-check open about:blank
npx --package @playwright/cli playwright-cli -s=import-check run-code --filename tests/browser-check.js
npx --package @playwright/cli playwright-cli -s=import-check run-code --filename tests/popup-check.js
npx --package @playwright/cli playwright-cli -s=import-check close
```

These checks intercept LEB2 requests with fixtures. They cover scanning without writes, individual selection, status rechecks, account changes, hidden-selection removal, course/search filters, workspace recovery, responsive layout, course selection, folded groups, review across views, long course names, remembered views, and auto scans without imports. They do not use a real student account or write to a real Notion workspace.

`tests/modal-check.js` additionally exercises a real installed extension in a separate Chromium profile: toolbar handler, centered placement, extension iframe APIs, cross-origin isolation, settings, close/reopen, Esc, backdrop click, Alt+A, duplicate injection, and strict host CSP. It requires launching Playwright with this folder loaded through `--load-extension` and `--disable-extensions-except`; use a test profile, never an existing personal browser profile.

## References

- [LEB2 source review and status mapping](docs/leb2-reference.md): a pinned assign-watch architecture review, comparison with our submission rules, and attachment/timezone evidence limits.
- The LEB2 course-card selectors and assessment endpoint are informed by [assign-watch by thrxpt](https://github.com/thrxpt/assign-watch), MIT licensed. This extension is an original implementation, not an official build or fork.
- Notion API `2025-09-03`: [page properties and date ranges](https://developers.notion.com/reference/page-property-values), [block objects](https://developers.notion.com/reference/block), and [request limits](https://developers.notion.com/reference/request-limits).
