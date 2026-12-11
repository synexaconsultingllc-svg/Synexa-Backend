import { INestApplication } from '@nestjs/common';
import { io, Socket } from 'socket.io-client';
import request from 'supertest';
import { agentSocket, api, baseUrl, cleanUp, login, startApp, waitFor } from './helpers';

// The chat widget on a shop website: no login, a public inbox token + a visitor token
describe('Website chat widget', () => {
  let app: INestApplication;
  let alex: string;
  let agent: Socket;
  let visitor: Socket | undefined;
  let token: string;
  let inboxId: string;
  let visitorToken: string;
  let ticketId: string;

  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await startApp();
    alex = await login(app, 'alex@abcfashion.pk');
    agent = await agentSocket(app, alex);
    const inbox = (
      await api(app, alex)
        .post('/inboxes', {
          name: 'E2E Website',
          channel_type: 'web',
          greeting_enabled: true,
          greeting_message: 'Hi! How can we help?',
          prechat_enabled: true,
          prechat_fields: [
            { key: 'name', label: 'Name', enabled: true, required: false },
            { key: 'email', label: 'Email', enabled: true, required: true },
          ],
          widget_settings: { color: '#111111', title: 'E2E Shop' },
        })
        .expect(201)
    ).body;
    inboxId = inbox.id;
    token = inbox.channel_key;
  });
  afterAll(async () => {
    agent?.disconnect();
    visitor?.disconnect();
    await app.close();
    await cleanUp();
  });

  it('a new website inbox gets its widget token right away', async () => {
    expect(token).toMatch(/^web_/);
    expect((await api(app, alex).get(`/inboxes/${inboxId}`)).body.connection_status).toBe('connected');
  });

  it('widget.js and the demo page are served', async () => {
    const script = await http().get('/widget.js').expect(200);
    expect(script.headers['content-type']).toContain('javascript');
    await http().get('/widget-demo.html').expect(200);
  });

  it('config: look, greeting, pre-chat form', async () => {
    const config = (await http().get(`/widget/config?token=${token}`).expect(200)).body;
    expect(config).toMatchObject({ name: 'E2E Website', widget: { title: 'E2E Shop' }, greeting: 'Hi! How can we help?', online: true });
    expect(config.prechat.fields).toHaveLength(2);
    await http().get('/widget/config?token=web_nope_nope').expect(404);
  });

  it('the pre-chat form checks required fields, then gives a visitor token', async () => {
    const refused = await http().post('/widget/sessions').send({ token, name: 'E2E Visitor' }).expect(400);
    expect(refused.body.message).toContain('Email');
    const res = await http().post('/widget/sessions').send({ token, name: 'E2E Visitor', email: 'e2e-visitor@example.com' }).expect(201);
    visitorToken = res.body.visitor_token;
    expect(visitorToken.length).toBeGreaterThan(30);
  });

  it('without a (valid) visitor token you cannot write or read', async () => {
    await http().post('/widget/messages').send({ token, content: 'hi' }).expect(401);
    await http().get(`/widget/messages?token=${token}`).set('x-visitor-token', 'made-up').expect(401);
  });

  it('customer writes → ticket, live for agents; agent replies → live in the widget; notes stay private', async () => {
    visitor = io(`${baseUrl(app)}/widget`, { auth: { token, visitor_token: visitorToken }, transports: ['websocket'], forceNew: true });
    await waitFor(visitor, 'ready');

    const agentSees = waitFor(agent, 'message.created', (m: any) => m.content === 'Is the 50ml serum in stock?');
    const sent = await http().post('/widget/messages').set('x-visitor-token', visitorToken).send({ token, content: 'Is the 50ml serum in stock?' }).expect(201);
    expect(sent.body).toMatchObject({ kind: 'incoming', content: 'Is the 50ml serum in stock?' });
    ticketId = (await agentSees).ticket_id;

    const ticket = (await api(app, alex).get(`/tickets/${ticketId}`).expect(200)).body;
    expect(ticket.contacts).toMatchObject({ name: 'E2E Visitor', email: 'e2e-visitor@example.com' });

    const visitorSees = waitFor(visitor, 'message.created', (m: any) => m.content === 'Yes, 12 left!');
    const reply = (await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'outgoing', content: 'Yes, 12 left!' }).expect(201)).body;
    expect(reply.delivery_status).toBe('sent');
    const live = await visitorSees;
    expect(live.sender_name).toBe('Alex Mercer');
    expect(live).not.toHaveProperty('sender_member_id'); // the widget only gets the public fields

    await api(app, alex).post(`/tickets/${ticketId}/messages`, { kind: 'note', content: 'E2E private note' }).expect(201);
    const history = (await http().get(`/widget/messages?token=${token}`).set('x-visitor-token', visitorToken).expect(200)).body;
    expect(history.map((m: any) => m.content)).toEqual(['Is the 50ml serum in stock?', 'Yes, 12 left!']);

    // "after" = only what the widget missed
    const missed = (await http().get(`/widget/messages?token=${token}&after=${history[0].id}`).set('x-visitor-token', visitorToken).expect(200)).body;
    expect(missed.map((m: any) => m.content)).toEqual(['Yes, 12 left!']);
  });

  it('"New chat" starts another ticket; ticket_id writes into the chosen one', async () => {
    const send = (body: object) => http().post('/widget/messages').set('x-visitor-token', visitorToken).send({ token, ...body }).expect(201);

    const second = (await send({ content: 'E2E second question', new_chat: true })).body;
    expect(second.ticket_id).not.toBe(ticketId); // the first ticket is still open, but this is a new chat

    const backInFirst = (await send({ content: 'E2E back in the first chat', ticket_id: ticketId })).body;
    expect(backInFirst.ticket_id).toBe(ticketId);

    // no hint → the newest ticket; a ticket id that is not theirs is ignored
    const plain = (await send({ content: 'E2E no hint' })).body;
    expect(plain.ticket_id).toBe(second.ticket_id);
    const foreign = (await send({ content: 'E2E foreign ticket id', ticket_id: '00000000-0000-4000-8000-000000000000' })).body;
    expect(foreign.ticket_id).toBe(second.ticket_id);
  });

  it('a socket with a wrong visitor token is refused', async () => {
    const stranger = io(`${baseUrl(app)}/widget`, { auth: { token, visitor_token: 'made-up' }, transports: ['websocket'], forceNew: true });
    await waitFor(stranger, 'disconnect');
    stranger.close();
  });

  it('an agent socket without a login is refused', async () => {
    const stranger = io(baseUrl(app), { auth: { token: 'not-a-token' }, transports: ['websocket'], forceNew: true });
    await waitFor(stranger, 'disconnect');
    stranger.close();
  });

  it("allowed_domains: only the shop's own website may use the widget", async () => {
    await api(app, alex).patch(`/inboxes/${inboxId}`, { config: { allowed_domains: ['abcfashion.pk'] } }).expect(200);
    await http().get(`/widget/config?token=${token}`).set('origin', 'https://evil.example').expect(403);
    await http().get(`/widget/config?token=${token}`).set('origin', 'https://shop.abcfashion.pk').expect(200);
  });

  it('CORS: widget routes answer any website, other routes only our frontend', async () => {
    const widget = await http().options('/widget/messages').set('origin', 'https://any-shop.example').set('access-control-request-method', 'POST');
    expect(widget.headers['access-control-allow-origin']).toBe('https://any-shop.example');
    const other = await http().options('/tickets').set('origin', 'https://any-shop.example').set('access-control-request-method', 'GET');
    expect(other.headers['access-control-allow-origin']).toBe('http://localhost:3000');
  });
});
