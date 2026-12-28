# Policies

Commitments the owner adopted. A policy that records adoption or effective dates keeps them, and text the owner adopted keeps its links until the owner revises it ([ADR-023](../adr/adr-023-documentation-organisation.md) §3).

- [Privacy Policy](./legal/privacy-policy.md) and [Terms of Service](./legal/terms-of-service.md), published at `/privacy` and `/terms`. In `legal/consent-rulings/`, `f03-consent-ruling-data.json` holds the current paid checkout texts and `f19b-consent-ruling-data.json` the current trial and add-card texts, with `{trialEnd}` for the date. `lib/pricing-data.test.ts` checks the live copy against both. The trial and add-card texts in `f03` were used until F19b, and `f15-consent-ruling-data.json` holds a superseded proposal.
- [Information security program](./security/information-security-program.md), [incident response and breach notification](./security/incident-response-and-breach-notification.md), and the [support cancellation procedure](./security/support-cancellation-procedure.md).
- [Supply chain](./supply-chain.md): dependency, advisory and licence policy.
