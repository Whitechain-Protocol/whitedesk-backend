import type { HelpDeskTicket } from './types';

/**
 * Single source of the ticket card 3-dot menu rules.
 * Pure functions only: the menu, the handlers and `npm run test:routing` read the same answer.
 * Rules in plain words: project_plans/agent/07_BILET_MENUSU_VE_BILET_KURALLARI.md
 */
export type TicketViewerRole = 'founder' | 'global_admin' | 'admin' | 'none';

export interface TicketActionInput {
  ticket: HelpDeskTicket;
  viewerRole: TicketViewerRole;
  /** Role of the person who opened the ticket */
  ownerRole: TicketViewerRole;
  isTicketOwner: boolean;
  isAssignedToMe: boolean;
  inDestruction: boolean;
  hasDiagnostics: boolean;
  /** From `canRateTicket`: the settings of the enterprise and the waiting time */
  canRate: boolean;
}

export interface TicketActionFlags {
  inspectDiagnostics: boolean;
  deleteDiagnostics: boolean;
  attachDiagnostics: boolean;
  rateSupport: boolean;
  /** The assigned admin says it is solved; the user confirms */
  markResolved: boolean;
  viewReceipt: boolean;
  takeOver: boolean;
  changeUnit: boolean;
  handOver: boolean;
  cancelHandOver: boolean;
  /** Only the ticket owner */
  startDeletion: boolean;
  stopDeletion: boolean;
  grantAdmin: boolean;
  assignGlobalAdmin: boolean;
  revokeAdmin: boolean;
  blockUser: boolean;
  deleteTicket: boolean;
  deleteUser: boolean;
}

const RANK: Record<TicketViewerRole, number> = { founder: 3, global_admin: 2, admin: 1, none: 0 };

export function resolveTicketActions(i: TicketActionInput): TicketActionFlags {
  const rank = RANK[i.viewerRole] ?? 0;
  const ownerRank = RANK[i.ownerRole] ?? 0;
  const isAdmin = rank >= 1;
  const isGlobalOrFounder = rank >= 2;
  const participant = i.isTicketOwner || i.isAssignedToMe;
  const notSelf = !i.isTicketOwner;
  const outranks = rank > ownerRank;
  // A support ticket to TheWhite belongs to somebody of another enterprise: no authority over that person here.
  const ownerIsInMyEnterprise = i.ticket.category !== 'root_support';

  return {
    inspectDiagnostics: participant && i.hasDiagnostics,
    deleteDiagnostics: participant && i.hasDiagnostics,
    attachDiagnostics: participant && !i.hasDiagnostics,
    rateSupport: !isAdmin && i.canRate,
    markResolved:
      isAdmin &&
      i.isAssignedToMe &&
      notSelf &&
      !i.ticket.is_discussion &&
      !i.ticket.resolved_at &&
      (i.ticket.status === 'open' || i.ticket.status === 'answered'),
    viewReceipt: participant && i.ticket.status === 'closed' && Boolean(i.ticket.receipt),
    takeOver: isAdmin && !i.isAssignedToMe,
    changeUnit: isAdmin,
    handOver: isAdmin && i.isAssignedToMe && i.ticket.transfer_status !== 'pending',
    cancelHandOver: isAdmin && i.isAssignedToMe && i.ticket.transfer_status === 'pending',
    startDeletion: i.isTicketOwner && !i.inDestruction,
    stopDeletion: i.inDestruction,
    grantAdmin: isGlobalOrFounder && notSelf && ownerIsInMyEnterprise && i.ownerRole === 'none',
    assignGlobalAdmin:
      notSelf &&
      i.isAssignedToMe &&
      ownerRank < RANK.global_admin &&
      (i.viewerRole === 'founder' || (i.viewerRole === 'global_admin' && i.ownerRole === 'admin')),
    revokeAdmin: isGlobalOrFounder && notSelf && ownerIsInMyEnterprise && i.ownerRole !== 'none' && outranks,
    blockUser: isAdmin && i.isAssignedToMe && notSelf && ownerIsInMyEnterprise && outranks,
    // An ordinary admin never deletes: his copies stay for the data harvest
    deleteTicket: isGlobalOrFounder,
    deleteUser: isGlobalOrFounder && notSelf && ownerIsInMyEnterprise && i.ownerRole === 'none',
  };
}
