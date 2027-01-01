// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createTrialPaymentMethodSetupSession } from './billing-controller';
import { createBillingControllerDeps } from './test-helpers/billing-controller-deps';

// DEBT-414 F03b: the trial add-card offer carries the same separate renewal
// opt-in as checkout, and the disclosure version the learner was shown.
describe('createTrialPaymentMethodSetupSession consent', () => {
  const displayed = {
    termsShownTo: crypto.randomUUID(),
    expectedPlan: 'monthly',
    expectedDisclosureVersion: '2026-12-24',
    expectedTrialEndsAt: new Date('2027-01-02T03:04:05.000Z'),
  } as const;

  it.each([
    ['omitted', {}],
    ['not affirmative', { renewalOptIn: false }],
  ])(
    'returns VALIDATION_ERROR without a setup session when the renewal opt-in is %s',
    async (_case, optIn) => {
      const deps = createBillingControllerDeps();

      const result = await createTrialPaymentMethodSetupSession(
        // @ts-expect-error No case here opts in.
        { ...displayed, ...optIn },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { renewalOptIn: expect.any(Array) },
        },
      });
      expect(deps.createTrialPaymentMethodSetupSessionUseCase.inputs).toEqual(
        [],
      );
    },
  );

  it.each([
    // BUG-411: the use case refuses terms that someone else was shown.
    ['an omitted reader', 'termsShownTo', undefined],
    ['a reader that is not a user ID', 'termsShownTo', 'someone'],
    ['an omitted version', 'expectedDisclosureVersion', undefined],
    ['an omitted plan', 'expectedPlan', undefined],
    ['an invalid plan', 'expectedPlan', 'weekly'],
    ['a malformed version', 'expectedDisclosureVersion', 'latest'],
    // DEBT-414 F19b: the terms name the trial's end, so it is part of them.
    ['an omitted trial end', 'expectedTrialEndsAt', undefined],
    ['an invalid trial end', 'expectedTrialEndsAt', new Date('tomorrow')],
  ])(
    'returns VALIDATION_ERROR without a setup session for %s',
    async (_case, field, value) => {
      const deps = createBillingControllerDeps();

      const result = await createTrialPaymentMethodSetupSession(
        { ...displayed, renewalOptIn: true, [field]: value },
        deps,
      );

      expect(result).toMatchObject({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          fieldErrors: { [field]: expect.any(Array) },
        },
      });
      expect(deps.createTrialPaymentMethodSetupSessionUseCase.inputs).toEqual(
        [],
      );
    },
  );

  // #1183 review: as checkout does, a replayed key is scoped to the displayed
  // terms, so other terms cannot reuse a Session made for these and must pass
  // the use case's current-terms check.
  it.each([
    ['disclosure version', { expectedDisclosureVersion: '2026-12-25' }],
    ['plan', { expectedPlan: 'annual' as const }],
    ['reader', { termsShownTo: crypto.randomUUID() }],
    [
      'trial end',
      { expectedTrialEndsAt: new Date('2027-01-02T03:04:06.000Z') },
    ],
  ])(
    'does not replay a Session for a reused key with a different displayed %s',
    async (_case, changed) => {
      const deps = createBillingControllerDeps();
      const input = {
        ...displayed,
        idempotencyKey: crypto.randomUUID(),
        renewalOptIn: true as const,
      };

      await createTrialPaymentMethodSetupSession(input, deps);
      await createTrialPaymentMethodSetupSession(
        { ...input, ...changed },
        deps,
      );

      expect(
        deps.createTrialPaymentMethodSetupSessionUseCase.inputs,
      ).toMatchObject([displayed, { ...displayed, ...changed }]);
    },
  );

  it('withholds a cached setup URL once less than a minute remains', async () => {
    let now = new Date('2027-01-02T03:03:05.000Z');
    const deps = createBillingControllerDeps({ now: () => now });
    const input = {
      ...displayed,
      idempotencyKey: crypto.randomUUID(),
      renewalOptIn: true as const,
    };
    await expect(
      createTrialPaymentMethodSetupSession(input, deps),
    ).resolves.toMatchObject({
      ok: true,
      data: { url: 'https://stripe/setup' },
    });

    now = new Date('2027-01-02T03:03:05.001Z');
    await expect(
      createTrialPaymentMethodSetupSession(input, deps),
    ).resolves.toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' },
    });
    expect(
      deps.createTrialPaymentMethodSetupSessionUseCase.inputs,
    ).toHaveLength(1);
  });

  it('passes the displayed terms to the use case, which compares them with the current ones', async () => {
    const deps = createBillingControllerDeps();

    const result = await createTrialPaymentMethodSetupSession(
      { ...displayed, renewalOptIn: true },
      deps,
    );

    expect(result).toMatchObject({ ok: true });
    expect(
      deps.createTrialPaymentMethodSetupSessionUseCase.inputs,
    ).toMatchObject([displayed]);
  });
});
