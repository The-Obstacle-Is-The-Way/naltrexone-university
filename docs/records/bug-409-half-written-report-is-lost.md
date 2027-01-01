# BUG-409: Leaving the Page Loses a Half-Written Report

**Status:** Resolved — fixed in #1936, verified on the dev preview and promoted in #1937
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

A learner who is writing under **Give feedback** and goes Back, then Forward, finds their reason and text gone. On a reviewed question the form opens again by itself, empty.

Corrected 2027-01-01 after an independent review of the built fix. A report stored while the learner was away came back looking unsent. A reply could speak over the form of another question. The form came back with the focus on the first reason, not the chosen one. A mouse's Back button pressed beside the form still dropped the text. All four are fixed.

## Evidence

Found on 2027-01-01 by the independent review of BUG-401's fix, in production builds of the question page before and after that fix. A Chromium test then did this on each page that has the form: open it, choose a reason, type some details, leave and come back. The first row was also checked on the real app, with Back and Forward.

| Page | After coming back |
|---|---|
| A reviewed question | The form is open and empty. |
| A tutor session | The form is closed and its text is gone. |
| An exam's review | The same. |
| Quick Practice | The same, and the page asks a new question. |

The form kept its text in the component that draws it (`components/question/question-report-dialog.tsx`), inside the row of buttons. Each page takes that row away while it reads its question or answer again on return, and the text went with it. Whether the form is open lived elsewhere, in the page (`use-practice-question-feedback.ts`), so it could outlive the text.

`leaving-a-page.browser.spec.tsx` noted that the form comes back blank, and did not treat it as a fault. `.claude/rules/frontend.md` says to keep what the learner was composing.

**A second fault had the same cause.** The button that sends the report is off while it is being sent, and that lived in the form too. A learner who sent a report from a review and came back before the reply found the form empty and ready to send. The reply then closed nothing and showed no thanks.

## Impact

The open form covers the page, so a learner gets here with the browser's own Back: a phone's Back button, a swipe, a key or a mouse's Back button. What they wrote to the editors is lost. Answers, scores and reports already sent are not affected.

## Options

1. Keep the whole report in the page: which answer it is about, the reason, the text and whether it is being sent. The form only draws it.
2. Keep the row of buttons on the page while it reads again. Each page would need its own change, and could show buttons for an answer it has not read yet.
3. Close the form when the learner leaves. That is tidy, and loses the text on every page.

## Resolution (decided)

Option 1, in `components/question/hooks/use-question-report.ts`. The page holds one report for each question.

- **A reviewed question** shows the form as the learner left it.
- **A tutor session** moves on to the next unanswered question when the learner returns, and an exam opens on its results. The form closes, and the text is there when they give feedback on that question again.
- **A report keeps the answer it was started on,** so a tutor report still names its attempt after the page has read the question again. Sending the same text twice is then one report, as before (the request key is tied to the answer and the text).
- **The reply belongs to the report, not to the form on screen.** It closes the form and thanks the learner when they are back in time. If it comes while they are away, a stored report is gone from the form, and a failed one waits there and is announced on the page they are on (BUG-410). Thanks are not shown over the form of another question, where they would seem to be for that one.
- **What a learner entered is theirs alone.** Next.js also keeps left pages through a sign-out, and its guide asks apps to reset them when the account changes. In the real app, a second learner who signed in from the same tab already found the first one's practice settings. With this fix alone they would have found the report too. So the signed-in layout is keyed by the learner (`app/(app)/app/layout.tsx`), and the second learner finds neither. The same learner keeps their work. Pages outside `/app` are not covered.

**What stays.**

- **Cancel**, Escape and a click outside the form still drop the text, unless the report is being sent (BUG-410).
- Loading the app again does too. That includes Back from a session the learner has just started, because **Start session** loads the whole app (`app/(app)/app/practice/client-navigation.ts`). A resumed session keeps the text.
- History and Bookmarks open the same review of a question, so text started from one is there from the other. A session's review of it has its own form, and so has each answer opened from the Dashboard. Opening one drops what was written in another, because a report is about one answer.
- Next.js keeps only the last two pages a learner left. Visiting a third drops the text.
- Quick Practice asks a new question on return, and its old one rarely comes back.

## Verification

- [x] Page tests type half a report, leave and return on a reviewed question, in a tutor session and in an exam's review. A fourth sends one and returns before the reply. All four failed first.
- [x] `tests/e2e/question-feedback.spec.ts` does it on the real app: open a question from Bookmarks, write, go Back and Forward, and send. It failed first. One-off runs also found the text again in a resumed tutor session and in an exam's review.
- [x] `question-report-dialog.browser.spec.tsx` now writes and sends with the real state behind the form. Removing any part of the fix fails at least one test.
- [x] `layout-shell.browser.spec.tsx` renders the layout for a learner, for the same learner again, and for another one. It failed first. A one-off run of the real app signed a second learner in from the same tab, with and without the key.
- [x] On the dev preview, half a report was still there after Back and Forward, and could be sent. Promoted on 2027-01-01 (#1937).

## Related

BUG-302 (a late reply must not close a newer report) and BUG-404 (controls that stuck after leaving a page).
