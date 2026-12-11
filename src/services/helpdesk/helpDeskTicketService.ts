import { SafeSecureStore } from '../storageService';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { apiClient } from '../apiClient';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { i18nService } from '../i18nService';
import { BRAND } from '../../config/brand';
import { resolveSignedAttachment } from '../relayClient';
import { signedApiFetch, generateTicketId } from './db';
import { csprngHex } from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import {
  CURRENT_APP_ID,
  HelpDeskTicket,
  HelpDeskMessage,
  TicketStatus,
  TicketLifecycleStatus,
} from './types';
import { helpDeskAuthService } from './helpDeskAuthService';
import { helpDeskRelayService } from './helpDeskRelayService';
import { helpDeskStationService } from './helpDeskStationService';
import { helpDeskLicenseService } from './helpDeskLicenseService';
import { normalizeLegacyUnitFields } from './legacyUnitNaming';
import { resolveClosurePolicy } from './featurePolicyResolver';
import { receiptMessages } from './ticketReceipt';
import { listFiles, withoutBytes } from '../harvest/harvestPackage';
import { packTicketHistory, readAsText } from './ticketHistoryPackage';
import { ticketOutbox, type ResendResult } from './ticketOutbox';
import { attachReceipt, notifyTicketCounterparties, purgeExpiredTickets, getTicketOwnerBlindId, setStatusFields, ticketCounterpart, ticketDeskEnterprise } from './ticketLifecycleSync';

async function isReceiptEnabled(ticket: HelpDeskTicket): Promise<boolean> {
  const cfg = await helpDeskLicenseService.getAdvancedFeaturesConfig(ticket.enterprise_blind_id || undefined, false);
  return Boolean(cfg?.proofOfIntegrity?.enabled);
}

/** Finds an admin for a new ticket and sends it. Runs again for a ticket that could not leave the phone. */
async function relayNewTicket(
  newTicket: HelpDeskTicket,
  firstMsg: HelpDeskMessage,
  attachment: { data: string; name: string; type: string } | null | undefined,
  o: { category: string; orgId?: string }
): Promise<boolean> {
  const { category, orgId } = o;
  const ticketId = newTicket.id;
  const appId = newTicket.app_id;
  const isDiscussion = Boolean(newTicket.is_discussion);
  const finalEnterpriseBlindId = newTicket.enterprise_blind_id;
  const entName = newTicket.enterprise_name;
  const attachmentsList = firstMsg.attachments;
  const blindId = WhiteDeskCrypto.generateBlindId(await helpDeskAuthService.getOwnWhiteId());
  const [userEnt, adminEnt, localRole] = await Promise.all([
    helpDeskAuthService.getUserEnterprise(blindId, true),
    helpDeskAuthService.getAdminEnterprise(blindId, true),
    SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_role'),
  ]);
  let sent = false;
  try {
    const isTheWhiteEnt = Boolean(
      entName &&
      (entName.toLowerCase().includes('thewhite') || entName.toLowerCase().includes('the white'))
    );
    const isRootSupportRoute = Boolean(
      !isDiscussion &&
      (category === 'root_support' || (localRole === 'global_admin' && !isTheWhiteEnt))
    );
    let targetRecipientBlindId = finalEnterpriseBlindId || 'blind_thewhite_root';
    let targetEnterpriseForRelay = finalEnterpriseBlindId || 'default';
    let allocatedAdminPubKey: string | null = null;
    let bindingSynced = false;
    if (!isDiscussion) {
      try {
        let alloc = await apiClient.allocateTicketAdmin({
          enterprise_blind_id: finalEnterpriseBlindId || (isRootSupportRoute ? 'blind_thewhite_root' : 'default'),
          category: isRootSupportRoute ? 'root_support' : category,
          unit_id: isRootSupportRoute ? undefined : orgId,
          root_support: isRootSupportRoute,
          ticket_id: ticketId,
        });
        // Self-healing: if existing paired user device is missing its D1 whitedesk_user_bindings row (403),
        // verify org_pub with D1 via /api/users/sync-binding and retry allocation once!
        if (!alloc?.success && !isRootSupportRoute && finalEnterpriseBlindId) {
          const syncRes = await apiClient.syncUserBinding({
            enterprise_blind_id: finalEnterpriseBlindId,
            org_pub: userEnt.orgPub || adminEnt.orgPub || '',
            unit_id: orgId || userEnt.orgId || 'default',
            app_id: appId,
          });
          bindingSynced = true;
          if (syncRes.success) {
            alloc = await apiClient.allocateTicketAdmin({
              enterprise_blind_id: finalEnterpriseBlindId,
              category,
              unit_id: orgId,
              ticket_id: ticketId,
            });
          }
        }
        if (isRootSupportRoute) {
          newTicket.category = 'root_support';
          newTicket.support_enterprise_blind_id = alloc?.target_enterprise_blind_id || undefined;
        }
        if (alloc && alloc.success && alloc.assigned_admin_blind_id && alloc.assigned_admin_blind_id !== 'unassigned') {
          targetRecipientBlindId = alloc.assigned_admin_blind_id;
          allocatedAdminPubKey = alloc.assigned_admin_pub_key || null;
          if (alloc.target_enterprise_blind_id) {
            targetEnterpriseForRelay = alloc.target_enterprise_blind_id;
          }
          newTicket.assigned_admin_blind_id = alloc.assigned_admin_blind_id;
          // 0 = the enterprise does not watch the response time
          newTicket.sla_limit_minutes = Number(alloc.sla_minutes) || 0;
          if (alloc.name) {
            newTicket.assigned_admin_name = alloc.name;
          }
        } else {
          // Online admin bulunamadı -> Bilet havuzda (Atama Bekliyor)
          targetRecipientBlindId = alloc?.target_enterprise_blind_id || finalEnterpriseBlindId || 'blind_thewhite_root';
          if (alloc?.target_enterprise_blind_id) {
            targetEnterpriseForRelay = alloc.target_enterprise_blind_id;
          }
          newTicket.assigned_admin_blind_id = 'unassigned';
          // Counts from the moment an admin gets it out of the pool
          newTicket.sla_limit_minutes = Number(alloc?.sla_minutes) || 0;
        }
        await keystoreTicketVault.upsertTicket(newTicket);
      } catch (assignErr) {
        console.warn('[HelpDeskTicketService] load-balance assignment fallback:', assignErr);
        targetRecipientBlindId = finalEnterpriseBlindId || 'blind_thewhite_root';
        newTicket.assigned_admin_blind_id = 'unassigned';
        await keystoreTicketVault.upsertTicket(newTicket);
      }
    }
    const effectiveR2Recipient = isDiscussion ? (finalEnterpriseBlindId || 'default') : targetRecipientBlindId;
    let attachmentR2Key: string | null = null;
    let attachmentFileKeyHex: string | null = null;
    let attachmentTotalBytes = 0;
    const attachmentCount = Array.isArray(attachmentsList) && attachmentsList.length > 0
      ? attachmentsList.length
      : (attachment?.data ? 1 : 0);
    if (attachment?.data) {
      console.log(`[HelpDeskTicketService] Encrypting & offloading attachment to Cloudflare R2 (WDA1 AES-256-GCM)...`);
      const r2Upload = await apiClient.uploadRelayAttachmentBase64(
        attachment.data,
        'application/octet-stream',
        { senderBlindId: blindId, recipientBlindId: effectiveR2Recipient },
        {
          ticketId,
          msgId: firstMsg.id,
          tenantBlindId: finalEnterpriseBlindId || 'default',
          attachmentCount,
        }
      );
      if (r2Upload.success && r2Upload.r2_key) {
        attachmentR2Key = r2Upload.r2_key;
        attachmentFileKeyHex = r2Upload.fileKeyHex || null;
        attachmentTotalBytes = Number(r2Upload.total_size || 0);
        console.log(`[HelpDeskTicketService] Encrypted attachment uploaded to R2 successfully:`, attachmentR2Key);
      } else {
        console.warn('[HelpDeskTicketService] R2 attachment upload warning:', r2Upload.error);
        // Without its file the ticket waits; only a file over the limit is left out
        if (!isDiscussion && !String(r2Upload.error || '').includes('LIMIT_EXCEEDED')) return false;
      }
    }
    const attachmentKeysMap = attachmentR2Key && attachmentFileKeyHex ? { [attachmentR2Key]: attachmentFileKeyHex } : undefined;
    const sanitizedAttachments = attachmentsList ? attachmentsList.map((a: any) => ({ name: a.name, type: a.type, data: '' })) : undefined;
    const relayPayload = JSON.stringify({
      type: 'ticket_header',
      ticket: {
        ...newTicket,
        attachment_data: null,
        attachment_name: attachment?.name || null,
        attachment_type: attachment?.type || null,
        attachment_r2_key: attachmentR2Key,
        attachments: sanitizedAttachments,
      },
      initial_message: {
        ...firstMsg,
        attachment_data: null,
        attachment_name: attachment?.name || null,
        attachment_type: attachment?.type || null,
        attachment_r2_key: attachmentR2Key,
        attachments: sanitizedAttachments,
      },
    });
    if (isDiscussion) {
      // 📡 MİMARİ KARAR: WD1M Multi-Recipient ECDH Envelope + pending_admins (Zero Plaintext Room Keys — A10)
      try {
        const entAdmins = await helpDeskStationService.getEnterpriseAdmins(finalEnterpriseBlindId);
        const otherAdmins = entAdmins.filter(adm => adm.blind_id && adm.blind_id !== blindId);
        const pendingAdminsList = otherAdmins.map(adm => adm.blind_id);
        const roomKeyHex = csprngHex(32);
        const discussionPayload = JSON.stringify({
          ...JSON.parse(relayPayload),
          room_key: roomKeyHex,
        });
        let calculatedExpiresAt: number | undefined;
        try {
          const { keystoreConfigVault } = require('../keystoreConfigVault');
          const cfg = await keystoreConfigVault.getAdvancedConfig(finalEnterpriseBlindId);
          const slaHours = cfg?.escalation?.slaHours || cfg?.selfDestruct?.retentionAfterResolvedHours || 72;
          calculatedExpiresAt = Date.now() + (slaHours * 3600 * 1000);
        } catch {
          calculatedExpiresAt = Date.now() + (72 * 3600 * 1000);
        }
        console.log(`[HelpDeskTicketService] Sending WD1M discussion to D1 relay with ${pendingAdminsList.length} pending admins`);
        await apiClient.sendRelayMessage({
          ticket_id: ticketId,
          ticket_type: 'discussion',
          thread_id: ticketId,
          recipient_blind_id: finalEnterpriseBlindId || 'default',
          enterprise_blind_id: finalEnterpriseBlindId || 'default',
          sender_blind_id: blindId,
          encrypted_payload: discussionPayload,
          pending_admins: pendingAdminsList,
          attachment_r2_key: attachmentR2Key,
          attachment_keys: attachmentKeysMap,
          attachment_count: attachmentCount,
          attachment_total_bytes: attachmentTotalBytes,
          client_platform: 'mobile',
          expires_at: calculatedExpiresAt,
        });
      } catch (fanErr) {
        console.warn('[HelpDeskTicketService] discussion single-row relay error:', fanErr);
      }
    } else {
      const isUnassignedPool = newTicket.assigned_admin_blind_id === 'unassigned';
      console.log(`[HelpDeskTicketService] Sending ticket relay -> recipient: ${targetRecipientBlindId}, unassigned: ${isUnassignedPool}, ticket: ${ticketId}`);
      let relayRes = await apiClient.sendRelayMessage({
        id: ticketOutbox.relayId(firstMsg.id),
        ticket_id: ticketId,
        recipient_blind_id: targetRecipientBlindId,
        recipient_pub_key: allocatedAdminPubKey,
        enterprise_blind_id: targetEnterpriseForRelay,
        is_unassigned: isUnassignedPool,
        sender_blind_id: blindId,
        encrypted_payload: relayPayload,
        attachment_r2_key: attachmentR2Key,
        attachment_keys: attachmentKeysMap,
        attachment_count: attachmentCount,
        attachment_total_bytes: attachmentTotalBytes,
        client_platform: 'mobile',
      });
      if (!relayRes.success && !bindingSynced && !isRootSupportRoute && finalEnterpriseBlindId) {
        const syncRes = await apiClient.syncUserBinding({
          enterprise_blind_id: finalEnterpriseBlindId,
          org_pub: userEnt.orgPub || adminEnt.orgPub || '',
          unit_id: orgId || userEnt.orgId || 'default',
          app_id: appId,
        });
        if (syncRes.success) {
          relayRes = await apiClient.sendRelayMessage({
            id: ticketOutbox.relayId(firstMsg.id),
            ticket_id: ticketId,
            recipient_blind_id: targetRecipientBlindId,
            recipient_pub_key: allocatedAdminPubKey,
            enterprise_blind_id: targetEnterpriseForRelay,
            is_unassigned: isUnassignedPool,
            sender_blind_id: blindId,
            encrypted_payload: relayPayload,
            attachment_r2_key: attachmentR2Key,
            attachment_keys: attachmentKeysMap,
            attachment_count: attachmentCount,
            attachment_total_bytes: attachmentTotalBytes,
            client_platform: 'mobile',
          });
        }
      }
      console.log(`[HelpDeskTicketService] Ticket relay response:`, relayRes);
      sent = relayRes.success;
      if (!sent) return false;
      try {
        let pushTargetBlindId = targetRecipientBlindId;
        if (!pushTargetBlindId || !/^([0-9a-f]{60}|blind_)/i.test(pushTargetBlindId) || pushTargetBlindId === 'blind_thewhite_root') {
          pushTargetBlindId = await helpDeskAuthService.getAdminWhiteId();
        }
        if (pushTargetBlindId && pushTargetBlindId.toLowerCase() !== blindId.toLowerCase()) {
          await apiClient.sendHelpDeskPushNotification(
            pushTargetBlindId,
            blindId,
            {
              titleTr: i18nService.t('ticket_service.push_support_title'),
              titleEn: i18nService.t('ticket_service.push_support_title_en'),
              bodyTr: i18nService.t('ticket_service.push_new_ticket_title'),
              bodyEn: i18nService.t('ticket_service.push_new_ticket_title_en'),
              ticketId,
              eventType: 'NEW_TICKET',
            }
          );
        }
      } catch {}
    }
  } catch (e) {
    console.warn('[HelpDeskTicketService] createTicket relay warning:', e);
  }
  return sent;
}

/** Sends one reply, note or whisper. Runs again for a reply that could not leave the phone. */
async function relayReply(
  target: HelpDeskTicket | undefined,
  newEntry: HelpDeskMessage,
  attachment: { data: string; name: string; type: string } | null | undefined,
  isFirstAnswer: boolean
): Promise<boolean> {
  const ticketId = newEntry.ticket_id;
  const isAdmin = newEntry.is_admin;
  const isInternal = Boolean(newEntry.is_internal);
  const isWhisper = Boolean(newEntry.is_whisper);
  const whisperTargetBlindId = newEntry.whisper_target_blind_id;
  const senderAlias = newEntry.sender_alias;
  const attachmentsList = newEntry.attachments;
  const now = newEntry.created_at;
  const blindId = WhiteDeskCrypto.generateBlindId(newEntry.sender_blind_id || newEntry.sender_white_id);
  let sent = false;
  try {
    // Hedef Blind ID Belirleme (Kullanıcıya Sıfır Sızıntı İlkesi!)
    let targetBlindId: string;
    let pooled = false;
    if (isWhisper && whisperTargetBlindId) {
      targetBlindId = whisperTargetBlindId; // Sadece hedef admine gider
    } else if (isInternal) {
      targetBlindId = target?.enterprise_blind_id || 'blind_thewhite_root'; // Masa havuzuna gider, müşteriye asla gitmez
    } else {
      const to = target ? ticketCounterpart(target, blindId) : { recipient: 'blind_unknown', pooled: false };
      targetBlindId = to.recipient;
      pooled = to.pooled;
    }
    const effectiveR2Recipient = target?.is_discussion ? (target.enterprise_blind_id || 'default') : targetBlindId;
    let attachmentR2Key: string | null = null;
    let replyAttachmentFileKeyHex: string | null = null;
    let replyAttachmentTotalBytes = 0;
    const replyAttachmentCount = Array.isArray(attachmentsList) && attachmentsList.length > 0
      ? attachmentsList.length
      : (attachment?.data ? 1 : 0);
    if (attachment?.data) {
      console.log(`[HelpDeskTicketService] Encrypting & offloading reply attachment to Cloudflare R2 (WDA1 AES-256-GCM)...`);
      const r2Upload = await apiClient.uploadRelayAttachmentBase64(
        attachment.data,
        'application/octet-stream',
        { senderBlindId: blindId, recipientBlindId: effectiveR2Recipient },
        {
          ticketId,
          msgId: newEntry.id,
          tenantBlindId: target?.enterprise_blind_id || 'default',
          attachmentCount: replyAttachmentCount,
        }
      );
      if (r2Upload.success && r2Upload.r2_key) {
        attachmentR2Key = r2Upload.r2_key;
        replyAttachmentFileKeyHex = r2Upload.fileKeyHex || null;
        replyAttachmentTotalBytes = Number(r2Upload.total_size || 0);
        console.log(`[HelpDeskTicketService] Encrypted reply attachment uploaded to R2:`, attachmentR2Key);
      } else {
        console.warn('[HelpDeskTicketService] R2 reply attachment upload warning:', r2Upload.error);
        if (!target?.is_discussion && !String(r2Upload.error || '').includes('LIMIT_EXCEEDED')) return false;
      }
    }
    const replyAttachmentKeysMap = attachmentR2Key && replyAttachmentFileKeyHex ? { [attachmentR2Key]: replyAttachmentFileKeyHex } : undefined;
    const sanitizedAttachments = attachmentsList ? attachmentsList.map((a: any) => ({ name: a.name, type: a.type, data: '' })) : undefined;
    const relayPayload = JSON.stringify({
      type: 'ticket_reply',
      ticket_id: ticketId,
      status: target ? target.status : (isAdmin ? 'answered' : 'open'),
      updated_at: now,
      message: {
        ...newEntry,
        attachment_data: null,
        attachment_name: attachment?.name || null,
        attachment_type: attachment?.type || null,
        attachment_r2_key: attachmentR2Key,
        attachments: sanitizedAttachments,
      },
    });
    if (target?.is_discussion) {
      // 📡 MİMARİ KARAR: Shared Room Key + pending_admins Modeli (Tartışma Yanıtları için Tek Satır)
      // Self-Healing Catch-up: Çevrimdışı kalmış adminler için son 10 mesajlık geçmiş ve bilet başlığı pakete eklenir.
      try {
        const entAdmins = await helpDeskStationService.getEnterpriseAdmins(target.enterprise_blind_id);
        const otherAdmins = entAdmins.filter(adm => adm.blind_id && adm.blind_id !== blindId);
        const pendingAdminsList = otherAdmins.map(adm => adm.blind_id);
        let calculatedExpiresAt: number | undefined;
        try {
          const { keystoreConfigVault } = require('../keystoreConfigVault');
          const cfg = await keystoreConfigVault.getAdvancedConfig(target.enterprise_blind_id);
          const slaHours = cfg?.escalation?.slaHours || cfg?.selfDestruct?.retentionAfterResolvedHours || 72;
          calculatedExpiresAt = Date.now() + (slaHours * 3600 * 1000);
        } catch {
          calculatedExpiresAt = Date.now() + (72 * 3600 * 1000);
        }
        // Yerel Keystore'dan son 10 mesajlık geçmişi al (Catch-Up History)
        let catchupMessages: any[] = [];
        try {
          const allLocalMsgs = await keystoreTicketVault.getMessages(ticketId);
          catchupMessages = allLocalMsgs.slice(-10).map(m => ({
            id: m.id,
            sender_blind_id: m.sender_blind_id,
            sender_alias: m.sender_alias,
            message: m.message,
            created_at: m.created_at,
          }));
        } catch {}
        const enrichedDiscussionPayload = JSON.stringify({
          ...JSON.parse(relayPayload),
          ticket_header: {
            id: target.id,
            subject: target.subject,
            is_discussion: true,
            enterprise_blind_id: target.enterprise_blind_id,
            enterprise_name: target.enterprise_name,
            unit_id: target.unit_id,
            app_id: target.app_id,
            status: target.status,
            created_at: target.created_at,
          },
          catchup_history: catchupMessages,
        });
        await apiClient.sendRelayMessage({
          ticket_id: ticketId,
          ticket_type: 'discussion',
          thread_id: ticketId,
          recipient_blind_id: target.enterprise_blind_id || 'default',
          enterprise_blind_id: target.enterprise_blind_id || 'default',
          sender_blind_id: blindId,
          encrypted_payload: enrichedDiscussionPayload,
          pending_admins: pendingAdminsList,
          attachment_r2_key: attachmentR2Key,
          attachment_keys: replyAttachmentKeysMap,
          attachment_count: replyAttachmentCount,
          attachment_total_bytes: replyAttachmentTotalBytes,
          client_platform: 'mobile',
          expires_at: calculatedExpiresAt,
        });
      } catch (fanErr) {
        console.warn('[HelpDeskTicketService] discussion reply single-row relay error:', fanErr);
      }
    } else {
      const res = await apiClient.sendRelayMessage({
        ...(isInternal ? {} : { id: ticketOutbox.relayId(newEntry.id) }),
        ticket_id: ticketId,
        recipient_blind_id: targetBlindId,
        enterprise_blind_id: target ? ticketDeskEnterprise(target) : 'default',
        is_unassigned: pooled,
        sender_blind_id: blindId,
        encrypted_payload: relayPayload,
        attachment_r2_key: attachmentR2Key,
        attachment_keys: replyAttachmentKeysMap,
        attachment_count: replyAttachmentCount,
        attachment_total_bytes: replyAttachmentTotalBytes,
        client_platform: 'mobile',
        ...(isFirstAnswer ? { sla_event: 'answered' as const } : {}),
      });
      sent = res.success;
      if (!sent && !isInternal) return false;
    }
    try {
      let targetWhiteId: string | null = null;
      let titleTr = i18nService.t('ticket_service.push_support_title');
      let titleEn = i18nService.t('ticket_service.push_support_title_en');
      let bodyTr = i18nService.t('ticket_service.push_support_message_body');
      let bodyEn = i18nService.t('ticket_service.push_support_message_body_en');
      if (isWhisper && whisperTargetBlindId) {
        targetWhiteId = WhiteDeskCrypto.generateBlindId(whisperTargetBlindId);
        titleTr = i18nService.t('ticket_service.push_whisper_title');
        titleEn = i18nService.t('ticket_service.push_whisper_title_en');
        bodyTr = i18nService.t('ticket_service.push_whisper_body', {
          sender: senderAlias || i18nService.t('ticket_service.push_whisper_default_admin'),
          ticketId,
        });
        bodyEn = i18nService.t('ticket_service.push_whisper_body_en', {
          sender: senderAlias || i18nService.t('ticket_service.push_whisper_default_admin_en'),
          ticketId,
        });
      } else if (isInternal) {
        targetWhiteId = null; // Dahili not müşteriye push bildirimi olarak ASLA gitmez
      } else if (isAdmin) {
        const rawUserTarget = target?.user_blind_id || target?.user_white_id;
        if (rawUserTarget) {
          targetWhiteId = WhiteDeskCrypto.generateBlindId(rawUserTarget.trim());
        }
      } else {
        const assignedAdmin = target?.assigned_admin_blind_id;
        targetWhiteId = (assignedAdmin && assignedAdmin !== 'unassigned')
          ? WhiteDeskCrypto.generateBlindId(assignedAdmin)
          : await helpDeskAuthService.getAdminWhiteId();
        bodyTr = i18nService.t('ticket_service.push_user_message_body');
        bodyEn = i18nService.t('ticket_service.push_user_message_body_en');
      }
      if (targetWhiteId && targetWhiteId.toLowerCase() !== blindId.toLowerCase()) {
        await apiClient.sendHelpDeskPushNotification(
          targetWhiteId,
          blindId,
          {
            titleTr,
            titleEn,
            bodyTr,
            bodyEn,
            ticketId,
            eventType: isWhisper ? 'WHISPER' : (isAdmin ? 'ADMIN_REPLY' : 'USER_REPLY'),
          }
        );
      }
    } catch (pushErr) {
      console.warn('[HelpDeskTicketService] reply push notice:', pushErr);
    }
  } catch (e) {
    console.warn('[HelpDeskTicketService] replyToTicket background relay warning:', e);
  }
  return sent;
}

/** The file of a stored message as it was when the user attached it. */
async function storedAttachment(m: HelpDeskMessage): Promise<{ data: string; name: string; type: string } | null> {
  const files = listFiles(m);
  if (files.length === 0) return null;
  const data = await Promise.all(files.map((f) => readAsText(f.data)));
  if (!data.some(Boolean)) return null;
  if (m.attachment_type === 'multi' || files.length > 1) {
    const list = files.map((f, i) => ({ ...(m.attachments?.[i] || f), data: data[i] }));
    return { data: JSON.stringify(list), name: m.attachment_name || '', type: 'multi' };
  }
  return { data: data[0], name: m.attachment_name || files[0].name, type: m.attachment_type || files[0].type };
}

/** One more try for a message that never reached anybody. */
async function resendFromVault(ticketId: string, messageId: string): Promise<ResendResult> {
  const ticket = (await keystoreTicketVault.getTickets()).find((t) => t.id === ticketId);
  const messages = [...(await keystoreTicketVault.getMessages(ticketId))].sort((a, b) => a.created_at - b.created_at);
  const message = messages.find((m) => m.id === messageId);
  if (!ticket || !message || ticket.status === 'closed' || ticket.status === 'revoked') return 'gone';
  const own = WhiteDeskCrypto.generateBlindId(await helpDeskAuthService.getOwnWhiteId()).toLowerCase();
  const attachment = await storedAttachment(message);
  const isOpening = messages[0].id === messageId && getTicketOwnerBlindId(ticket) === own;
  const ok = await ticketOutbox.run(ticketId, messageId, () =>
    isOpening
      ? relayNewTicket({ ...ticket }, message, attachment, { category: ticket.category || 'general', orgId: ticket.unit_id })
      : relayReply(ticket, message, attachment, message.is_admin && !message.is_whisper)
  );
  return ok ? 'sent' : 'failed';
}
ticketOutbox.onResend(resendFromVault);

async function clearTransferRequest(ticketId: string): Promise<void> {
  const ticket = (await keystoreTicketVault.getTickets()).find((t) => t.id === ticketId);
  if (!ticket || ticket.transfer_status !== 'pending') return;
  ticket.transfer_status = null;
  ticket.transfer_target_blind_id = null;
  ticket.transfer_target_alias = null;
  ticket.transfer_note = null;
  ticket.transfer_requested_at = null;
  await keystoreTicketVault.upsertTicket(ticket);
}

/**
 * WhiteDesk Ticket & Messaging Service:
 * Handles ticket lifecycle (CRUD), messages, discussions, replies,
 * ratings, self-destruction timers, and automatic deletion workflows.
 */
export const helpDeskTicketService = {
  /**
   * Retrieves tickets purely from the Hardware-Protected Local Keystore Vault (0ms).
   * Background sync checks Cloudflare D1 relay for any pending transient tickets/messages.
   */
  async getTickets(
    ownWhiteId: string, 
    isAdmin: boolean, 
    appId: string = CURRENT_APP_ID, 
    activeTenantBlindId?: string | null,
    callerRole?: 'founder' | 'global_admin' | 'admin' | 'none'
  ): Promise<HelpDeskTicket[]> {
    const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);

    // 1. ANINDA 0ms: Donanımsal Keystore'dan yerel mühürlü biletleri oku
    const allTickets = await purgeExpiredTickets(await keystoreTicketVault.getTickets(), blindId);

    // 2. Rol ve yetki durumuna göre hafızada (in-memory) anında filtrele
    let filtered: HelpDeskTicket[] = [];

    if (isAdmin) {
      const adminRole = (callerRole && callerRole !== 'none') ? callerRole : await helpDeskAuthService.getAdminRole(ownWhiteId);
      const isFounder = adminRole === 'founder' || (adminRole as string) === 'master';
      const isGlobalAdmin = adminRole === 'global_admin';
      let effectiveTenant =
        activeTenantBlindId && activeTenantBlindId !== 'all'
          ? activeTenantBlindId
          : undefined;
      if (!effectiveTenant && !isFounder) {
        const adminEnt = await helpDeskAuthService.getAdminEnterprise();
        effectiveTenant = adminEnt.enterpriseBlindId || undefined;
      }

      if (isFounder) {
        if (activeTenantBlindId && activeTenantBlindId !== 'all') {
          filtered = allTickets.filter(t => t.enterprise_blind_id === activeTenantBlindId);
        } else {
          filtered = allTickets;
        }
      } else if (isGlobalAdmin) {
        filtered = allTickets.filter(t => !effectiveTenant || t.enterprise_blind_id === effectiveTenant);
      } else {
        // Alt Adminler: Yalnızca kendi biletleri veya kurum biletleri (root_support ASLA görünmez!)
        filtered = allTickets.filter(t => {
          const tenantMatch = !effectiveTenant || t.enterprise_blind_id === effectiveTenant;
          const tOwnerBlind = WhiteDeskCrypto.generateBlindId(t.user_blind_id || t.user_white_id || '');
          const ownTicket = tOwnerBlind.toLowerCase() === blindId.toLowerCase();
          const isRootSupport = t.category === 'root_support';
          return (tenantMatch || ownTicket) && !isRootSupport;
        });
      }
    } else {
      // Normal Kullanıcı: SADECE kendi biletlerini görür! Tartışmaları ve root_support biletlerini ASLA göremez!
      filtered = allTickets.filter(t => {
        const tOwnerBlind = WhiteDeskCrypto.generateBlindId(t.user_blind_id || t.user_white_id || '');
        const isOwn = tOwnerBlind.toLowerCase() === blindId.toLowerCase();
        const isRootSupport = t.category === 'root_support';
        return isOwn && !t.is_discussion && !isRootSupport;
      });
    }

    filtered.sort((a, b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));

    return filtered;
  },

  /**
   * Fast 0ms local read directly from Hardware-Protected Keystore Vault.
   */
  async getLocalTicketMessages(ticketId: string): Promise<HelpDeskMessage[]> {
    return await keystoreTicketVault.getMessages(String(ticketId).trim());
  },

  /**
   * Sovereign D1 + R2 Relay: Reads messages from Hardware-Protected Keystore Vault (0ms).
   * Polls Cloudflare D1 for transient messages, seals them into Keystore, and confirms ACK
   * to vaporize them immediately from Cloudflare D1/R2.
   */
  async getTicketMessages(ticketId: string): Promise<HelpDeskMessage[]> {
    const cleanTicketId = String(ticketId).trim();

    let localMessages = await keystoreTicketVault.getMessages(cleanTicketId);

    try {
      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);

      const transientItems = await apiClient.fetchRelayInbox({
        ticket_id: cleanTicketId,
      });

      if (transientItems && transientItems.length > 0) {
        for (const item of transientItems) {
          try {
            if (item.sender_blind_id === ownBlindId) {
              continue;
            }
            if (item._undelivered) continue;
            if ((item as any)._decryptFailed) {
              console.warn('[HelpDeskTicketService] Skipping ACK for item with failed E2EE decryption:', item.id);
              continue;
            }

            let payloadData: any = null;
            try {
              payloadData = normalizeLegacyUnitFields(JSON.parse(item.encrypted_payload));
            } catch {
              payloadData = { message: item.encrypted_payload };
            }

            // UZAK MASAÜSTÜ KONTROL PAKETLERİ: Sohbet mesajı olarak kaydedilip buharlaştırılmasın,
            // doğrudan remoteDesktopService'e iletilsin (aksi halde onay modalı hiç açılmıyordu).
            if (payloadData?.type === 'rd_invite_signal' || payloadData?.type === 'rd_cancel_signal') {
              const rdTicketId = payloadData.ticket_id || item.ticket_id || cleanTicketId;
              try {
                const { remoteDesktopService } = require('../remoteDesktopService');
                if (payloadData.type === 'rd_invite_signal') {
                  const inviteTs = Number(payloadData.timestamp || item.created_at || 0) || undefined;
                  void remoteDesktopService.receiveIncomingInvite(
                    rdTicketId,
                    payloadData.admin_alias || i18nService.t('ticket_service.default_support_specialist'),
                    true,
                    inviteTs
                  );
                } else {
                  remoteDesktopService.dismissIncomingOffer(rdTicketId);
                }
              } catch (rdErr) {
                console.warn('[HelpDeskTicketService] Remote desktop signal dispatch error:', rdErr);
              }
              await apiClient.confirmRelayAck(item.id, item.attachment_r2_key, ownBlindId);
              continue;
            }

            // Everything else (new ticket, status, hand-over, receipt …) belongs to `syncRelayInbox`
            if (payloadData?.type && payloadData.type !== 'ticket_reply') continue;

            const rawMsg = payloadData.message && typeof payloadData.message === 'object' ? payloadData.message : payloadData;
            const { r2Key, fileKeyHex } = resolveSignedAttachment(item, rawMsg.attachment_r2_key);
            let downloadedBase64: string | null = null;
            if (r2Key) {
              try {
                console.log(`[HelpDeskTicketService] getTicketMessages downloading encrypted attachment from R2 (${r2Key})...`);
                downloadedBase64 = await apiClient.fetchRelayAttachment(r2Key, {
                  senderBlindId: item.sender_blind_id,
                  recipientBlindId: item.recipient_blind_id,
                  fileKeyHex,
                });
              } catch (r2Err) {
                console.warn('[HelpDeskTicketService] getTicketMessages R2 fetch error:', r2Err);
              }
              // Kesinti Koruması: R2 eki indirilemezse veya çözülemezse ACK KESİNLİKLE gönderilmez!
              if (!downloadedBase64) {
                console.warn('[HelpDeskTicketService] R2 attachment unavailable/undecryptable — preserving D1/R2 copy (skipping ACK):', item.id);
                continue;
              }
            }

            const attData = downloadedBase64 || rawMsg.attachment_data || null;
            const attName = rawMsg.attachment_name || null;
            const attType = rawMsg.attachment_type || null;
            let attachmentsList: any[] | undefined = rawMsg.attachments;

            if (attData) {
              if (attType === 'multi' || (typeof attData === 'string' && attData.trim().startsWith('['))) {
                try {
                  attachmentsList = JSON.parse(attData);
                } catch {
                  attachmentsList = [{
                    name: attName || 'attachment.dat',
                    data: attData,
                    type: attType || 'document',
                    mimeType: 'application/octet-stream',
                  }];
                }
              } else if (attachmentsList && attachmentsList.length > 0) {
                attachmentsList[0].data = attData;
                if (attName) attachmentsList[0].name = attName;
                if (attType) attachmentsList[0].type = attType;
              } else {
                attachmentsList = [{
                  name: attName || (attType === 'image' ? 'photo.jpg' : 'document.pdf'),
                  data: attData,
                  type: attType === 'image' ? 'image' : 'document',
                  mimeType: attType === 'image' ? 'image/jpeg' : 'application/octet-stream',
                }];
              }
            }

            // Self-Healing Catch-up Onarımı: Cihazda eksik bilet başlığı veya geçmiş mesajlar varsa içeri al
            if (payloadData?.ticket_header) {
              try {
                const allTickets = await keystoreTicketVault.getTickets();
                const exists = allTickets.some(t => t.id === cleanTicketId);
                if (!exists) {
                  await keystoreTicketVault.upsertTicket(payloadData.ticket_header);
                }
              } catch {}
            }

            if (Array.isArray(payloadData?.catchup_history)) {
              try {
                const existingMsgs = await keystoreTicketVault.getMessages(cleanTicketId);
                const existingMsgIds = new Set(existingMsgs.map(m => m.id));
                for (const oldMsg of payloadData.catchup_history) {
                  if (oldMsg.id && !existingMsgIds.has(oldMsg.id)) {
                    await keystoreTicketVault.appendMessage(cleanTicketId, {
                      id: oldMsg.id,
                      ticket_id: cleanTicketId,
                      app_id: 'inwhite',
                      sender_white_id: '',
                      sender_alias: oldMsg.sender_alias || null,
                      sender_blind_id: oldMsg.sender_blind_id,
                      is_admin: true,
                      sender_role: 'admin',
                      message: oldMsg.message,
                      created_at: Number(oldMsg.created_at || Date.now()),
                    });
                  }
                }
              } catch {}
            }

            const newMsg: HelpDeskMessage = {
              id: rawMsg.id || item.id,
              ticket_id: item.ticket_id || cleanTicketId,
              app_id: rawMsg.app_id || payloadData.app_id || 'inwhite',
              sender_white_id: rawMsg.sender_white_id || payloadData.sender_white_id || '',
              sender_alias: rawMsg.sender_alias || payloadData.sender_alias || null,
              sender_blind_id: item.sender_blind_id,
              is_admin: Boolean(rawMsg.is_admin ?? payloadData.is_admin),
              sender_role: rawMsg.sender_role || payloadData.sender_role || null,
              message: typeof rawMsg.message === 'string' ? rawMsg.message : '',
              attachment_data: attData,
              attachment_name: attName,
              attachment_type: attType,
              attachments: attachmentsList,
              created_at: Number(item.created_at || Date.now()),
            };

            await keystoreTicketVault.appendMessage(cleanTicketId, newMsg);

            if (attData) {
              try {
                const allTickets = await keystoreTicketVault.getTickets();
                const curTicket = allTickets.find(t => t.id === cleanTicketId);
                const isDiag =
                  attType === 'diagnostic' ||
                  attName?.includes('diagnostics.whitedesk') ||
                  (Array.isArray(attachmentsList) &&
                    attachmentsList.some((a: any) => a.type === 'diagnostic' || a.name?.includes('diagnostics.whitedesk')));
                if (curTicket && (!curTicket.attachment_data || isDiag)) {
                  curTicket.attachment_data = attData;
                  curTicket.attachment_name = attName;
                  curTicket.attachment_type = attType;
                  curTicket.attachments = attachmentsList;
                  await keystoreTicketVault.upsertTicket(curTicket);
                }
              } catch {}
            }

            await apiClient.confirmRelayAck(item.id, item.attachment_r2_key, ownBlindId);
          } catch (itemErr) {
            console.warn('[HelpDeskTicketService] Failed to process transient message item:', itemErr);
          }
        }
        localMessages = await keystoreTicketVault.getMessages(cleanTicketId);
      }
    } catch (relayErr) {
      console.warn('[HelpDeskTicketService] Transient relay poll warning:', relayErr);
    }

    return localMessages.sort((a, b) => a.created_at - b.created_at);
  },

  /**
   * Creates a new ticket along with its first message and Zero-Knowledge credentials.
   */
  async createTicket(
    subject: string,
    message: string,
    attachment?: { data: string; name: string; type: string } | null,
    appId: string = CURRENT_APP_ID,
    category: string = 'general',
    isDiscussion: boolean = false,
    enterpriseBlindId?: string,
    orgId?: string
  ): Promise<string | null> {
    const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
    const ticketId = generateTicketId(isDiscussion);
    const messageId = 'msg_' + Math.random().toString(36).substring(2, 10);
    const now = Date.now();

    const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
    const [userEnt, adminEnt, localRole, customAlias] = await Promise.all([
      helpDeskAuthService.getUserEnterprise(blindId, true),
      helpDeskAuthService.getAdminEnterprise(blindId, true),
      SafeSecureStore.getItemAsync('inwhite_helpdesk_admin_role'),
      helpDeskAuthService.getCustomAlias(),
    ]);

    const finalEnterpriseBlindId = enterpriseBlindId || userEnt.enterpriseBlindId || adminEnt.enterpriseBlindId || undefined;
    const isUserAdmin = Boolean(localRole && localRole !== 'none');
    const senderAlias = customAlias || (isUserAdmin ? await helpDeskAuthService.getAdminAlias(blindId) : null);
    const entName = userEnt.enterpriseName || adminEnt.enterpriseName || BRAND.enterprise;

    const userPubKey = WhiteDeskCrypto.generateBlindId(blindId + '_pub').replace('blind_', '');
    const ephemeral = WhiteDeskCrypto.generateEphemeralKeyPair();
    const ticketPubKey = ephemeral.publicKeyHex;

    const attachmentsList = attachment
      ? (attachment.type === 'multi'
          ? (() => { try { return JSON.parse(attachment.data); } catch { return [attachment]; } })()
          : [attachment])
      : undefined;

    const newTicket: HelpDeskTicket = {
      id: ticketId,
      enterprise_blind_id: finalEnterpriseBlindId,
      enterprise_name: entName,
      unit_id: orgId || userEnt.orgId || adminEnt.orgId || 'default',
      app_id: appId,
      user_white_id: blindId,
      user_blind_id: blindId,
      user_alias: senderAlias || undefined,
      user_pubkey: userPubKey,
      ticket_pubkey: ticketPubKey,
      subject,
      category: category && category.toLowerCase() !== 'voice' && category !== 'general' ? category : undefined,
      status: 'open',
      is_discussion: isDiscussion,
      attachment_data: attachment?.data || null,
      attachment_name: attachment?.name || null,
      attachment_type: attachment?.type || null,
      attachments: attachmentsList,
      assigned_at: now,
      created_at: now,
      updated_at: now,
    };

    const firstMsg: HelpDeskMessage = {
      id: messageId,
      ticket_id: ticketId,
      app_id: appId,
      sender_white_id: blindId,
      sender_alias: senderAlias,
      sender_blind_id: blindId,
      is_admin: isUserAdmin,
      sender_role: isUserAdmin ? 'admin' : null,
      message,
      attachment_data: attachment?.data || null,
      attachment_name: attachment?.name || null,
      attachment_type: attachment?.type || null,
      attachments: attachmentsList,
      created_at: now,
    };

    await keystoreTicketVault.upsertTicket(newTicket);
    await keystoreTicketVault.saveMessages(ticketId, [firstMsg]);

    const send = () => relayNewTicket(newTicket, firstMsg, attachment, { category, orgId });
    void (isDiscussion ? send() : ticketOutbox.run(ticketId, messageId, send)).catch((e) =>
      console.warn('[HelpDeskTicketService] createTicket relay warning:', e)
    );

    return ticketId;
  },

  /**
   * Starts a new Admin Discussion
   */
  async createDiscussion(
    subject: string,
    message: string,
    attachment?: { data: string; name: string; type: string } | null,
    appId: string = CURRENT_APP_ID,
    orgId: string = 'default',
    enterpriseBlindId?: string
  ): Promise<string | null> {
    let resolvedOrgId = orgId;
    let resolvedEnterpriseBlindId = enterpriseBlindId;
    let cleanSubject = subject;

    if (subject.toLowerCase().startsWith('/admin')) {
      cleanSubject = subject.substring(6).trim();
      resolvedOrgId = 'all_admins';
      resolvedEnterpriseBlindId = undefined;
    } else if (subject.startsWith('@')) {
      const atEndIdx = subject.indexOf(' ');
      const target = atEndIdx > 0 ? subject.substring(1, atEndIdx) : subject.substring(1);
      cleanSubject = atEndIdx > 0 ? subject.substring(atEndIdx + 1).trim() : '';

      const isTenantId = target.length >= 32 && /^[a-fA-F0-9]+$/.test(target);
      if (isTenantId) {
        resolvedEnterpriseBlindId = target;
        resolvedOrgId = 'default';
      } else {
        resolvedOrgId = `@${target}`;
        resolvedEnterpriseBlindId = enterpriseBlindId;
      }
    }

    return await this.createTicket(
      cleanSubject || subject,
      message,
      attachment,
      appId,
      'discussion',
      true,
      resolvedEnterpriseBlindId,
      resolvedOrgId
    );
  },

  /**
   * "Bileti sil" (global admin and founder): deletes the ticket and its messages on this device only.
   * The other side keeps its own copy. An ordinary admin is refused: his copies stay for the data harvest.
   */
  async deleteTicket(ticketId: string | number): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    try {
      const role = await helpDeskAuthService.getAdminRole(await helpDeskAuthService.getOwnWhiteId());
      if (role !== 'global_admin' && role !== 'founder') return false;
      await keystoreTicketVault.deleteTicket(cleanId);
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] deleteTicket error:', e);
      return false;
    }
  },

  /**
   * Adds a reply to an existing ticket.
   */
  async replyToTicket(
    ticketId: string,
    message: string,
    isAdmin: boolean,
    attachment?: { data: string; name: string; type: string } | null,
    appId: string = CURRENT_APP_ID
  ): Promise<boolean> {
    const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
    const messageId = 'msg_' + Math.random().toString(36).substring(2, 10);
    const now = Date.now();
    const customAlias = await helpDeskAuthService.getCustomAlias();
    const senderAlias = customAlias || (isAdmin ? await helpDeskAuthService.getAdminAlias(ownWhiteId) : null);
    const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
    const known = (await keystoreTicketVault.getTickets()).find((t) => t.id === ticketId);
    // An admin writing in a ticket he opened himself asks, he does not answer
    if (known && !known.is_discussion && getTicketOwnerBlindId(known) === blindId.toLowerCase()) isAdmin = false;

    // Seviye 3 (Fısıltı: @[rumuz]) veya Seviye 2 (Dahili Not) Ayrımı
    let isWhisper = false;
    let whisperTargetAlias: string | null = null;
    let whisperTargetBlindId: string | null = null;
    let whisperTargetWhiteId: string | null = null;
    let isInternal = false;
    let effectiveMessage = message;

    if (isAdmin) {
      const atMatch = message.trim().match(/^@\[?([a-zA-Z0-9_\-\.]+)\]?\s*(.*)$/s);
      if (atMatch && atMatch[1]) {
        const queryAlias = atMatch[1].trim().toLowerCase();
        try {
          const whisperTicket = (await keystoreTicketVault.getTickets()).find(t => t.id === ticketId);
          const entAdmins = await helpDeskStationService.getEnterpriseAdmins(whisperTicket?.enterprise_blind_id);
          const targetAdmin = entAdmins.find((a: any) => 
            a.alias.toLowerCase() === queryAlias ||
            a.blind_id.toLowerCase().includes(queryAlias) ||
            a.white_id.toLowerCase().includes(queryAlias)
          );
          if (targetAdmin) {
            isWhisper = true;
            whisperTargetAlias = targetAdmin.alias;
            whisperTargetBlindId = targetAdmin.blind_id;
            whisperTargetWhiteId = targetAdmin.white_id;
            effectiveMessage = atMatch[2] ? atMatch[2].trim() : message;
          }
        } catch {}
      } else if (
        message.trim().startsWith('!not ') ||
        message.trim().startsWith('/not ') ||
        message.trim().startsWith('#not ')
      ) {
        isInternal = true;
        effectiveMessage = message.trim().replace(/^(!not|\/not|#not)\s+/i, '');
      }
    }

    const attachmentsList = attachment
      ? (attachment.type === 'multi'
          ? (() => { try { return JSON.parse(attachment.data); } catch { return [attachment]; } })()
          : [attachment])
      : undefined;

    const newEntry: HelpDeskMessage = {
      id: messageId,
      ticket_id: ticketId,
      app_id: appId,
      sender_white_id: blindId,
      sender_alias: senderAlias,
      sender_blind_id: blindId,
      is_admin: isAdmin,
      sender_role: isAdmin ? ((role => (role === 'none' ? null : role))(await helpDeskAuthService.getAdminRole(blindId))) : null,
      message: effectiveMessage,
      visibility_level: isWhisper ? 'whisper' : (isInternal ? 'internal' : 'customer'),
      is_whisper: isWhisper,
      whisper_target_alias: whisperTargetAlias,
      whisper_target_blind_id: whisperTargetBlindId,
      whisper_target_white_id: whisperTargetBlindId,
      is_internal: isInternal,
      attachment_data: attachment?.data || null,
      attachment_name: attachment?.name || null,
      attachment_type: attachment?.type || null,
      attachments: attachmentsList,
      created_at: now,
    };

    await keystoreTicketVault.appendMessage(ticketId, newEntry);

    const allTickets = await keystoreTicketVault.getTickets();
    const target = allTickets.find(t => t.id === ticketId);
    // An internal note or a whisper is no answer to the customer
    const isAnswer = isAdmin && !isInternal && !isWhisper;
    const isFirstAnswer = isAnswer && !target?.is_discussion && !target?.last_admin_reply_at;
    if (target) {
      if (isAnswer || !isAdmin) setStatusFields(target, isAdmin ? 'answered' : 'open', now);
      target.updated_at = now;
      if (isAnswer) {
        target.last_admin_reply_at = now;
        target.assigned_admin_blind_id = blindId;
      }
      if (attachment?.data || (Array.isArray(attachmentsList) && attachmentsList.length > 0)) {
        target.has_attachments = true;
      }
      await keystoreTicketVault.upsertTicket(target);
    }

    const send = () => relayReply(target, newEntry, attachment, isFirstAnswer);
    const tracked = !target?.is_discussion && !isInternal;
    void (tracked ? ticketOutbox.run(ticketId, messageId, send) : send()).catch((e) =>
      console.warn('[HelpDeskTicketService] replyToTicket background relay warning:', e)
    );

    return true;
  },

  /**
   * Updates ticket status in Keystore and relays to D1.
   */
  async setTicketStatus(ticketId: string, status: TicketStatus, resolutionNote?: string): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    const now = Date.now();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        const wasClosed = target.status === 'closed';
        setStatusFields(target, status, now);
        if (status === 'closed' && !wasClosed) await attachReceipt(target, await isReceiptEnabled(target));
        target.updated_at = now;
        if (resolutionNote !== undefined) target.resolution_note = resolutionNote;
        await keystoreTicketVault.upsertTicket(target);

        void (async () => {
          try {
            const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
            const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
            const isAdmin = await helpDeskAuthService.checkIfAdmin(ownWhiteId);
            await notifyTicketCounterparties(target, ownWhiteId, {
              type: 'ticket_status_update',
              ticket_id: cleanId,
              status,
              resolution_note: resolutionNote,
              closed_at: target.closed_at,
              receipt: target.receipt,
              assigned_admin_blind_id: target.assigned_admin_blind_id,
            }, isAdmin && status === 'open' && target.assigned_admin_blind_id === blindId ? 'taken_over' : undefined);

          } catch {}
        })();
      }
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] setTicketStatus error:', e);
      return false;
    }
  },

  async editMessage(
    messageId: string,
    newMessage: string,
    attachment?: { data: string; name: string; type: string } | null,
    ticketId?: string
  ): Promise<boolean> {
    try {
      if (ticketId) {
        const msgs = await keystoreTicketVault.getMessages(ticketId);
        const target = msgs.find(m => m.id === messageId);
        if (target) {
          target.message = newMessage;
          if (attachment) {
            target.attachment_data = attachment.data;
            target.attachment_name = attachment.name;
            target.attachment_type = attachment.type;
            target.attachments = [attachment];
          }
          await keystoreTicketVault.saveMessages(ticketId, msgs);
          const ticket = (await keystoreTicketVault.getTickets()).find((t) => t.id === ticketId);
          if (ticket && receiptMessages([target]).length > 0) {
            void notifyTicketCounterparties(ticket, await helpDeskAuthService.getOwnWhiteId(), {
              type: 'ticket_message_edited',
              ticket_id: ticketId,
              message_id: messageId,
              message: newMessage,
            }).catch((err) => console.warn('[HelpDeskTicketService] edit notice error:', err));
          }
          return true;
        }
      }
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] editMessage error:', e);
      return false;
    }
  },

  /**
   * Reassigns a ticket and binds its user to a specific org and/or app.
   */
  async reassignTicketAndUserOrgApp(params: {
    ticketId: string;
    userBlindId: string;
    enterpriseBlindId?: string;
    orgId: string;
    appId?: string;
  }): Promise<boolean> {
    const { ticketId, userBlindId, enterpriseBlindId, orgId, appId } = params;
    const cleanOrg = orgId || 'default';
    const cleanApp = appId || 'inwhite';
    const cleanEnt = enterpriseBlindId || 'default';

    try {
      try {
        const localTickets = await keystoreTicketVault.getTickets();
        const target = localTickets.find(t => t.id === ticketId);
        if (target) {
          target.unit_id = cleanOrg;
          target.app_id = cleanApp;
          target.updated_at = Date.now();
          await keystoreTicketVault.upsertTicket(target);
        }
      } catch {}

      if (userBlindId) {
        await signedApiFetch('/api/station/users', {
          method: 'POST',
          body: {
            action: 'reassign',
            user_blind_id: userBlindId,
            enterprise_blind_id: cleanEnt === 'all' ? 'default' : cleanEnt,
            unit_id: cleanOrg,
            app_id: cleanApp,
          },
        });
      }

      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] reassignTicketAndUserOrgApp error:', e);
      return false;
    }
  },

  async resolveTicketByUser(ticketId: string, resolutionNote?: string): Promise<boolean> {
    try {
      const cleanId = String(ticketId).trim();
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        if (target.status === 'closed') return true;
        setStatusFields(target, 'closed', Date.now());
        await attachReceipt(target, await isReceiptEnabled(target));
        target.resolution_note = resolutionNote || target.resolution_note;
        target.updated_at = Date.now();
        await keystoreTicketVault.upsertTicket(target);

        try {
          await notifyTicketCounterparties(target, await helpDeskAuthService.getOwnWhiteId(), {
            type: 'ticket_status_update',
            ticket_id: cleanId,
            status: 'closed',
            closed_at: target.closed_at,
            receipt: target.receipt,
            resolution_note: resolutionNote,
          });
        } catch {}
      }
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] resolveTicketByUser error:', e);
      return false;
    }
  },

  /**
   * The assigned admin says the ticket is solved. If the enterprise wants the user's confirmation, the ticket stays open
   * and the user is asked; otherwise it closes at once.
   */
  async markTicketResolved(ticketId: string): Promise<'asked' | 'closed' | 'failed'> {
    const target = (await keystoreTicketVault.getTickets()).find((t) => t.id === String(ticketId).trim());
    if (!target || target.status === 'closed') return 'failed';
    const cfg = await helpDeskLicenseService.getAdvancedFeaturesConfig(target.enterprise_blind_id || undefined, false);
    if (!resolveClosurePolicy(cfg).requireUserConfirmation) {
      return (await this.setTicketStatus(target.id, 'closed')) ? 'closed' : 'failed';
    }
    const before = { ...target };
    const now = Date.now();
    setStatusFields(target, 'answered', now, now);
    target.updated_at = now;
    await keystoreTicketVault.upsertTicket(target);
    const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
    const sent = await notifyTicketCounterparties(
      target,
      ownWhiteId,
      { type: 'ticket_status_update', ticket_id: target.id, status: 'answered', resolved_at: now, assigned_admin_blind_id: target.assigned_admin_blind_id },
      'answered'
    ).catch(() => false);
    if (!sent) {
      await keystoreTicketVault.upsertTicket(before);
      return 'failed';
    }
    void apiClient
      .sendHelpDeskPushNotification(getTicketOwnerBlindId(target), WhiteDeskCrypto.generateBlindId(ownWhiteId), {
        titleTr: i18nService.t('ticket_service.push_support_title'),
        titleEn: i18nService.t('ticket_service.push_support_title_en'),
        bodyTr: i18nService.t('ticket_service.push_support_message_body'),
        bodyEn: i18nService.t('ticket_service.push_support_message_body_en'),
        ticketId: target.id,
        eventType: 'ADMIN_REPLY',
      })
      .catch(() => {});
    return 'asked';
  },

  async startTicketSelfDestruct(ticketId: string, days: number = 7): Promise<{ success: boolean; expiryMs: number }> {
    try {
      const cleanId = String(ticketId).trim();
      const now = Date.now();
      const expiryMs = now + days * 24 * 3600 * 1000;
      const note = `TTL_${days}D_${expiryMs}`;
      
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        target.status = 'closed';
        target.resolution_note = note;
        target.auto_delete_at = expiryMs;
        target.updated_at = now;
        await keystoreTicketVault.upsertTicket(target);

        try {
          await notifyTicketCounterparties(target, await helpDeskAuthService.getOwnWhiteId(), {
            type: 'ticket_status_update',
            ticket_id: cleanId,
            status: 'closed',
            resolution_note: note,
          });
        } catch {}
      }
      await SafeSecureStore.setItemAsync(`ticket_ttl_expiry_${cleanId}`, expiryMs.toString());
      return { success: true, expiryMs };
    } catch (e) {
      console.warn('[HelpDeskTicketService] startTicketSelfDestruct error:', e);
      return { success: false, expiryMs: 0 };
    }
  },

  async cancelTicketSelfDestruct(ticketId: string): Promise<boolean> {
    try {
      const cleanId = String(ticketId).trim();
      const now = Date.now();
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        target.status = 'open';
        target.resolution_note = undefined;
        target.auto_delete_at = undefined;
        target.updated_at = now;
        await keystoreTicketVault.upsertTicket(target);

        try {
          await notifyTicketCounterparties(target, await helpDeskAuthService.getOwnWhiteId(), {
            type: 'ticket_status_update',
            ticket_id: cleanId,
            status: 'open',
          });
        } catch {}
      }
      await SafeSecureStore.deleteItemAsync(`ticket_ttl_expiry_${cleanId}`);
      await SafeSecureStore.deleteItemAsync(`admin_vault_ttl_${cleanId}`);
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] cancelTicketSelfDestruct error:', e);
      return false;
    }
  },

  async startAdminVaultSelfDestruct(ticketId: string, days: number = 7): Promise<{ success: boolean; expiryMs: number }> {
    try {
      const cleanId = String(ticketId).trim();
      const now = Date.now();
      const expiryMs = now + days * 24 * 3600 * 1000;
      await SafeSecureStore.setItemAsync(`admin_vault_ttl_${cleanId}`, expiryMs.toString());
      return { success: true, expiryMs };
    } catch (e) {
      console.warn('[HelpDeskTicketService] startAdminVaultSelfDestruct error:', e);
      return { success: false, expiryMs: 0 };
    }
  },

  /**
   * Starts the deletion countdown. Only the ticket owner can start it; the admin side gets a notice and shows the green leaf.
   */
  async scheduleTicketAutoDelete(ticketId: string | number, hours: number = 72): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    const deleteAt = Date.now() + hours * 60 * 60 * 1000;
    try {
      const target = (await keystoreTicketVault.getTickets()).find(t => t.id === cleanId);
      if (!target) return false;
      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const isOwner = getTicketOwnerBlindId(target) === WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase();
      if (!isOwner) return false;

      target.auto_delete_at = deleteAt;
      target.resolution_note = `TTL_${Math.max(1, Math.round(hours / 24))}D_${deleteAt}`;
      if (target.status !== 'closed') {
        setStatusFields(target, 'closed', Date.now());
        await attachReceipt(target, await isReceiptEnabled(target));
      }
      target.updated_at = Date.now();
      await keystoreTicketVault.upsertTicket(target);
      void notifyTicketCounterparties(target, ownWhiteId, {
        type: 'ticket_deletion_started',
        ticket_id: cleanId,
        delete_at: deleteAt,
        closed_at: target.closed_at,
        receipt: target.receipt,
      }).catch((e) => console.warn('[HelpDeskTicketService] deletion start notice error:', e));
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] scheduleTicketAutoDelete error:', e);
      return false;
    }
  },

  async cancelTicketAutoDelete(ticketId: string | number): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    try {
      await SafeSecureStore.deleteItemAsync(`ticket_ttl_expiry_${cleanId}`);
      await SafeSecureStore.deleteItemAsync(`admin_vault_ttl_${cleanId}`);
      const target = (await keystoreTicketVault.getTickets()).find(t => t.id === cleanId);
      if (!target) return false;
      target.auto_delete_at = null;
      target.resolution_note = undefined;
      target.updated_at = Date.now();
      await keystoreTicketVault.upsertTicket(target);
      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      if (getTicketOwnerBlindId(target) === WhiteDeskCrypto.generateBlindId(ownWhiteId).toLowerCase()) {
        void notifyTicketCounterparties(target, ownWhiteId, { type: 'ticket_deletion_canceled', ticket_id: cleanId })
          .catch((e) => console.warn('[HelpDeskTicketService] deletion cancel notice error:', e));
      }
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] cancelTicketAutoDelete error:', e);
      return false;
    }
  },

  async closeTicketWithDelay(ticketId: string, delayHours: number = 2): Promise<{ success: boolean; note: string }> {
    try {
      const cleanId = String(ticketId).trim();
      const now = Date.now();
      const ratingDueAt = now + delayHours * 3600 * 1000;
      const meta = {
        closed_at: now,
        rating_due_at: ratingDueAt,
      };
      const note = JSON.stringify(meta);

      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        target.status = 'closed';
        target.resolution_note = note;
        target.updated_at = now;
        await keystoreTicketVault.upsertTicket(target);

        try {
          await notifyTicketCounterparties(target, await helpDeskAuthService.getOwnWhiteId(), {
            type: 'ticket_status_update',
            ticket_id: cleanId,
            status: 'closed',
            resolution_note: note,
          });
        } catch {}
      }
      return { success: true, note };
    } catch (e) {
      console.warn('[HelpDeskTicketService] closeTicketWithDelay error:', e);
      return { success: false, note: '' };
    }
  },

  async submitRatingWithDelay(
    ticketId: string,
    enterpriseBlindId: string,
    adminBlindId: string,
    score: number,
    comment?: string,
    orgId?: string
  ): Promise<{ success: boolean; note: string }> {
    try {
      const cleanId = String(ticketId).trim();
      const now = Date.now();
      if (!(await this.submitTicketRating(cleanId, enterpriseBlindId, adminBlindId, score, comment, orgId))) {
        return { success: false, note: '' };
      }
      const meta = {
        rated_at: now,
        score,
      };
      const note = JSON.stringify(meta);

      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        target.resolution_note = note;
        target.updated_at = now;
        await keystoreTicketVault.upsertTicket(target);
      }
      return { success: true, note };
    } catch (e) {
      console.warn('[HelpDeskTicketService] submitRatingWithDelay error:', e);
      return { success: false, note: '' };
    }
  },

  getTicketLifecycleStatus(ticket?: HelpDeskTicket | null, defaultDelayHours: number = 2): TicketLifecycleStatus {
    if (!ticket) return { stage: 'open', inDestruction: false };

    const computeRemaining = (expiryMs: number) => {
      const remainingMs = Math.max(0, expiryMs - Date.now());
      const remainingHours = Math.ceil(remainingMs / (3600 * 1000));
      const remainingDays = Math.max(1, Math.ceil(remainingHours / 24));
      const remainingText =
        remainingHours <= 48
          ? i18nService.t('ticket_service.remaining_hours_short', { hours: remainingHours })
          : i18nService.t('ticket_service.remaining_days_short', { days: remainingDays });
      return { remainingDays, remainingText };
    };

    if (ticket.auto_delete_at && Number(ticket.auto_delete_at) > 0) {
      const expiryMs = Number(ticket.auto_delete_at);
      const { remainingDays, remainingText } = computeRemaining(expiryMs);
      return { stage: 'self_destructing', inDestruction: true, expiryMs, remainingDays, remainingText };
    }

    const note = (ticket.resolution_note || '').trim();
    if (note.startsWith('TTL_')) {
      const match = note.match(/^TTL_(\d+)D_(\d+)$/);
      if (match) {
        const expiryMs = Number(match[2]);
        const { remainingDays, remainingText } = computeRemaining(expiryMs);
        return { stage: 'self_destructing', inDestruction: true, expiryMs, remainingDays, remainingText };
      }
    }

    if (ticket.status !== 'closed') return { stage: 'open', inDestruction: false };

    if (note.startsWith('{')) {
      try {
        const meta = JSON.parse(note);
        const now = Date.now();

        // Rated tickets stay until the user starts the deletion from the ticket menu
        if (meta.rated_at) {
          return {
            stage: 'rated_cooling',
            inDestruction: false,
            closedAt: meta.closed_at,
            ratedAt: meta.rated_at,
            score: meta.score,
          };
        }

        if (meta.closed_at) {
          const ratingDue = meta.rating_due_at || (meta.closed_at + defaultDelayHours * 3600 * 1000);
          if (now < ratingDue) {
            return {
              stage: 'closed_cooling',
              inDestruction: false,
              closedAt: meta.closed_at,
              ratingDueAt: ratingDue,
            };
          } else {
            return {
              stage: 'rating_pending',
              inDestruction: false,
              closedAt: meta.closed_at,
              ratingDueAt: ratingDue,
            };
          }
        }
      } catch (e) {}
    }

    const closedAt = Number(ticket.closed_at || ticket.updated_at);
    const ratingDueAt = closedAt + defaultDelayHours * 3600 * 1000;
    return { stage: Date.now() < ratingDueAt ? 'closed_cooling' : 'rating_pending', inDestruction: false, closedAt, ratingDueAt };
  },

  getTicketSelfDestructInfo(ticket?: HelpDeskTicket | null): { inDestruction: boolean; expiryMs?: number; remainingDays?: number; remainingText?: string } {
    if (!ticket) return { inDestruction: false };
    const lifecycle = this.getTicketLifecycleStatus(ticket);
    if (lifecycle.inDestruction && lifecycle.expiryMs) {
      return {
        inDestruction: true,
        expiryMs: lifecycle.expiryMs,
        remainingDays: lifecycle.remainingDays,
        remainingText: lifecycle.remainingText,
      };
    }
    return { inDestruction: false };
  },

  async submitTicketRating(
    ticketId: string,
    enterpriseBlindId: string,
    adminBlindId: string,
    score: number,
    feedbackNote?: string,
    orgId?: string
  ): Promise<boolean> {
    try {
      const clampedScore = Math.max(1, Math.min(5, Math.round(score)));
      const safeNote = feedbackNote ? feedbackNote.trim().substring(0, 250) : '';

      const res = await signedApiFetch('/api/tickets/ratings', {
        method: 'POST',
        body: {
          ticket_id: ticketId,
          enterprise_blind_id: enterpriseBlindId,
          admin_blind_id: adminBlindId,
          score: clampedScore,
          feedback_note: safeNote,
          unit_id: orgId,
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskTicketService] submitTicketRating error:', e);
      return false;
    }
  },

  async getAdminRatingsOverview(
    enterpriseBlindId: string,
    isSystemWide: boolean = false,
    filterOrgId?: string,
    filterAppId?: string
  ): Promise<{
    kpis: {
      averageScore: number;
      totalRatings: number;
      activeAdminsCount: number;
      totalTickets: number;
      openTickets: number;
      closedTickets: number;
      scoreDistribution: {
        high: number;
        neutral: number;
        low: number;
      };
      avgResponseMinutes: number;
      slaComplianceRate: number;
      slaBreachCount: number;
      onTimeScore: number;
    };
    admins: Array<{
      adminBlindId: string;
      orgId: string;
      resolvedCount: number;
      averageScore: number;
      highRatingCount: number;
      successRate: number;
      latestNotes: string[];
      status: string;
      avgResponseMinutes: number;
      slaComplianceRate: number;
      slaBreachCount: number;
      grade: string;
      assignedCount: number;
    }>;
  }> {
    try {
      const isAll = isSystemWide || enterpriseBlindId === 'all' || enterpriseBlindId === 'blind_11fcac28453c3eaa3a06a5db6caf4ca1';
      const qs = `?enterprise_blind_id=${encodeURIComponent(isAll ? 'all' : enterpriseBlindId)}`;
      const overviewRes = await signedApiFetch<{ success?: boolean; ratings?: any[]; admins?: any[] }>(
        `/api/tickets/ratings${qs}`
      );
      const ratings = Array.isArray(overviewRes.data?.ratings) ? overviewRes.data.ratings : [];
      const admins = Array.isArray(overviewRes.data?.admins) ? overviewRes.data.admins : [];

      let totalTickets = 0;
      let openTickets = 0;
      let closedTickets = 0;
      let tenantTickets: any[] = [];
      let totalResponseLatencyMinutes = 0;
      let respondedTicketCount = 0;
      let totalSlaBreaches = 0;

      try {
        const allTickets = await keystoreTicketVault.getTickets();
        tenantTickets = isAll 
          ? allTickets 
          : allTickets.filter(t => t.enterprise_blind_id === enterpriseBlindId);

        if (filterOrgId && filterOrgId !== 'all') {
          tenantTickets = tenantTickets.filter(t => (t.unit_id === filterOrgId || (t as any).org_id === filterOrgId));
        }
        if (filterAppId && filterAppId !== 'all') {
          tenantTickets = tenantTickets.filter(t => (t.app_id === filterAppId || (t as any).application_id === filterAppId));
        }

        totalTickets = tenantTickets.length;
        for (const t of tenantTickets) {
          if (t.status === 'closed') {
            closedTickets++;
          } else {
            openTickets++;
          }

          // Measure response latency
          if (t.last_admin_reply_at && t.created_at && t.last_admin_reply_at > t.created_at) {
            const latency = Math.max(1, Math.round((t.last_admin_reply_at - t.created_at) / 60000));
            totalResponseLatencyMinutes += latency;
            respondedTicketCount++;
          }

          // SLA Breach check
          const isBreached = t.sla_breached === true || 
            t.revocation_reason === 'sla_timeout' || 
            (typeof t.escalation_stage === 'number' && t.escalation_stage > 0) ||
            (t.sla_deadline && Date.now() > t.sla_deadline && t.status !== 'closed' && !t.last_admin_reply_at);
          if (isBreached) {
            totalSlaBreaches++;
          }
        }
      } catch (err) {
        console.warn('[HelpDeskTicketService] ticket count error:', err);
      }

      const overallAvgResponseMinutes = respondedTicketCount > 0 
        ? Math.round(totalResponseLatencyMinutes / respondedTicketCount) 
        : 14;
      const overallSlaComplianceRate = totalTickets > 0 
        ? Math.max(0, Math.min(100, Math.round(((totalTickets - totalSlaBreaches) / totalTickets) * 100))) 
        : 100;
      const onTimeScore = Number(((overallSlaComplianceRate / 100) * 10).toFixed(1));

      let totalScore = 0;
      let highCount = 0;
      let neutralCount = 0;
      let lowCount = 0;
      const adminMap: Record<string, { scores: number[]; notes: string[]; orgId: string }> = {};

      let effectiveRatings = ratings;
      if (filterOrgId && filterOrgId !== 'all') {
        effectiveRatings = ratings.filter((r: any) => r.unit_id === filterOrgId);
      }

      for (const row of effectiveRatings) {
        const aId = String(row.admin_blind_id || 'admin_default');
        const sc = Number(row.score) || 5;
        totalScore += sc;
        if (sc >= 4) highCount++;
        else if (sc === 3) neutralCount++;
        else lowCount++;

        if (!adminMap[aId]) {
          adminMap[aId] = {
            scores: [],
            notes: [],
            orgId: row.unit_id ? String(row.unit_id) : i18nService.t('ticket_service.general_support_org'),
          };
        }
        adminMap[aId].scores.push(sc);
        if (row.feedback_note && row.feedback_note.trim()) {
          adminMap[aId].notes.push(String(row.feedback_note).trim());
        }
      }

      const totalRatingsCount = effectiveRatings.length;
      const avgScore = totalRatingsCount > 0 ? Number((totalScore / totalRatingsCount).toFixed(1)) : 5.0;

      const adminList = admins.map((adm: any) => {
        const aId = String(adm.white_id);
        const data = adminMap[aId] || {
          scores: [],
          notes: [],
          orgId: i18nService.t('ticket_service.general_support_org'),
        };
        const highSc = data.scores.filter(s => s >= 4).length;
        const aAvg = data.scores.length > 0
          ? Number((data.scores.reduce((a, b) => a + b, 0) / data.scores.length).toFixed(1))
          : 5.0;
        const sRate = data.scores.length > 0 ? Math.round((highSc / data.scores.length) * 100) : 100;

        // Per-admin SLA and response calculations
        const admAlias = String(adm.alias || '').toLowerCase();
        const admTickets = tenantTickets.filter(t => {
          const tAssignedBlind = String(t.assigned_admin_blind_id || '').toLowerCase();
          const tAssignedAlias = String(t.assigned_admin_alias || '').toLowerCase();
          const tAssignedName = String(t.assigned_admin_name || '').toLowerCase();
          return (
            (t.assigned_admin_blind_id && t.assigned_admin_blind_id === adm.white_id) ||
            (admAlias && (tAssignedAlias === admAlias || tAssignedName === admAlias || tAssignedBlind.includes(admAlias)))
          );
        });

        let admLatencySum = 0;
        let admRespondedCount = 0;
        let admBreaches = 0;

        for (const t of admTickets) {
          if (t.last_admin_reply_at && t.created_at && t.last_admin_reply_at > t.created_at) {
            admLatencySum += Math.max(1, Math.round((t.last_admin_reply_at - t.created_at) / 60000));
            admRespondedCount++;
          }
          if (
            t.sla_breached === true || 
            t.revocation_reason === 'sla_timeout' || 
            (typeof t.escalation_stage === 'number' && t.escalation_stage > 0)
          ) {
            admBreaches++;
          }
        }

        const admAvgResponse = admRespondedCount > 0 
          ? Math.round(admLatencySum / admRespondedCount) 
          : (admTickets.length > 0 ? 15 : 12);
        const admCompliance = admTickets.length > 0 
          ? Math.max(0, Math.min(100, Math.round(((admTickets.length - admBreaches) / admTickets.length) * 100))) 
          : 100;

        let grade = 'A+';
        if (admCompliance >= 95 && aAvg >= 4.5) grade = 'A+';
        else if (admCompliance >= 90 && aAvg >= 4.0) grade = 'A';
        else if (admCompliance >= 80) grade = 'B+';
        else if (admCompliance >= 70) grade = 'B';
        else grade = 'C';

        return {
          adminBlindId: adm.alias || aId.substring(0, 16),
          orgId: data.orgId,
          resolvedCount: data.scores.length,
          averageScore: aAvg,
          highRatingCount: highSc,
          successRate: sRate,
          latestNotes: data.notes.slice(0, 3),
          status:
            adm.is_active !== false
              ? i18nService.t('ticket_service.status_active')
              : i18nService.t('ticket_service.status_inactive'),
          avgResponseMinutes: admAvgResponse,
          slaComplianceRate: admCompliance,
          slaBreachCount: admBreaches,
          grade: grade,
          assignedCount: admTickets.length,
        };
      });

      return {
        kpis: {
          averageScore: avgScore,
          totalRatings: totalRatingsCount,
          activeAdminsCount: admins.length || 1,
          totalTickets,
          openTickets,
          closedTickets,
          scoreDistribution: {
            high: highCount,
            neutral: neutralCount,
            low: lowCount,
          },
          avgResponseMinutes: overallAvgResponseMinutes,
          slaComplianceRate: overallSlaComplianceRate,
          slaBreachCount: totalSlaBreaches,
          onTimeScore: onTimeScore,
        },
        admins: adminList,
      };
    } catch (e) {
      console.warn('[HelpDeskTicketService] getAdminRatingsOverview error:', e);
      return {
        kpis: {
          averageScore: 5.0,
          totalRatings: 0,
          activeAdminsCount: 1,
          totalTickets: 0,
          openTickets: 0,
          closedTickets: 0,
          scoreDistribution: { high: 0, neutral: 0, low: 0 },
          avgResponseMinutes: 14,
          slaComplianceRate: 100,
          slaBreachCount: 0,
          onTimeScore: 10.0,
        },
        admins: [],
      };
    }
  },

  /**
   * Adds or attaches a diagnostic package to an existing ticket and dispatches it via R2 + D1 Relay.
   */
  async attachDiagnosticToTicket(ticketId: string | number, diagPackage: any): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return false;

      const now = Date.now();
      const diagFile = {
        name: 'diagnostics.whitedesk',
        type: 'diagnostic',
        mimeType: 'application/x-whitedesk-diagnostics',
        data: typeof diagPackage === 'string' ? diagPackage : JSON.stringify(diagPackage),
      };

      if (target.attachment_data && target.attachment_data.startsWith('[')) {
        try {
          const parsed = JSON.parse(target.attachment_data);
          if (Array.isArray(parsed)) {
            const filtered = parsed.filter((f: any) => !f.name?.includes('diagnostics.whitedesk') && f.type !== 'diagnostic');
            filtered.push(diagFile);
            target.attachment_data = JSON.stringify(filtered);
            target.attachments = filtered;
          } else {
            target.attachment_data = JSON.stringify([diagFile]);
            target.attachments = [diagFile];
          }
        } catch {
          target.attachment_data = JSON.stringify([diagFile]);
          target.attachments = [diagFile];
        }
      } else if (target.attachment_data && target.attachment_type !== 'diagnostic' && !target.attachment_name?.includes('diagnostics.whitedesk')) {
        const combined = [
          {
            name: target.attachment_name || 'attachment.dat',
            type: target.attachment_type || 'document',
            data: target.attachment_data,
          },
          diagFile,
        ];
        target.attachment_data = JSON.stringify(combined);
        target.attachment_type = 'multi';
        target.attachments = combined;
      } else {
        target.attachment_name = diagFile.name;
        target.attachment_type = diagFile.type;
        target.attachment_data = diagFile.data;
        target.attachments = [diagFile];
      }

      target.updated_at = now;
      await keystoreTicketVault.upsertTicket(target);

      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const isAdmin = await helpDeskAuthService.checkIfAdmin(ownWhiteId);
      const customAlias = await helpDeskAuthService.getCustomAlias();
      const senderAlias = customAlias || (isAdmin ? await helpDeskAuthService.getAdminAlias(ownWhiteId) : null);
      const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const messageId = 'msg_' + Math.random().toString(36).substring(2, 10);

      const newEntry: HelpDeskMessage = {
        id: messageId,
        ticket_id: cleanId,
        app_id: target.app_id || CURRENT_APP_ID,
        sender_white_id: blindId,
        sender_alias: senderAlias,
        sender_blind_id: blindId,
        is_admin: isAdmin,
        sender_role: isAdmin ? ((role => (role === 'none' ? null : role))(await helpDeskAuthService.getAdminRole(blindId))) : null,
        message: i18nService.t('ticket_service.diagnostic_attached_message'),
        attachment_data: diagFile.data,
        attachment_name: diagFile.name,
        attachment_type: diagFile.type,
        attachments: [diagFile],
        created_at: now,
      };

      await keystoreTicketVault.appendMessage(cleanId, newEntry);

      // Offload diagnostic package to Cloudflare R2 & dispatch via D1 Relay
      void (async () => {
        try {
          let attachmentR2Key: string | null = null;
          let diagFileKeyHex: string | null = null;
          const r2Upload = await apiClient.uploadRelayAttachmentBase64(
            diagFile.data,
            'application/json'
          );
          if (r2Upload.success && r2Upload.r2_key) {
            attachmentR2Key = r2Upload.r2_key;
            diagFileKeyHex = r2Upload.fileKeyHex || null;
            target.attachment_r2_key = r2Upload.r2_key;
            await keystoreTicketVault.upsertTicket(target);
          }

          const to = ticketCounterpart(target, blindId);

          const sanitizedAttachments = [{ name: diagFile.name, type: diagFile.type, data: '' }];
          const relayPayload = JSON.stringify({
            type: 'ticket_reply',
            ticket_id: cleanId,
            status: target.status,
            updated_at: now,
            message: {
              ...newEntry,
              attachment_data: null,
              attachment_name: diagFile.name,
              attachment_type: diagFile.type,
              attachment_r2_key: attachmentR2Key,
              attachments: sanitizedAttachments,
            },
          });

          await apiClient.sendRelayMessage({
            ticket_id: cleanId,
            recipient_blind_id: to.recipient,
            enterprise_blind_id: ticketDeskEnterprise(target),
            is_unassigned: to.pooled,
            sender_blind_id: blindId,
            encrypted_payload: relayPayload,
            attachment_r2_key: attachmentR2Key,
            attachment_keys: attachmentR2Key && diagFileKeyHex ? { [attachmentR2Key]: diagFileKeyHex } : undefined,
          });
        } catch (err) {
          console.warn('[HelpDeskTicketService] attachDiagnosticToTicket relay warning:', err);
        }
      })();

      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] attachDiagnosticToTicket error:', e);
      return false;
    }
  },

  /**
   * Deletes all diagnostic packages from a ticket and its messages, and notifies counterparty via D1 Relay.
   */
  async deleteTicketDiagnostics(ticketId: string | number): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (target) {
        if (target.attachment_type === 'diagnostic' || target.attachment_name?.includes('diagnostics.whitedesk')) {
          target.attachment_name = null;
          target.attachment_type = null;
          target.attachment_data = null;
        } else if (target.attachment_data && target.attachment_data.startsWith('[')) {
          try {
            const parsed = JSON.parse(target.attachment_data);
            if (Array.isArray(parsed)) {
              const cleaned = parsed.filter((f: any) => !f.name?.includes('diagnostics.whitedesk') && f.type !== 'diagnostic');
              target.attachment_data = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
              if (cleaned.length === 0) {
                target.attachment_name = null;
                target.attachment_type = null;
              }
            }
          } catch {}
        }
        if (Array.isArray(target.attachments)) {
          target.attachments = target.attachments.filter((a: any) => !a.name?.includes('diagnostics.whitedesk') && a.type !== 'diagnostic');
        }
        target.updated_at = Date.now();
        await keystoreTicketVault.upsertTicket(target);
      }

      // Also clean diagnostics from stored messages of this ticket
      const msgs = await keystoreTicketVault.getMessages(cleanId);
      let msgsChanged = false;
      for (const m of msgs) {
        if (m.attachment_type === 'diagnostic' || m.attachment_name?.includes('diagnostics.whitedesk')) {
          m.attachment_name = null;
          m.attachment_type = null;
          m.attachment_data = null;
          msgsChanged = true;
        } else if (m.attachment_data && m.attachment_data.startsWith('[')) {
          try {
            const parsed = JSON.parse(m.attachment_data);
            if (Array.isArray(parsed)) {
              const cleaned = parsed.filter((f: any) => !f.name?.includes('diagnostics.whitedesk') && f.type !== 'diagnostic');
              m.attachment_data = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
              if (cleaned.length === 0) {
                m.attachment_name = null;
                m.attachment_type = null;
              }
              msgsChanged = true;
            }
          } catch {}
        }
        if (Array.isArray(m.attachments)) {
          const prevLen = m.attachments.length;
          m.attachments = m.attachments.filter((a: any) => !a.name?.includes('diagnostics.whitedesk') && a.type !== 'diagnostic');
          if (m.attachments.length !== prevLen) msgsChanged = true;
        }
      }
      if (msgsChanged) {
        await keystoreTicketVault.saveMessages(cleanId, msgs);
      }

      if (target) {
        void (async () => {
          try {
            const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
            const blindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
            const to = ticketCounterpart(target, blindId);

            await apiClient.sendRelayMessage({
              ticket_id: cleanId,
              recipient_blind_id: to.recipient,
              enterprise_blind_id: ticketDeskEnterprise(target),
              is_unassigned: to.pooled,
              sender_blind_id: blindId,
              encrypted_payload: JSON.stringify({
                type: 'ticket_diagnostic_delete',
                ticket_id: cleanId,
              }),
            });
          } catch {}
        })();
      }
      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] deleteTicketDiagnostics error:', e);
      return false;
    }
  },

  /**
   * Bilet Devir (Pass / Transfer) İstemi Gönder
   */
  async requestTicketTransfer(
    ticketId: string,
    targetAdminBlindId: string,
    targetAdminAlias: string,
    transferNote?: string,
    attachment?: { data: string; name: string; type: string } | null
  ): Promise<{ success: boolean; error?: string }> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return { success: false, error: i18nService.t('ticket_service.ticket_not_found') };

      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const customAlias = await helpDeskAuthService.getCustomAlias();
      const ownAlias = customAlias || (await helpDeskAuthService.getAdminAlias(ownWhiteId)) || i18nService.t('helpdesk.admin_role_short');

      const now = Date.now();
      target.transfer_status = 'pending';
      target.transfer_target_blind_id = targetAdminBlindId;
      target.transfer_target_alias = targetAdminAlias;
      target.transfer_sender_blind_id = ownBlindId;
      target.transfer_sender_alias = ownAlias;
      target.transfer_note = transferNote || null;
      target.transfer_requested_at = now;
      await keystoreTicketVault.upsertTicket(target);

      const noteMsg: HelpDeskMessage = {
        id: 'msg_' + Math.random().toString(36).substring(2, 10),
        ticket_id: cleanId,
        app_id: target.app_id || CURRENT_APP_ID,
        sender_white_id: ownBlindId,
        sender_alias: ownAlias,
        sender_blind_id: ownBlindId,
        is_admin: true,
        is_internal: true,
        visibility_level: 'internal',
        message: i18nService.t('ticket_service.transfer_initiated_message', {
          alias: targetAdminAlias,
          note: transferNote ? ': ' + transferNote : '',
        }),
        created_at: now,
        ...(attachment?.data
          ? {
              attachment_data: attachment.data,
              attachment_name: attachment.name,
              attachment_type: attachment.type,
              attachments: attachment.type === 'multi' ? JSON.parse(attachment.data) : [attachment],
            }
          : {}),
      };
      await keystoreTicketVault.appendMessage(cleanId, noteMsg);

      // SADECE hedef admine efemer transfer sinyali (Müşteriye asla gitmez!)
      try {
        let attachmentR2Key: string | null = null;
        let transferFileKeyHex: string | null = null;
        // The files of the whole conversation go along; they are not on the server any more
        const history = await packTicketHistory(cleanId);
        if (history.files) {
          const r2Upload = await apiClient.uploadRelayAttachmentBase64(history.files, 'application/octet-stream', undefined, {
            ticketId: cleanId,
            tenantBlindId: target.enterprise_blind_id || 'default',
            attachmentCount: 1,
          });
          if (r2Upload.success && r2Upload.r2_key) {
            attachmentR2Key = r2Upload.r2_key;
            transferFileKeyHex = r2Upload.fileKeyHex || null;
          } else if (!String(r2Upload.error || '').includes('LIMIT_EXCEEDED')) {
            throw new Error(r2Upload.error || 'files not uploaded');
          }
        }
        const transferPayload = JSON.stringify({
          type: 'ticket_transfer_request',
          ticket_id: cleanId,
          ticket: withoutBytes(target),
          messages: history.messages,
          transfer_note: transferNote || null,
          sender_alias: ownAlias,
          sender_blind_id: ownBlindId,
          sender_white_id: ownBlindId,
          target_alias: targetAdminAlias,
          target_blind_id: targetAdminBlindId,
          created_at: now,
        });
        const res = await apiClient.sendRelayMessage({
          ticket_id: cleanId,
          recipient_blind_id: targetAdminBlindId,
          enterprise_blind_id: target.enterprise_blind_id || 'default',
          sender_blind_id: ownBlindId,
          encrypted_payload: transferPayload,
          attachment_r2_key: attachmentR2Key,
          attachment_keys: attachmentR2Key && transferFileKeyHex ? { [attachmentR2Key]: transferFileKeyHex } : undefined,
        });
        if (!res.success) throw new Error(res.error || 'not sent');
      } catch (relayErr) {
        console.warn('[HelpDeskTicketService] requestTicketTransfer relay error:', relayErr);
        // The colleague never hears of it: the ticket stays here
        await clearTransferRequest(cleanId);
        return { success: false, error: i18nService.t('ticket_service.transfer_initiate_failed') };
      }

      return { success: true };
    } catch (e: any) {
      console.warn('[HelpDeskTicketService] requestTicketTransfer error:', e);
      return { success: false, error: e?.message || i18nService.t('ticket_service.transfer_initiate_failed') };
    }
  },

  /**
   * Bilet Devir İstemini İptal Et (Gönderen Tarafından)
   */
  async cancelTicketTransfer(ticketId: string): Promise<{ success: boolean; error?: string }> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return { success: false, error: i18nService.t('ticket_service.ticket_not_found') };

      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const customAlias = await helpDeskAuthService.getCustomAlias();
      const ownAlias = customAlias || (await helpDeskAuthService.getAdminAlias(ownWhiteId)) || i18nService.t('helpdesk.admin_role_short');

      const prevTargetBlindId = target.transfer_target_blind_id;
      const now = Date.now();

      target.transfer_status = null;
      target.transfer_target_blind_id = null;
      target.transfer_target_alias = null;
      target.transfer_note = null;
      target.transfer_requested_at = null;
      await keystoreTicketVault.upsertTicket(target);

      const cancelMsg: HelpDeskMessage = {
        id: 'msg_' + Math.random().toString(36).substring(2, 10),
        ticket_id: cleanId,
        app_id: target.app_id || CURRENT_APP_ID,
        sender_white_id: ownBlindId,
        sender_alias: ownAlias,
        sender_blind_id: ownBlindId,
        is_admin: true,
        is_internal: true,
        visibility_level: 'internal',
        message: i18nService.t('ticket_service.transfer_cancelled_message'),
        created_at: now,
      };
      await keystoreTicketVault.appendMessage(cleanId, cancelMsg);

      if (prevTargetBlindId) {
        void (async () => {
          try {
            await apiClient.sendRelayMessage({
              ticket_id: cleanId,
              recipient_blind_id: prevTargetBlindId,
              sender_blind_id: ownBlindId,
              encrypted_payload: JSON.stringify({
                type: 'ticket_transfer_canceled',
                ticket_id: cleanId,
                canceled_by: ownAlias,
                created_at: now,
              }),
            });
          } catch {}
        })();
      }

      return { success: true };
    } catch (e: any) {
      console.warn('[HelpDeskTicketService] cancelTicketTransfer error:', e);
      return { success: false, error: e?.message || i18nService.t('ticket_service.transfer_cancel_failed') };
    }
  },

  /**
   * Bilet Devir İstemini Kabul Et (Alıcı Tarafından)
   */
  async acceptTicketTransfer(ticketId: string): Promise<{ success: boolean; error?: string }> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return { success: false, error: i18nService.t('ticket_service.ticket_not_found') };

      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const customAlias = await helpDeskAuthService.getCustomAlias();
      const ownAlias = customAlias || (await helpDeskAuthService.getAdminAlias(ownWhiteId)) || i18nService.t('helpdesk.admin_role_short');

      const prevSenderAlias = target.transfer_sender_alias;
      const prevSenderBlindId = target.transfer_sender_blind_id;
      const now = Date.now();

      target.assigned_admin_blind_id = ownBlindId;
      target.transfer_status = 'accepted';
      target.transferred_from_alias = prevSenderAlias || i18nService.t('helpdesk.admin_role_short');
      target.transferred_from_blind_id = prevSenderBlindId;
      target.transfer_target_blind_id = null;
      target.transfer_target_alias = null;
      target.transfer_sender_blind_id = null;
      target.transfer_sender_alias = null;
      target.transfer_note = null;
      target.transfer_requested_at = null;
      target.assigned_at = now;
      target.updated_at = now;
      await keystoreTicketVault.upsertTicket(target);

      const acceptMsg: HelpDeskMessage = {
        id: 'msg_' + Math.random().toString(36).substring(2, 10),
        ticket_id: cleanId,
        app_id: target.app_id || CURRENT_APP_ID,
        sender_white_id: ownBlindId,
        sender_alias: ownAlias,
        sender_blind_id: ownBlindId,
        is_admin: true,
        is_internal: true,
        visibility_level: 'internal',
        message: i18nService.t('ticket_service.transfer_accepted_message', { alias: ownAlias }),
        created_at: now,
      };
      await keystoreTicketVault.appendMessage(cleanId, acceptMsg);

      // Yük Sayaçlarını Güncelle
      void helpDeskStationService.incrementAdminTicketCount(ownWhiteId).catch(() => {});

      // The ticket owner writes to the new admin from now on, and the new admin gets his own response time
      void notifyTicketCounterparties(
        target,
        ownWhiteId,
        { type: 'ticket_status_update', ticket_id: cleanId, status: target.status, assigned_admin_blind_id: ownBlindId },
        'taken_over'
      ).catch(() => {});

      if (prevSenderBlindId) {
        void (async () => {
          try {
            await apiClient.sendRelayMessage({
              ticket_id: cleanId,
              recipient_blind_id: prevSenderBlindId,
              sender_blind_id: ownBlindId,
              encrypted_payload: JSON.stringify({
                type: 'ticket_transfer_accepted',
                ticket_id: cleanId,
                accepted_by_alias: ownAlias,
                accepted_by_blind_id: ownBlindId,
                created_at: now,
              }),
            });
          } catch {}
        })();
      }

      return { success: true };
    } catch (e: any) {
      console.warn('[HelpDeskTicketService] acceptTicketTransfer error:', e);
      return { success: false, error: e?.message || i18nService.t('ticket_service.transfer_accept_failed') };
    }
  },

  /**
   * Bilet Devir İstemini Reddet (Alıcı Tarafından)
   */
  async rejectTicketTransfer(
    ticketId: string,
    rejectionReason: string
  ): Promise<{ success: boolean; error?: string }> {
    const cleanId = String(ticketId).trim();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return { success: false, error: i18nService.t('ticket_service.ticket_not_found') };

      const ownWhiteId = await helpDeskAuthService.getOwnWhiteId();
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const customAlias = await helpDeskAuthService.getCustomAlias();
      const ownAlias = customAlias || (await helpDeskAuthService.getAdminAlias(ownWhiteId)) || i18nService.t('helpdesk.admin_role_short');

      const prevSenderBlindId = target.transfer_sender_blind_id;
      const now = Date.now();

      // Alıcı kendisi sahibi değilse bilet onun Keystore'undan silinir (İnceleme sonlanır)
      if (target.assigned_admin_blind_id !== ownBlindId) {
        await keystoreTicketVault.deleteTicket(cleanId);
      } else {
        target.transfer_status = 'rejected';
        target.transfer_note = rejectionReason;
        await keystoreTicketVault.upsertTicket(target);
      }

      if (prevSenderBlindId) {
        void (async () => {
          try {
            await apiClient.sendRelayMessage({
              ticket_id: cleanId,
              recipient_blind_id: prevSenderBlindId,
              sender_blind_id: ownBlindId,
              encrypted_payload: JSON.stringify({
                type: 'ticket_transfer_rejected',
                ticket_id: cleanId,
                rejected_by_alias: ownAlias,
                rejection_reason: rejectionReason || i18nService.t('ticket_service.no_reason_provided'),
                created_at: now,
              }),
            });
          } catch {}
        })();
      }

      return { success: true };
    } catch (e: any) {
      console.warn('[HelpDeskTicketService] rejectTicketTransfer error:', e);
      return { success: false, error: e?.message || i18nService.t('ticket_service.transfer_reject_failed') };
    }
  },

  /**
   * Claims a pooled or escalated ticket by an admin or Global Admin.
   */
  async claimEscalatedTicket(
    ticketId: string,
    claimingWhiteId: string,
    claimingAlias?: string
  ): Promise<boolean> {
    const cleanId = String(ticketId).trim();
    const now = Date.now();
    try {
      const tickets = await keystoreTicketVault.getTickets();
      const target = tickets.find(t => t.id === cleanId);
      if (!target) return false;

      const claimingBlindId = WhiteDeskCrypto.generateBlindId(claimingWhiteId);
      target.assigned_admin_blind_id = claimingBlindId;
      if (claimingAlias) {
        target.assigned_admin_name = claimingAlias;
        target.assigned_admin_alias = claimingAlias;
      }
      target.assigned_at = now;
      target.updated_at = now;
      await keystoreTicketVault.upsertTicket(target);

      // Append internal claim message
      const claimMsg: HelpDeskMessage = {
        id: 'msg_claim_' + Math.random().toString(36).substring(2, 10),
        ticket_id: cleanId,
        app_id: target.app_id || 'whitedesk',
        sender_white_id: claimingBlindId,
        sender_alias: claimingAlias || i18nService.t('helpdesk.admin_role_short'),
        sender_blind_id: claimingBlindId,
        is_admin: true,
        is_internal: true,
        visibility_level: 'internal',
        message: i18nService.t('ticket_service.ticket_claimed_from_pool_message', {
          alias: claimingAlias || i18nService.t('helpdesk.admin_role_short'),
        }),
        created_at: now,
      };
      await keystoreTicketVault.appendMessage(cleanId, claimMsg);

      // Confirm ACK to vaporize from D1 pool if ticket was pending
      if (target.relay_item_id) {
        await apiClient.confirmRelayAck(target.relay_item_id, target.relay_attachment_r2_key);
        target.is_relay_pending = false;
        await keystoreTicketVault.upsertTicket(target);
      }

      // Notify user device that this admin claimed the ticket
      const userBlindId = target.user_blind_id;
      if (userBlindId) {
        await apiClient.sendRelayMessage({
          ticket_id: cleanId,
          recipient_blind_id: userBlindId,
          sender_blind_id: claimingBlindId,
          encrypted_payload: JSON.stringify({
            type: 'ticket_header',
            ticket: {
              ...target,
              assigned_admin_blind_id: claimingBlindId,
            },
          }),
        });
      }

      return true;
    } catch (e) {
      console.warn('[HelpDeskTicketService] claimEscalatedTicket error:', e);
      return false;
    }
  },
};
