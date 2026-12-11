import { Tx } from '../../database/database.service';

/**
 * Every store counts its own tickets: #1001, #1002 …
 * Prisma needs the number up front, so we take the next one from the store's counter.
 */
export async function nextTicketNumber(tx: Tx, tenantId: string) {
  const { last_ticket_number } = await tx.tenants.update({
    where: { id: tenantId },
    data: { last_ticket_number: { increment: 1 } },
    select: { last_ticket_number: true },
  });
  return last_ticket_number;
}

/** A grey line in the conversation, e.g. "Alex changed the status to solved" */
export function addActivity(tx: Tx, tenantId: string, ticketId: string, content: string) {
  return tx.messages.create({
    data: { tenant_id: tenantId, ticket_id: ticketId, kind: 'activity', sender_type: 'system', sender_name: 'System', content },
  });
}

/**
 * A message OmniDesk itself sends to the customer (auto-resolve text, CSAT survey), in the store's name.
 * It is saved as "sending"; then OutboundService.deliver() sends it through the ticket's channel.
 */
export async function addSystemReply(tx: Tx, tenantId: string, ticketId: string, content: string, attributes: Record<string, string> = {}) {
  const store = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
  return tx.messages.create({
    data: {
      tenant_id: tenantId,
      ticket_id: ticketId,
      kind: 'outgoing',
      sender_type: 'system',
      sender_name: store.name,
      content,
      content_attributes: attributes,
      delivery_status: 'sending',
    },
  });
}

/** The report dates that go with a new status (solved_at / closed_at; both are cleared when a ticket is reopened) */
export function statusDates(status: string) {
  if (status === 'solved') return { solved_at: new Date() };
  if (status === 'closed') return { closed_at: new Date() };
  return { solved_at: null, closed_at: null };
}

// The automatic labels (the AI and the system put them on tickets, so the team does not have to)
const AUTO_LABEL_COLORS: Record<string, string> = {
  'ai-reply': '#7c3aed', // Captain answered
  'ai-review': '#d97706', // a Captain draft waits for review
  escalated: '#dc2626', // handed over to a person
  resolved: '#16a34a', // the ticket is solved
  'csat-sent': '#0891b2', // the satisfaction survey was sent
  spam: '#6b7280',
  'non-support-related': '#6b7280',
};

/** Puts a label on a ticket. The label is made the first time (hidden in the sidebar, the team can change that). */
export async function addTicketLabel(tx: Tx, tenantId: string, ticketId: string, title: string) {
  const label = await tx.labels.upsert({
    where: { tenant_id_title: { tenant_id: tenantId, title } },
    create: { tenant_id: tenantId, title, color: AUTO_LABEL_COLORS[title] ?? '#2a78d6', show_in_sidebar: false, description: 'Added automatically' },
    update: {},
    select: { id: true },
  });
  await tx.ticket_labels.createMany({ data: [{ tenant_id: tenantId, ticket_id: ticketId, label_id: label.id }], skipDuplicates: true });
}

export function removeTicketLabel(tx: Tx, ticketId: string, title: string) {
  return tx.ticket_labels.deleteMany({ where: { ticket_id: ticketId, labels: { title } } });
}
