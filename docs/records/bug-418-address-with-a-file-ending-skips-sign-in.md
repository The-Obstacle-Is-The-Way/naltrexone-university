# BUG-418: An Address With a File Ending Skips the Sign-In Check

**Status:** Verifying — promotion remains; due 2027-01-15
**Priority:** P4
**Date:** 2027-01-02

---

## Summary

The app checks who is signed in before every page, but not at an address that looks like a file, such as one that ends in `.png`. The pages for one question and for one session take an address with any ending. At such an address they failed, where they should have asked the visitor to sign in.

## Evidence

An idea from the independent review of DEBT-559's alerts on 2027-01-02, then tried on a production build without signing in.

1. `/app/questions/x.png` and `/app/practice/x.png` show "Something went wrong" and an error ID. `/app/questions/x` opens the sign-in page.
2. A request that a page would send gets "Internal error" when it goes to such an address, and the log calls it a fault of our own.

The `matcher` in `proxy.ts` leaves out every address with a file ending, so that a picture or a style costs no check. Where the proxy has not run, Clerk refuses to say who is signed in. So nothing private was shown, and a signed-in learner would meet the same error. The sign-in and sign-up pages also take any ending. They work without the check.

Production's log from the 30 days to 2027-01-02 has no such error.

## Impact

Someone with a mistyped or a made-up address reads that something went wrong. With DEBT-559's alerts, the owner would also get an email about a fault that is none.

## Options

1. Name the folders whose pages take any ending in the `matcher`, so that the check always runs there.
2. Stop leaving out file endings. Then the check, with its redirect, also runs for every missing picture that a scanner asks for.
3. Refuse such an address in each page. A new page could forget it.

## Resolution (decided)

Option 1, with a test that reads the pages from `app/`. A new folder whose pages take any ending fails it until it is named.

## Verification

- [x] `tests/proxy-page-coverage.test.ts` asks for every page, with `x.png` wherever its address can end in anything. Four pages failed first.
- [x] On a production build with the fix, both addresses open the sign-in page. A request sent to them is sent to sign-in too, and the log stays empty.
- [ ] After promotion, `/app/questions/x.png` on the live site opens the sign-in page.

## Related

DEBT-559.
