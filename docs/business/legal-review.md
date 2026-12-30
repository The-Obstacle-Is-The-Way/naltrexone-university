# Renewal and launch questions for counsel and the tax adviser

**Non-lawyer research, not legal advice. No compliance claim.** Please return written answers for self-funded, reimbursed and institutional purchases. Identify any changes needed before acceptance or payment. The [owner checklist](./README.md) gives the deadlines.

**Offer.** Adults use this question bank for board preparation. The [Terms](../policies/legal/terms-of-service.md) promise seven free days without a card. With a payment method, service converts at trial end to $29 monthly or $199 annually until canceled. Otherwise the trial ends unpaid.

**Sources read 2026-12-23.** This review uses published texts and repository evidence. See the [US Code cutoff][currency] and [later classifications][tables]. Confirm intervening changes and buyer-specific coverage. Use [ADR-027’s state timing table](../adr/adr-027-free-trial-renewal-consent-and-notices.md#timing-refinement-39-days-approved-2026-10-19). Illinois’ statute page refused access. This review used [Midpage’s copy of 815 ILCS 601/10][mid] and the indexed [official amendment][ilpa].

## Q1 Does the buyer assent to renewal?

**Keep the separate renewal opt-in and Terms acceptance.** [ROSCA][rosca] requires conspicuous material terms before collecting billing information, express informed consent before charging and a simple way to stop. [FTC Act § 5][ftc5] prohibits unfair or deceptive practices. The Eighth Circuit [vacated the entire 2024 negative-option rule][custom] in July 2025. The FTC [restored the prior text][restore] in February 2026. [Part 425][425] covers prenotified merchandise selections (eCFR through December 21, 2026). The [March inquiry][anpr] imposed no new rule.

Apply [Wu][wu] to the screens for conspicuous notice and objective assent. Both [dialogs](../../components/consent-terms.tsx) start with an unchecked renewal box beside bold terms. Checkout also requires Terms acceptance. With valid evidence, the app queues a retainable acknowledgment and keeps consent through the later of three years from assent or one year after termination. Missing or unverified metadata, or an event from Stripe that never arrives, can still leave a subscription without that proof. The app alerts on both for the subscriptions it has stored. One of Stripe’s automatic retries may deliver a missing event. Otherwise a person must resend it within a limited time. Neither repairs metadata that was missing or wrong at checkout. If the proof cannot be recovered, may the subscription renew, or must we end or refund it? Test delivery and the annual contract against [Vermont’s bold text and separate opt-in rule][vt]. Check [California][ca] and [New York][ny] for proximity, consent and acknowledgment. Their special trial reminders start above 31 days and above one month respectively. [Illinois][ilpa] starts at 15 days.

[New York][nydef] and [California][cadef] test personal, family or household use. [Vermont][vtdef] reaches some business use and [Virginia][va] includes qualifying small businesses. [Colorado (1)(d)][co] states no purpose limit. For covered recurring debits check authenticated authorization and a copy under [Regulation E § 1005.10(b), (d)][rege]. A varying transfer may require ten days’ written notice of amount and date absent an applicable election. Ten days exceeds the free trial. Resolve this before a tax variation or restoring Link (off since 2026-11-28). Does “card” cover bank funding? Revise and test if necessary.

### F20 · Does Wisconsin require a signature?

**Possibly for annual business use.** [Wis. Stat. § 134.49][wi] covers specified end-user services for customers conducting business there. Check (1)(a)7’s personal-use and (1)(a)11’s termination exclusions. Stopping renewal may differ from ending a renewed term on a month’s notice. For renewals over one month, (2) requires a signed form or initials on a conspicuous contract page covering renewal, duration, increases, how to decline and the deadline date. Our opt-in omits the renewal deadline date and says nothing about price increases on renewal. If covered, supply and capture the signed form at contracting or renewal can be unenforceable. [Electronic signatures][wi15] can work if [both parties agree to transact electronically][wi13]. Does the checkbox evidence [intent to sign that form][wi11]? The (3) reminder requires both terms to exceed a year.

### Massachusetts notices

[940 CMR 38.03][ma] limits “Product” to personal, family or household use, including subscriptions. Professional study may fall outside. Confirm purpose and Massachusetts targeting or sale. Measure duration from acceptance to the cancellation deadline under [AG guidance, p. 8][mag]. Separate conversion from renewals under [§ 38.05][ma].

- **F19b and F19a · Which dates?** Before trial acceptance, (1) requires clear, conspicuous written costs, products, cancellation method and calendar dates for cancellation and incurring the obligation. F19b, built 2026-12-24, replaces relative timing in both dialogs with the exact end in UTC, Eastern and Pacific. The zone is a product choice. For periods over 31 days, (4) requires corresponding notice 5–30 calendar days before the cancellation deadline. Add a second window about 25 days before cancellation is due. Both builds are decided regardless of coverage.
- **F19c · Can a receipt suffice?** Yes, if it meets (6). For up to 31 days, give advance notice under (4) or disclose amount charged and cancellation instructions conspicuously at least as often as charged. Use a medium substantially like signup or a common one reasonably likely to be seen and understood. The 2026-11-24 receipt shows amount and a management link mentioning cancellation. Stripe’s editable address can diverge from the account. Verify routing, content, link and delivery on renewal or send our own.
- **F19d · Is email enough?** For longer terms, (5) permits a medium substantially like signup or a commonly used, reasonably effective one affirmatively preferred by the buyer. We email without recording channel choice. Confirm equivalence or record preference. [NY § 527-a(1)(f)–(g)][ny] calls for the selected channel for covered annual and change notices. Check [E-SIGN § 7001(c)][esign] consent, paper options and access demonstration for required writings.

## Q2 Does the clinical disclaimer invite reliance?

**Remove the ambiguity.** § 3 forbids patient-care use but says “verify anything you rely on clinically.” Could that imply clinical suitability? Assess the overall impression of screens and advertising under [FTC guidance][impression] and [NY GBL § 349][gbl]. Point to independent clinical sources.

## Q3 What survives the disclaimer and cap?

**Preserve promised service, refunds and mandatory remedies expressly.** §§ 7–10 promise unused-time refunds for discontinuance or termination without cause but limit warranties and cap recovery at the prior 12 months’ payments ($50 if nothing paid). Set an explicit floor for a former payer with zero in that window. Keep misconduct exceptions. [Part 60][cap], a gross-negligence case between sophisticated parties, distinguishes nominal recovery (it cites a $250 limit) from genuine limits. If goods rules reach this service, test [scope][ucc], [disclaimers][disclaim] and [remedies][remedy]. Counsel should set the amount.

## Q4 Can § 11 require New York and a 30-day wait?

**Keep a qualified forum and narrow the wait.** [Knight][knight] presumes validity subject to reasonableness. Preserve small claims and nonwaivable local remedies such as [California’s][clra]. [Executive Plaza][plaza] illustrates a condition defeating timely filing. Exempt urgent relief, agency complaints, mandatory procedures and protective filings. Confirm local limits without assuming tolling.

## Q5 Which changes need new assent? (F10)

**Limit § 7 to ordinary updates.** § 13 relies on continued use. [Douglas][douglas] rejects posting alone. For material subscription changes honor § 4’s email window before renewal (at least seven calendar and five business days, at most 30 days) with cancellation instructions. Check [California fee notices][ca]. [NY § 527-a][ny] allows a cancellation and prorated refund option for at least 14 days after an increase is charged. Our Terms choose prior affirmative consent instead. Keep prices frozen. [NC § 75-41][nc] requires changed terms in at least 12-point bold on the 15–45-day notice for covered renewals over 60 days. A combined notice must fit days 15–30 and the business-day minimum. Seek fresh assent for material reductions or new burdens pending advice.

## Q6 Can cancellation or deletion end paid access without refund? (F04, F16)

**No blanket nationwide answer.** Apply § 4’s period-end cancellation and no-refund default subject to mandatory remedies. Ask whether another renewal statute triggers [Minnesota’s exemption][mnex]. If covered, [§ 325G.59][mn] distinguishes automatic renewal from continuous service’s 31-day limit. Deletion ends access immediately. Verify the hosted warning, offer cancellation instead and confirm lost access, refund effects and retained records before deletion.

[Billing](../../app/(app)/app/billing/billing-content.tsx) offers **Cancel subscription** for direct review and confirmation in Stripe alongside **Manage in Stripe**. Assess that path under [Massachusetts (3)][ma] (same site), [Maryland (b)][md], [California (d)][ca], [Connecticut (e)][ct], [Colorado (2)(d)][co] and [Minnesota][mnterm] [§ 325G.60][mnbutton]. Preserve offline alternatives where buyers cannot or will not log in. **F04 · When does email count?** Keep [receipt dating and refunds of intervening renewals](../policies/security/support-cancellation-procedure.md). For locked-out trials with a card but no prior charge, support checks the card and add-card completion hour. Missing or disputed proof goes to the owner. Could that check or coordinator absence delay cancellation under [NY (1)(d)–(e)][ny]?

**F01, F07 · Missed deadline?** Escalate before charging. [North Carolina][nc] can invalidate renewal. [Vermont][vt] makes timely notice a condition of automatic renewal. [Delaware § 2735(c)][de] lets a covered buyer void a nonconforming renewal with unused balance due within 30 days. **F02 · Which monthly renewal?** Use the renewal extending service beyond each continuous twelve months under [Colorado (4)][co]. Confirm the trial anchor. Test [Connecticut (d)][ct] and [California (h)][ca] annual reminders for channel, product, frequency, amount and cancellation steps. Ask whether [Maryland (c)][md] also needs monthly notice.

## Q7 Is this software, information or instruction for sales tax?

**Software is a plausible classification. Get a written opinion now.** New York taxes [prewritten software][nytdef] including [remote use][software], and certain [information services][nyt]. Show the adviser § 5’s license, marketing, scored exams and progress tools. [Beeline][beeline] upheld a finding that licensed software was central ([leave denied][leave]). Compare taxable interactive software with answer analysis and saved progress in [TSB-A-09(2)S][mind] with untaxed courses without interactive testing in [20(18)S][course1] and instruction with graded exams, where software access was free, in [20(33)S][course2]. Which function predominates, and is the software license central or incidental to instruction? Each opinion binds only on its petitioner’s facts.

§ 4 promises tax display. [Checkout](../../src/adapters/gateways/stripe/stripe-checkout-sessions.ts) requests no automatic tax. Confirm user location, exemptions, [separate statement][taxshow] and collection before charging. Check earlier activity against [§ 1134][taxreg] now. Ordinarily, [apply at least 20 days before commencing business][register] and obtain authority before taxable sales.

[Wayfair][wayfair] removed the physical-presence prerequisite. Track physical and economic nexus, sourcing, classification and filings by state.

- **Washington.** Check [digital automated services][wasale], [education exclusions][wadig] and [collection][wacollect]. The [economic nexus threshold][wanexus] is more than $100,000 in Washington receipts in the current or prior calendar year.
- **Texas.** The [remote-seller safe harbor][texas] uses less than $500,000 in Texas sales, taxable and nontaxable, over the preceding 12 calendar months.

## Q8 What rights should we protect or register?

**Clear rights and document human authorship now.** The [license](../../LICENSE) reserves existing rights. Substantiate or qualify § 5’s ownership assertion. Check [signed transfers][transfer] and sources. AI agents wrote most of the code. The question workflow also addresses agents. Separate human expression, selection and arrangement from facts, methods and machine output under [§ 102][copy], [§ 103][comp] and [Thaler][thaler]. [Exclude more than minimal AI generation from registration claims][ai].

Register eligible text or compilation contributions promptly, ideally before paid launch. Check [publication][pub] independently of paid launch and ask how [one-work damages][works] affect a compilation. For [§ 412][damages] remedies, aim for [effective registration][eff] before infringement or, for infringement beginning after publication, within three months of first publication. For US works one generally must [wait for registration][fourth] before suing. After a proper filing and refusal, [§ 411(a)][suit] allows suit with notice and a copy of the complaint served on the Register. [Search for similar marks][marks] and assess [descriptiveness and confusion][tm]. File for Addiction Boards if distinctive and clear.

## Privacy and breach notice

Compare the [Privacy Policy](../policies/legal/privacy-policy.md) with actual providers and practices. [Web Analytics](../../components/marketing/web-analytics.tsx) filters to four public pages and removes query strings and fragments. A production check on 2026-12-23 saw one view sent, no query string and no cookie (DEBT-512). Confirm the timing of the footer notice and any choice required before collection. Check [California posting][caloppa] separately from [CCPA thresholds][ccpa], [year-specific adjustments][cpi] and [collection notice][collection]. Confirm [Rhode Island controller designation][ri]. Free-text feedback is linked to accounts. Assess unsolicited data and warnings under [Connecticut’s sensitive-data trigger][cttrigger] and [Washington health inferences][wahealth], [notice][wahnotice] and [consent][wahconsent]. Ask whether study topics alone could reveal a health condition or status. Check [HIPAA roles][hipaa] and [FTC personal health record coverage][phr].

Exercise the [security program](../policies/security/information-security-program.md) and [incident procedure](../policies/security/incident-response-and-breach-notification.md). Under [NY safeguards][shield] and [breach law][breach], assess access and acquisition of covered computerized private information. Notify affected residents promptly within 30 days of discovery subject to lawful delay, and report to required agencies. Direct electronic notice needs voluntary express consent and a log. Map residences immediately. [California][cabreach] has its own 30-day rule, exceptions and sample filing for over 500 residents within 15 days of consumer notice.

## Marketing email

Stay transactional. Verify specimens. [CAN-SPAM][spam] and [Part 316][spamrule] test mixed messages by subject and placement of transactional content. Use accurate headers and subjects. For commercial mail identify ads unless excepted, display a valid postal address, keep a simple opt-out working 30 days, honor requests within ten business days and [monitor senders][spamguide]. Apply [all five prerequisites](./README.md#before-any-marketing-email).

## Accessibility

Ask whether self-study is a course related to certification under [§ 12189][ada] and [§ 36.309][courses]. Compare [DOJ’s test-prep settlement][tprep]. Exam mode fixes 72 seconds per question. Untimed tutor mode changes feedback. Review adjustments, equivalent alternatives, aids and private requests. Assess web coverage separately. Use [DOJ guidance][doj] and [WCAG 2.2 AA][wcag] as testing targets across practice, keyboard, screen readers, billing and hosted pages.

[currency]: https://uscode.house.gov/currency.html "Read 2026-12-23"
[tables]: https://uscode.house.gov/classification/tbl119pl_2nd.html "Read 2026-12-23"
[ilpa]: https://www.ilga.gov/Documents/Legislation/PublicActs/103/PDF/103-0919.pdf#page=2 "Read 2026-12-23"
[mid]: https://app.midpage.ai/laws/il-statutes/business_and_employment/ch815/act601/s10-6f5589 "Read 2026-12-23"
[ca]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=17602. "Read 2026-12-23"
[rosca]: https://uscode.house.gov/us/usc/t15/s8403/ "Read 2026-12-23"
[ftc5]: https://uscode.house.gov/us/usc/t15/s45/ "Read 2026-12-23"
[custom]: https://ecf.ca8.uscourts.gov/opndir/25/07/243137P.pdf "Read 2026-12-23"
[restore]: https://www.govinfo.gov/content/pkg/FR-2026-02-12/html/2026-02866.htm "Read 2026-12-23"
[425]: https://www.ecfr.gov/current/title-16/chapter-I/subchapter-D/part-425 "Read 2026-12-23"
[anpr]: https://www.ftc.gov/legal-library/browse/rules/negative-option-rule "Read 2026-12-23"
[wu]: https://www.nycourts.gov/reporter/3dseries/2024/2024_05869.htm "Read 2026-12-23"
[vt]: https://legislature.vermont.gov/statutes/section/09/063/02454a "Read 2026-12-23"
[ny]: https://www.nysenate.gov/legislation/laws/GBS/527-A "Read 2026-12-23"
[nydef]: https://www.nysenate.gov/legislation/laws/GBS/527 "Read 2026-12-23"
[cadef]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=17601. "Read 2026-12-23"
[vtdef]: https://legislature.vermont.gov/statutes/section/09/063/02451a "Read 2026-12-23"
[va]: https://law.lis.virginia.gov/vacodefull/title59.1/chapter17.8/ "Read 2026-12-23"
[rege]: https://www.ecfr.gov/current/title-12/chapter-X/part-1005/subpart-A/section-1005.10 "Read 2026-12-23"
[wi11]: https://docs.legis.wisconsin.gov/statutes/statutes/137/11 "Read 2026-12-23"
[wi13]: https://docs.legis.wisconsin.gov/statutes/statutes/137/13 "Read 2026-12-23"
[wi15]: https://docs.legis.wisconsin.gov/statutes/statutes/137/15 "Read 2026-12-23"
[wi]: https://docs.legis.wisconsin.gov/statutes/statutes/134/49 "Read 2026-12-23"
[ma]: https://www.mass.gov/doc/940-cmr-38-unfair-and-deceptive-fees/download "Read 2026-12-23"
[mag]: https://www.mass.gov/doc/guidance-with-respect-to-unfair-and-deceptive-fees-2026123/download "Read 2026-12-23"
[esign]: https://uscode.house.gov/us/usc/t15/s7001/ "Read 2026-12-23"
[impression]: https://www.ftc.gov/business-guidance/resources/health-products-compliance-guidance "Read 2026-12-23"
[gbl]: https://www.nysenate.gov/legislation/laws/GBS/349 "Read 2026-12-23"
[cap]: https://www.nycourts.gov/reporter/3dseries/2020/2020_07687.htm "Read 2026-12-23"
[ucc]: https://www.nysenate.gov/legislation/laws/UCC/2-102 "Read 2026-12-23"
[disclaim]: https://www.nysenate.gov/legislation/laws/UCC/2-316 "Read 2026-12-23"
[remedy]: https://www.nysenate.gov/legislation/laws/UCC/2-719 "Read 2026-12-23"
[knight]: https://www.nycourts.gov/reporter/3dseries/2024/2024_05870.htm "Read 2026-12-23"
[clra]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1751. "Read 2026-12-23"
[plaza]: https://www.nycourts.gov/reporter/3dseries/2014/2014_00898.htm "Read 2026-12-23"
[douglas]: https://cdn.ca9.uscourts.gov/datastore/opinions/2007/07/18/0675424.pdf "Read 2026-12-23"
[nc]: https://www.ncleg.gov/EnactedLegislation/Statutes/HTML/BySection/Chapter_75/GS_75-41.html "Read 2026-12-23"
[mnex]: https://www.revisor.mn.gov/statutes/cite/325G.62 "Read 2026-12-23"
[mn]: https://www.revisor.mn.gov/statutes/cite/325G.59 "Read 2026-12-23"
[md]: https://mgaleg.maryland.gov/2026RS/Statute_Web/gcl/14-1329.pdf "Read 2026-12-23"
[ct]: https://www.cga.ct.gov/2026/sup/chap_742d.htm "Read 2026-12-23"
[co]: https://olls.info/crs/crs2026-title-06.htm "Read 2026-12-23"
[mnterm]: https://www.revisor.mn.gov/statutes/cite/325G.57 "Read 2026-12-23"
[mnbutton]: https://www.revisor.mn.gov/statutes/cite/325G.60 "Read 2026-12-23"
[de]: https://delcode.delaware.gov/title6/c027/sc04/index.html "Read 2026-12-23"
[nytdef]: https://www.nysenate.gov/legislation/laws/TAX/1101 "Read 2026-12-23"
[software]: https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/computer_software.htm "Read 2026-12-23"
[nyt]: https://www.nysenate.gov/legislation/laws/TAX/1105 "Read 2026-12-23"
[beeline]: https://www.nycourts.gov/reporter/3dseries/2026/2026_00175.htm "Read 2026-12-23"
[leave]: https://www.nycourts.gov/CTAPPs/Decisions/2026/Sep26/DecisionList092426.pdf "Read 2026-12-23"
[mind]: https://www.tax.ny.gov/pdf/advisory_opinions/sales/a09_2s.pdf "Read 2026-12-23"
[course1]: https://www.tax.ny.gov/pdf/advisory_opinions/sales/a20-18s.pdf "Read 2026-12-23"
[course2]: https://www.tax.ny.gov/pdf/advisory_opinions/sales/a20-33s.pdf "Read 2026-12-23"
[taxshow]: https://www.nysenate.gov/legislation/laws/TAX/1132 "Read 2026-12-23"
[taxreg]: https://www.nysenate.gov/legislation/laws/TAX/1134 "Read 2026-12-23"
[register]: https://www.tax.ny.gov/pubs_and_bulls/tg_bulletins/st/how_to_register_for_nys_sales_tax.htm "Read 2026-12-23"
[wayfair]: https://www.supremecourt.gov/opinions/17pdf/585us1r58_pok0.pdf "Read 2026-12-23"
[wasale]: https://app.leg.wa.gov/RCW/default.aspx?cite=82.04.050 "Read 2026-12-23"
[wadig]: https://app.leg.wa.gov/RCW/default.aspx?cite=82.04.192 "Read 2026-12-23"
[wanexus]: https://app.leg.wa.gov/RCW/default.aspx?cite=82.04.067 "Read 2026-12-23"
[wacollect]: https://app.leg.wa.gov/RCW/default.aspx?cite=82.08.052 "Read 2026-12-23"
[texas]: https://comptroller.texas.gov/taxes/sales/remote-sellers-marketplace-faq.php "Read 2026-12-23"
[transfer]: https://uscode.house.gov/us/usc/t17/s204/ "Read 2026-12-23"
[copy]: https://uscode.house.gov/us/usc/t17/s102/ "Read 2026-12-23"
[comp]: https://uscode.house.gov/us/usc/t17/s103/ "Read 2026-12-23"
[thaler]: https://www.govinfo.gov/content/pkg/USCOURTS-caDC-23-05233/pdf/USCOURTS-caDC-23-05233-0.pdf "Read 2026-12-23"
[ai]: https://www.copyright.gov/ai/ai_policy_guidance.pdf "Read 2026-12-23"
[pub]: https://uscode.house.gov/us/usc/t17/s101/ "Read 2026-12-23"
[works]: https://uscode.house.gov/us/usc/t17/s504/ "Read 2026-12-23"
[damages]: https://uscode.house.gov/us/usc/t17/s412/ "Read 2026-12-23"
[eff]: https://uscode.house.gov/us/usc/t17/s410/ "Read 2026-12-23"
[suit]: https://uscode.house.gov/us/usc/t17/s411/ "Read 2026-12-23"
[fourth]: https://www.supremecourt.gov/opinions/18pdf/17-571_e29f.pdf "Read 2026-12-23"
[marks]: https://www.uspto.gov/trademarks/basics/why-search-similar-trademarks "Read 2026-12-23"
[tm]: https://uscode.house.gov/us/usc/t15/s1052/ "Read 2026-12-23"
[caloppa]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=BPC&sectionNum=22575. "Read 2026-12-23"
[ccpa]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.140. "Read 2026-12-23"
[cpi]: https://cppa.ca.gov/regulations/cpi_adjustment.html "Read 2026-12-23"
[collection]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.100. "Read 2026-12-23"
[ri]: https://webserver.rilegislature.gov/Statutes/TITLE6/6-48.1/6-48.1-3.htm "Read 2026-12-23"
[cttrigger]: https://cga.ct.gov/2026/sup/chap_743jj.htm "Read 2026-12-23"
[wahealth]: https://app.leg.wa.gov/RCW/default.aspx?cite=19.373.010 "Read 2026-12-23"
[wahnotice]: https://app.leg.wa.gov/RCW/default.aspx?cite=19.373.020 "Read 2026-12-23"
[wahconsent]: https://app.leg.wa.gov/RCW/default.aspx?cite=19.373.030 "Read 2026-12-23"
[hipaa]: https://www.hhs.gov/hipaa/for-professionals/covered-entities/index.html "Read 2026-12-23"
[phr]: https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-318 "Read 2026-12-23"
[shield]: https://www.nysenate.gov/legislation/laws/GBS/899-BB "Read 2026-12-23"
[breach]: https://www.nysenate.gov/legislation/laws/GBS/899-AA "Read 2026-12-23"
[cabreach]: https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=CIV&sectionNum=1798.82. "Read 2026-12-23"
[spam]: https://uscode.house.gov/us/usc/t15/s7704/ "Read 2026-12-23"
[spamrule]: https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-316 "Read 2026-12-23"
[spamguide]: https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business "Read 2026-12-23"
[ada]: https://uscode.house.gov/us/usc/t42/s12189/ "Read 2026-12-23"
[courses]: https://www.ecfr.gov/current/title-28/chapter-I/part-36/subpart-C/section-36.309 "Read 2026-12-23"
[tprep]: https://archive.ada.gov/ttp_sa.html "Read 2026-12-23"
[doj]: https://www.ada.gov/resources/web-guidance/ "Read 2026-12-23"
[wcag]: https://www.w3.org/TR/WCAG22/ "Read 2026-12-23"

## What the evidence shows

“Met” is limited to the stated behavior. “Gap” identifies missing work or evidence. “Unknown” needs a decision or verification.

| Obligation or control | Assessment | Follow-up |
|---|---|---|
| Display renewal terms and require separate opt-in | Met | Q1 enforceability open |
| Retain valid consent and queue acknowledgment | Met | Verify delivery in DEBT-414 F21 |
| Detect a stored subscription without consent evidence | Met | Daily check (DEBT-552), which cannot see a Stripe subscription the app never stored |
| Respond when that evidence cannot be recovered | Unknown | Q1, owner with counsel |
| Debit authority and signed business disclosures | Unknown | Q1, F20 |
| Show a trial’s exact end before acceptance | Met | Q1 coverage open |
| Second annual notice | Gap | DEBT-414 F19a |
| Schedule annual and crossing-renewal reminders | Met | Confirm F02 and Maryland scope |
| Verified address and production delivery evidence | Gap | DEBT-502, DEBT-511, DEBT-414 F21 |
| Per-charge notice and medium | Unknown | F19c, F19d |
| Direct online cancellation from Billing | Met | Q6, hosted equivalence open |
| Locked-out card trial with no charge history | Unknown | F04, test the new procedure and review delay |
| Refunds, missed notices and deletion warning | Unknown | Q6, F16 |
| Disclaimer, warranties, cap and forum | Unknown | Q2–Q4 |
| Notice and assent for changes | Gap | Q5, DEBT-414 Waiting, prices frozen |
| Taxability and registration | Unknown | Q7 by jurisdiction |
| Tax display and collection if required | Gap | DEBT-550 |
| Authorship, source rights and marks | Unknown | Q8 |
| Privacy coverage and notice | Unknown | F14 and provider review |
| Breach channel and incident stores | Gap | F09, F12 |
| Template classification and marketing prerequisites | Gap | F08, #772, transactional only |
| Keyboard focus and announcement after removing a bookmark | Met | Broader accessibility testing open |
| Exam time adjustment | Gap | DEBT-551 |
| Course coverage and other accommodations | Unknown | Counsel and accessibility testing |
