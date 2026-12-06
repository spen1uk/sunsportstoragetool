# Web push notifications

**Status: built and tested offline; never delivered to a real phone or desktop.** Tests fake the network (the real `web-push` library runs: encryption and VAPID signing are exercised, nothing is sent to Google/Apple/Mozilla).

## What it does
When Relay creates an in-app notification (new customer text, assignment, mention…) it also queues a `web_push` job that sends a push to every device that person turned notifications on for. Who gets it is exactly who gets the in-app 🔔 notification (the assignee; else the department's people; else owners/admins). Tapping it opens Relay on that conversation.

## Turning it on (server owner)
1. `npm run gen:vapid` → add the three `VAPID_*` lines to the server settings file (`VAPID_SUBJECT` must be `mailto:` an address you own, or an https URL). Keep the private key secret. Restart server + worker.
2. Push needs **https** (a service-worker requirement; `http://localhost` also works for testing). The public address you plan to use already satisfies this.
3. Each person: Settings → Notifications on this device → Turn on → allow when the browser asks → "Send a test".
   - iPhone/iPad: Relay must be added to the Home Screen first (Share → Add to Home Screen) and opened from there; iOS 16.4+.
   - Android/desktop Chrome, Edge, Firefox: works in the browser.

## Privacy and safety
- Off by default; without VAPID keys nothing is queued and the UI says so.
- Payloads are end-to-end encrypted to the device (Web Push standard), but still pass through the browser vendor's push service. Default text is "New text from <name> / Open Relay to read it." The message text appears only if that person turns on "Show the message text" (first 100 characters).
- No push when you already have that conversation open in Relay (presence). The in-app notification still exists.
- Subscription endpoints must be on Google/Mozilla/Apple/Microsoft push domains over https (stops the server being aimed at internal addresses).
- Best-effort: a failed push is not retried; a device the push service reports gone (404/410) is removed; 10 consecutive failures removes it too.

## Not done / unknown
- Not tried on a real device or any real push service. Delivery depends on each device's OS/battery/Do-Not-Disturb settings.
- Per-category muting and quiet hours (business time zone) are built; no badge counts yet.
- The service worker caches nothing (no offline mode, by design for customer privacy).
