import { pool } from '../db/pool.js';
import { canSeeConversation, HttpError, visibilitySql, type Actor } from './authz.js';
import { publish } from './events.js';

/** A viewer counts as "here" for this many seconds after their last heartbeat (clients beat every ~10 s). */
export const PRESENCE_SECONDS = 25;

/**
 * Heartbeat: "I am looking at this conversation" (or null = I left). One row per person, so a person is in at most one conversation at a time.
 * A realtime event goes out only when something VISIBLE changes (entered, switched, left), not on every heartbeat.
 */
export async function beat(a: Actor, conversationId: string | null) {
  if (conversationId && !(await canSeeConversation(pool, a, conversationId))) throw new HttpError(404, 'conversation not found');
  const prev = (await pool.query(`SELECT conversation_id, seen_at > now() - ($3 || ' seconds')::interval AS fresh FROM presence WHERE workspace_id=$1 AND user_id=$2`, [a.workspaceId, a.userId, String(PRESENCE_SECONDS)])).rows[0];
  await pool.query(`INSERT INTO presence (workspace_id, user_id, conversation_id, seen_at) VALUES ($1,$2,$3,now())
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET conversation_id=EXCLUDED.conversation_id, seen_at=now()`, [a.workspaceId, a.userId, conversationId]);
  const before = prev?.fresh ? prev.conversation_id : null;
  if (before !== conversationId) {
    if (before) await publish(pool, a.workspaceId, 'presence', { conversationId: before });
    if (conversationId) await publish(pool, a.workspaceId, 'presence', { conversationId });
  }
}

/** Other people currently in a conversation. Only for people who may see that conversation themselves. */
export async function viewers(a: Actor, conversationId: string) {
  if (!(await canSeeConversation(pool, a, conversationId))) throw new HttpError(404, 'conversation not found');
  return (await pool.query(`SELECT u.id, u.name FROM presence p JOIN users u ON u.id=p.user_id WHERE p.workspace_id=$1 AND p.conversation_id=$2 AND p.user_id<>$3 AND p.seen_at > now() - ($4 || ' seconds')::interval ORDER BY u.name`, [a.workspaceId, conversationId, a.userId, String(PRESENCE_SECONDS)])).rows as { id: string; name: string }[];
}

/** For the conversation list: how many OTHER people are in each conversation (ids the caller can see only). */
export async function viewerCounts(a: Actor, ids: string[]) {
  if (!ids.length) return {} as Record<string, number>;
  const v = visibilitySql(a, 'c', 5);   // a conversation you cannot see never shows a count, not even "1"
  const rows = (await pool.query(`SELECT p.conversation_id, count(*)::int n FROM presence p JOIN conversations c ON c.id=p.conversation_id WHERE p.workspace_id=$1 AND p.conversation_id = ANY($2::uuid[]) AND p.user_id<>$3 AND p.seen_at > now() - ($4 || ' seconds')::interval AND ${v.sql} GROUP BY p.conversation_id`, [a.workspaceId, ids, a.userId, String(PRESENCE_SECONDS), ...v.params])).rows;
  return Object.fromEntries(rows.map((r) => [r.conversation_id, r.n])) as Record<string, number>;
}

export async function prunePresence() { return (await pool.query(`DELETE FROM presence WHERE seen_at < now() - interval '1 hour'`)).rowCount ?? 0; }
