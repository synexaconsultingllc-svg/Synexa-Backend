import { OnGatewayConnection, OnGatewayInit, SubscribeMessage, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { AccessService } from '../../common/access.service';
import { UUID_PATTERN } from '../../common/values';
import { DatabaseService } from '../../database/database.service';
import { RealtimeService } from './realtime.service';

/**
 * Socket.io for agents (the OmniDesk app).
 *
 *   const socket = io('http://localhost:4000', { auth: { token: accessToken, store: storeId } });
 *   socket.emit('ticket.join', { ticket_id });        // when a ticket is opened
 *   socket.on('message.created', (message) => …);
 */
// One socket.io server serves both gateways, and it takes its CORS options from THIS (the first) gateway: the widget's
// own `cors` option is ignored. The widget runs on shop websites (any origin), so the transport must allow any origin.
// This is safe: agents log in with a token in `auth` (not a cookie), and visitors are checked by the widget gateway
// (visitor token + the inbox's allowed_domains).
@WebSocketGateway({ cors: { origin: true, credentials: true } })
export class AgentsGateway implements OnGatewayInit, OnGatewayConnection {
  @WebSocketServer() server: Server;

  constructor(
    private readonly access: AccessService,
    private readonly db: DatabaseService,
    private readonly realtime: RealtimeService,
  ) {}

  afterInit(server: Server) {
    this.realtime.attachAgents(server);
  }

  // Same checks as the REST API: a valid login and a store the person works in
  async handleConnection(client: Socket) {
    const store = await this.checkLogin(client).catch(() => null); // e.g. database not reachable for a moment
    if (!store) {
      client.emit('error', { message: 'Please log in and choose a store' });
      client.disconnect(true);
      return;
    }
    client.data.store = store;
    await client.join([`store:${store.tenantId}`, `agent:${store.memberId}`]);
    client.emit('ready', { store: store.tenantId });
  }

  private async checkLogin(client: Socket) {
    const user = await this.access.checkToken(client.handshake.auth?.token);
    return user ? this.access.findStore(user, client.handshake.auth?.store) : null;
  }

  // Only tickets of your own store can be joined
  @SubscribeMessage('ticket.join')
  async joinTicket(client: Socket, body: { ticket_id?: string }) {
    const ticketId = body?.ticket_id;
    if (!client.data.store || typeof ticketId !== 'string' || !UUID_PATTERN.test(ticketId)) return { ok: false };
    const ticket = await this.db.forTenant(client.data.store.tenantId, (tx) => tx.tickets.findUnique({ where: { id: ticketId }, select: { id: true } }));
    if (!ticket) return { ok: false };
    await client.join(`ticket:${ticketId}`);
    return { ok: true };
  }

  @SubscribeMessage('ticket.leave')
  async leaveTicket(client: Socket, body: { ticket_id?: string }) {
    if (typeof body?.ticket_id === 'string') await client.leave(`ticket:${body.ticket_id}`);
    return { ok: true };
  }
}
