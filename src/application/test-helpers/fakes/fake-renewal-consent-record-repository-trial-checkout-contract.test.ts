import { runTrialCheckoutConsentContract } from '@/tests/shared/trial-checkout-consent-contract';
import { FakeRenewalConsentRecordRepository } from './fake-renewal-consent-record-repository';

runTrialCheckoutConsentContract('FakeRenewalConsentRecordRepository', () => ({
  async seed(createRecord) {
    const repository = new FakeRenewalConsentRecordRepository();
    await repository.save(createRecord(crypto.randomUUID()));
    return repository;
  },
}));
