-- Stage: the business universe. Systems (suns) around Jarvis with moons; priority, focus, head agent, privacy, a per-system stop flag, dependencies,
-- a notes/decision log and a manual money ledger. Old Trading / Investing / Health systems (never connected) are folded into the new structure.
ALTER TABLE agents ADD COLUMN head TEXT NOT NULL DEFAULT '';
ALTER TABLE agents ADD COLUMN tier INTEGER NOT NULL DEFAULT 3;
ALTER TABLE agents ADD COLUMN priority INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN focus TEXT NOT NULL DEFAULT '';
ALTER TABLE agents ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agents ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]';
ALTER TABLE agents ADD COLUMN user_made INTEGER NOT NULL DEFAULT 0;
CREATE TABLE system_log (id INTEGER PRIMARY KEY AUTOINCREMENT, system_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('note','decision','focus')), text TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX system_log_s ON system_log(system_id, id);
CREATE TABLE system_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, system_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('income','expense')), cents INTEGER NOT NULL CHECK (cents > 0), label TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX system_ledger_s ON system_ledger(system_id, at);
-- anything that pointed at the old ids now points at the new ones
UPDATE goals SET owner_agent='crypto-trading' WHERE owner_agent='trading';
UPDATE goals SET owner_agent='crypto' WHERE owner_agent='investing';
UPDATE goals SET owner_agent='baseline' WHERE owner_agent='health';
UPDATE delegations SET agent_id='crypto-trading' WHERE agent_id='trading';
UPDATE delegations SET agent_id='crypto' WHERE agent_id='investing';
DELETE FROM agents WHERE (id LIKE 'trading-%' OR id LIKE 'investing-%') AND status_kind='planned';
DELETE FROM agents WHERE id IN ('trading','investing','health') AND status_kind='planned';
DELETE FROM layouts WHERE key='universe';
