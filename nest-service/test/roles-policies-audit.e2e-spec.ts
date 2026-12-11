import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { InboundService } from '../src/modules/channels/inbound.service';
import { MailService } from '../src/modules/mail/mail.service';
import { ABC_INBOX, ALEX_MEMBER, api, cleanUp, login, startApp, TEST_AGENT } from './helpers';

// Part D (2): custom roles (enforced), assignment policies (used by auto-assign), inbox agents + business hours,
// audit logs and SSO settings. Fresh test agents / a fresh store, so the demo agents never change.
describe('Custom roles, assignment policies, audit logs and SSO', () => {
  let app: INestApplication;
  let alex: string;
  let ali: string;
  const http = () => request(app.getHttpServer());

  // An admin invites someone; they accept → their token and member id
  const newAgent = async (adminToken: string, email: string, store?: string) => {
    const agent = (await api(app, adminToken, store).post('/agents', { name: `E2E ${email}`, email }).expect(201)).body;
    const mail = [...app.get(MailService).recent].reverse().find((m) => m.to === email)!;
    const token = mail.text.match(/token=([\w-]+)/)![1];
    const session = (await http().post('/auth/accept-invite').set('user-agent', TEST_AGENT).send({ token, password: 'password123' }).expect(200)).body;
    return { token: session.access_token as string, memberId: agent.id as string };
  };

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    ali = await login(app, 'ali@abcfashion.pk');
  });
  afterAll(async () => {
    await app.close();
    await cleanUp();
  });

  it('custom roles: only what the role allows (tickets and contacts)', async () => {
    await api(app, ali).post('/custom-roles', { name: 'E2E Nope', permissions: ['contact_manage'] }).expect(403);
    await api(app, alex).post('/custom-roles', { name: 'E2E Bad', permissions: ['delete_everything'] }).expect(400);
    await api(app, alex).post('/custom-roles', { name: 'E2E Empty', permissions: [] }).expect(400);
    const role = (await api(app, alex).post('/custom-roles', { name: 'E2E Unassigned only', permissions: ['conversation_unassigned_manage'] }).expect(201)).body;

    const limited = await newAgent(alex, 'e2e-limited@example.com');
    await api(app, alex).patch(`/agents/${limited.memberId}`, { custom_role_id: role.id }).expect(200);

    const alexs = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Alex own', assignee_member_id: ALEX_MEMBER }).expect(201)).body;
    const open = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E Nobody yet' }).expect(201)).body;
    const theirs = (await api(app, alex).post('/tickets', { inbox_id: ABC_INBOX, subject: 'E2E For limited', assignee_member_id: limited.memberId }).expect(201)).body;

    const seen = async () => (await api(app, limited.token).get('/tickets?per_page=100&search=E2E').expect(200)).body.data.map((t: any) => t.subject).sort();
    expect(await seen()).toEqual(['E2E For limited', 'E2E Nobody yet']);
    await api(app, limited.token).get(`/tickets/${alexs.id}`).expect(404);
    await api(app, limited.token).get(`/tickets/${alexs.id}/messages`).expect(404);
    await api(app, limited.token).post(`/tickets/${alexs.id}/messages`, { kind: 'note', content: 'sneaky' }).expect(404);
    await api(app, limited.token).patch(`/tickets/${alexs.id}`, { priority: 'urgent' }).expect(404);
    await api(app, limited.token).get(`/tickets/${open.id}`).expect(200);
    await api(app, limited.token).get('/contacts').expect(403); // no "Manage contacts"

    // A new role takes effect on the next request
    await api(app, alex).patch(`/custom-roles/${role.id}`, { permissions: ['conversation_participating_manage', 'contact_manage'] }).expect(200);
    expect(await seen()).toEqual(['E2E For limited']);
    await api(app, limited.token).get('/contacts').expect(200);
    expect(theirs.id).toBeDefined();

    // Without a custom role: everything again
    await api(app, alex).patch(`/agents/${limited.memberId}`, { custom_role_id: null }).expect(200);
    expect(await seen()).toEqual(['E2E Alex own', 'E2E For limited', 'E2E Nobody yet']);
  });

  it('inbox agents + round-robin policy with a capacity; business hours are saved', async () => {
    const owner = (await http().post('/auth/signup').set('user-agent', TEST_AGENT)
      .send({ name: 'E2E Boss', email: 'e2e-boss@example.com', password: 'password123', store_name: 'E2E Busy Store' }).expect(201)).body;
    const store = owner.stores[0].tenant_id;
    const boss = api(app, owner.access_token, store);
    const first = await newAgent(owner.access_token, 'e2e-first@example.com', store);
    const second = await newAgent(owner.access_token, 'e2e-second@example.com', store);
    for (const agent of [first, second]) await api(app, agent.token, store).patch('/agents/me', { availability: 'online' }).expect(200);

    const inbox = (await boss.post('/inboxes', { name: 'E2E Busy Web', channel_type: 'web', auto_assign: true }).expect(201)).body;
    const saved = (await boss.patch(`/inboxes/${inbox.id}`, {
      member_ids: [first.memberId, second.memberId],
      business_hours: [{ day_of_week: 1, is_open: true, opens_at: '09:00', closes_at: '17:30' }, { day_of_week: 0, is_open: false, opens_at: '09:00', closes_at: '18:00' }],
    }).expect(200)).body;
    expect(saved.inbox_members.map((m: any) => m.member_id).sort()).toEqual([first.memberId, second.memberId].sort());
    expect(saved.inbox_business_hours.map((d: any) => [d.day_of_week, d.is_open, d.closes_at.slice(11, 16)])).toEqual([[0, false, '18:00'], [1, true, '17:30']]);
    await boss.patch(`/inboxes/${inbox.id}`, { business_hours: [{ day_of_week: 2, is_open: true, opens_at: '18:00', closes_at: '09:00' }] }).expect(400);

    await boss.post('/assignment-policies', { name: 'E2E Turns', method: 'round_robin', agent_capacity: 2, inbox_ids: [inbox.id] }).expect(201);
    const assigned: (string | null)[] = [];
    for (let i = 1; i <= 5; i++) {
      const { ticket } = (await app.get(InboundService).receive({ inboxId: inbox.id, tenantId: store }, { sourceId: `e2e-busy-${i}`, name: `E2E Busy ${i}`, text: `E2E question ${i}` })) as any;
      assigned.push(ticket.assignee_member_id);
      await new Promise((r) => setTimeout(r, 20)); // different "last ticket" times
    }
    // They take turns (1-2-1-2), and with 2 open tickets each nobody gets the 5th
    expect(assigned[0]).not.toBe(assigned[1]);
    expect(assigned[2]).toBe(assigned[0]);
    expect(assigned[3]).toBe(assigned[1]);
    expect(assigned[4]).toBeNull();
    expect(new Set(assigned.slice(0, 4))).toEqual(new Set([first.memberId, second.memberId]));
  }, 180_000); // a new store, two invites and five customer messages: many database trips

  it('the demo ids (not "version 4" uuids) work as inbox agents and policy inboxes', async () => {
    // Seed ids like b1000000-0000-0000-0000-000000000001 are valid Postgres ids; @IsUUID() would refuse them
    const inbox = (await api(app, alex).post('/inboxes', { name: 'E2E Demo ids', channel_type: 'web' }).expect(201)).body;
    const saved = (await api(app, alex).patch(`/inboxes/${inbox.id}`, { member_ids: [ALEX_MEMBER] }).expect(200)).body;
    expect(saved.inbox_members).toEqual([{ member_id: ALEX_MEMBER }]);
    const policy = (await api(app, alex).post('/assignment-policies', { name: 'E2E Demo inbox policy', method: 'balanced', enabled: false, inbox_ids: [ABC_INBOX] }).expect(201)).body;
    expect(policy.assignment_policy_inboxes).toEqual([{ inbox_id: ABC_INBOX }]);
    await api(app, alex).delete(`/assignment-policies/${policy.id}`).expect(200);
  });

  it('audit logs: administrators\' settings changes, not agents\' own status or running a macro', async () => {
    const label = (await api(app, alex).post('/labels', { title: 'e2e-audited' }).expect(201)).body;
    await api(app, alex).patch(`/labels/${label.id}`, { color: '#2a78d6' }).expect(200);
    await api(app, ali).patch('/agents/me', { availability: 'busy' }).expect(200);
    await api(app, ali).patch('/agents/me', { availability: 'online' }).expect(200);

    await api(app, ali).get('/audit-logs').expect(403);
    const logs = (await api(app, alex).get('/audit-logs?per_page=50').expect(200)).body.data;
    const aboutLabel = logs.filter((l: any) => l.entity_id === label.id).map((l: any) => [l.action, l.changes?.fields, l.changes?.name, l.actor_name]);
    expect(aboutLabel).toEqual([
      ['label.updated', ['color'], 'e2e-audited', 'Alex Mercer'],
      ['label.created', ['title'], 'e2e-audited', 'Alex Mercer'],
    ]);
    expect(logs.some((l: any) => l.action.startsWith('agent.') && l.actor_name === 'Ali Hassan')).toBe(false);
  });

  it('SSO settings: saved; turning on needs the URL and the certificate', async () => {
    await api(app, ali).get('/account/sso').expect(403);
    const before = (await api(app, alex).get('/account/sso').expect(200)).body;
    await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'https://idp.example.com/sso' }).expect(400);
    await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'http://not-safe.example.com', idp_certificate: 'x' }).expect(400);
    const cert = '-----BEGIN CERTIFICATE-----\nMIIBE2E\n-----END CERTIFICATE-----';
    const saved = (await api(app, alex).put('/account/sso', { enabled: true, idp_sso_url: 'https://idp.example.com/sso', idp_certificate: cert }).expect(200)).body;
    expect(saved).toMatchObject({ enabled: true, idp_sso_url: 'https://idp.example.com/sso' });
    // Put it back the way it was
    await api(app, alex).put('/account/sso', { enabled: before.enabled, idp_sso_url: before.idp_sso_url, idp_certificate: before.idp_certificate }).expect(200);
  });
});
