# BUG-416: Messages at the Bottom of the Page Are See-Through

**Status:** Resolved — fixed in #1941, verified on the dev preview and promoted in #1945
**Priority:** P3
**Date:** 2027-01-01

---

## Summary

A success or error message lets the page show through it. Where the page has text at the bottom, the two mix and neither can be read. A message also leaves after 2.5 seconds, however long it is.

## Evidence

Seen on the dev preview on 2027-01-01, on the Dashboard at 1245 pixels wide, during the release check of #1936: "Your earlier feedback wasn't sent. Check your connection and try again." lay over a card's text.

- `components/ui/notification-provider.tsx` gave a success `bg-success/10` and an error `bg-destructive/10`, with nothing solid below. Information messages had a solid card.
- The pattern registry (F-4) described it that way, for messages at the top of the page. DEBT-331 moved them to the bottom, over content, and left the registry as it was.
- That message has 11 words. Reading it in 2.5 seconds takes 264 words a minute.

## Impact

An error can be unreadable just when the learner needs it. Nothing is lost.

## Options

1. Put the tint on the solid card color, for every tone.
2. Use the solid card alone, with a colored border.
3. Move messages away from content. DEBT-331 chose the bottom because the buttons are near it.

## Resolution (decided)

Option 1. A message now also stays 1.5 seconds plus 70 ms for each character, in every tone: 2.7 seconds for "Bookmark removed." and 6.5 for the one above. F-4 says so.

## Verification

- [x] `components/ui/notification-provider.browser.spec.tsx`: no tone lets the page through, and a longer message stays longer. Four of these tests failed before the fix.
- [x] Contrast of the text on each tone, from the theme's colors: at least 16.9 in light and 14.1 in dark. AA asks for 4.5.
- [x] On the dev preview on 2027-01-02, a message over text hid that text, in the dark theme and with the light one switched on. Promoted the same day (#1945).

## Related

DEBT-331 moved the messages.
