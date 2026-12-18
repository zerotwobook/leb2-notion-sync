# LEB2 reference: assign-watch

Reviewed on 2026-10-29 against [thrxpt/assign-watch](https://github.com/thrxpt/assign-watch/tree/a49ec827df3f4a9c8830a36645c37dd648a008e2), commit `a49ec827df3f4a9c8830a36645c37dd648a008e2` (package version 1.6.1).

This is a source-code comparison, not a verified specification from LEB2. The upstream tests use fixtures; reading them does not verify a live student account. No runtime behavior was changed by this review.

## Architecture and data flow

assign-watch is a WXT/React/TypeScript extension. Its content entry point mounts a Shadow DOM overlay on LEB2. Opening the assignment dialog enables per-course React Query requests; successful results are cached locally. Its background worker reviews that cache for notifications instead of polling the educational platform. See [content entry](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/entrypoints/content/index.tsx), [content app](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/entrypoints/content/app.tsx), and [background](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/entrypoints/background.ts).

| Stage | Upstream source | Evidence and relevance here |
| --- | --- | --- |
| Student identity | `lib/dom.ts` | Reads `[data-userid]`; caches the result. Our `resolveIdentity()` uses the same source and checks account changes. |
| Course list | `lib/dom.ts` | Reads `.class-card`, its `name` attribute, and `#font-color-main-card p`. Skips cards identified as TA courses by their settings icon. |
| Course metadata | `lib/dom.ts` | Also reads description, section and semester. The planner now reads semester metadata locally to scope course requests. |
| Assignment API | `lib/api.ts` | Calls `/api/get/assessment-activities/student` with `class_id` and `student_id`. Requests activity descriptions, start/deadline fields and attachment IDs. |
| API pacing | `lib/api.ts` | Queues request starts with a 100 ms interval. Our LEB2 collector currently works sequentially with longer delays. |
| Submission state | `lib/assignment.ts` | Uses submission ID, late flag, quiz-finalization flag and deadline-exceeded flag. |
| Visibility | `lib/visible-assignments.ts` | Separates hidden preferences, submission/type/group filters, and removal of past-due submitted work. |
| Dates and grouping | `lib/date.ts`, `lib/group-assignments.ts` | Constructs JS Date objects, sorts by start/deadline, and groups using local calendar dates. |

Detailed sources: [DOM parsing](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/dom.ts), [API](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/api.ts), [types](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/types.ts), [visibility](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/visible-assignments.ts).

## Submission status: compare meaning, not label names

Upstream's decision order is: a truthy `activity_submission_id` checks the late flag first, then the quiz-finalization flag; without a submission ID it checks `due_date_exceed`. See [implementation](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/assignment.ts) and [tests](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/assignment.test.ts).

| Upstream state | Meaning under upstream rules | Mapping to our default import policy |
| --- | --- | --- |
| `in_progress` | No submission ID; source does not mark the deadline as exceeded | `pending` if the state is known and our deadline check still permits it; selected by default |
| `not_submitted` | No submission ID; source marks the deadline as exceeded | `overdue`; excluded by default |
| `submitted` | Submission exists without the earlier late/draft cases | `submitted`; excluded by default |
| `submitted_late` | Submission exists and is flagged late | Excluded by default |
| `quiz_not_submitted` | Submission exists, but final quiz submission flag is zero | Still unfinished; eligible only while not late or overdue |

Our v0.3 rules deliberately add safeguards and are not an exact copy:

- Missing or unrecognized submission data becomes `unknown`, not an assumed pending task.
- The quiz-finalization override is applied only to `QUZ` activities. Upstream's helper tests that field without a type guard.
- A quiz draft is checked before final-submission classification; an accompanying late flag excludes it as overdue. Upstream checks the late flag first. Both exclude these late cases from our default selection, but their displayed category can differ.
- We also compare the deadline with the current time. Upstream's main submission helper relies on `due_date_exceed` for that distinction.
- Source states are refreshed before selected tasks are sent to Notion. Unknown/changed/excluded states do not silently pass the selection gate.
- LEB2 submission badges are separate from the user's Notion `Status` property.

These differences should be checked against an actual response if a particular assignment is classified unexpectedly. Do not change the helper just to match upstream names.

## Other findings that affect imports

- Upstream `fetchAssignments()` removes activities with `due_date === null`. Our collector intentionally keeps undated tasks because the user requested an overview of all selectable work. This difference is covered by an upstream [API fixture test](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/api.test.ts).
- Upstream's list hides work that is both past due and submitted; its calendar can retain that history. Hidden list entries do not prove that an assignment is absent from the API.
- `group_type` distinguishes `IND` from group work (`STU` in the declared model). It is a different category from submission status.
- Relative due-date labels such as `late` are calculated separately from actual late submission. A past deadline and a late hand-in must not be treated as the same event. See [date helper](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/date.ts).

## Attachments: verified boundary

The inspected API request uses `fileactivities:ids`; the Activity interface declares `fileactivities: number[]`. This confirms attachment relationships, not a download URL or a download endpoint. The inspected assignment UI links back to the LEB2 activity and does not resolve these IDs into teacher-document downloads. See [API](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/lib/api.ts), [Activity model](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/types.ts), and [assignment UI](https://github.com/thrxpt/assign-watch/blob/a49ec827df3f4a9c8830a36645c37dd648a008e2/components/assignment.tsx).

The model separately nests `file_activity_submissions` inside student submissions. Keep those separate from the assignment's `fileactivities` relationships when resolving instructor-provided documents.

Our optional `fileactivities:sideload` request, metadata URL extraction, and pagination adapters are additional compatibility code; this repo does not verify them. The fallback to IDs, links found in descriptions, unresolved-attachment notes, and original-assignment links must remain available. Never invent download paths from numeric IDs or raw storage keys.

Likewise, fixture timestamps and calls to `new Date()` do not establish the timezone semantics of every live LEB2 timestamp. Our Bangkok fallback remains an explicit assumption until checked against a real response.

## Useful follow-up work, if requested

- Carry section metadata into the course selector to disambiguate similarly named classes.
- Add assignment/quiz and individual/group filters using the declared fields.
- Test a redacted real response for submission fields, timezone offsets and teacher attachment metadata before claiming complete live compatibility.

The upstream repository is MIT licensed and remains credited in the README. Its source is a reference, not an official LEB2 API contract.
