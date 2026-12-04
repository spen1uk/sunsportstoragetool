-- Missing index found by EXPLAIN during the load test: looking up a contact's phone scanned the whole identities table.
CREATE INDEX contact_identities_contact ON contact_identities (contact_id, kind, is_primary DESC);
