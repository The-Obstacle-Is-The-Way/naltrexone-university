import { spawnSync } from 'node:child_process';
import { existsSync, globSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { isMain } from '../lib/entry-point.mts';

// Open bug and debt records live in one folder, with one index. A closed
// record is deleted and leaves a line in the ledger (DEBT-518).
export const RECORDS = {
  directory: 'docs/records',
  index: 'docs/records/README.md',
  ledger: 'docs/records/closed.md',
  pattern: /^(?:bug|debt)-\d+.*\.md$/i,
};
const OWNER_CHECKLIST = 'docs/business/README.md';

type MarkdownNode = {
  type: string;
  checked?: boolean | null;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
  position?: {
    start: { line: number; offset?: number };
    end: { offset?: number };
  };
};

export type DocumentationLink = {
  file: string;
  line: number;
  url: string;
  target: string;
  invalidEncoding?: true;
  inTable: boolean;
  rowId?: string;
  start: number;
  end: number;
};

export type DocumentationAudit = {
  duplicates: string[];
  closedLive: string[];
  invalidNow: string[];
  strayRegisterFiles: string[];
  retiredRegisterFiles: string[];
  duplicateLedgerIds: string[];
  malformedLedgerLines: string[];
  unnamedVerifying: string[];
  invalidScheduledChecks: string[];
  invalidQueueReview: string[];
  invalidOwnerChecks: string[];
  invalidStatus: string[];
  longStatus: string[];
  scheduledOverdue: { file: string; due: string }[];
  scheduledFarFuture: { file: string; due: string }[];
  ownerChecks: { lead: string; due: string }[];
  missingLiveRows: string[];
  missingRowTargets: string[];
  brokenLive: DocumentationLink[];
  recordLinks: DocumentationLink[];
  archiveDestinations: ArchiveDestination[];
  oversized: string[];
  counts: { register: string; live: number; archived: number }[];
};

// Due dates are reported separately; counts are informational. Every other
// finding blocks both the CLI and the live repository gate.
export const DOCUMENTATION_BLOCKING_FINDINGS = [
  'duplicates',
  'closedLive',
  'invalidNow',
  'strayRegisterFiles',
  'retiredRegisterFiles',
  'duplicateLedgerIds',
  'malformedLedgerLines',
  'unnamedVerifying',
  'invalidScheduledChecks',
  'invalidQueueReview',
  'invalidOwnerChecks',
  'invalidStatus',
  'longStatus',
  'missingLiveRows',
  'missingRowTargets',
  'brokenLive',
  'recordLinks',
  'archiveDestinations',
  'oversized',
] as const satisfies readonly (keyof DocumentationAudit)[];

export type ArchiveDestination = {
  file: string;
  line: number;
  reference: string;
};

// An index lists open records and the current position; its budget keeps it
// a list rather than a history.
export const REGISTER_INDEX_BUDGET_BYTES = 32 * 1024;
// The Now stanza, with its list, states the current position in a few lines.
export const NOW_STANZA_BUDGET_BYTES = 2 * 1024;
// A Verifying check is meant to happen soon; a far-off date is reported.
const VERIFYING_HORIZON_DAYS = 90;

// A live record's status is one line; its detail belongs in the record body.
export const STATUS_MAX_CHARACTERS = 200;

// Beside the records index only open records and the ledger belong: change
// history lives in git, and a closed record is a ledger line. Records get no
// asset folders, so Markdown in a subfolder is stray. `strayRecordsAssets`
// reports every other kind of file there.
function isStrayRecordsFile(file: string): boolean {
  if (!file.startsWith(`${RECORDS.directory}/`)) return false;
  if (path.posix.dirname(file) !== RECORDS.directory) return true;
  return (
    file !== RECORDS.index &&
    file !== RECORDS.ledger &&
    !RECORDS.pattern.test(path.posix.basename(file))
  );
}

// Markdown left, at any depth, in an old register folder or a folder the
// ADR-023 layout retired missed the move. A clean merge of a branch that added
// a guide there does not relocate it. The archive and every register asset
// folder were deleted (DEBT-518): the ledger and pinned commits keep that
// history, so Markdown recreated there is reported.
const RETIRED_FOLDERS = [
  '_archive',
  'audits',
  'brainstorming',
  'bugs',
  'content',
  'debt',
  'dev',
  'frontend',
  'legal',
  'practice-engine',
  'qa',
  'security',
  'specs',
  'tooling',
  'vendor-docs',
];

function isRetiredFolderFile(file: string): boolean {
  const [docs, folder, name] = file.split('/');
  return (
    docs === 'docs' &&
    name !== undefined &&
    file.endsWith('.md') &&
    RETIRED_FOLDERS.includes(folder ?? '')
  );
}

// A ledger line: ID · title · disposition · date · path, then optionally the
// closing PR and the commit of the record's last version.
const LEDGER_ENTRY =
  /^- ([A-Z]+-\d+[a-z]?) · [^·\n]+ · [^·\n]+ · \d{4}-\d{2}-\d{2} · \S[^\n]*$/;
// Historical archive entries use the shared snapshot in the ledger header.
// A deleted working record has no such snapshot: its retrieval receipt is
// required on its own line. Reachability and knowledge harvest need review.
const WORKING_RECORD_RECEIPT =
  / · docs\/records\/(?:bug|debt)-\d+[^\s/]*\.md · #[1-9]\d* · [0-9a-f]{40}$/;
const LIST_ITEM = /^\s*[-*+] /;
const RECEIPT_CUTOVER = '2026-10-11';
const LEDGER_DATE = / · (\d{4}-\d{2}-\d{2}) · /;
const CLOSURE_RECEIPT = / · \S+\.md · #[1-9]\d* · [0-9a-f]{40}$/;
// IDs given to two records each before anything checked; each ledger line
// names its own file. No third, and no new collision, is allowed.
const HISTORICAL_ID_COLLISIONS = new Set(
  ['DEBT-338', 'FE-055', 'SPEC-028'].map((id) => canonicalId(id) ?? id),
);

// IDs compare by prefix and number, so `bug-05` and `BUG-005` are the same.
function canonicalId(value: string): string | undefined {
  const match = value.match(/^([a-z]+)-0*(\d+)([a-z]?)(?![a-z0-9])/i);
  if (!match) return undefined;
  const [, prefix = '', digits = '0', letter = ''] = match;
  return `${prefix.toUpperCase()}-${Number(digits)}${letter.toLowerCase()}`;
}

function decodedLinkPath(url: string): string | undefined {
  try {
    return decodeURIComponent(url.split(/[?#]/)[0] ?? '');
  } catch {
    // Malformed encoding is an unresolvable link, never a guessed raw path.
    return undefined;
  }
}

function recordIdentity(value: string): string | undefined {
  return value.match(/^[a-z]+-\d+/i)?.[0].toLowerCase();
}

function nodeText(node?: MarkdownNode): string {
  return node?.value ?? (node?.children ?? []).map(nodeText).join('');
}

type StanzaLabel = { text: string; start: number; end: number };
type CodeSpan = { value: string; line: number };
type MarkdownScan = {
  links: DocumentationLink[];
  absoluteLinks: DocumentationLink[];
  codeSpans: CodeSpan[];
  labels: StanzaLabel[];
  ownerItems: MarkdownNode[];
};

// Only the records index and owner checklist need a second parse for the
// lifecycle check. All other files are scanned once (BUG-339).
function scanMarkdown(file: string, contents: string): MarkdownScan {
  const links: DocumentationLink[] = [];
  const absoluteLinks: DocumentationLink[] = [];
  const codeSpans: CodeSpan[] = [];
  const labels: StanzaLabel[] = [];
  const ownerItems: MarkdownNode[] = [];
  // Use the installed first-party application Markdown seam, including GFM
  // tables. Code examples are not links; definitions cover reference links.
  Markdown({
    children: contents,
    remarkPlugins: [
      remarkGfm,
      () => (tree: MarkdownNode) => {
        // Top-level paragraphs that open with a bold label, such as **Now**.
        // A stanza runs to the end of a list that directly follows it.
        const children = tree.children ?? [];
        children.forEach((node, index) => {
          if (
            node.type !== 'paragraph' ||
            node.children?.[0]?.type !== 'strong'
          )
            return;
          const next = children[index + 1];
          labels.push({
            text: nodeText(node.children[0]),
            start: node.position?.start.offset ?? 0,
            end:
              (next?.type === 'list' ? next : node).position?.end.offset ?? 0,
          });
        });
        function visit(
          node: MarkdownNode,
          inTable = false,
          rowId?: string,
        ): void {
          if (
            file === OWNER_CHECKLIST &&
            node.type === 'listItem' &&
            node.checked !== true
          ) {
            ownerItems.push(node);
          }
          if (
            node.type === 'html' &&
            /\b(?:href|src)\s*=/i.test(node.value ?? '')
          ) {
            throw new Error(
              `Unsupported HTML link attributes: ${file}:${node.position?.start.line ?? 1}; use Markdown links or images`,
            );
          }
          const table = inTable || node.type === 'table';
          const identity =
            node.type === 'tableRow'
              ? recordIdentity(nodeText(node.children?.[0]).trim())
              : rowId;
          if (
            ['link', 'image', 'definition'].includes(node.type) &&
            node.url &&
            !/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(node.url)
          ) {
            const start = node.position?.start.offset;
            const end = node.position?.end.offset;
            if (start === undefined || end === undefined)
              throw new Error(`Missing Markdown source position: ${file}`);
            const destination = decodedLinkPath(node.url);
            links.push({
              file,
              line: node.position?.start.line ?? 1,
              url: node.url,
              target: path.posix.normalize(
                path.posix.join(
                  path.posix.dirname(file),
                  destination ?? node.url.split(/[?#]/)[0] ?? '',
                ),
              ),
              ...(destination === undefined
                ? { invalidEncoding: true as const }
                : {}),
              inTable: table,
              ...(identity ? { rowId: identity } : {}),
              start,
              end,
            });
          } else if (
            ['link', 'image', 'definition'].includes(node.type) &&
            node.url &&
            /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(node.url)
          ) {
            // Web and site-root links are not resolved, but a link to a
            // record by either still breaks when the record closes.
            absoluteLinks.push({
              file,
              line: node.position?.start.line ?? 1,
              url: node.url,
              target: node.url,
              inTable: table,
              start: node.position?.start.offset ?? 0,
              end: node.position?.end.offset ?? 0,
            });
          }
          if (node.type === 'inlineCode' && node.value)
            codeSpans.push({
              value: node.value,
              line: node.position?.start.line ?? 1,
            });
          for (const child of node.children ?? [])
            visit(child, table, identity);
        }
        visit(tree);
      },
    ],
  });
  return { links, absoluteLinks, codeSpans, labels, ownerItems };
}

function recordStatus(file: string, contents: string): string {
  const field =
    /^\s*(?:>\s*)?\*\*(?:Status|Resolution State):?\*\*:?\s*(.+)$/im.exec(
      contents,
    );
  if (!field) return '';
  const offset = field.index + field[0].indexOf('**');
  const prefix = contents.slice(0, field.index + field[0].length);
  // Validate the first candidate's code-block context, not every historical
  // body. Ambiguous metadata fails closed instead of searching for a later
  // status that happens to pass. Existing unrelated earlier code is allowed.
  // A code block needs a fence or an indented line, and a block quote can
  // hold one after its marker; without any of these, skip the parse.
  if (!/```|~~~|^(?: {4}|\t| {0,3}>)/m.test(prefix)) return statusValue(field);
  Markdown({
    children: prefix,
    remarkPlugins: [
      () => (tree: MarkdownNode) => {
        function visit(node: MarkdownNode): void {
          if (
            node.type === 'code' &&
            (node.position?.end.offset ?? prefix.length) >= offset
          )
            throw new Error(
              `Status metadata inside a code example: ${file}; put the record disposition before examples`,
            );
          for (const child of node.children ?? []) visit(child);
        }
        visit(tree);
      },
    ],
  });
  return statusValue(field);
}

function statusValue(field: RegExpExecArray): string {
  return (field[1] ?? '')
    .replaceAll('**', '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .trim();
}

// Only the leading disposition counts; explanations may describe earlier work.
const CLOSED_STATUS =
  /^(?:resolved|archived|implemented|closed|completed?|fixed|fully addressed)\b/i;
const HISTORICAL_DISPOSITION =
  /^(?:accepted|invalidated|decomposed|deferred|decided|won['’]t fix|reclassified|superseded|parked)\b/i;

const VERIFYING_STATUS = /^verifying\b/i;
const LIVE_STATUS_WORD = /^(?:open|in progress|blocked|verifying)\b/i;
// Deliberately loose, so that a malformed date ("due 10-23") fails the
// validation below instead of escaping the weekly due check. Do not narrow it
// to whole dates; a status that schedules nothing avoids "due" before a digit.
const SCHEDULING_ATTEMPT = /\bdue \d/i;
const OPEN_STATUS =
  /^(?:open|in progress|blocked|verifying)(?:$|\s+[—–-]\s+.+)/i;
// A final period is punctuation. Extra numeric components belong to the date.
const DUE_DATE = /\bdue (\d{4}-\d{2}-\d{2})\b(?![./-]\d)/gi;
const HISTORY_LABEL = /^(?:latest|earlier|update history)\b/i;
// A status line followed by a plain text line was hard-wrapped.
const WRAPPED_STATUS =
  /^\s*(?:>\s*)?\*\*(?:Status|Resolution State):?\*\*:?.*\n(?!\s*$|\s*(?:>\s*)?\*\*|\s*#|\s*-{3}|\s*[-*+]\s|\s*\d+\.\s)/im;

function isCalendarDate(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function parseDeadline(text: string): string | undefined {
  const matches = [...text.matchAll(DUE_DATE)];
  const due = matches[0]?.[1];
  return matches.length === 1 && due && isCalendarDate(due) ? due : undefined;
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// The index schedules the weekly human review on one line. Every label
// counts, so a second line with an unreadable date cannot hide.
export function queueReviewDue(index: string): string | undefined {
  const text = index.replace(/\r\n/g, '\n');
  const labels = text.match(/^\*\*Queue review due:\*\*/gm) ?? [];
  const dates = [
    ...text.matchAll(/^\*\*Queue review due:\*\* (\d{4}-\d{2}-\d{2})$/gm),
  ];
  const due = dates[0]?.[1];
  return labels.length === 1 && dates.length === 1 && due && isCalendarDate(due)
    ? due
    : undefined;
}

// Recognize common numeric and English dates even without "due". Only
// parseDeadline accepts a date for scheduling.
const MONTH_NAME =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAY_OF_MONTH = String.raw`\d{1,2}(?:st|nd|rd|th)?`;
const LEAD_DATE = new RegExp(
  String.raw`\d{4}[-./]\d+[-./]\d+|\b\d{1,2}[-./]\d{1,2}[-./]\d{4}\b` +
    String.raw`|\b${MONTH_NAME}\.?\s+${DAY_OF_MONTH}\b` +
    // Treat lowercase "may" before another lowercase word as prose ("3 may need review").
    String.raw`|\b${DAY_OF_MONTH}\s+(?!(?-i:may\s+[a-z]))${MONTH_NAME}\b`,
  'gi',
);

function plainLead(text: string): string {
  for (const end of text.matchAll(/[.!?][\p{Pf}\p{Pe}"']*(?=\s|$)/gu)) {
    const lead = text.slice(0, end.index);
    if (end[0] === '.') {
      // Keep "Dr. Smith", "Jan. 12" and "U.S. taxes" in one sentence.
      if (
        /\b(?:dr|mr|mrs|ms|prof|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/i.test(
          lead,
        )
      )
        continue;
      const rest = text.slice(end.index + 1);
      if (/\b[a-z]\.[a-z]$/i.test(lead) && /^\s+[a-z]/.test(rest)) continue;
      // A name field can start with a title and initials ("Dr. A.J. Smith"),
      // even after a broken checkbox. Prose ending in "the U.S." still stops.
      if (
        /(?:^|[·\]])\s*(?:\p{L}+\.\s*)*\p{Lu}$/u.test(lead) &&
        /^\s+\p{Lu}/u.test(rest)
      )
        continue;
    }
    return lead;
  }
  return text;
}

function boldLead(item: MarkdownNode): string | undefined {
  const first = item.children?.[0];
  if (first?.type !== 'paragraph') return;
  const parts =
    first.children?.filter(
      (child) => child.type !== 'text' || child.value?.trim(),
    ) ?? [];
  // GFM leaves a malformed checkbox such as [] in the opening text.
  if (
    item.checked !== false &&
    /^\s*\[[^\]]*\]\s*$/.test(parts[0]?.value ?? '')
  ) {
    parts.shift();
  }
  const [lead, next] = parts;
  // Adjacent bold spans or a separator outside the bold span split the lead.
  if (
    lead?.type !== 'strong' ||
    next?.type === 'strong' ||
    /^\s*·/.test(next?.value ?? '') ||
    (parts[2]?.type === 'strong' &&
      /^[\s\p{P}\p{S}]+$/u.test(next?.value ?? ''))
  )
    return;
  return nodeText(lead);
}

function auditOwnerChecklist(
  contents: string | undefined,
  result: DocumentationAudit,
) {
  if (contents === undefined) {
    result.invalidOwnerChecks.push(OWNER_CHECKLIST);
    return;
  }
  for (const item of scanMarkdown(OWNER_CHECKLIST, contents).ownerItems) {
    const line = item.position?.start.line ?? 1;
    const lead = boldLead(item);
    if (item.checked === false && !lead) {
      result.invalidOwnerChecks.push(`${OWNER_CHECKLIST}:${line}`);
      continue;
    }
    // Plain substeps can refer to past dates. A checkbox, separator or record
    // ID marks a checklist lead even when its author also dropped the bold.
    const text = lead ?? plainLead(nodeText(item.children?.[0]));
    // An extra date without "due" still makes a lead ambiguous.
    const dates = text.match(LEAD_DATE) ?? [];
    const attempts = text.match(/\bdue\b/gi) ?? [];
    const hasLead = lead || /^\s*\[|·|\b[A-Z]+-\d+\b/.test(text);
    // In ordinary substeps, "due" alone can mean "due to" or "due diligence".
    const needsDeadlineCheck = hasLead
      ? attempts.length > 0 || dates.length > 0
      : attempts.length > 0 && dates.length > 0;
    if (!needsDeadlineCheck) continue;
    const due = parseDeadline(text);
    if (
      item.checked !== false ||
      dates.length !== 1 ||
      attempts.length !== 1 ||
      !due
    ) {
      result.invalidOwnerChecks.push(`${OWNER_CHECKLIST}:${line}`);
    } else {
      result.ownerChecks.push({ lead: text, due });
    }
  }
}

export function auditRecordLifecycle(
  files: ReadonlyMap<string, string>,
  exists: (file: string) => boolean,
  today: string = new Date().toISOString().slice(0, 10),
): DocumentationAudit {
  const targetExists = (file: string) =>
    file !== '..' && !file.startsWith('../') && exists(file);
  const result: DocumentationAudit = {
    duplicates: [],
    closedLive: [],
    invalidNow: [],
    strayRegisterFiles: [],
    retiredRegisterFiles: [],
    duplicateLedgerIds: [],
    malformedLedgerLines: [],
    unnamedVerifying: [],
    invalidScheduledChecks: [],
    invalidQueueReview: [],
    invalidOwnerChecks: [],
    invalidStatus: [],
    longStatus: [],
    scheduledOverdue: [],
    scheduledFarFuture: [],
    ownerChecks: [],
    missingLiveRows: [],
    missingRowTargets: [],
    brokenLive: [],
    recordLinks: [],
    archiveDestinations: [],
    oversized: [],
    counts: [],
  };
  const index = files.get(RECORDS.index) ?? '';
  const scan = scanMarkdown(RECORDS.index, index);
  if (files.has(RECORDS.index) && !queueReviewDue(index))
    result.invalidQueueReview.push(RECORDS.index);
  auditOwnerChecklist(files.get(OWNER_CHECKLIST), result);
  for (const [file, contents] of files) {
    if (
      file === RECORDS.index &&
      Buffer.byteLength(contents, 'utf8') > REGISTER_INDEX_BUDGET_BYTES
    )
      result.oversized.push(file);
    if (isStrayRecordsFile(file)) result.strayRegisterFiles.push(file);
    if (isRetiredFolderFile(file)) result.retiredRegisterFiles.push(file);
  }

  // The index states the current position in one Now stanza, replaced in
  // place, and carries no changelog under any label.
  const nowLabels = scan.labels.filter((label) => /^now\b/i.test(label.text));
  const now = nowLabels[0];
  const nowText = now ? index.slice(now.start, now.end) : '';
  if (
    nowLabels.length !== 1 ||
    now?.text !== 'Now' ||
    scan.labels.some((label) => HISTORY_LABEL.test(label.text)) ||
    Buffer.byteLength(nowText, 'utf8') > NOW_STANZA_BUDGET_BYTES
  )
    result.invalidNow.push(RECORDS.index);

  const recordId = (file: string) => recordIdentity(path.posix.basename(file));
  const inFolder = (directory: string, pattern: RegExp) =>
    [...files.keys()].filter(
      (file) =>
        path.posix.dirname(file) === directory &&
        pattern.test(path.posix.basename(file)),
    );
  const ledgerIds: string[] = [];
  (files.get(RECORDS.ledger) ?? '').split(/\r?\n/).forEach((line, index) => {
    if (!LIST_ITEM.test(line)) return;
    const id = line.match(LEDGER_ENTRY)?.[1];
    const closed = line.match(LEDGER_DATE)?.[1] ?? '';
    // From the cutover on, every closure names its PR and a commit that held
    // the record; a deleted working record must also be one by its path.
    if (
      (closed >= RECEIPT_CUTOVER && !CLOSURE_RECEIPT.test(line)) ||
      (line.includes(' · docs/records/') && !WORKING_RECORD_RECEIPT.test(line))
    ) {
      result.malformedLedgerLines.push(`${RECORDS.ledger}:${index + 1}`);
      return;
    }
    if (id) ledgerIds.push(id.toUpperCase());
    else result.malformedLedgerLines.push(`${RECORDS.ledger}:${index + 1}`);
  });
  // Counted by canonical ID, so padding cannot hide a duplicate; reported as
  // the ledger first spelled it.
  const ledgerCounts = new Map<string, { count: number; first: string }>();
  for (const id of ledgerIds) {
    const key = canonicalId(id) ?? id;
    const seen = ledgerCounts.get(key) ?? { count: 0, first: id };
    seen.count += 1;
    ledgerCounts.set(key, seen);
    const allowed = HISTORICAL_ID_COLLISIONS.has(key) ? 2 : 1;
    if (seen.count > allowed && !result.duplicateLedgerIds.includes(seen.first))
      result.duplicateLedgerIds.push(seen.first);
  }
  const closedIds = new Set(
    ledgerIds.map((id) => canonicalId(id) ?? id.toUpperCase()),
  );
  const idOf = (file: string) => canonicalId(path.posix.basename(file)) ?? file;

  const live = inFolder(RECORDS.directory, RECORDS.pattern);
  const rows = scan.links.filter((link) => link.inTable);
  // A related link in another record's notes is not this record's own row.
  const registered = new Set(
    rows
      .filter(
        (link) => !link.invalidEncoding && link.rowId === recordId(link.target),
      )
      .map((link) => link.target),
  );
  const openIds = new Set<string>();
  for (const record of live) {
    const status = recordStatus(record, files.get(record) ?? '');
    const id = idOf(record);
    if (closedIds.has(id) || openIds.has(id)) result.duplicates.push(record);
    openIds.add(id);
    // An open record carries no closed disposition: closing deletes it.
    if (CLOSED_STATUS.test(status) || HISTORICAL_DISPOSITION.test(status))
      result.closedLive.push(record);
    else if (!OPEN_STATUS.test(status)) result.invalidStatus.push(record);
    if (!registered.has(record)) result.missingLiveRows.push(record);
    if (
      status.length > STATUS_MAX_CHARACTERS ||
      WRAPPED_STATUS.test(files.get(record) ?? '')
    )
      result.longStatus.push(record);
    // A record whose fix shipped but whose check can only happen in
    // production stays live, as Verifying, until that check is done.
    // "due" followed by a digit is an attempt to schedule: there must be one,
    // a calendar date, and the status must name the action it schedules.
    if (VERIFYING_STATUS.test(status) || SCHEDULING_ATTEMPT.test(status)) {
      const attempts = status.match(new RegExp(SCHEDULING_ATTEMPT, 'gi')) ?? [];
      const due = parseDeadline(status);
      const check = status
        .replace(LIVE_STATUS_WORD, '')
        .replace(DUE_DATE, '')
        .replace(/^[\s—–-]+|[\s;]+$/g, '');
      if (attempts.length !== 1 || !due || !/[\p{L}\p{N}]/u.test(check))
        result.invalidScheduledChecks.push(record);
      else if (due < today) result.scheduledOverdue.push({ file: record, due });
      else if (due > addDays(today, VERIFYING_HORIZON_DAYS))
        result.scheduledFarFuture.push({ file: record, due });
      if (
        VERIFYING_STATUS.test(status) &&
        !nowText.toLowerCase().includes(recordId(record) ?? record)
      )
        result.unnamedVerifying.push(record);
    }
  }
  for (const row of rows) {
    if (row.invalidEncoding || !targetExists(row.target))
      result.missingRowTargets.push(`${row.file}:${row.line} -> ${row.target}`);
  }
  result.counts.push({
    register: 'records',
    live: live.length,
    archived: ledgerIds.length,
  });
  result.strayRegisterFiles.sort();
  result.retiredRegisterFiles.sort();
  return result;
}

export function brokenDocumentationLinks(
  file: string,
  contents: string,
  exists: (file: string) => boolean,
): DocumentationLink[] {
  return brokenLinksIn(scanMarkdown(file, contents), exists);
}

function brokenLinksIn(
  scan: MarkdownScan,
  exists: (file: string) => boolean,
): DocumentationLink[] {
  return scan.links.filter(
    (link) =>
      link.invalidEncoding ||
      link.target === '..' ||
      link.target.startsWith('../') ||
      !exists(link.target),
  );
}

// A closed record is deleted, so only the index links records; everywhere else
// a record is cited by its ID, which the ledger resolves. An absolute link
// breaks the same way, unless it pins a commit.
const ABSOLUTE_RECORD_LINK =
  /docs\/records\/(?:bug|debt)-\d+[^/?#]*\.md(?:[?#]|$)/i;
// A GitHub URL is pinned only when its own revision is a full commit.
const PINNED_URL =
  /^https:\/\/(?:github\.com\/[^/]+\/[^/]+\/(?:blob|tree|raw)|raw\.githubusercontent\.com\/[^/]+\/[^/]+)\/[0-9a-f]{40}\//i;

export function recordLinks(
  file: string,
  contents: string,
): DocumentationLink[] {
  return recordLinksIn(file, scanMarkdown(file, contents));
}

function recordLinksIn(
  file: string,
  { links, absoluteLinks }: MarkdownScan,
): DocumentationLink[] {
  if (file === RECORDS.index) return [];
  return [
    ...links.filter(
      (link) =>
        path.posix.dirname(link.target) === RECORDS.directory &&
        RECORDS.pattern.test(path.posix.basename(link.target)),
    ),
    ...absoluteLinks.filter(
      (link) =>
        ABSOLUTE_RECORD_LINK.test(link.url) && !PINNED_URL.test(link.url),
    ),
  ].sort((a, b) => a.start - b.start);
}

// The archive purge deleted these folders (DEBT-518), and the records' last
// asset folder, DEBT-414's, went on 2026-11-05. A live document reaches that
// history through the ledger's IDs or a URL pinned to a commit, never a path
// that a branch or a recreated file could answer. Only destinations are
// checked: a link, or a file path in a code span. Prose may name the folders.
const DELETED_FOLDERS = '(?:_archive|(?:bugs|debt|audits|records)/assets)';
const DELETED_FOLDER = new RegExp(`^docs/${DELETED_FOLDERS}/`);
const DELETED_FOLDER_IN_URL = new RegExp(`/docs/${DELETED_FOLDERS}/`);
// A path below a deleted folder. The folder's bare name, and a glob over it
// such as `docs/_archive/**`, are not destinations.
const DELETED_FILE =
  /(?<![\w-])docs\/(?:_archive\/|(?:bugs|debt|audits|records)\/assets\/)[\w.-]/g;
// What pins a path in a code span: a commit URL's revision, or `<commit>:` as
// `git show` takes it.
const PINNED_BEFORE =
  /(?:\/(?:blob|tree|raw)\/[0-9a-f]{40}\/|raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/[0-9a-f]{40}\/|\b[0-9a-f]{7,40}:)$/i;

function namesUnpinnedDeletedFile(text: string): boolean {
  return [...text.matchAll(DELETED_FILE)].some(
    (match) => !PINNED_BEFORE.test(text.slice(0, match.index)),
  );
}

export function archiveDestinations(
  file: string,
  contents: string,
): ArchiveDestination[] {
  return archiveDestinationsIn(file, scanMarkdown(file, contents));
}

function archiveDestinationsIn(
  file: string,
  { links, absoluteLinks, codeSpans }: MarkdownScan,
): ArchiveDestination[] {
  if (file === RECORDS.ledger) return [];
  return [
    ...links
      .filter((link) => DELETED_FOLDER.test(link.target))
      .map((link) => ({ file, line: link.line, reference: link.url })),
    ...absoluteLinks
      .filter(
        (link) =>
          DELETED_FOLDER_IN_URL.test(link.url) && !PINNED_URL.test(link.url),
      )
      .map((link) => ({ file, line: link.line, reference: link.url })),
    ...codeSpans
      .filter((span) => namesUnpinnedDeletedFile(span.value))
      .map((span) => ({ file, line: span.line, reference: span.value })),
  ].sort((a, b) => a.line - b.line);
}

export function auditDocumentation(
  files: ReadonlyMap<string, string>,
  exists: (file: string) => boolean,
): DocumentationAudit {
  const result = auditRecordLifecycle(files, exists);
  for (const [file, contents] of files) {
    const scan = scanMarkdown(file, contents);
    result.recordLinks.push(...recordLinksIn(file, scan));
    result.archiveDestinations.push(...archiveDestinationsIn(file, scan));
    result.brokenLive.push(...brokenLinksIn(scan, exists));
  }
  return result;
}

// Files .gitignore excludes, such as local backups of question drafts, are not
// repository documentation. Outside a Git work tree, nothing is excluded: git
// exits 128, and the audit reads every file, which is the stricter choice.
function gitIgnored(root: string, names: readonly string[]): string[] {
  if (names.length === 0) return [];
  // Outside a work tree nothing is excluded. Asking first also keeps
  // check-ignore from exiting before it reads a long list (EPIPE).
  const tree = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd: root,
    encoding: 'utf8',
  });
  if (tree.error) throw tree.error;
  if (tree.status !== 0) {
    if (/not a git repository/i.test(tree.stderr)) return [];
    throw new Error(
      `git rev-parse failed with status ${tree.status}: ${tree.stderr.trim()}`,
    );
  }
  const result = spawnSync('git', ['check-ignore', '--stdin', '-z'], {
    cwd: root,
    input: names.join('\0'),
    encoding: 'utf8',
  });
  // Exit 1 means nothing is ignored; any other failure must not pass as that.
  if (result.error) throw result.error;
  if (result.status === 1) return [];
  if (result.status !== 0)
    throw new Error(
      `git check-ignore failed with status ${result.status}: ${result.stderr.trim()}`,
    );
  return result.stdout.split('\0').filter(Boolean);
}

export function readDocumentationFiles(root: string): Map<string, string> {
  // Repository-authored documentation, not vendored skill packages or build
  // artifacts. Open records are direct children of the records folder; its
  // index, the ledger, assets, living guides and ADRs are not open records.
  const names = globSync(
    [
      'docs/**/*.md',
      '*.md',
      '.claude/**/*.md',
      '.github/**/*.md',
      'app/**/*.md',
      'components/**/*.md',
      'content/**/*.md',
      'tests/**/*.md',
      'src/**/*.md',
      'lib/**/*.md',
      'db/**/*.md',
      'scripts/**/*.md',
      '.agents/skills/README.md',
    ],
    { cwd: root },
  ).sort();
  for (const file of gitIgnored(root, names))
    names.splice(names.indexOf(file), 1);
  for (const file of [RECORDS.index, RECORDS.ledger]) {
    if (!names.includes(file))
      throw new Error(`Missing documentation records file: ${file}`);
  }
  return new Map(
    names.map((file) => [file, readFileSync(path.join(root, file), 'utf8')]),
  );
}

// macOS's glob also lists the files behind a linked folder, which Linux's does
// not, and Git refuses those paths ("beyond a symbolic link"). The link itself
// is reported, so a path under a linked folder in the records folder is skipped.
function behindRecordsLink(root: string, name: string): boolean {
  for (
    let folder = path.posix.dirname(name);
    folder.startsWith(`${RECORDS.directory}/`);
    folder = path.posix.dirname(folder)
  ) {
    if (lstatSync(path.join(root, folder)).isSymbolicLink()) return true;
  }
  return false;
}

// The records folder holds only Markdown: open records, the index and the
// ledger. The Markdown audit never reads an image or a JSON receipt, so this
// lists every other entry there that git does not ignore; each one is stray.
// `lstat` reports a link as itself, so a dangling link or a link to a folder
// is listed rather than failed on.
export function strayRecordsAssets(root: string): string[] {
  const names = globSync(`${RECORDS.directory}/**/*`, { cwd: root })
    .map((name) => name.split(path.sep).join('/'))
    .filter(
      (name) =>
        !name.endsWith('.md') &&
        !behindRecordsLink(root, name) &&
        !lstatSync(path.join(root, name)).isDirectory(),
    )
    .sort();
  const ignored = new Set(gitIgnored(root, names));
  return names.filter((name) => !ignored.has(name));
}

export function readDocumentation(root: string): DocumentationAudit {
  const result = auditDocumentation(readDocumentationFiles(root), (file) =>
    existsSync(path.resolve(root, file)),
  );
  result.strayRegisterFiles.push(...strayRecordsAssets(root));
  result.strayRegisterFiles.sort();
  return result;
}

export function runDocumentationCommand(
  root: string,
  report: (json: string) => void,
): number {
  const result = readDocumentation(root);
  report(JSON.stringify(result, null, 2));
  return DOCUMENTATION_BLOCKING_FINDINGS.some(
    (field) => result[field].length > 0,
  )
    ? 1
    : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = runDocumentationCommand(process.cwd(), console.log);
}
