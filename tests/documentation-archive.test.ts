import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  auditDocumentation,
  auditRecordLifecycle,
  brokenDocumentationLinks,
  DOCUMENTATION_BLOCKING_FINDINGS,
  type DocumentationAudit,
  RECORDS,
  readDocumentation,
  readDocumentationFiles,
  runDocumentationCommand,
} from '../scripts/records/documentation-archive';

function audit(files: Record<string, string>) {
  return auditDocumentation(new Map(Object.entries(files)), (file) =>
    Object.hasOwn(files, file),
  );
}

function runArchiveCommand(root: string) {
  return spawnSync(
    process.execPath,
    [
      '--import',
      import.meta.resolve('tsx'),
      path.resolve('scripts/records/documentation-archive.ts'),
    ],
    { cwd: root, encoding: 'utf8', timeout: 14_000 },
  );
}

describe('documentation archive convention', () => {
  it('does not accept an extra parent segment just because a file exists outside the repository', () => {
    expect(
      audit({
        'docs/guide.md': '[Outside](../../outside.md)',
        '../outside.md': '# Not published with this repository',
      }).brokenLive.map((link) => link.target),
    ).toEqual(['../outside.md']);
  });

  it.each(['Resolved', 'Archived', 'Implemented', 'Closed', 'Complete (MVP)'])(
    'rejects a live record with %s status',
    (status) => {
      expect(
        audit({
          'docs/records/bug-001-example.md': `# Example\n\n> **Status:** ${status}`,
        }).closedLive,
      ).toEqual(['docs/records/bug-001-example.md']);
    },
  );

  it('does not confuse active status with a historical resolution in its explanation', () => {
    expect(
      audit({
        'docs/records/debt-001-example.md':
          '# Example\n\n**Status:** Active — earlier work resolved; tail open.',
      }).closedLive,
    ).toEqual([]);
  });

  it('keeps a proposed record open when its explanation says it is not implemented', () => {
    expect(
      audit({
        'docs/records/debt-001-example.md':
          '# Example\n\n**Status:** Proposed — not implemented',
      }).closedLive,
    ).toEqual([]);
  });

  it.each([
    '**Status:** ✅ RESOLVED 2026-06-11 — shipped',
    '> **Status:** ✅ **Resolved**',
    '**Resolution State:** Fixed in PR #289',
    '**Status:** Completed',
    '**Status:** Fully Addressed',
  ])('rejects a live record with the existing metadata form %s', (metadata) => {
    expect(
      audit({ 'docs/records/debt-001-example.md': metadata }).closedLive,
    ).toEqual(['docs/records/debt-001-example.md']);
  });

  it('uses the current status rather than a later historical field', () => {
    expect(
      audit({
        'docs/records/debt-001-example.md':
          '**Status:** Open — earlier slice resolved\n\n**Resolution State:** Fixed previously',
      }).closedLive,
    ).toEqual([]);
  });

  // Every form a CommonMark code block can take, so the audit's fast path
  // for code-free metadata cannot skip one.
  it.each([
    ['a tilde fence', '~~~md\n**Status:** Resolved\n~~~'],
    ['an indented block', 'Intro.\n\n    **Status:** Resolved'],
    ['a tab-indented block', 'Intro.\n\n\t**Status:** Resolved'],
    ['an indented block inside a block quote', '>     **Status:** Resolved'],
  ])('fails closed when the first status field is %s', (_form, example) => {
    const file = 'docs/records/debt-001-example.md';
    expect(() => audit({ [file]: `${example}\n\n**Status:** Open` })).toThrow(
      `Status metadata inside a code example: ${file}`,
    );
  });

  it('fails closed when the first status field is a fenced example', () => {
    const file = 'docs/records/debt-001-example.md';
    expect(() =>
      audit({
        [file]: '```md\n**Status:** Resolved\n```\n\n**Status:** Open',
      }),
    ).toThrow(
      `Status metadata inside a code example: ${file}; put the record disposition before examples`,
    );
  });

  it('reads the status after an unrelated code block', () => {
    const file = 'docs/records/debt-001-example.md';
    expect(
      audit({
        [file]: '```ts\nconst example = true;\n```\n\n**Status:** Resolved',
      }).closedLive,
    ).toEqual([file]);
  });

  it('reports a missing register-row destination', () => {
    expect(
      audit({
        'docs/records/README.md':
          '| ID | Title |\n| --- | --- |\n| [BUG-001](./bug-001-missing.md) | Missing |',
      }).missingRowTargets,
    ).toEqual(['docs/records/README.md:3 -> docs/records/bug-001-missing.md']);
  });

  it('requires a live record to have a table row, not just a narrative mention', () => {
    expect(
      audit({
        'docs/records/debt-001-example.md': '# Example\n\n**Status:** Open',
        'docs/records/README.md':
          '[DEBT-001](./debt-001-example.md) was filed.',
      }).missingLiveRows,
    ).toEqual(['docs/records/debt-001-example.md']);
  });

  it("does not count another record's related-link cell as the live record's own row", () => {
    expect(
      audit({
        'docs/records/debt-044-open.md': '# Open\n\n**Status:** Open',
        'docs/records/debt-042-open.md': '# Open\n\n**Status:** Open',
        'docs/records/README.md':
          '## Waiting\n\n| ID | Notes |\n| --- | --- |\n| [DEBT-042](./debt-042-open.md) | Residual [DEBT-044](./debt-044-open.md) |',
      }).missingLiveRows,
    ).toEqual(['docs/records/debt-044-open.md']);
  });

  it('accepts a record row with a plain ID and its file linked in the title column', () => {
    expect(
      audit({
        'docs/records/debt-001-open.md': '# Open\n\n**Status:** Open',
        'docs/records/README.md':
          '| ID | Title |\n| --- | --- |\n| DEBT-001 | [Debt](./debt-001-open.md) |',
      }).missingLiveRows,
    ).toEqual([]);
  });

  it('finds inline, image and reference-style file links but not code or site routes', () => {
    const result = audit({
      'docs/guide.md': [
        '[Missing](./missing.md#heading)',
        '![Image](./missing.png)',
        '[Reference][target]',
        '',
        '[target]: <./missing reference.md>',
        '',
        '`[Code](./not-a-link.md)`',
        '```md',
        '[Example](./also-not-a-link.md)',
        '```',
        '[Privacy](/privacy)',
        '[External](https://example.com)',
        '[Anchor](#heading)',
      ].join('\n'),
    });
    expect(result.brokenLive.map((link) => link.url)).toEqual([
      './missing.md#heading',
      './missing.png',
      './missing reference.md',
    ]);
  });

  it.each(['<a href="./missing.md">Missing</a>', '<img src="./missing.png">'])(
    'rejects unsupported raw HTML link attributes: %s',
    (html) => {
      expect(() => audit({ 'docs/guide.md': html })).toThrow(
        'Unsupported HTML link attributes: docs/guide.md:1; use Markdown links or images',
      );
    },
  );

  it('reports malformed percent encoding even when a raw-path file exists', () => {
    const file = 'docs/guide.md';
    const result = audit({
      [file]: '[Malformed](./assets/100%.png)',
      'docs/assets/100%.png': 'asset',
    });
    expect(result.brokenLive).toEqual([
      expect.objectContaining({
        file,
        url: './assets/100%.png',
        invalidEncoding: true,
      }),
    ]);
  });

  it('reports malformed encoding in a register row instead of crashing', () => {
    expect(
      audit({
        'docs/records/README.md':
          '| ID | Title |\n| --- | --- |\n| [BUG-001](./bug-001-100%.md) | Malformed |',
        'docs/records/bug-001-100%.md': '# Open record',
      }).missingRowTargets,
    ).toEqual(['docs/records/README.md:3 -> docs/records/bug-001-100%.md']);
  });
});

describe('blocking documentation findings', () => {
  it('requires malformed ledger lines, invalid statuses and unreadable queue dates to block', () => {
    expect(DOCUMENTATION_BLOCKING_FINDINGS).toEqual(
      expect.arrayContaining([
        'malformedLedgerLines',
        'invalidStatus',
        'invalidQueueReview',
      ]),
    );
  });
});

describe('documentation archive command', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true });
  });

  function fixture(): string {
    const root = mkdtempSync(path.join(os.tmpdir(), 'documentation-archive-'));
    roots.push(root);
    return root;
  }

  // A records index names its weekly queue review on one line.
  const QUEUE_REVIEW = '**Queue review due:** 2026-10-19\n\n';
  const withQueueReview = (index: string) =>
    index.includes('**Queue review due:**') ? index : `${QUEUE_REVIEW}${index}`;

  function populate(root: string, files: Record<string, string>): void {
    files[RECORDS.index] = withQueueReview(
      files[RECORDS.index] ?? '# Records\n\n**Now** — fixture',
    );
    files[RECORDS.ledger] ??= '# Closed records';
    files['docs/business/README.md'] ??= '# Owner checklist';
    for (const [file, contents] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), contents);
    }
  }

  it('blocks the audit if the owner checklist is missing', () => {
    const root = fixture();
    populate(root, {});
    rmSync(path.join(root, 'docs/business/README.md'));
    expect(runDocumentationCommand(root, () => {})).toBe(1);
  });

  it.each([
    'Pay any tax due before the first sale.',
    'Paused due to counsel being away.',
    'Do the due diligence first.',
    'Do the due diligence first. See the 2027-01-12 notes.',
    'Is any tax due? See the 2027-01-12 notes.',
    'Ask “Is any tax due?” See the 2027-01-12 notes.',
    'Do the due diligence in the U.S. See the 2027-01-12 notes.',
    'Finish by 2027-01-12! Do the due diligence first.',
  ])('allows ordinary checklist substeps: %s', (step) => {
    const root = fixture();
    populate(root, {
      'docs/business/README.md': `- [ ] **Owner.** Check.\n  - ${step}`,
    });
    expect(runDocumentationCommand(root, () => {})).toBe(0);
    expect(readDocumentation(root).ownerChecks).toEqual([]);
  });

  it('keeps an undated lead when "may" follows a number in prose', () => {
    const root = fixture();
    populate(root, {
      'docs/business/README.md':
        '- [ ] **Owner · DEBT-502 · items 2 and 3 may need review.** Check.',
    });
    expect(runDocumentationCommand(root, () => {})).toBe(0);
    expect(readDocumentation(root).ownerChecks).toEqual([]);
  });

  it('validates a bold lead after extra space but ignores bold dates after body text', () => {
    const root = fixture();
    const file = 'docs/business/README.md';
    populate(root, {
      [file]: [
        '- [ ]  **Owner · BUG-385 · due 2027-02-30.** Check.',
        '- [ ]  **Owner · BUG-386.** A note about **due 2027-02-30** in the body.',
      ].join('\n'),
    });
    expect(readDocumentation(root).invalidOwnerChecks).toEqual([`${file}:1`]);
    expect(runDocumentationCommand(root, () => {})).toBe(1);
  });

  it.each([
    '- [ ] Owner · BUG-385. Check.',
    '- [ ] Owner · BUG-385 · due 2027-01-12. Check.',
    '- [ ] *Owner · BUG-385 · due 2027-01-12.* Check.',
    '- [ ] **Owner · BUG-385 ·** **due 2027-01-12.** Check.',
    '- [ ] **Owner · BUG-385** · **due 2027-01-12.** Check.',
    '- [ ] **Owner · BUG-385** — **due 2027-01-12.** Check.',
    '- [ ] **Owner · BUG-385**, **due 2027-01-12.** Check.',
    '- [ ] **Owner · BUG-385** | **due 2027-01-12.** Check.',
    '- [ ] **Owner · BUG-385** → **due 2027-01-12.** Check.',
    '- [ ] **Owner** · BUG-385 · due 2027-01-12. Check.',
  ])('requires one bold lead on each open checklist item: %s', (item) => {
    const root = fixture();
    const file = 'docs/business/README.md';
    populate(root, { [file]: `# Owner checklist\n\n${item}` });
    expect(readDocumentation(root).invalidOwnerChecks).toEqual([`${file}:3`]);
    expect(runDocumentationCommand(root, () => {})).toBe(1);
  });

  it.each([
    '- Pay the tax due 2027-01-12. Check.',
    '- Check U.S. taxes due 2027-01-12.',
    '- Owner · A.J. Smith · due 2027-01-12. Check.',
    '- [] Owner · A. J. Smith · due 2027-01-12. Check.',
    '- [] A.J. Smith · due 2027-01-12. Check.',
    '- Owner · Dr. A.J. Smith · due 2027-01-12. Check.',
    '- [] **Owner · BUG-385 · due 2027-01-12.** Check.',
    '- [o] **Owner · BUG-385 · due 2027-01-12.** Check.',
    '- [] **Owner · BUG-385 · 2027-01-12.** Check.',
    '- [] Owner · BUG-385 · 2027-01-12. Check.',
    '- [] Owner · Dr. Smith · due 2027-01-12. Check.',
    '- Owner · Dr. Smith · due 2027-01-12. Check.',
    '- [] Owner · BUG-385 · Jan. 12, 2027. Check.',
    '- [] **Owner · BUG-385** · **2027-01-12.** Check.',
    '- Owner · BUG-385 · 2027-01-12. Check.',
    '- BUG-385 2027-01-12. Check.',
    '- **Owner · BUG-385 · due 2027-01-12.** Check.',
    '- **Owner · BUG-385 · 2027-01-12.** Check.',
    '- Owner · BUG-385 · due 2027-01-12. Check.',
    '- *Owner · BUG-385 · due January 12, 2027.* Check.',
  ])('blocks a dated checklist lead missing a valid checkbox: %s', (item) => {
    const root = fixture();
    const file = 'docs/business/README.md';
    populate(root, { [file]: item });
    expect(readDocumentation(root).invalidOwnerChecks).toEqual([`${file}:1`]);
    expect(runDocumentationCommand(root, () => {})).toBe(1);
  });

  it.each([
    'due January 12, 2027',
    'due by Jan 12',
    'January 12, 2027',
    '12 January 2027',
    '12 May review',
    '12 may 2027',
    'January 12th, 2027',
    'Jan 12',
    '2027/01/12',
    '01/12/2027',
    'due 2027-01-12 and Jan 13',
    'due',
    'due by Jan 12 and due 2027-01-12',
    'due 2027-02-29',
    'due 2027-01-12-99',
    'due 2027-01-12.5',
    'due 2027-01-12/15',
    'due 2027-01-12 and due 2027-02-12',
    'due 2027-01-12 and 2027-02-12',
    'next 2026-12-30',
    '2027-01-12',
    'due 2027-1-2',
  ])('blocks an invalid date in an open checklist lead: %s', (date) => {
    const root = fixture();
    const file = 'docs/business/README.md';
    populate(root, {
      [file]: `# Owner checklist\n\n- [ ] **Owner · BUG-385 · ${date}.** Check.`,
    });
    expect(runDocumentationCommand(root, () => {})).toBe(1);
    expect(readDocumentation(root).invalidOwnerChecks).toEqual([`${file}:3`]);
  });

  it.each([
    [
      'closed live',
      'docs/records/debt-001-example.md',
      '**Status:** ✅ RESOLVED',
      '**Status:** Open',
    ],
    [
      'duplicate Now',
      'docs/records/README.md',
      '**Now** — A\n\n**Now** — B',
      '**Now** — A',
    ],
    ['missing Now', 'docs/records/README.md', '# Records', '**Now** — current'],
    [
      'a Latest changelog',
      'docs/records/README.md',
      '**Now** — A\n\n**Latest** — B',
      '**Now** — A',
    ],
    [
      'a Verifying record without a due date',
      'docs/records/debt-001-example.md',
      '**Status:** Verifying — production check',
      '**Status:** Verifying — production check; due 2026-10-19',
    ],
    [
      'a long status',
      'docs/records/debt-001-example.md',
      `**Status:** Open — ${'x'.repeat(200)}`,
      '**Status:** Open — short',
    ],
    [
      'a branch URL into the deleted archive',
      'docs/guides/example.md',
      '[Branch](https://github.com/o/r/blob/dev/docs/_archive/bugs/bug-001-x.md)',
      `[Pinned](https://github.com/o/r/blob/${'a'.repeat(40)}/docs/_archive/bugs/bug-001-x.md)`,
    ],
  ])(
    'fails the command solely for %s and passes after correction',
    (_kind, file, before, after) => {
      const root = fixture();
      const files: Record<string, string> = { [file]: before };
      if (file !== RECORDS.index) {
        files[RECORDS.index] =
          `**Now** — fixture, naming DEBT-001\n\n| ID | Title |\n| --- | --- |\n| [DEBT-001](${path.posix.relative('docs/records', file)}) | Example |`;
      }
      populate(root, files);
      const reports: DocumentationAudit[] = [];
      expect(
        runDocumentationCommand(root, (json) => reports.push(JSON.parse(json))),
      ).toBe(1);
      expect(reports[0]).toMatchObject({
        duplicates: [],
        missingLiveRows: [],
        missingRowTargets: [],
        brokenLive: [],
      });
      writeFileSync(
        path.join(root, file),
        file === RECORDS.index ? withQueueReview(after) : after,
      );
      expect(runDocumentationCommand(root, () => {})).toBe(0);
    },
  );

  it.each([
    [
      'malformedLedgerLines',
      RECORDS.ledger,
      '- BUG-001 · Example · Resolved · 2026-10-19 · docs/records/bug-001-example.md',
    ],
    ['invalidStatus', 'docs/records/bug-001-example.md', '**Status:** Pending'],
    [
      'invalidQueueReview',
      RECORDS.index,
      '**Now** — fixture\n\n**Queue review due:** tomorrow',
    ],
  ] as const)(
    'blocks a real %s finding independently',
    (field, file, contents) => {
      const root = fixture();
      const files: Record<string, string> = {
        [RECORDS.index]: '**Now** — fixture\n\n|ID|Title|\n|---|---|\n',
        [RECORDS.ledger]: '# Closed records',
      };
      if (field === 'invalidStatus')
        files[RECORDS.index] += '|[BUG-001](./bug-001-example.md)|Example|';
      files[file] = contents;
      populate(root, files);
      const result = readDocumentation(root);
      expect(result[field]).toHaveLength(1);
      for (const blocking of DOCUMENTATION_BLOCKING_FINDINGS) {
        if (blocking !== field) expect(result[blocking]).toEqual([]);
      }
      expect(runDocumentationCommand(root, () => {})).toBe(1);
    },
  );

  it('exits nonzero with a diagnostic for ambiguous fenced status metadata', () => {
    const root = fixture();
    populate(root, {
      'docs/records/debt-001-example.md':
        '```md\n**Status:** Resolved\n```\n\n**Status:** Open',
    });
    const child = runArchiveCommand(root);
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(child.stderr).toContain(
      'Status metadata inside a code example: docs/records/debt-001-example.md',
    );
  });

  it('reports malformed encoding as a failing CLI result without a crash or rewrite', () => {
    const root = fixture();
    const file = 'docs/guide.md';
    const original = '[Malformed](./assets/100%.png)';
    populate(root, { [file]: original });
    const child = runArchiveCommand(root);
    expect(child.error).toBeUndefined();
    expect(child.stderr).toBe('');
    expect(child.status).toBe(1);
    expect(JSON.parse(child.stdout).brokenLive).toEqual([
      expect.objectContaining({
        url: './assets/100%.png',
        invalidEncoding: true,
      }),
    ]);
    expect(readFileSync(path.join(root, file), 'utf8')).toBe(original);
  });

  it('fails closed if the documentation walk has no records index or ledger', () => {
    expect(() => readDocumentation(fixture())).toThrow(
      'Missing documentation records',
    );
  });

  it('exits nonzero for a broken live link', () => {
    const root = fixture();
    populate(root, {});
    writeFileSync(path.join(root, 'README.md'), '[Missing](./missing.md)');
    // Cover the same command body with real files and captured reporting.
    const reports: DocumentationAudit[] = [];
    expect(
      runDocumentationCommand(root, (report) =>
        reports.push(JSON.parse(report)),
      ),
    ).toBe(1);
    expect(reports[0]?.brokenLive).toHaveLength(1);
    writeFileSync(path.join(root, 'missing.md'), '# Repaired');
    expect(
      runDocumentationCommand(root, (report) =>
        reports.push(JSON.parse(report)),
      ),
    ).toBe(0);
    expect(reports[1]?.brokenLive).toEqual([]);
    writeFileSync(
      path.join(root, 'README.md'),
      '[Missing](./another-missing.md)',
    );
    const child = runArchiveCommand(root);
    expect(child.error).toBeUndefined();
    expect(JSON.parse(child.stdout).brokenLive).toHaveLength(1);
    expect(child.status).toBe(1);
  });
});

describe('repository documentation', () => {
  const files = readDocumentationFiles(process.cwd());
  const exists = (file: string) => existsSync(path.resolve(file));
  let result: DocumentationAudit;

  beforeAll(() => {
    result = auditRecordLifecycle(files, exists);
  });

  it('blocks every audit finding except scheduled dates and counts', () => {
    expect([...DOCUMENTATION_BLOCKING_FINDINGS].sort()).toEqual(
      Object.keys(result)
        .filter(
          (field) =>
            ![
              'scheduledOverdue',
              'scheduledFarFuture',
              'ownerChecks',
              'counts',
            ].includes(field),
        )
        .sort(),
    );
  });

  it('has no lifecycle blocker from the same categories as the command', () => {
    for (const field of DOCUMENTATION_BLOCKING_FINDINGS) {
      expect(result[field], field).toEqual([]);
    }
  });

  // Parse links one document per case: one all-document test can exceed the
  // test timeout under coverage. Record and archive links have separate
  // per-document cases in documentation-records.test.ts.
  it.each([...files.keys()])('resolves relative file links in %s', (file) => {
    expect(
      brokenDocumentationLinks(file, files.get(file) ?? '', exists),
    ).toEqual([]);
  });
});
