# BUG-410: The Feedback Form Hides Its Error, and Submit on a Small Phone

**Status:** Verifying — promotion remains; due 2027-01-12
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

When a feedback report could not be sent, the message that said so lay behind the open form. On a small phone the form was also taller than the screen and did not scroll, so its **Submit feedback** button could not be reached.

## Evidence

Found on 2027-01-01 by the independent review of BUG-409's fix, which saw the hidden message in a production build. A check of the form's size followed. Both faults are older than that fix. Measured in Chromium with the app's own styles:

| Screen | The form | **Submit feedback** | The message |
|---|---|---|---|
| 1100 × 800 | fits | on the screen | behind the blur around the form |
| 390 × 844 | fits | on the screen | behind the form |
| 390 × 664, the same phone with Safari's bars | 54 px cut off at the top and the bottom | on the screen; **Cancel** is cut off | behind the form |
| 375 × 553, an iPhone SE with Safari's bars | 109 px cut off at the top and the bottom | below the screen | behind the form |

`components/question/question-report-dialog.tsx` showed the failure as a toast, which goes away after 2.5 seconds. Toasts and dialogs share one layer, so an open dialog covers a toast (`docs/design-system/pattern-registry.md` § 14.1). The pricing dialog had the same fault (BUG-322). The two consent dialogs scroll when they are taller than the screen. This form never did.

## Impact

A learner whose report failed saw only that the form could be used again, and could think it was sent. On a small phone they could not send one at all. Answers, scores and ratings are not affected.

## Options

1. Show the failure in the form, as the pricing dialog does, and let the form scroll, as the consent dialogs do.
2. Raise toasts above dialogs. On a phone the toast would then cover the form's buttons, and it still goes away after 2.5 seconds.
3. Close the form when a report fails. The toast is then visible, but the learner has to open the form again to retry.

## Resolution (decided)

Option 1. The page keeps the failure with the report (BUG-409), and the form opens with it in view. On a reviewed question the form is open when a learner comes back. Elsewhere it is closed, as before, and shows the failure once they open it. It stays until they send the report again. A toast still tells a learner who is on another question by then, unless that question's form is open.

## Verification

- [x] `question-report-dialog.browser.spec.tsx`: the message is in the form and nowhere else, clears while the report is sent again, and waits for a learner who was away.
- [x] `question-report-dialog-phone.browser.spec.tsx` loads the app's styles on a 375 × 553 screen and shows the message and reaches the title and both buttons. Both tests failed first, and removing any part of the fix fails one.
- [ ] Verify promotion. Its check on the dev preview: fail a report with the network off, at desktop and phone size.

## Related

BUG-406 (a report with no details was always refused, with this hidden message).
