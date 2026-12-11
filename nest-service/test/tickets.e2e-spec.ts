import { INestApplication } from '@nestjs/common';
import { ABC, ABC_INBOX, adminDb, ALEX_MEMBER, ALI_MEMBER, api, cleanUp, login, ORDER_BOT, startApp } from './helpers';

type Message = { id: string; kind: string; sender_type: string; content: string; draft: { status: string } | null };

describe('Tickets and messages', () => {
  let app: INestApplication;
  let alex: string; // administrator
  let ali: string; // agent

  beforeAll(async () => {
    app = await startApp();
    [alex, ali] = await Promise.all([login(app, 'alex@abcfashion.pk'), login(app, 'ali@abcfashion.pk')]);
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('create: gets the next ticket number and an activity line', async () => {
    const a = (await api(app, ali).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E First' }).expect(201)).body;
    const b = (await api(app, ali).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Second' }).expect(201)).body;
    expect(b.number).toBe(a.number + 1);
    expect(a.status).toBe('new');

    const messages: Message[] = (await api(app, ali).get(`/tickets/${a.id}/messages`).expect(200)).body;
    expect(messages.map((m) => m.kind)).toEqual(['activity']);
  });

  it('assign, reply, change status', async () => {
    const ticket = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Where is my parcel' }).expect(201)).body;

    // Alex assigns it to Ali → Ali gets a notification
    const assigned = (await api(app, alex).patch(`/tickets/${ticket.id}`, { assignee_member_id: ALI_MEMBER }).expect(200)).body;
    expect(assigned.tenant_members.id).toBe(ALI_MEMBER);
    const db = await adminDb();
    const bell = await db
      .query(`SELECT type FROM notifications WHERE ticket_id = $1 AND recipient_member_id = $2`, [ticket.id, ALI_MEMBER])
      .finally(() => db.end());
    expect(bell.rows).toEqual([{ type: 'assigned' }]);

    // "mine" view for Ali now has it
    const mine = (await api(app, ali).get('/tickets?view=mine').expect(200)).body;
    expect(mine.data.map((t: { id: string }) => t.id)).toContain(ticket.id);

    // Ali replies → the new ticket becomes open; a private note does not change anything
    await api(app, ali).post(`/tickets/${ticket.id}/messages`, { kind: 'note', content: 'Checking with the courier' }).expect(201);
    expect((await api(app, ali).get(`/tickets/${ticket.id}`).expect(200)).body.status).toBe('new');
    await api(app, ali).post(`/tickets/${ticket.id}/messages`, { kind: 'outgoing', content: 'It arrives tomorrow' }).expect(201);
    const afterReply = (await api(app, ali).get(`/tickets/${ticket.id}`).expect(200)).body;
    expect(afterReply.status).toBe('open');
    expect(afterReply.first_replied_at).not.toBeNull(); // set by the database trigger

    // Solve → solved_at is set; reopen → cleared
    const solved = (await api(app, ali).patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(200)).body;
    expect(solved.solved_at).not.toBeNull();
    const reopened = (await api(app, ali).patch(`/tickets/${ticket.id}`, { status: 'open' }).expect(200)).body;
    expect(reopened.solved_at).toBeNull();

    // Bad values are refused
    await api(app, ali).patch(`/tickets/${ticket.id}`, { status: 'done' }).expect(400);
    await api(app, ali).post(`/tickets/${ticket.id}/messages`, { kind: 'incoming', content: 'x' }).expect(400);
  });

  it('a required field must be filled before solving', async () => {
    const db = await adminDb();
    await db
      .query(
        `INSERT INTO custom_attribute_definitions (tenant_id, applies_to, display_name, key, value_type, required_before_solve)
         VALUES ($1, 'ticket', 'E2E Refund reason', 'e2e_reason', 'text', true)`,
        [ABC],
      )
      .finally(() => db.end());
    try {
      const ticket = (await api(app, ali).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Refund' }).expect(201)).body;
      const refused = await api(app, ali).patch(`/tickets/${ticket.id}`, { status: 'solved' }).expect(400);
      expect(refused.body.message).toContain('E2E Refund reason');
      await api(app, ali).patch(`/tickets/${ticket.id}`, { status: 'solved', custom_attributes: { e2e_reason: 'Damaged' } }).expect(200);
    } finally {
      // remove the e2e_reason field again right away, so other tickets are not affected
      const db2 = await adminDb();
      await db2.query(`DELETE FROM custom_attribute_definitions WHERE key = 'e2e_reason'`).finally(() => db2.end());
    }
  });

  it('labels on a ticket', async () => {
    const ticket = (await api(app, ali).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Labels' }).expect(201)).body;
    const label = (await api(app, alex).post('/labels', { title: 'e2e-urgent' }).expect(201)).body;
    const res = await api(app, ali).put(`/tickets/${ticket.id}/labels`, { label_ids: [label.id] }).expect(200);
    expect(res.body.ticket_labels.map((l: { labels: { title: string } }) => l.labels.title)).toEqual(['e2e-urgent']);
    const filtered = (await api(app, ali).get('/tickets?label=e2e-urgent').expect(200)).body;
    expect(filtered.data.map((t: { id: string }) => t.id)).toEqual([ticket.id]);
  });

  describe('AI review mode (Captain drafts)', () => {
    let ticketId: string;

    // Captain writes a draft that waits for review (Alex is the chosen reviewer) and the ticket gets "ai-review".
    // A ticket has at most one waiting draft at a time.
    async function captainWritesDraft(text: string) {
      const db = await adminDb();
      try {
        const m = await db.query(
          `INSERT INTO messages (tenant_id, ticket_id, kind, sender_type, sender_assistant_id, sender_name, content)
           VALUES ($1, $2, 'ai_draft', 'assistant', $3, 'Order Desk Bot', $4) RETURNING id`,
          [ABC, ticketId, ORDER_BOT, text],
        );
        await db.query(
          `INSERT INTO ai_drafts (message_id, tenant_id, ticket_id, assistant_id, reviewer_member_id) VALUES ($1, $2, $3, $4, $5)`,
          [m.rows[0].id, ABC, ticketId, ORDER_BOT, ALEX_MEMBER],
        );
        await db.query(
          `INSERT INTO ticket_labels (tenant_id, ticket_id, label_id)
           SELECT $1::uuid, $2::uuid, id FROM labels WHERE tenant_id = $1::uuid AND title = 'ai-review'
           ON CONFLICT DO NOTHING`,
          [ABC, ticketId],
        );
        return m.rows[0].id as string;
      } finally {
        await db.end(); // an open connection would keep the test run from finishing
      }
    }

    const labelsOf = async (id: string) =>
      (await api(app, alex).get(`/tickets/${id}`).expect(200)).body.ticket_labels.map((l: { labels: { title: string } }) => l.labels.title);

    beforeAll(async () => {
      ticketId = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Draft review' }).expect(201)).body.id;
    });

    it('send an edited draft (only the reviewer or an administrator may)', async () => {
      const draftId = await captainWritesDraft('Your order ships today.');
      expect(await labelsOf(ticketId)).toEqual(['ai-review']);

      await api(app, ali).post(`/tickets/${ticketId}/drafts/${draftId}/send`).expect(403); // Ali is not the reviewer

      const sent = (await api(app, alex).post(`/tickets/${ticketId}/drafts/${draftId}/send`, { content: 'Your order ships today!' }).expect(200)).body;
      expect(sent).toMatchObject({ kind: 'outgoing', sender_type: 'assistant', content: 'Your order ships today!' });
      await api(app, alex).post(`/tickets/${ticketId}/drafts/${draftId}/send`).expect(409); // already decided
      expect(await labelsOf(ticketId)).toEqual([]); // nothing waits any more
    });

    it('discard a draft', async () => {
      const draftId = await captainWritesDraft('We offer 10% off for 20+ items.');
      await api(app, alex).post(`/tickets/${ticketId}/drafts/${draftId}/discard`).expect(200);
      expect(await labelsOf(ticketId)).toEqual([]);

      const messages: Message[] = (await api(app, alex).get(`/tickets/${ticketId}/messages`).expect(200)).body;
      expect(messages.filter((m) => m.draft).map((m) => m.draft!.status)).toEqual(['sent', 'discarded']);
    });
  });
});
