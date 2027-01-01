# BUG-410: The Feedback Form Hides Its Error, and Submit on a Small Phone

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

When a feedback report could not be sent, the message that said so lay behind the open form. A learner who had left the page or closed the form by then got no message at all. On a small phone the form was also taller than the screen and did not scroll, so its **Submit feedback** button could not be reached. Its details field could also lose its label.

## Evidence

Found on 2027-01-01 by the independent review of BUG-409's fix, which saw the hidden message in a production build. A check of the form's size followed. Both faults are older than that fix. Measured in Chromium with the app's own styles:

| Screen | The form | **Submit feedback** | The message |
|---|---|---|---|
| 1100 × 800 | fits | on the screen | behind the blur around the form |
| 390 × 844 | fits | on the screen | behind the form |
| 390 × 664, the same phone with Safari's bars | 54 px cut off at the top and the bottom | on the screen; **Cancel** is cut off | behind the form |
| 375 × 553, an iPhone SE with Safari's bars | 109 px cut off at the top and the bottom | below the screen | behind the form |

`components/question/question-report-dialog.tsx` showed the failure as a toast, which goes away after 2.5 seconds. Toasts and dialogs share one layer, so an open dialog covers a toast (`docs/design-system/pattern-registry.md` § 14.1). The pricing dialog had the same fault (BUG-322). The two consent dialogs scroll when they are taller than the screen. This form never did.

The reviews of this fix found four more faults, all older than it:

- **No message after leaving.** A reply that came while the learner was on another page was dropped. In a session, in an exam's review and in Quick Practice the form is closed when they come back, so nothing said that the report had failed.
- **No message after closing the form.** If the learner pressed Escape before the reply, they heard nothing either way. Sending the same report again then stored it twice.
- **A lost label.** The details field had a fixed ID, and Next.js keeps a page the learner leaves in the document. With the form open on one reviewed question, going Back and opening it on another gave two fields with the same ID. The label then belonged to the hidden one: a click on it did nothing, and a screen reader found no name for the field on the screen.
- **A lost place on the keyboard.** The button is off while a report is being sent, which took the focus from it. After a failure it did not come back. Tab went round to the first category, not to the chosen one, where Space would change the choice.

They also found two faults in earlier versions of the fix, which were never released: both buttons were hidden on a phone, and then a category could have the focus without being in view.

## Impact

A learner whose report failed saw only that the form could be used again, and could think it was sent. So could one who had moved on. On a small phone they could not send one at all. Without the label, a learner who uses a screen reader was not told what the field is for. Answers, scores and ratings are not affected.

## Options

1. Show the failure in the form, as the pricing dialog does, and let the form's fields scroll while its messages and buttons stay in view.
2. Raise toasts above dialogs. On a phone the toast would then cover the form's buttons, and it still goes away after 2.5 seconds.
3. Close the form when a report fails. The toast is then visible, but the learner has to open the form again to retry.
4. Let the whole form scroll, as the consent dialogs do on purpose: their terms come before the buttons. In this form it hid both buttons on a 390 × 664 screen, and nothing showed that there was more.

## Resolution (decided)

Option 1. The page keeps the failure with the report (BUG-409), and the form shows it right above the buttons, like the message that asks for a category. It stays until the learner sends the report again. On a phone the two buttons are side by side, so that the details field shows below the categories. Each form gives its details field an ID of its own. A category that gets the focus comes into view with its whole card, Tab goes round to the chosen one, and a failure gives the focus back to **Submit feedback**.

A learner who does not see the form gets a toast instead: on another question, on another page, with the form closed, or while the page reads its question again. They may have sent another report since, so it says **Your earlier feedback wasn't sent**. Thanks are shown only when they cannot seem to be for something else. One limit stays. While another question's form is open, it covers the toast. The failed report waits in its own form.

Closing the form no longer drops a report that is being sent. Until the reply, the form shows that report and cannot send another. Then the learner hears whether it was sent, and a failed one keeps its text. Before, closing the form let them start a second report at once (BUG-302).

## Verification

- [x] `question-report-dialog.browser.spec.tsx`: the message is in the open form and nowhere else, and clears while the report is sent again. A learner who was away or had closed the form hears that it failed and finds their text. One who had closed it hears that it was sent. A report that is still being sent cannot be sent twice.
- [x] `leaving-a-page.browser.spec.tsx`: a reviewed question's failed report is announced on the next page.
- [x] `question-report-dialog-phone.browser.spec.tsx` loads the app's styles. At 390 × 664, 375 × 553 and 1366 × 650 the form opens with its title and both buttons in view. On the smallest, a failure and the chosen category are in view together, and the title and the details field can be reached. On the same phone on its side, Tab goes round to the chosen category and brings it into view. With no category chosen, the message and the first category are in view together. On a phone zoomed to 200%, both buttons are whole. While the form fades out after a stored report, a second press of **Submit feedback** asks for nothing.
- [x] `question-report-dialog.browser.spec.tsx`: the details field keeps its label while a hidden page has the form open, and a failure gives the focus back to the button. A failure that finds no form on the page is announced.
- [x] These tests failed first. Removing any part of the fix that changes what a learner can read or do fails one.
- [x] On the dev preview, with the connection lost, the message showed in the form above both buttons at 1245, 390 and 320 pixels wide, and the text stayed. Promoted on 2027-01-01 (#1937).

## Related

BUG-406 (a report with no details was always refused, with this hidden message).
