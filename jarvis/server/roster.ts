/**
 * Luke's Trading and Investing agent rosters, as reviewed on 2026-10-12 (see docs/TRADING_INVESTING.md).
 * `claimed` is the status Luke reported for his own system. It is NOT verified by Jarvis: nothing here is connected, so the dashboard
 * always shows it as "claimed". `new` = added in the design review; `later` = deliberately deferred; `jarvis` = provided by Jarvis itself.
 */
export type Claimed = 'built' | 'partial' | 'not_built' | 'new' | 'later' | 'jarvis' | 'unstated';
export type Member = { name: string; does: string; claimed: Claimed; note?: string; group?: string };
export type Dept = { id: string; name: string; blurb: string; members: Member[] };
export type SystemDef = { id: string; name: string; description: string; depts: Dept[] };

export const TRADING: SystemDef = {
  id: 'trading', name: 'Trading',
  description: 'Calvin-based crypto trading system on BloFin. The manager is the Supervisor, which runs the loop 24/7 and tells every other agent when to act. Still being built; it will run on its own server. PLANNED: nothing is connected, no trade data is shown, and Jarvis never holds exchange keys or places trades. Reporting (phone updates, daily summary, "why did you take that trade?") is done by Jarvis from the trading log.',
  depts: [
    { id: 'trading-inputs', name: 'Inputs', blurb: 'What the system looks at before it decides.', members: [
      { name: 'Market Data', does: 'Pulls BloFin prices and checks them for gaps or bad data.', claimed: 'built', note: 'Review: add a second price source to cross-check bad ticks.' },
      { name: 'Signal', does: "Applies Calvin's rules (UT Bot, ribbon, SMMA, Stoch RSI): buy or no buy, with reasons.", claimed: 'built', note: 'Review: stamp every decision with the rule-set version.' },
      { name: 'Market Mood', does: 'Bull, bear or choppy, plus the Fear & Greed index.', claimed: 'partial', note: 'Claimed: BTC trend only. Decide whether it can change Signal; if so, test it as part of the strategy.' }] },
    { id: 'trading-risk', name: 'Risk', blurb: 'The veto. Locked.', members: [
      { name: 'Risk Manager', does: 'Can veto any trade. Enforces 1% risk, max 2 trades, daily loss limit, losing-streak pause, kill switch.', claimed: 'built', note: 'Review: the Trader should be unable to order without a one-time token from Risk. Also cap correlated exposure, leverage and distance to liquidation.' }] },
    { id: 'trading-exec', name: 'Execution', blurb: 'Places and manages orders; checks reality matches the books.', members: [
      { name: 'Trader', does: 'Places the order: paper now, real BloFin later.', claimed: 'built', note: 'Claimed: paper only. Review: unique client order IDs so a retry cannot double-order.' },
      { name: 'Position Manager', does: 'Watches open trades: stop, breakeven, partial profit, UT Bot sell.', claimed: 'built', note: 'Review: the stop must also exist on the exchange, not only inside the bot.' },
      { name: 'Reconciler', does: 'Compares exchange positions, orders and stops with the bot\'s own records; catches orphaned orders and missing stops.', claimed: 'new', note: 'Added in review. Treat as a must-have before real money.' }] },
    { id: 'trading-records', name: 'Records', blurb: 'The trustworthy memory and numbers.', members: [
      { name: 'Scribe', does: 'Writes every trade and decision to the log.', claimed: 'built', note: 'Review: make the log append-only.' },
      { name: 'Memory Keeper', does: 'Remembers every mistake, what was tried and whether it worked.', claimed: 'partial', note: 'Review: share Jarvis memory rather than building a second one.' },
      { name: 'Performance Accountant', does: 'One trusted source for profit and loss: realized vs unrealized, fees, funding, period.', claimed: 'new', note: 'Added in review. Shared with Investing.' }] },
    { id: 'trading-learning', name: 'Learning', blurb: 'Finds what is going wrong and proposes fixes, under strict testing.', members: [
      { name: 'Loss Investigator', does: 'After trades close, finds what the losers had in common.', claimed: 'built', note: 'Review: no conclusions from small samples.' },
      { name: 'Coach', does: "Reads the log against Calvin's rules and writes a plain-English review.", claimed: 'built', note: 'Claimed: optional (uses Claude). Review: read-only.' },
      { name: 'Researcher', does: "Proposes rule changes from the Investigator's and Coach's findings.", claimed: 'built', note: 'Review: proposals never apply themselves; each needs your approval.' },
      { name: 'Skeptic', does: 'Tests every proposed change on data it has not seen and rejects lucky-looking ones.', claimed: 'built', note: 'Review: use data the Researcher can never see, count how many ideas were tried, require a minimum trade count. Share the engine with Investing\'s Overfitting Critic.' }] },
    { id: 'trading-oversight', name: 'Oversight', blurb: 'Is it alive, and is it allowed to go live?', members: [
      { name: 'Watchdog', does: 'Checks the bot is alive and its data fresh; alerts you if it goes quiet.', claimed: 'partial', note: 'Review: run it separately from the Supervisor. Share the engine with Investing\'s Data Watchdog.' },
      { name: 'Go-Live Gatekeeper', does: 'Blocks real money until paper results pass the checklist.', claimed: 'not_built', note: 'Claimed: checklist on paper only. Review: make it a real lock in code; going live needs your approval through Jarvis with step-up.' },
      { name: 'Reporter', does: 'Phone updates, daily summary, "why did you take that trade?"', claimed: 'jarvis', note: 'Removed as a separate agent in review: Jarvis does this from the Scribe log.' }] },
  ],
};

export const INVESTING: SystemDef = {
  id: 'investing', name: 'Investing',
  description: 'Indicator-based portfolio system that produces a daily report; you place the trades. PLANNED: nothing is connected and no portfolio or indicator data is shown. It needs a small scheduler to trigger the daily, weekly and every-few-hours jobs (added in review). Daily briefing sections are assembled by Jarvis, and "Ask the System" is Jarvis chat with a read-only investing snapshot, not a separate chat.',
  depts: [
    { id: 'investing-briefing', name: 'Briefing', blurb: 'Plain-English explanation after each daily close.', members: [
      { name: 'Daily Briefing', does: 'Explains in plain English what changed, why, and what to do. Explains only.', claimed: 'built', note: 'Review: feeds one section into Jarvis\'s morning briefing instead of a separate page.' },
      { name: 'Ask the System', does: 'Chat: "Why am I in SOL?" "When did MTPI last flip?"', claimed: 'jarvis', note: 'Removed as a separate chat in review: this is Jarvis chat with read-only investing data.' }] },
    { id: 'investing-research', name: 'Research', blurb: 'Improves the indicators, and tries to catch its own over-fitting.', members: [
      { name: 'Indicator Researcher', does: "Grades every pair's 5 indicators, fills unfinished pairs, proposes swaps. Weekly, plus on request.", claimed: 'unstated', note: 'Proposes; you approve.' },
      { name: 'Overfitting Critic', does: 'Second opinion on every proposal: unseen data, neighbouring settings, other pairs. Can veto.', claimed: 'unstated', note: 'Review: same engine as Trading\'s Skeptic.' },
      { name: 'Post-Mortem Reviewer', does: 'Compares what the system said with what happened (whipsaws, late flips, missed moves); writes lessons to memory.', claimed: 'unstated', note: 'Review: same pattern as Trading\'s Loss Investigator and Coach.' }] },
    { id: 'investing-data', name: 'Data & Inputs', blurb: 'Keeps inputs trustworthy and fills the ones not on TradingView.', members: [
      { name: 'Data Watchdog', does: 'Catches stale prices, failed wallet reads, missing data, and indicator values drifting from TradingView. Every few hours.', claimed: 'unstated', note: 'Review: same engine as Trading\'s Watchdog.' },
      { name: 'Off-Chart Inputs Assistant', does: 'Suggests scores for on-chain, 42 Macro and valuation z-scores from public data; you confirm.', claimed: 'unstated', note: 'Review: check the terms of use for any paid or restricted data.' },
      { name: 'Altcoin Screener', does: 'Runs your 13-point large and small alt screeners and proposes coin lists. Weekly.', claimed: 'unstated', note: 'Review: make sure liquidity and manipulation checks are among the 13 points.' }] },
    { id: 'investing-portfolio', name: 'Portfolio', blurb: 'Your holdings versus the plan.', members: [
      { name: 'Trade Reconciler', does: 'After you trade, checks wallets against the target and flags anything missed.', claimed: 'unstated' },
      { name: 'Buy & Hold Steward', does: 'Tracks long-term holdings against their thesis and rebalance bands; flags drift. Weekly.', claimed: 'unstated', note: 'Proposes only.' },
      { name: 'Performance Accountant', does: 'One trusted source for results: realized vs unrealized, fees, period, deposits and withdrawals.', claimed: 'new', note: 'Added in review. Shared with Trading.' },
      { name: 'Tax Lot Tracker', does: 'Cost basis and lots for each rotation. Record-keeping only, not tax advice.', claimed: 'later', note: 'Deferred. Check with an accountant.' },
      { name: 'Wallet Safety', does: 'Watches for risky token approvals and lookalike addresses.', claimed: 'later', note: 'Deferred. Only if wallets are involved.' }] },
  ],
};

// ---------- the business universe (Luke's own list, Dec 2026) ----------
export type Moon = { id: string; name: string; blurb: string; members: Member[] };
export type SystemSpec = { id: string; name: string; head: string; tier: 1 | 2 | 3; priority: number; private?: boolean; dependsOn?: string[]; description: string; moons: Moon[] };
const tag = (d: SystemDef, only?: string[]): Member[] => d.depts.flatMap((x) => x.members.filter((m) => !only || only.includes(m.name)).map((m) => ({ ...m, group: x.name })));
const m = (id: string, name: string, blurb: string, members: Member[] = []): Moon => ({ id, name, blurb, members });
const NOT_BUILT = 'Not built yet. Nothing here is connected, so no numbers are shown.';

/** Everything is `planned` until a real connection exists: the head agent is Luke's claim, not something Jarvis has verified. Moons without members are ideas Luke named. */
export const SYSTEMS: SystemSpec[] = [
  { id: 'ssm', name: 'Sun Sport Marine', head: 'Sandra', tier: 1, priority: 1, description: 'The dealership, and the only business running today. Sandra runs it and controls the Hub; Jarvis only reads her counts-only summary (Connections page) and never touches customer records. Goal: run it, expand to more locations, grow the whole business, with AI commanding the Hub.', moons: [
    m('ssm-sales', 'Sales', 'Planned department view. No data source is connected for Sales.'), m('ssm-service', 'Service', 'Planned department view. No data source is connected for Service.'), m('ssm-parts', 'Parts', 'Planned department view. No data source is connected for Parts.'), m('ssm-marketing', 'Marketing', 'Planned department view. No data source is connected for Marketing.'),
    m('ssm-expansion', 'Expansion', 'Other branches and locations: where, when, what each needs.'), m('ssm-growth', 'Growth', 'Growing the business as a whole: pricing, occupancy, new services (such as heated indoor storage).'), m('ssm-hub', 'The Hub (AI command)', 'AI running the Hub, through Sandra. Sandra stays independent; Jarvis asks her, never reaches into her data.')] },
  { id: 'crypto', name: "Luke's Crypto Investing Systems", head: 'Investing agent (to be built)', tier: 1, priority: 2, private: true, description: 'Your own investment systems, seen only by you and the AI. Four systems: DCA first, then Asset Rotation, then Buy & Hold, then Trading. They may later include stocks. These are your versions; the ones sold through Getting It Pure are separate. Jarvis never holds exchange keys, never places trades and never moves money.', moons: [
    m('crypto-dca', 'DCA', 'Regular buying on a schedule. Strategy to build: combine The Real World Investing Campus and Calvin Hill on DCA. Not started. Build first.'),
    m('crypto-rotation', 'Asset Rotation', 'Rotating between assets by indicators. Strategy source: The Real World Investing Campus. Second to build. Your existing Investing roster lives here (a daily report; you place the trades).', tag(INVESTING).filter((x) => !['Buy & Hold Steward', 'Tax Lot Tracker'].includes(x.name))),
    m('crypto-hold', 'Buy & Hold', 'Long-term holdings. Strategy source: Calvin Hill, then your own. May mix crypto, stocks, bonds, physical gold and silver, and other physical items. Third to build.', tag(INVESTING, ['Buy & Hold Steward', 'Tax Lot Tracker'])),
    m('crypto-trading', 'Trading', 'Calvin-based crypto trading on BloFin, strategies from The Real World Trading Campus and Calvin Hill combined, run by the AI trading bot you are building (paper first, then small capped real money, then more). Fourth to build. Jarvis oversees; the bot holds its own keys.', tag(TRADING))] },
  { id: 'gip', name: 'Getting It Pure', head: 'Getting It Pure agent (to be built)', tier: 1, priority: 3, dependsOn: ['crypto', 'clipping'], description: 'Content business: social posting to X, TikTok, Instagram, Facebook and YouTube; crypto investing systems sold with a course, spreadsheets and an AI dashboard; AI video editing and posting; replies to comments and DMs; a Wix website run by AI; posting everywhere online. The site exists; the rest is in progress.', moons: [
    m('gip-social', 'Social posting', 'X, TikTok, Instagram, Facebook, YouTube. Starts as a queue you approve; low-risk kinds can be automated later. Platform rules and rate limits apply.'), m('gip-video', 'Video editing', 'AI edits your videos, then queues them for posting.'), m('gip-engage', 'Comments & DMs', 'Replies to comments and messages. Approval queue first; auto-DMs and bulk replies risk bans.'),
    m('gip-site', 'Website', 'The Wix site, run by AI.'), m('gip-distribution', 'Distribution', 'The other places across the internet to post content.'), m('gip-products', 'Products', 'The course, the spreadsheets and the AI dashboard. Income claims and "not financial advice" wording need a lawyer\'s eye.')] },
  { id: 'relay', name: 'Relay', head: 'Relay agent (to be built)', tier: 1, priority: 4, dependsOn: ['ssm'], description: 'A better, cheaper replacement for Kenect. Already working and being built, close to done. Sun Sport Marine uses it first; a demo version comes next so you can sell it. Texting customers needs carrier registration and consent handling before it is sold.', moons: [
    m('relay-build', 'Product build', 'Getting it finished.'), m('relay-demo', 'Demo & sales', 'A demo you can show, priced under Kenect.'), m('relay-watch', 'Competitor watch', 'Kenect and others: features, prices, complaints.'), m('relay-pilot', 'Sun Sport Marine pilot', 'Using it at the dealership first.')] },
  { id: 'clipping', name: 'Clipping', head: 'Clipping agent (to be built)', tier: 2, priority: 5, description: 'An automated clipping business: finds videos, clips them, and posts to social pages. Still being built; starting soon.', moons: [m('clip-source', 'Finding source videos', NOT_BUILT), m('clip-cut', 'Auto-clipping', NOT_BUILT), m('clip-post', 'Posting', NOT_BUILT), m('clip-clients', 'Clients & revenue', NOT_BUILT)] },
  { id: 'realestate', name: 'Real Estate', head: 'Real Estate agent (to be built)', tier: 3, priority: 6, description: 'Not started. Rental properties, buy and flips, and multifamily (duplex, triplex, quadplex, apartments). Later: AI tools and a numbers dashboard.', moons: [m('re-rentals', 'Rentals', NOT_BUILT), m('re-flips', 'Buy & flips', NOT_BUILT), m('re-multi', 'Multifamily', 'Duplex, triplex, quadplex, apartments.'), m('re-numbers', 'Numbers dashboard', NOT_BUILT)] },
  { id: 'boatvana', name: 'Boatvana', head: 'Boatvana agent (to be built)', tier: 3, priority: 7, dependsOn: ['ssm'], description: 'Like Carvana, but for boats, with Sun Sport Marine\'s boats listed on it. Not started.', moons: [m('bv-listings', 'Inventory & listings', 'Fed by Sun Sport Marine.'), m('bv-buyer', 'Buyer experience', NOT_BUILT), m('bv-pricing', 'Pricing & trade-ins', NOT_BUILT), m('bv-growth', 'Growth', NOT_BUILT)] },
  { id: 'boot', name: 'Boot Business', head: 'Boot Business agent (to be built)', tier: 3, priority: 8, description: 'Custom boots to sell, with Cass and Reid. Not started.', moons: [m('boot-design', 'Design & custom orders', NOT_BUILT), m('boot-sourcing', 'Sourcing', NOT_BUILT), m('boot-store', 'Store & sales', NOT_BUILT), m('boot-partners', 'Partners (Cass and Reid)', NOT_BUILT)] },
  { id: 'baseline', name: 'Baseline', head: 'Baseline agent (to be built)', tier: 3, priority: 9, description: 'Health and fitness app: food, workouts and lifts, sleep, and anything else you track. Still building, not a priority right now. (Replaces the old Health planet.)', moons: [m('base-food', 'Nutrition', NOT_BUILT), m('base-train', 'Workouts & lifts', NOT_BUILT), m('base-sleep', 'Sleep', NOT_BUILT), m('base-coach', 'Coaching', NOT_BUILT)] },
];
export const PROJ = { id: 'proj', name: 'My Projects', description: 'Personal projects and research run directly by Jarvis.' };
