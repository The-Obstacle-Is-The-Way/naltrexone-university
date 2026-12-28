import { runTrialOfferSignerContract } from '@/tests/shared/trial-offer-signer-contract';
import { FakeTrialOfferSigner } from './fake-trial-offer-signer';

runTrialOfferSignerContract(
  'FakeTrialOfferSigner',
  () => new FakeTrialOfferSigner(),
);
