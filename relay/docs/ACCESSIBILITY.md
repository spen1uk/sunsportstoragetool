# Accessibility

**Checked (automated, 2026-12-04):** every screen (login, Inbox with a thread, Customers incl. Possible duplicates, Team Chat, Inventory Matches, Reviews, Payments, Automations, Broadcasts, Media, Analytics, Connections, Kenect Migration incl. checklist, Settings) was scanned with axe-core (WCAG 2.0/2.1 A + AA + best practices) in **light, dark and phone (390 px) layouts**: **0 violations**, no horizontal scrolling. Re-run with `scripts/a11y-audit.mjs` (see the header for setup).

**Fixed along the way:** missing main landmark on the login page; no top-level heading on any screen (each screen now has a hidden `<h1>` naming it); "Skip to main content" link; plain links and status chips that failed contrast in dark mode.
**Keyboard (spot check):** first Tab stop is the skip link, Enter moves focus to the main area, 40 consecutive Tab presses never landed on an invisible element. Focus rings are visible.

**Not verified — do not treat the app as certified accessible:**
- Automated tools find only a fraction of problems. No screen reader (VoiceOver, NVDA, TalkBack) pass has been done; reading order, live-region announcements (new message arrives, presence chips) and complex widgets (dialogs, the merge review, the checklist) need a human test.
- Colour contrast was measured by axe on the states it could reach; hover/disabled/error states and the simulated-banner were not individually audited.
- No formal WCAG conformance review, VPAT, or test with users who rely on assistive technology.
- Touch-target sizes were not measured on a real phone.
