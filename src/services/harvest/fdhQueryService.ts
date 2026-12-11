import * as Sharing from 'expo-sharing';
import { i18nService } from '../i18nService';
import { bytesToBase64 } from '../vaultEngine/vaultKeys';
import { HarvestDb } from './harvestDb';
import type { HarvestSummary } from './types';

export interface FDHUnifiedAttachment {
  id?: string;
  name: string;
  type?: string;
  mimeType?: string;
  size?: number;
}

export interface FDHUnifiedMessage {
  id: string;
  ticketId: string;
  senderType: 'user' | 'admin';
  senderAlias: string;
  isInternal: boolean;
  isWhisper: boolean;
  content: string;
  createdAt: number;
  attachmentName?: string | null;
  attachmentType?: string | null;
  attachments?: FDHUnifiedAttachment[];
}

export interface FDHUnifiedTicket {
  id: string;
  ticketNumber: string;
  tenantBlindId: string;
  tenantName: string;
  organizationId: string;
  applicationId: string;
  title: string;
  status: 'open' | 'pending' | 'resolved' | 'closed' | string;
  priority: 'low' | 'medium' | 'high' | 'urgent' | string;
  creatorType: 'user' | 'admin' | string;
  creatorBlindId: string;
  creatorAlias: string;
  assignedAdminBlindId?: string | null;
  assignedAdminAlias?: string | null;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  attachmentCount: number;
  messages: FDHUnifiedMessage[];
}

export interface FDHBatchSummary {
  jobId: string;
  harvestedAt: number;
  harvestedByRole: string;
  tenantName: string;
  totalTickets: number;
  totalMessages: number;
  totalAttachments: number;
  sourceType: 'sqlite' | 'postgres';
  endpointUrl?: string;
}

export interface FDHFilterCriteria {
  searchQuery?: string;
  targetRole?: 'all' | 'admin' | 'user';
  status?: 'all' | 'open' | 'pending' | 'resolved' | 'closed';
  hasAttachments?: boolean;
  tenantFilter?: string;
  orgFilter?: string;
  appFilter?: string;
}

export interface FDHPostgresConfig {
  endpointUrl: string;
  apiKey?: string;
  databaseName?: string;
  sslEnabled?: boolean;
}

class FDHQueryService {
  /** Harvests stored on this phone, newest first. */
  public async listHarvests(): Promise<HarvestSummary[]> {
    const out: HarvestSummary[] = [];
    for (const jobId of await HarvestDb.listJobIds()) {
      const summary = (await HarvestDb.open(jobId)).summary();
      if (summary) out.push(summary);
    }
    return out;
  }

  /** Reads one harvest from its SQLite database. */
  public async loadLocalHarvest(jobId: string): Promise<{ batch: FDHBatchSummary; tickets: FDHUnifiedTicket[] }> {
    const db = await HarvestDb.open(jobId);
    const summary = db.summary();
    if (!summary) throw new Error(i18nService.t('fdh.audit.local_load_error'));

    const filesByMessage = new Map<string, FDHUnifiedAttachment[]>();
    const fileCount = new Map<string, number>();
    for (const a of db.readAttachments()) {
      const list = filesByMessage.get(a.message_id) || [];
      list.push({ id: a.id, name: a.file_name || i18nService.t('fdh.untitled'), type: a.mime_type || '', size: a.file_size });
      filesByMessage.set(a.message_id, list);
      fileCount.set(a.ticket_id, (fileCount.get(a.ticket_id) || 0) + 1);
    }
    const messagesByTicket = new Map<string, FDHUnifiedMessage[]>();
    for (const m of db.readMessages()) {
      const list = messagesByTicket.get(m.ticket_id) || [];
      list.push({
        id: m.id,
        ticketId: m.ticket_id,
        senderType: m.sender_type,
        senderAlias: m.sender_alias,
        isInternal: Boolean(m.is_internal),
        isWhisper: Boolean(m.is_whisper),
        content: m.content,
        createdAt: m.created_at,
        attachments: filesByMessage.get(m.id) || [],
      });
      messagesByTicket.set(m.ticket_id, list);
    }
    const tickets: FDHUnifiedTicket[] = db.readTickets().map((t) => {
      const messages = messagesByTicket.get(t.id) || [];
      return {
        id: t.id,
        ticketNumber: t.id,
        tenantBlindId: t.enterprise_blind_id || '',
        tenantName: summary.enterpriseName || i18nService.t('fdh.default_tenant_name'),
        organizationId: !t.unit_id || t.unit_id === 'default' ? i18nService.t('fdh.default_org_name') : t.unit_id,
        applicationId: t.app_id || 'whitedesk',
        title: t.title || i18nService.t('fdh.untitled'),
        status: t.status,
        priority: 'medium',
        // A discussion is opened by an admin, every other ticket by a user or by an admin asking for support
        creatorType: t.is_discussion || messages[0]?.senderType === 'admin' ? 'admin' : 'user',
        creatorBlindId: t.creator_blind_id || '',
        creatorAlias: t.creator_alias,
        assignedAdminBlindId: t.assigned_admin_blind_id,
        assignedAdminAlias: t.assigned_admin_alias,
        createdAt: t.created_at,
        updatedAt: t.updated_at,
        messageCount: messages.length,
        attachmentCount: fileCount.get(t.id) || 0,
        messages,
      };
    });
    return {
      batch: {
        jobId,
        harvestedAt: summary.harvestedAt,
        harvestedByRole: 'global_admin',
        tenantName: summary.enterpriseName,
        totalTickets: summary.totals.tickets,
        totalMessages: summary.totals.messages,
        totalAttachments: summary.totals.attachments,
        sourceType: 'sqlite',
      },
      tickets,
    };
  }

  /**
   * Queries remote PostgreSQL gateway / PostgREST endpoint.
   */
  public async queryPostgresHarvest(config: FDHPostgresConfig): Promise<{
    batch: FDHBatchSummary;
    tickets: FDHUnifiedTicket[];
  }> {
    const rawUrl = config.endpointUrl.trim().replace(/\/$/, '');
    if (!rawUrl) {
      throw new Error(i18nService.t('fdh.invalid_postgres_url'));
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (config.apiKey) {
      headers.Authorization = `Bearer ${config.apiKey.trim()}`;
      headers.apikey = config.apiKey.trim();
    }

    // Attempt fetching from /fdh_tickets or /api/tickets or PostgREST
    const endpointCandidates = [
      `${rawUrl}/fdh_tickets?select=*,fdh_messages(*)&order=created_at.desc`,
      `${rawUrl}/tickets`,
      `${rawUrl}/api/fdh/query`,
      rawUrl,
    ];

    let lastError: any = null;

    for (const url of endpointCandidates) {
      try {
        const response = await fetch(url, {
          method: 'GET',
          headers,
        });

        if (response.ok) {
          const data = await response.json();
          const rawTickets = Array.isArray(data) ? data : data.tickets || data.data || [];

          const tickets: FDHUnifiedTicket[] = rawTickets.map((t: any) => {
            const rawMsgs = t.fdh_messages || t.messages || [];
            return {
              id: String(t.id || t.ticket_id),
              ticketNumber: String(t.ticket_number || t.id),
              tenantBlindId: t.enterprise_blind_id || t.tenant_blind_id || '',
              tenantName: t.enterprise_name || t.tenant_name || i18nService.t('fdh.postgres_repository'),
              organizationId: t.unit_id || t.organization_id || t.org_id || i18nService.t('fdh.default_org_name'),
              applicationId: t.app_id || t.application_id || 'whitedesk',
              title: t.title || i18nService.t('fdh.untitled'),
              status: t.status || 'open',
              priority: t.priority || 'medium',
              creatorType: t.creator_type || 'user',
              creatorBlindId: t.creator_blind_id || '',
              creatorAlias: t.creator_alias || '',
              assignedAdminBlindId: t.assigned_admin_blind_id,
              assignedAdminAlias: t.assigned_admin_alias,
              createdAt: Number(t.created_at) || Date.now(),
              updatedAt: Number(t.updated_at) || Date.now(),
              messageCount: rawMsgs.length,
              attachmentCount: Number(t.total_attachments) || 0,
              messages: rawMsgs.map((m: any) => ({
                id: String(m.id),
                ticketId: String(t.id),
                senderType: m.sender_type || (m.is_admin ? 'admin' : 'user'),
                senderAlias: m.sender_alias || '',
                isInternal: Boolean(m.is_internal),
                isWhisper: Boolean(m.is_whisper),
                content: m.content || m.message || '',
                createdAt: Number(m.created_at) || Date.now(),
                attachmentName: m.attachment_name,
                attachmentType: m.attachment_type || m.mime_type,
                attachments: m.attachments,
              })),
            };
          });

          const batch: FDHBatchSummary = {
            jobId: `pg_${Date.now()}`,
            harvestedAt: Date.now(),
            harvestedByRole: 'enterprise_pg',
            tenantName: config.databaseName || i18nService.t('fdh.postgres_enterprise_pool'),
            totalTickets: tickets.length,
            totalMessages: tickets.reduce((s, t) => s + t.messageCount, 0),
            totalAttachments: tickets.reduce((s, t) => s + t.attachmentCount, 0),
            sourceType: 'postgres',
            endpointUrl: rawUrl,
          };

          return { batch, tickets };
        }
      } catch (err) {
        lastError = err;
      }
    }

    throw new Error(
      lastError?.message || i18nService.t('fdh.postgres_connection_failed')
    );
  }

  /**
   * Fast in-memory filtering and search for tickets.
   */
  public filterTickets(tickets: FDHUnifiedTicket[], criteria: FDHFilterCriteria): FDHUnifiedTicket[] {
    return tickets.filter(t => {
      // 1. Search Query
      if (criteria.searchQuery && criteria.searchQuery.trim().length > 0) {
        const q = criteria.searchQuery.trim().toLowerCase();
        const matchesNumber = t.ticketNumber.toLowerCase().includes(q);
        const matchesTitle = t.title.toLowerCase().includes(q);
        const matchesUser = t.creatorAlias.toLowerCase().includes(q);
        const matchesAdmin = (t.assignedAdminAlias || '').toLowerCase().includes(q);
        const matchesOrg = t.organizationId.toLowerCase().includes(q);
        const matchesMsg = t.messages.some(m => m.content.toLowerCase().includes(q));

        if (!matchesNumber && !matchesTitle && !matchesUser && !matchesAdmin && !matchesOrg && !matchesMsg) {
          return false;
        }
      }

      // 2. Target Role (Creator filter)
      if (criteria.targetRole && criteria.targetRole !== 'all') {
        if (t.creatorType !== criteria.targetRole) {
          return false;
        }
      }

      // 3. Status filter
      if (criteria.status && criteria.status !== 'all') {
        if (t.status.toLowerCase() !== criteria.status.toLowerCase()) {
          return false;
        }
      }

      // 4. Attachments filter
      if (criteria.hasAttachments) {
        if (t.attachmentCount <= 0) {
          return false;
        }
      }

      // 5. Tenant filter
      if (criteria.tenantFilter && criteria.tenantFilter !== 'all') {
        if (t.tenantBlindId !== criteria.tenantFilter && t.tenantName !== criteria.tenantFilter) {
          return false;
        }
      }

      // 6. Organization filter
      if (criteria.orgFilter && criteria.orgFilter !== 'all') {
        if (t.organizationId !== criteria.orgFilter) {
          return false;
        }
      }

      // 7. Application filter
      if (criteria.appFilter && criteria.appFilter !== 'all') {
        if (t.applicationId !== criteria.appFilter) {
          return false;
        }
      }

      return true;
    });
  }

  /** Returns false when no phone had a copy of the file. */
  public async openAttachment(jobId: string, attachmentId: string): Promise<boolean> {
    const path = await (await HarvestDb.open(jobId)).writeAttachment(attachmentId, bytesToBase64);
    if (!path) return false;
    await Sharing.shareAsync(`file://${path}`);
    return true;
  }

  /** Hands a readable SQLite copy of the harvest to the share sheet of the phone. */
  public async shareDatabase(jobId: string): Promise<void> {
    const path = await (await HarvestDb.open(jobId)).exportCopy();
    await Sharing.shareAsync(`file://${path}`, {
      mimeType: 'application/vnd.sqlite3',
      dialogTitle: i18nService.t('fdh.harvest.btn_share_database'),
    });
  }
}

export const fdhQueryService = new FDHQueryService();
