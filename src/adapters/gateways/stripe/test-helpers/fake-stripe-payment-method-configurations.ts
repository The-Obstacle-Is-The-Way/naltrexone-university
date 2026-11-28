import { isDeepStrictEqual } from 'node:util';
import type {
  PaymentMethodConfigurationCreateParams,
  PaymentMethodConfigurationListParams,
  StripeClient,
  StripePaymentMethodConfiguration,
  StripeRequestOptions,
} from '@/src/adapters/shared/stripe-types';

type PaymentMethodConfigurations = StripeClient['paymentMethodConfigurations'];

type CreateCall = {
  params: PaymentMethodConfigurationCreateParams;
  options?: StripeRequestOptions | undefined;
};

type StoredConfiguration = StripePaymentMethodConfiguration &
  Record<string, unknown>;

export type SeededPaymentMethodConfiguration = {
  name: string;
  methodsOn: readonly string[];
  active?: boolean;
};

// Stripe writes one field per payment method on every configuration. The
// fake writes these, which include every method BUG-385 names; Stripe has
// more, and the adapter scans whatever fields it is given.
const MODELED_METHODS = [
  'card',
  'apple_pay',
  'google_pay',
  'link',
  'cashapp',
  'amazon_pay',
  'klarna',
] as const;

function clone(configuration: StoredConfiguration): StoredConfiguration {
  return structuredClone(configuration);
}

// Payment-method configurations as the portal adapter uses them (BUG-385):
// an idempotent create that saves its first response, and a cursor listing
// of the active ones. The shared Stripe contract proves both against TEST
// mode, and that a configuration created with only `card` on offers only
// cards.
export class FakeStripePaymentMethodConfigurations
  implements PaymentMethodConfigurations
{
  readonly createCalls: CreateCall[] = [];
  readonly listCalls: PaymentMethodConfigurationListParams[] = [];
  private readonly configurations: StoredConfiguration[] = [];
  private readonly savedByIdempotencyKey = new Map<
    string,
    {
      params: PaymentMethodConfigurationCreateParams;
      response: StoredConfiguration;
    }
  >();
  private methodsOnAtCreation: string[] = [];
  private sequence = 0;

  seed(input: SeededPaymentMethodConfiguration): string {
    return this.store({
      name: input.name,
      active: input.active ?? true,
      methodsOn: input.methodsOn,
    }).id;
  }

  // Models Stripe turning on methods a create did not ask for, which TEST
  // mode did not do on 2026-11-28; the adapter must then refuse the result.
  setMethodsOnAtCreation(types: readonly string[]): void {
    this.methodsOnAtCreation = [...types];
  }

  create = async (
    params: PaymentMethodConfigurationCreateParams,
    options?: StripeRequestOptions,
  ): Promise<StripePaymentMethodConfiguration> => {
    this.createCalls.push({
      params: structuredClone(params),
      ...(options ? { options: { ...options } } : {}),
    });
    const idempotencyKey = options?.idempotencyKey;
    const saved = idempotencyKey
      ? this.savedByIdempotencyKey.get(idempotencyKey)
      : undefined;
    if (saved) {
      if (!isDeepStrictEqual(saved.params, params)) {
        throw Object.assign(
          new Error(
            'Keys for idempotent requests can only be used with the same parameters they were first used with.',
          ),
          {
            type: 'StripeIdempotencyError',
            rawType: 'idempotency_error',
            statusCode: 400,
          },
        );
      }
      return clone(saved.response);
    }

    const configuration = this.store({
      name: params.name,
      active: true,
      methodsOn: ['card', ...this.methodsOnAtCreation],
    });
    if (idempotencyKey) {
      this.savedByIdempotencyKey.set(idempotencyKey, {
        params: structuredClone(params),
        response: clone(configuration),
      });
    }
    return clone(configuration);
  };

  list = async (params: PaymentMethodConfigurationListParams) => {
    this.listCalls.push({ ...params });
    const active = this.configurations.filter(
      (configuration) => configuration.active === params.active,
    );
    const start = params.starting_after
      ? active.findIndex(({ id }) => id === params.starting_after) + 1
      : 0;
    const data = active.slice(start, start + params.limit).map(clone);
    return { data, has_more: start + params.limit < active.length };
  };

  private store(input: {
    name: string;
    active: boolean;
    methodsOn: readonly string[];
  }): StoredConfiguration {
    this.sequence += 1;
    const methods = [...new Set([...MODELED_METHODS, ...input.methodsOn])];
    const configuration: StoredConfiguration = {
      id: `pmc_fake_${this.sequence}`,
      active: input.active,
      name: input.name,
      ...Object.fromEntries(
        methods.map((method) => [
          method,
          {
            display_preference: {
              value: input.methodsOn.includes(method) ? 'on' : 'off',
            },
          },
        ]),
      ),
    };
    this.configurations.push(configuration);
    return configuration;
  }
}
