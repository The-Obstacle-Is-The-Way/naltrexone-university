import { runRenewalNoticeProviderReportContract } from '@/tests/shared/renewal-notice-provider-report-contract';
import { FakeRenewalNoticeDeliveryRepository } from './fake-renewal-notice-delivery-repository';
import { FakeSha256Hasher } from './fake-sha256-hasher';

runRenewalNoticeProviderReportContract(
  'FakeRenewalNoticeDeliveryRepository',
  async () => {
    const hasher = new FakeSha256Hasher();
    return {
      repository: new FakeRenewalNoticeDeliveryRepository(undefined, hasher),
      hasher,
    };
  },
);
