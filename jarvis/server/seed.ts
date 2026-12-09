import { type DB, now, getMeta } from './db.ts';
import { createMilestone, linkTask, completeMilestone } from './milestones.ts';
import { SYSTEMS } from './roster.ts';

/** Structural roster. Everything not actually connected is labelled `planned`; nothing here claims a live integration. */
export function seedStructure(db: DB) {
  const ag = db.prepare('INSERT OR IGNORE INTO agents(id,name,role,parent_id,status_kind,description,sort) VALUES(?,?,?,?,?,?,?)');
  ag.run('jarvis', 'Jarvis', 'ceo', null, 'live', 'Local command core. Runs the task worker and policy engine on this machine.', 0);
  ag.run('proj', 'My Projects', 'manager', 'jarvis', 'live', 'Personal projects and research run directly by Jarvis.', 2);
  ag.run('proj-research', 'Research', 'employee', 'proj', 'live', 'Policy-gated research worker (extractive provider, no language model).', 0);
  db.prepare("UPDATE agents SET tier=1, priority=0 WHERE id='proj' AND user_made=0").run();

  // The business systems and their moons live in roster.ts. Description, moons and priority are refreshed on every start, but ONLY while a system is still `planned`:
  // once a real connection moves it to connected/stale/etc., seeding never overwrites its status or text. Focus, pause and anything Luke added himself are never touched.
  const up = db.prepare(`INSERT INTO agents(id,name,role,parent_id,status_kind,description,sort,members,head,tier,priority,private,depends_on) VALUES(?,?,?,?, 'planned',?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description, sort=excluded.sort, members=excluded.members, parent_id=excluded.parent_id, head=excluded.head, tier=excluded.tier, priority=excluded.priority, private=excluded.private, depends_on=excluded.depends_on WHERE agents.status_kind='planned' AND agents.user_made=0`);
  const gone = new Set<string>((() => { try { return JSON.parse(getMeta(db, 'systems:removed') || '[]'); } catch { return []; } })());   // parts Luke removed stay removed
  for (const sp of SYSTEMS) { up.run(sp.id, sp.name, 'manager', 'jarvis', sp.description, sp.priority, '[]', sp.head, sp.tier, sp.priority, sp.private ? 1 : 0, JSON.stringify(sp.dependsOn ?? [])); sp.moons.forEach((mo, i) => { if (!gone.has(mo.id)) up.run(mo.id, mo.name, 'employee', sp.id, mo.blurb, i, JSON.stringify(mo.members), '', sp.tier, 0, sp.private ? 1 : 0, '[]'); }); }

  const cn = db.prepare('INSERT OR IGNORE INTO connections(id,name,kind,status,scopes,note) VALUES(?,?,?,?,?,?)');
  cn.run('web-research', 'Web research (allow-listed https)', 'research', 'connected', 'fetch: allow-listed hosts only', 'Each new domain requires your approval. SSRF-protected.');
  cn.run('sandra', 'Sandra — Sun Sport Marine manager', 'manager', 'planned', '', 'Not inspected. Phase 3: read-only reports and heartbeat first.');
  cn.run('trading-system', 'Trading system (own server, BloFin)', 'manager', 'planned', '', 'Still being built; will run on its own server. Read-only first: heartbeat, status, reports. Jarvis never holds exchange keys and never places trades; moving money stays a protected action needing your approval.');
  cn.run('investing-system', 'Investing system (daily report)', 'manager', 'planned', '', 'Not connected. Read-only first. You place the trades; Jarvis shows the report and the reconciliation.');
  for (const sp of SYSTEMS) if (sp.id !== 'ssm') cn.run(`sys-${sp.id}`, `${sp.name} (head agent)`, 'manager', 'planned', '', sp.private ? 'Not connected. Private: only you and the AI see this. Read-only first: heartbeat, status, reports. Jarvis never holds keys or moves money.' : 'Not connected. Read-only first: heartbeat, status, counts-only digest, help requests, pause.');
  cn.run('apple-calendar', 'Apple Calendar', 'calendar', 'planned', '', 'iCloud via this Mac, read-only. Choose calendars on the Calendar page.');
  cn.run('apple-notes', 'Apple Notes', 'notes', 'planned', '', 'Read from this Mac, read-only, only folders you choose. Choose folders on the Notes page.');
  cn.run('sms-voice', 'Dedicated number (SMS / calls)', 'phone', 'planned', '', 'Provider, country registration and pricing not yet verified. Needs your approval to buy.');
  cn.run('voice', 'British streaming voice', 'voice', 'planned', '', 'Phase 2. Animation will follow real audio only.');
  cn.run('model', 'Language model provider', 'model', 'planned', '', 'Not configured. Chat runs in deterministic command mode.');
  cn.run('mac', 'Mac companion', 'device', 'planned', '', 'Phase 3. Local-Mac tasks wait while it is offline.');
  cn.run('finance', 'Financial data feeds', 'finance', 'planned', '', 'None connected. Any future data must show freshness; profit must separate realized/unrealized, fees, period, deposits.');
}

export const DEMO_TAG = 'DEMO';

/** Opt-in sample records, flagged is_demo=1 and removable. They never mix with real records. */
export function seedDemo(db: DB) {
  if (db.prepare("SELECT 1 FROM projects WHERE is_demo=1").get()) return false;
  db.prepare("INSERT INTO projects(id,title,owner,status,scope,is_demo,created_at) VALUES('demo-proj','Sample project (demo)','luke','active','demo',1,?)").run(now());
  const t = db.prepare("INSERT INTO tasks(id,project_id,title,kind,state,priority,owner,is_demo,created_at,updated_at) VALUES(?,?,?,'manual','ready',?,'luke',1,?,?)");
  t.run('demo-t1', 'demo-proj', 'Sample task: review the quarterly layout', 2, now(), now());
  t.run('demo-t2', 'demo-proj', 'Sample task: tidy shared notes', 4, now(), now());
  const DAY = 86400_000, m1 = createMilestone(db, { projectId: 'demo-proj', title: 'Draft layout (demo)', due: Date.now() - 2 * DAY, isDemo: true });
  const m2 = createMilestone(db, { projectId: 'demo-proj', title: 'Review with team (demo)', due: Date.now() + 2 * DAY, dependsOn: m1, isDemo: true });
  createMilestone(db, { projectId: 'demo-proj', title: 'Publish (demo)', due: Date.now() + 20 * DAY, dependsOn: m2, isDemo: true });
  linkTask(db, 'demo-t1', m1); linkTask(db, 'demo-t2', m2);
  void completeMilestone;
  return true;
}
export function removeDemo(db: DB) {
  db.exec(`UPDATE tasks SET milestone_id=NULL WHERE is_demo=1; UPDATE milestones SET depends_on=NULL WHERE is_demo=1; DELETE FROM milestones WHERE is_demo=1;
           DELETE FROM task_events WHERE task_id IN (SELECT id FROM tasks WHERE is_demo=1);
           DELETE FROM review_requests WHERE artifact_id IN (SELECT id FROM artifacts WHERE is_demo=1);
           DELETE FROM artifact_versions WHERE artifact_id IN (SELECT id FROM artifacts WHERE is_demo=1);
           DELETE FROM artifacts WHERE is_demo=1; DELETE FROM tasks WHERE is_demo=1; DELETE FROM projects WHERE is_demo=1;`);
}
