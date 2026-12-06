/* global process, console */
/**
 * Browser smoke test for the newest screens (paged inbox, tags, boats, notification settings). Drives the real UI in headless Chromium.
 * Needs a running Relay seeded with the DEMO data plus ~130 extra conversations (see docs/LOAD_TEST.md or the setup SQL in the BUILD_STATUS notes):
 *   RELAY_URL=http://localhost:4393 node scripts/ui-smoke.mjs      (set NODE_PATH to a folder containing playwright if needed)
 * Exits non-zero on the first failed expectation.
 */
import { chromium } from 'playwright';
const BASE = process.env.RELAY_URL ?? 'http://localhost:4000';
const results = [];
const ok = (name, cond, extra = '') => { results.push([name, !!cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); };

const b = await chromium.launch();
const p = await (await b.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const errors = []; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('401')) errors.push(m.text()); }); // the only expected 401 is the pre-login /api/me check
p.on('dialog', (d) => d.accept());

await p.goto(`${BASE}/`);
await p.fill('input[type=email]', 'owner@demo.relay.test'); await p.fill('input[type=password]', 'relay-demo-password'); await p.keyboard.press('Enter');
await p.waitForSelector('.inbox', { timeout: 15000 });

// --- paged inbox
await p.waitForSelector('.rows li');
const first = await p.locator('.rows li').count();
ok('inbox shows a first page of 100', first === 100, `(${first})`);
await p.getByRole('button', { name: 'Show more conversations' }).click(); await p.waitForTimeout(800);
const second = await p.locator('.rows li').count();
ok('"Show more conversations" appends the next page', second > first, `(${first} -> ${second})`);

// --- conversation tags
await p.locator('.rows li button.row').first().click(); await p.waitForTimeout(800);
await p.getByLabel('Add a conversation tag').fill('Hot lead'); await p.getByRole('button', { name: 'Add', exact: true }).first().click(); await p.waitForTimeout(800);
ok('conversation tag appears', await p.locator('.tags .chip', { hasText: 'Hot lead' }).first().isVisible());
await p.getByLabel('Filter by tag').fill('Hot lead'); await p.waitForTimeout(900);
ok('inbox tag filter narrows the list to the tagged conversation', (await p.locator('.rows li').count()) === 1);
await p.getByLabel('Filter by tag').fill(''); await p.waitForTimeout(500);

// --- customer tag + boats
await p.locator('.rail .navbtn', { hasText: 'Customers' }).first().click().catch(async () => { await p.getByText('Customers', { exact: true }).first().click(); });
await p.waitForTimeout(800);
await p.locator('.rows li button, table tbody tr, .row').first().click(); await p.waitForTimeout(800);
await p.getByLabel('Add a customer tag').fill('boat-show'); await p.locator('form', { has: p.getByLabel('Add a customer tag') }).getByRole('button', { name: 'Add' }).click(); await p.waitForTimeout(700);
ok('customer tag appears', await p.locator('.tags .chip', { hasText: 'boat-show' }).first().isVisible());
await p.getByRole('button', { name: 'Add a boat…' }).click();
await p.getByLabel('Year').fill('2018'); await p.getByLabel('Make').fill('Sea Ray'); await p.getByLabel('Model').fill('Sundancer');
await p.getByRole('button', { name: 'Save boat' }).click(); await p.waitForTimeout(800);
ok('boat saved and listed', await p.getByText('Sea Ray Sundancer').first().isVisible().catch(() => false) || (await p.getByText(/2018 Sea Ray Sundancer/).count()) > 0);
await p.getByRole('button', { name: 'Confirm' }).first().click(); await p.waitForTimeout(600);
ok('boat can be confirmed', (await p.getByText(/, confirmed\)/).count()) > 0);
await p.getByRole('button', { name: 'Remove', exact: true }).first().click(); await p.waitForTimeout(600);
ok('boat can be removed', (await p.getByText(/Sea Ray Sundancer/).count()) === 0);

// --- notification settings (push is not configured on a plain dev server: the card must say so, not break)
await p.locator('.rail .navbtn', { hasText: 'Settings' }).first().click().catch(async () => { await p.getByText('Settings', { exact: true }).first().click(); });
await p.waitForTimeout(800);
ok('notifications card explains push is not set up', await p.getByText(/not set up on this server yet/).first().isVisible());

ok('no browser console/page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await b.close();
process.exit(results.every(([, v]) => v) ? 0 : 1);
