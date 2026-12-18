/* Shared, dependency-free import rules for the extension and its regression tests. */
(() => {
  "use strict";
  const SECTION_TITLE = "LEB2 assignment details";
  const TEXT_SIZE = 1800;
  const SUBMISSION_LABELS = {pending: "Not submitted", overdue: "Overdue", submitted: "Submitted", submitted_late: "Submitted late", unknown: "Unknown"};
  const text = (value) => String(value ?? "").replace(/\r\n?/g, "\n").trim();
  const plain = (value) => (value?.rich_text || value?.title || []).map((part) => part.plain_text ?? part.text?.content ?? "").join("");

  const REQUEST_INTERVALS = [500, 1000, 1500, 2000, 3000, 5000];
  const requestInterval = value => REQUEST_INTERVALS.includes(Number(value)) ? Number(value) : 1000;

  function retryDelay(header, attempt) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
    const until = typeof header === "string" && !Number.isFinite(seconds) ? Date.parse(header) : NaN;
    return until > Date.now() ? until - Date.now() : 2000 * 2 ** attempt;
  }

  function chunks(value, size = TEXT_SIZE) {
    const result = [];
    let part = "";
    // Iterate code points so an emoji is never split into invalid UTF-16.
    for (const character of String(value)) {
      if (part.length + character.length > size) { result.push(part); part = ""; }
      part += character;
    }
    if (part) result.push(part);
    return result;
  }

  function rich(value, url = null, bold = false) {
    return chunks(value).map((content) => ({
      type: "text", text: {content, ...(url ? {link: {url}} : {})},
      ...(bold ? {annotations: {bold: true}} : {})
    }));
  }

  function safeUrl(value, base = "https://app.leb2.org/") {
    if (typeof value !== "string" || !value.trim()) return null;
    try {
      const url = new URL(value, base);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.href.length > 2000) return null;
      return url.href;
    } catch { return null; }
  }

  function normalizedDate(value) {
    const raw = text(value);
    if (!raw) return null;
    let iso = raw.replace(" ", "T");
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(iso);
    if (!match) throw new Error(`Invalid LEB2 date: ${raw}`);
    const [, year, month, day, hour, minute, second] = match;
    const calendar = new Date(`${year}-${month}-${day}T00:00:00Z`);
    if (!Number.isFinite(+calendar) || calendar.toISOString().slice(0, 10) !== `${year}-${month}-${day}` ||
        (hour !== undefined && (+hour > 23 || +minute > 59 || +(second || 0) > 59))) {
      throw new Error(`Invalid LEB2 date: ${raw}`);
    }
    if (hour === undefined) return iso;
    if (second === undefined) iso = `${year}-${month}-${day}T${hour}:${minute}:00${match[8] || ""}`;
    if (!match[8]) iso += "+07:00";
    if (!Number.isFinite(Date.parse(iso))) throw new Error(`Invalid LEB2 date: ${raw}`);
    return iso;
  }

  function schedule(item) {
    const start = normalizedDate(item.startDate);
    const due = normalizedDate(item.dueDate);
    const warnings = [];
    if (!start && !due) return {date: null, start, due, warnings};
    if (!start || !due) return {date: {start: start || due, end: null}, start, due, warnings};
    const timed = start.includes("T") || due.includes("T");
    const asTime = (value) => timed && !value.includes("T") ? `${value}T00:00:00+07:00` : value;
    const from = asTime(start);
    // A date-only deadline stays open through the Bangkok calendar day.
    const to = timed && !due.includes("T") ? due + "T23:59:59+07:00" : due;
    if (Date.parse(to) < Date.parse(from)) {
      warnings.push("The due date is earlier than the start date. Date shows the deadline; both source dates are listed inside the page.");
      return {date: {start: due, end: null}, start, due, warnings};
    }
    return {date: {start: from, end: from === to ? null : to}, start, due, warnings};
  }

  function submissionStatus(activity, now = Date.now()) {
    const flag = (value) => value === true || value === 1 || value === "1" ? true :
      value === false || value === 0 || value === "0" ? false : null;
    const hasId = Object.prototype.hasOwnProperty.call(activity, "activity_submission_id");
    const rawId = activity.activity_submission_id;
    const id = hasId && (rawId === null || rawId === "" || Number.isFinite(Number(rawId))) ? Number(rawId) : null;
    const quiz = activity.type === "QUZ" ? flag(activity.quiz_submission_is_submitted) : null;
    // A quiz draft is not a final submission, even when it has a submission ID.
    const submitted = quiz === false ? false : quiz === true || (id !== null && id > 0) ? true : id === 0 ? false : null;
    if (submitted === true) return flag(activity.activity_submission_is_late) === true ? "submitted_late" : "submitted";
    if (submitted === null) return "unknown";
    let deadline = null;
    try {
      const normalized = normalizedDate(activity.due_date);
      if (normalized) deadline = Date.parse(normalized.includes("T") ? normalized : `${normalized}T23:59:59.999+07:00`);
    } catch { /* Date validation during collection reports invalid source dates. */ }
    return flag(activity.activity_submission_is_late) === true || flag(activity.due_date_exceed) === true || deadline !== null && deadline < now ? "overdue" : "pending";
  }

  function normalizeFilters(value = {}) {
    if (!value || typeof value !== "object") value = {};
    const statuses = Array.isArray(value.statuses) ? [...new Set(value.statuses.filter(status => Object.hasOwn(SUBMISSION_LABELS, status)))] : ["pending"];
    return {statuses, course: /^\d+$/.test(String(value.course)) ? String(value.course) : "all", query: text(value.query).slice(0, 200)};
  }

  function hiddenAssignments(saved, userId) {
    const keys = saved?.["user:" + userId];
    return new Set(Array.isArray(keys) ? keys : []);
  }

  function filterItems(items, value) {
    const filters = normalizeFilters(value);
    const query = filters.query.toLocaleLowerCase();
    return items.filter(item => filters.statuses.includes(item.submissionStatus || "unknown") &&
      (filters.course === "all" || String(item.classId || item.key?.split(":")[1]) === filters.course) &&
      (!query || `${item.title} ${item.className}`.toLocaleLowerCase().includes(query)));
  }

  function normalizeItem(item) {
    if (!item || typeof item !== "object") throw new Error("Invalid LEB2 assignment.");
    const match = /^leb2:([1-9]\d*):(ASM|QUZ):([1-9]\d*)$/.exec(item.key || "");
    if (!match || item.type !== match[2]) throw new Error("Invalid LEB2 assignment ID or type.");
    const reference = `https://app.leb2.org/class/${match[1]}/${match[2] === "QUZ" ? "quiz" : "activity"}/${match[3]}`;
    if (item.reference !== reference) throw new Error("LEB2 assignment link does not match its ID.");
    const attachments = new Map();
    for (const file of item.attachments || []) {
      const url = safeUrl(file?.url, reference);
      if (url) attachments.set(url, {name: text(file.name) || "Open attachment", url});
    }
    const result = {
      key: item.key, type: item.type, reference, classId: match[1],
      submissionStatus: Object.hasOwn(SUBMISSION_LABELS, item.submissionStatus) ? item.submissionStatus : "unknown",
      className: text(item.className) || `Class ${match[1]}`,
      title: text(item.title) || "Untitled assignment",
      startDate: text(item.startDate), dueDate: text(item.dueDate),
      description: text(item.description), attachments: [...attachments.values()],
      unresolvedAttachments: Math.max(0, Number(item.unresolvedAttachments) || 0),
      warnings: Array.isArray(item.warnings) ? item.warnings.map(text).filter(Boolean) : []
    };
    if (result.description.length > 500000 || result.attachments.length > 1000) {
      throw new Error(`Assignment is too large to import safely: ${result.title}`);
    }
    const dates = schedule(result);
    result.warnings.push(...dates.warnings);
    if (result.unresolvedAttachments) result.warnings.push(`${result.unresolvedAttachments} attachment(s) have no downloadable URL in the LEB2 response. Open the original assignment to access them.`);
    result.warnings = [...new Set(result.warnings)];
    return result;
  }

  function fileLinks(activity, data, reference) {
    const rows = (value) => Array.isArray(value) ? value : [];
    const belongs = record => record && (record.activity_id == null || String(record.activity_id) === String(activity.id));
    const records = rows(data.fileactivities).filter(belongs);
    const files = new Map(rows(data.files).filter(file => belongs(file) && file.id != null).map(file => [String(file.id), file]));
    const related = new Map(records.filter(file => file.id != null).map(file => [String(file.id), file]));
    // File IDs and file-activity relationship IDs belong to separate tables.
    const source = [...rows(activity.fileactivities), ...rows(activity.attachments)];
    for (const record of records) {
      if (String(record.activity_id) === String(activity.id)) source.push(record);
    }
    const firstDirect = source.length;
    source.push(...rows(activity.files));
    const attachments = new Map(), unresolved = new Set(), resolved = new Set();
    for (const [index, entry] of source.entries()) {
      const inline = typeof entry === "object" && entry ? entry : null;
      if (inline && !belongs(inline)) continue;
      const id = inline ? inline.id : entry;
      const direct = index >= firstDirect;
      const record = (direct ? files : related).get(String(id));
      const candidates = [];
      for (const row of [inline, record]) {
        if (!row) continue;
        candidates.push(row);
        if (typeof row.file === "object" && belongs(row.file)) candidates.push(row.file);
        const fileId = row.file_id ?? (typeof row.file === "object" ? (belongs(row.file) ? row.file.id : null) : row.file);
        const linked = files.get(String(fileId));
        if (linked) candidates.push(linked);
      }
      if (typeof entry === "string" && /^(https?:\/\/|\/)/i.test(entry)) candidates.push({url: entry});
      let url = null;
      for (const field of ["download_url", "downloadUrl", "signed_url", "file_url", "url", "link", "path"]) {
        for (const file of candidates) {
          const value = file[field];
          if (typeof value !== "string" || /^\s*(?:#|\d+\s*$)/.test(value)) continue;
          if (field === "path" && !/^(https?:\/\/|\/)/i.test(value || "")) continue;
          url = safeUrl(value, reference);
          if (url) break;
        }
        if (url) break;
      }
      const key = (direct ? "file:" : "relation:") + String(id ?? "entry-" + index);
      if (!url) {
        if (!resolved.has(key)) unresolved.add(key);
        continue;
      }
      resolved.add(key);
      unresolved.delete(key);
      const name = candidates.map(file => text(file.display_name || file.original_filename || file.original_name ||
        file.file_name || file.filename || file.name)).find(Boolean);
      if (!attachments.has(url)) attachments.set(url, {name: name || "Open attachment", url});
    }
    return {attachments: [...attachments.values()], unresolvedAttachments: unresolved.size};
  }

  const itemName = (item) => `${item.className} • ${item.type === "QUZ" ? "[Quiz] " : ""}${item.title}`;
  const titleRich = (item) => rich(chunks(itemName(item))[0] || "Untitled assignment");
  const preview = (item) => chunks(item.description || `Imported from LEB2; course: ${item.className}`)[0] || "";
  const legacyDetails = (item) => `Imported from LEB2; course: ${item.className}`;

  function incomingProperties(item, schema, create, old = null) {
    const properties = {
      Name: {title: titleRich(item)}, Date: {date: schedule(item).date},
      Reference: {url: item.reference}, "LEB2 Event ID": {rich_text: rich(item.key)}
    };
    // Only replace the old prototype's generated placeholder, never personal notes.
    if (create || !plain(old?.properties?.Details) || plain(old?.properties?.Details) === legacyDetails(item)) {
      properties.Details = {rich_text: rich(preview(item))};
    }
    if (create) {
      properties.Status = {[schema.properties.Status.type]: {name: "Not Started"}};
      properties.Type = {select: {name: "Homework"}};
    }
    return properties;
  }

  function sameDate(a, b) {
    const same = (x, y) => !x && !y || !!x && !!y && (x === y || x.includes("T") && y.includes("T") && Date.parse(x) === Date.parse(y));
    return !a && !b || !!a && !!b && same(a.start, b.start) && same(a.end, b.end);
  }

  function propertiesMatch(page, desired) {
    const properties = page.properties || {};
    return plain(properties.Name) === plain(desired.Name) && sameDate(properties.Date?.date, desired.Date.date) &&
      properties.Reference?.url === desired.Reference.url && plain(properties["LEB2 Event ID"]) === plain(desired["LEB2 Event ID"]) &&
      (!desired.Details || plain(properties.Details) === plain(desired.Details));
  }

  function paragraph(value, url = null, bold = false) {
    return {object: "block", type: "paragraph", paragraph: {rich_text: rich(value, url, bold)}};
  }

  function contentBlocks(item) {
    const dates = schedule(item);
    const result = [paragraph(`Course: ${item.className}`),
      paragraph(`Available from: ${dates.start || "Not specified"}\nDue: ${dates.due || "Not specified"}`),
      paragraph("Open original assignment in LEB2 ↗", item.reference), paragraph("Description", null, true)];
    for (const part of chunks(item.description || "No description provided.")) result.push(paragraph(part));
    result.push(paragraph("Links & attachments", null, true));
    for (const file of item.attachments) {
      result.push(paragraph(chunks(file.name)[0] || "Open attachment", file.url));
    }
    if (item.unresolvedAttachments) {
      result.push(paragraph("View remaining attachments on the LEB2 assignment ↗", item.reference));
    }
    if (!item.attachments.length && !item.unresolvedAttachments) result.push(paragraph("No attachments were returned by LEB2."));
    if (item.attachments.length || item.unresolvedAttachments) result.push(paragraph("Files are linked from LEB2. You may need to sign in; some links may expire."));
    if (item.previous?.length) {
      result.push(paragraph("Previous links · ตรวจสอบก่อนใช้", null, true));
      for (const file of item.previous) result.push(paragraph(file.name, file.url));
    }
    for (const warning of item.warnings) for (const part of chunks(warning)) result.push(paragraph(part));
    result.push(paragraph(`LEB2 submission status: ${SUBMISSION_LABELS[item.submissionStatus] || SUBMISSION_LABELS.unknown}`));
    return result;
  }

  function managedSection(item) {
    return {object: "block", type: "toggle", toggle: {rich_text: rich(SECTION_TITLE, item.reference)}};
  }

  function isManagedSection(block, item) {
    return block.type === "toggle" && plain(block.toggle) === SECTION_TITLE &&
      block.toggle.rich_text?.some((part) => (part.text?.link?.url || part.href) === item.reference);
  }

  function canonical(parts) {
    return (parts || []).map((part) => ({
      text: part.plain_text ?? part.text?.content ?? "", url: part.text?.link?.url || part.href || null,
      bold: !!part.annotations?.bold
    }));
  }
  function paragraphHash(block) {
    return changeHash(JSON.stringify(canonical(block.paragraph?.rich_text)));
  }
  function sameParagraph(old, desired) {
    return old.type === "paragraph" && !old.has_children &&
      JSON.stringify(canonical(old.paragraph?.rich_text)) === JSON.stringify(canonical(desired.paragraph.rich_text));
  }

  function tabKey(tab, field) {
    return Number.isSafeInteger(tab) ? "tab:" + tab + ":" + field : field;
  }

  function journalKey(userId, semester, destination) {
    return "journal:" + JSON.stringify([userId, semester || "", String(destination || "").toLowerCase()]);
  }

  // Local change detection only. Signed download URLs can rotate between scans.
  function fingerprint(item) {
    const data = JSON.stringify([item.title, item.className, item.startDate, item.dueDate,
      item.submissionStatus, item.description, item.unresolvedAttachments,
      item.attachments.map(file => [file.name, file.url.split("?")[0]]).sort()]);
    return changeHash(data);
  }

  function changeHash(data) {
    let hash = 2166136261;
    for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619);
    return data.length + "-" + (hash >>> 0).toString(36);
  }

  function isHidden(hidden, item) {
    return hidden.has(item.key) || hidden.has("course:" + item.classId);
  }

  function dueMillis(item) {
    const date = normalizedDate(item.dueDate);
    return date ? Date.parse(date.includes("T") ? date : date + "T23:59:59+07:00") : NaN;
  }

  const api = {paragraphHash, tabKey, journalKey, fingerprint, isHidden, dueMillis, REQUEST_INTERVALS, requestInterval, retryDelay, SECTION_TITLE, SUBMISSION_LABELS, submissionStatus, normalizeFilters, filterItems, hiddenAssignments,
    text, plain, chunks, rich, safeUrl, normalizedDate, schedule, normalizeItem, fileLinks,
    itemName, incomingProperties, propertiesMatch, contentBlocks, managedSection, isManagedSection, sameParagraph};
  globalThis.LEB2Sync = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
