# BUG-413: The Sign-Out Button Sticks After One Use

**Status:** Verifying — promotion remains; due 2027-01-15
**Priority:** P4
**Date:** 2027-01-01

---

## Summary

On the page that says a purchase belongs to another account, **Sign out** works once. Someone who comes back to that page on a wrong account again finds the button disabled, reading "Signing out…".

## Evidence

Found on 2027-01-01 by the independent review of BUG-411's fix, in a production build (real pages, over fakes).

1. Someone pays on one account and returns to `/checkout/success` signed in to another. They press **Sign out**, which opens the sign-in page.
2. They press the browser's Back button, which asks them to sign in again and then returns them to that page.
3. They sign in to a wrong account once more, the same one or another. The button still reads "Signing out…" and stays disabled.

`AccountSignOutButton` says it is signing out until Clerk's sign-out fails, and nothing cleared that when the sign-out worked. Next.js keeps the last two pages a person left, with their state, and shows the same one again. BUG-404 fixed this for the controls inside the app that save or send something. This button is outside it.

## Impact

The page has no account menu, so this button is its only way to sign out (DEBT-501 item 5). Loading the page again clears it, and **Contact support** still works.

## Options

1. Clear the state when Clerk's sign-out ends. That is normally once the sign-in page is open. The button comes back sooner if it was pressed before Clerk's script had loaded, or if Clerk leaves through its own address, as its source does in Safari. Pressing it again then is harmless.
2. Key the page by the person. Someone who signs in to the same wrong account again would still find it stuck.

## Resolution (decided)

Option 1. One thing stays as it is: if a sign-out fails here and the person then signs out in another tab, the next person on a wrong account who opens this page still reads "Sign-out did not finish." The button works.

## Verification

- [x] `components/account-sign-out-button.browser.spec.tsx` signs out, leaves the page and opens it again, with the sign-out ending before and after that. Both failed first.
- [x] Steps 1 to 3 in a production build with the fix, with the same wrong account twice and with two different ones: the button works each time.
- [ ] Before promotion, repeat steps 1 to 3 on the dev preview with two test accounts; the gated Billing & Entitlement procedure opens this page, but never on a wrong account. Then verify promotion.

## Related

BUG-404 and BUG-411.
