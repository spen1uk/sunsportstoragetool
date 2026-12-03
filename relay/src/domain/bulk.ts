import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pool, tx } from '../db/pool.js';
import { HttpError, canSeeConversation, isAdmin, visibilitySql, type Actor } from './authz.js';
import { audit, publish } from './events.js';
import * as conv from './conversations.js';

/**
 * Bulk actions on conversations, always PREVIEW first. Rules:
 *  - never sends or schedules a message (use Broadcasts for that), never gives a conversation to Sandra, never touches consent;
 *  - every conversation is authorized and executed through the same domain functions as a single action, so one forbidden item cannot be smuggled in;
 *  - applying needs the preview's token: if anything changed since, the preview must be redone;
 *  - each item succeeds or fails on its own and the result lists every one.
 */
export const MAX_ITEMS = 200;
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('assign'), userId: z.string().uuid().nullable() }),
  z.object({ type: z.literal('close') }), z.object({ type: z.literal('reopen') }),
  z.object({ type: z.literal('department'), departmentId: z.string().uuid().nullable() }),
  z.object({ type: z.literal('add_tag'), tag: z.string().trim().min(1).max(40) }), z.object({ type: z.literal('remove_tag'), tag: z.string().trim().min(1).max(40) }),
  z.object({ type: z.literal('mark_read') }),
  z.object({ type: z.literal('handling'), mode: z.enum(['human', 'paused', 'draft_only']) }),
]);
export type BulkAction = z.infer<typeof actionSchema>;
const inputSchema = z.object({ conversationIds: z.array(z.string().uuid()).min(1).max(MAX_ITEMS), action: actionSchema });
export interface Item { id: string; name: string; outcome: 'change' | 'nochange' | 'skip'; reason?: string; from?: string; to?: string }

async function evaluate(a: Actor, ids: string[], act: BulkAction) {
  const uniq = [...new Set(ids)]; const v = visibilitySql(a, 'c', 3);
  const rows = (await pool.query(
    `SELECT c.id, c.status, c.handling_mode, c.assignee_user_id, c.department_id, c.tags, c.revision, c.contact_id, trim(coalesce(ct.first_name,'')||' '||coalesce(ct.last_name,'')) AS name, ci.original_value AS phone,
       COALESCE((SELECT count(*) FROM messages m WHERE m.conversation_id=c.id AND m.direction='inbound' AND m.imported_batch_id IS NULL AND m.seq > COALESCE(cr.last_read_seq,0)),0)::int AS unread, u.name AS assignee_name, d.name AS dept_name
     FROM conversations c JOIN contacts ct ON ct.id=c.contact_id LEFT JOIN contact_identities ci ON ci.id=c.contact_identity_id LEFT JOIN conversation_reads cr ON cr.conversation_id=c.id AND cr.user_id=$2
     LEFT JOIN users u ON u.id=c.assignee_user_id LEFT JOIN departments d ON d.id=c.department_id
     WHERE c.id = ANY($1::uuid[]) AND c.workspace_id=$${3 + v.params.length} AND ${v.sql}`, [uniq, a.userId, ...v.params, a.workspaceId])).rows;
  const byId = new Map(rows.map((r) => [r.id, r]));
  let assignee: { role: string; deps: string[]; name: string } | null = null;
  if (act.type === 'assign' && act.userId) {
    const m = (await pool.query(`SELECT m.role, u.name, COALESCE(array_agg(md.department_id) FILTER (WHERE md.department_id IS NOT NULL), '{}') AS deps FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN membership_departments md ON md.membership_id=m.id WHERE m.workspace_id=$1 AND m.user_id=$2 GROUP BY m.id, u.name`, [a.workspaceId, act.userId])).rows[0];
    if (!m) throw new HttpError(400, 'that person is not a member of this workspace'); assignee = m;
  }
  const depInfo = act.type === 'department' && act.departmentId ? (await pool.query('SELECT name FROM departments WHERE id=$1 AND workspace_id=$2', [act.departmentId, a.workspaceId])).rows[0] : null;
  if (act.type === 'department' && act.departmentId && !depInfo) throw new HttpError(400, 'unknown department');
  const restricted = new Set((await pool.query('SELECT id FROM departments WHERE workspace_id=$1 AND restricted', [a.workspaceId])).rows.map((r) => r.id));
  const items: Item[] = uniq.map((id) => {
    const r = byId.get(id); if (!r) return { id, name: '(not available to you)', outcome: 'skip', reason: 'not found or no access' };
    const base = { id, name: r.name || r.phone || 'Unknown' }; const skip = (reason: string): Item => ({ ...base, outcome: 'skip', reason }); const none = (reason: string): Item => ({ ...base, outcome: 'nochange', reason });
    switch (act.type) {
      case 'assign':
        if ((r.assignee_user_id ?? null) === act.userId) return none(act.userId ? 'already assigned to them' : 'already unassigned');
        if (assignee && r.department_id && !['owner', 'admin'].includes(assignee.role) && !assignee.deps.includes(r.department_id) && (restricted.has(r.department_id) || assignee.role === 'staff')) return skip(`${assignee.name} has no access to ${r.dept_name}`);
        return { ...base, outcome: 'change', from: r.assignee_name ?? 'Unassigned', to: assignee?.name ?? 'Unassigned' };
      case 'close': return r.status === 'closed' ? none('already closed') : { ...base, outcome: 'change', from: 'Open', to: 'Closed' };
      case 'reopen': return r.status === 'open' ? none('already open') : { ...base, outcome: 'change', from: 'Closed', to: 'Open' };
      case 'department':
        if ((r.department_id ?? null) === act.departmentId) return none('already in that department');
        if (act.departmentId && !isAdmin(a) && a.role === 'staff' && !a.departmentIds.includes(act.departmentId)) return skip('you are not a member of that department');
        return { ...base, outcome: 'change', from: r.dept_name ?? 'None', to: depInfo?.name ?? 'None' };
      case 'add_tag': return (r.tags as string[]).includes(act.tag) ? none('already tagged') : { ...base, outcome: 'change', to: `+ ${act.tag}` };
      case 'remove_tag': return !(r.tags as string[]).includes(act.tag) ? none('does not have that tag') : { ...base, outcome: 'change', to: `− ${act.tag}` };
      case 'mark_read': return r.unread === 0 ? none('nothing unread') : { ...base, outcome: 'change', from: `${r.unread} unread`, to: 'read' };
      case 'handling': return r.handling_mode === act.mode ? none('already in that mode') : { ...base, outcome: 'change', from: r.handling_mode, to: act.mode };
    }
  });
  const token = createHash('sha256').update(JSON.stringify([uniq.slice().sort(), act, rows.map((r) => [r.id, r.revision, r.status, r.assignee_user_id, r.department_id, r.tags, r.handling_mode, r.unread]).sort()])).digest('hex');
  return { items, token };
}

export async function previewBulk(a: Actor, input: unknown) {
  const b = inputSchema.parse(input); const { items, token } = await evaluate(a, b.conversationIds, b.action);
  const n = (o: Item['outcome']) => items.filter((i) => i.outcome === o).length;
  return { items, token, counts: { total: items.length, willChange: n('change'), unchanged: n('nochange'), skipped: n('skip') }, note: 'Nothing has changed yet. Bulk actions never send messages.' };
}

async function applyOne(a: Actor, id: string, act: BulkAction) {
  switch (act.type) {
    case 'assign': return conv.assign(a, id, act.userId);
    case 'close': return conv.setOpen(a, id, false);
    case 'reopen': return conv.setOpen(a, id, true);
    case 'department': return conv.setDepartment(a, id, act.departmentId);
    case 'mark_read': return conv.markRead(a, id);
    case 'handling': return conv.setHandlingMode(a, id, act.mode);
    case 'add_tag': case 'remove_tag': return tx(async (c) => {
      if (!(await canSeeConversation(c, a, id))) throw new HttpError(404, 'conversation not found');
      await c.query('SELECT 1 FROM conversations WHERE id=$1 FOR UPDATE', [id]);
      await c.query(act.type === 'add_tag' ? `UPDATE conversations SET tags = CASE WHEN $2 = ANY(tags) THEN tags ELSE array_append(tags,$2) END WHERE id=$1` : `UPDATE conversations SET tags = array_remove(tags,$2) WHERE id=$1`, [id, act.tag]);
      await publish(c, a.workspaceId, 'conversation.updated', { conversationId: id });
    });
  }
}

export async function applyBulk(a: Actor, input: unknown) {
  const b = inputSchema.extend({ token: z.string().min(10), confirm: z.literal(true) }).parse(input);
  const { items, token } = await evaluate(a, b.conversationIds, b.action);
  if (token !== b.token) throw new HttpError(409, 'the conversations changed since you previewed this; preview again');
  const results: (Item & { done: boolean; error?: string })[] = [];
  for (const it of items) {
    if (it.outcome !== 'change') { results.push({ ...it, done: false }); continue; }
    try { await applyOne(a, it.id, b.action); results.push({ ...it, done: true }); } catch (e) { results.push({ ...it, done: false, outcome: 'skip', error: (e as Error).message }); }
  }
  const counts = { total: results.length, changed: results.filter((r) => r.done).length, unchanged: results.filter((r) => r.outcome === 'nochange').length, skipped: results.filter((r) => r.outcome === 'skip' && !r.error).length, failed: results.filter((r) => r.error).length };
  await audit(pool, { workspaceId: a.workspaceId, actorUserId: a.userId, action: 'bulk.apply', meta: { action: b.action.type, ...counts } });
  return { ok: counts.failed === 0, counts, results };
}
