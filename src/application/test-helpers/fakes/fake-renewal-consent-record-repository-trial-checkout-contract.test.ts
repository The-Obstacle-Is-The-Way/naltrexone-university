import { runTrialCheckoutConsentContract } from '@/tests/shared/trial-checkout-consent-contract';
import { FakeRenewalConsentRecordRepository } from './fake-renewal-consent-record-repository';

runTrialCheckoutConsentContract('FakeRenewalConsentRecordRepository', () => ({
  async seed(createRecord) {
    const repository = new FakeRenewalConsentRecordRepository();
    const userId = crypto.randomUUID();
    await repository.save(createRecord(userId));
    return { repository, userId };
  },
}));
