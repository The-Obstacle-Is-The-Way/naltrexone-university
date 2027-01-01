# BUG-410: The Feedback Form Hides Its Error, and Submit on a Small Phone

**Status:** Verifying — promotion remains; due 2027-01-12
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

When a feedback report could not be sent, the message that said so lay behind the open form. On a small phone the form was also taller than the screen and did not scroll, so its **Submit feedback** button could not be reached. Its details field could also lose its label.

## Evidence

Found on 2027-01-01 by the independent review of BUG-409's fix, which saw the hidden message in a production build. A check of the form's size followed. Both faults are older than that fix. Measured in Chromium with the app's own styles:

| Screen | The form | **Submit feedback** | The message |
|---|---|---|---|
| 1100 × 800 | fits | on the screen | behind the blur around the form |
| 390 × 844 | fits | on the screen | behind the form |
| 390 × 664, the same phone with Safari's bars | 54 px cut off at the top and the bottom | on the screen; **Cancel** is cut off | behind the form |
| 375 × 553, an iPhone SE with Safari's bars | 109 px cut off at the top and the bottom | below the screen | behind the form |

`components/question/question-report-dialog.tsx` showed the failure as a toast, which goes away after 2.5 seconds. Toasts and dialogs share one layer, so an open dialog covers a toast (`docs/design-system/pattern-registry.md` § 14.1). The pricing dialog had the same fault (BUG-322). The two consent dialogs scroll when they are taller than the screen. This form never did.

The same review found the lost label. The details field had a fixed ID, and Next.js keeps a page the learner leaves in the document. With the form open on one reviewed question, going Back and opening it on another gave two fields with the same ID. The label then belonged to the hidden one: a click on it did nothing, and a screen reader found no name for the field on the screen.

## Impact

A learner whose report failed saw only that the form could be used again, and could think it was sent. On a small phone they could not send one at all. Without the label, a learner who uses a screen reader was not told what the field is for. Answers, scores and ratings are not affected.

## Options

1. Show the failure in the form, as the pricing dialog does, and let the form's fields scroll while its messages and buttons stay in view.
2. Raise toasts above dialogs. On a phone the toast would then cover the form's buttons, and it still goes away after 2.5 seconds.
3. Close the form when a report fails. The toast is then visible, but the learner has to open the form again to retry.
4. Let the whole form scroll, as the consent dialogs do on purpose: their terms come before the buttons. In this form it hid both buttons on a 390 × 664 screen, and nothing showed that there was more.

## Resolution (decided)

Option 1. The page keeps the failure with the report (BUG-409). On a reviewed question the form is open when a learner comes back. Elsewhere it is closed, as before, and shows the failure once they open it. It stays until they send the report again. A toast still tells a learner who is on another question by then, unless that question's form is open.

The message is right above the buttons, and so is the one that asks for a category. On a phone the two buttons are side by side, so that the details field shows below the categories. Each form gives its details field an ID of its own.

## Verification

- [x] `question-report-dialog.browser.spec.tsx`: the message is in the form and nowhere else, clears while the report is sent again, and waits for a learner who was away.
- [x] `question-report-dialog-phone.browser.spec.tsx` loads the app's styles. At 390 × 664, 375 × 553 and 1366 × 650 the form opens with its title and both buttons in view. On the smallest, a failure and the chosen category are in view together, and the title and the details field can be reached.
- [x] `question-report-dialog.browser.spec.tsx`: the details field keeps its label while a hidden page has the form open.
- [x] These tests failed first, and removing any part of the fix fails one.
- [ ] Verify promotion. Its check on the dev preview: fail a report with the network off, at desktop and phone size.

## Related

BUG-406 (a report with no details was always refused, with this hidden message).
