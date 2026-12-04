/* global document, innerWidth, console, process, window */
/**
 * Accessibility audit: loads every screen in light, dark and phone layouts and runs axe-core (WCAG 2.0/2.1 A+AA plus best practices).
 * Usage (needs a running Relay with the DEMO login and Playwright's chromium):
 *   npm i --no-save playwright && npx playwright install chromium
 *   RELAY_URL=http://localhost:4000 node scripts/a11y-audit.mjs
 * Automated checks find roughly a third of real accessibility problems: they do NOT replace trying the app with a keyboard and a screen reader.
 */
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const BASE = process.env.RELAY_URL ?? 'http://localhost:4000';
const axeSrc = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const b = await chromium.launch();
for (const [name, opts] of [['desktop-light', { viewport: { width: 1280, height: 900 } }], ['desktop-dark', { viewport: { width: 1280, height: 900 }, colorScheme: 'dark' }], ['phone', { viewport: { width: 390, height: 800 } }]]) {
  const p = await (await b.newContext(opts)).newPage(); const found = new Map();
  const scan = async (label) => { await p.waitForTimeout(600); await p.evaluate(axeSrc); const r = await p.evaluate(async () => await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] } })); for (const v of r.violations) { const e = found.get(v.id) ?? { impact: v.impact, help: v.help, where: new Set(), s: v.nodes[0]?.html?.slice(0, 120) }; e.where.add(label); found.set(v.id, e); } };
  await p.goto(`${BASE}/`); await scan('login'); await p.fill('input[type=email]', 'owner@demo.relay.test'); await p.fill('input[type=password]', 'relay-demo-password'); await p.keyboard.press('Enter'); await p.waitForTimeout(1200);
  const labels = ['Inbox', 'Customers', 'Team Chat', 'Inventory Matches', 'Reviews', 'Payments', 'Automations', 'Broadcasts', 'Media', 'Analytics', 'Connections', 'Kenect Migration', 'Settings'];
  for (const l of labels) { const btn = p.getByText(l, { exact: true }).first(); if (!(await btn.isVisible().catch(() => false))) { const m = p.locator('.rail .navbtn').filter({ hasText: l }).first(); await m.click().catch(() => {}); } else await btn.click().catch(() => {}); await scan(l); }
  const over = await p.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  console.log(`${name}: ${found.size} rule(s) violated; horizontal overflow: ${over}`); for (const [id, v] of found) console.log(`  [${v.impact}] ${id}: ${v.help} (${[...v.where].slice(0, 4).join(', ')}) ${v.s}`);
}
await b.close();
