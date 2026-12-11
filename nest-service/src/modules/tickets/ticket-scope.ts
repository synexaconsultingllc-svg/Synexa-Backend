import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StoreContext } from '../../common/decorators';
import { Tx } from '../../database/database.service';

/**
 * Which tickets this person may see and work on.
 * Administrators and agents without a custom role: all of them (null = no limit).
 * Custom roles (Settings → Custom roles), like Chatwoot:
 *   conversation_manage                 all tickets
 *   conversation_unassigned_manage      unassigned tickets + their own
 *   conversation_participating_manage   their own + the ones they took part in
 *   none of these                       no tickets
 */
export function ticketScope(store: StoreContext): Prisma.ticketsWhereInput | null {
  const can = (permission: string) => store.permissions?.includes(permission);
  if (!store.permissions || can('conversation_manage')) return null;

  const allowed: Prisma.ticketsWhereInput[] = [];
  if (can('conversation_unassigned_manage') || can('conversation_participating_manage')) allowed.push({ assignee_member_id: store.memberId });
  if (can('conversation_unassigned_manage')) allowed.push({ assignee_member_id: null });
  if (can('conversation_participating_manage')) allowed.push({ ticket_participants: { some: { member_id: store.memberId } } });
  return allowed.length ? { OR: allowed } : { id: { in: [] } };
}

/** 404 when the ticket doesn't exist or is outside this person's scope */
export async function mustSeeTicket(tx: Tx, store: StoreContext, ticketId: string) {
  const ticket = await tx.tickets.findFirst({ where: { AND: [{ id: ticketId }, ticketScope(store) ?? {}] } });
  if (!ticket) throw new NotFoundException('Ticket not found');
  return ticket;
}
