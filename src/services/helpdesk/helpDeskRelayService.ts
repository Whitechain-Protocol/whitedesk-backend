import ReactNativeBlobUtil from 'react-native-blob-util';
import { apiClient, relayClient } from '../apiClient';
import { resolveSignedAttachment } from '../relayClient';
import { keystoreTicketVault } from '../keystoreTicketVault';
import { keystoreConfigVault } from '../keystoreConfigVault';
import { vaultKeyManager } from '../vaultEngine/vaultKeys';
import { remoteDesktopService } from '../remoteDesktopService';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { isWd1TextEnvelope, openAndVerifySignedRelayMessage } from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import { CryptoService } from '../cryptoService';
import { HelpDeskMessage, HelpDeskTicket } from './types';
import { helpDeskAuthService } from './helpDeskAuthService';
import { i18nService } from '../i18nService';
import { normalizeLegacyUnitFields } from './legacyUnitNaming';
import { ticketOutbox } from './ticketOutbox';
import { mergeTicketMessages, unpackTicketHistory } from './ticketHistoryPackage';
import { applyTicketLifecycleNotice, applyTicketMovedNotice, notifyTicketCounterparties, setStatusFields } from './ticketLifecycleSync';

export interface RelayAuthDelegate {
  getAdminRole: (ownWhiteId: string) => Promise<'founder' | 'global_admin' | 'admin' | 'none'>;
  getAdminEnterprise: (ownWhiteId?: string) => Promise<{ enterpriseBlindId: string | null; orgPub: string | null; enterpriseName: string | null }>;
}

export const helpDeskRelayService = {
  /**
   * Sovereign D1 Relay Synchronization:
   * Polls Cloudflare D1 for incoming transient tickets and messages, seals them
   * into hardware Keystore, and confirms ACK to vaporize them immediately from D1/R2.
   */
  async syncRelayInbox(
    ownWhiteId: string,
    activeTenantBlindId?: string | null,
    callerRole?: 'founder' | 'global_admin' | 'admin' | 'none',
    authDelegate?: RelayAuthDelegate
  ): Promise<boolean> {
    if (!ownWhiteId || ownWhiteId === 'anonymous') return false;
    let hasChanges = false;
    try {
      const ownBlindId = WhiteDeskCrypto.generateBlindId(ownWhiteId);
      const recipientIdsToCheck = new Set<string>();
      recipientIdsToCheck.add(ownBlindId);

      // Native killed-state FCM sealing may have written directly into vaults/desk/desk.db while app was closed.
      // Refresh warm RAM cache from SQLite before processing foreground relay items.
      keystoreTicketVault.invalidateWarmCache();
      try {
        const localTickets = await keystoreTicketVault.getTickets(true);
        for (const t of localTickets) {
          if (t.user_blind_id && !t.is_discussion) {
            const uBlind = WhiteDeskCrypto.generateBlindId(t.user_blind_id);
            if (uBlind === ownBlindId) {
              recipientIdsToCheck.add(t.user_blind_id);
              if (t.user_white_id) recipientIdsToCheck.add(t.user_white_id);
            }
          }
        }
      } catch {}

      let isFounder = false;
      let isAdmin = false;
      let isPrivilegedMonitor = false;
      const delegate = authDelegate || helpDeskAuthService;

      // YALNIZCA Admin veya Kurucu ise kurum gelen kutularını denetle
      try {
        let adminRole: 'founder' | 'global_admin' | 'admin' | 'none' | undefined = callerRole;
        if (adminRole === undefined && delegate) {
          adminRole = await delegate.getAdminRole(ownBlindId);
        }
        isFounder = adminRole === 'founder' || (adminRole as string) === 'master';
        isAdmin = adminRole !== undefined && adminRole !== 'none';
        isPrivilegedMonitor = isFounder || adminRole === 'global_admin' || callerRole === 'global_admin' || callerRole === 'founder';
        void vaultKeyManager.syncNativeAndroidDeskKey(isPrivilegedMonitor);

        if (isAdmin && delegate) {
          const adminEnt = await delegate.getAdminEnterprise(ownBlindId);
          if (adminEnt.enterpriseBlindId && adminEnt.enterpriseBlindId !== 'default') {
            recipientIdsToCheck.add(adminEnt.enterpriseBlindId);
          }
          if (activeTenantBlindId && activeTenantBlindId !== 'all') {
            recipientIdsToCheck.add(activeTenantBlindId);
          }
          if (isFounder) {
            recipientIdsToCheck.add('blind_thewhite_root');
            recipientIdsToCheck.add('blind_11fcac28453c3eaa3a06a5db6caf4ca1');
            recipientIdsToCheck.add('default');
            try {
              const tenants = await keystoreConfigVault.getAllTenants();
              for (const t of tenants) {
                if (t.enterprise_blind_id) recipientIdsToCheck.add(t.enterprise_blind_id);
              }
            } catch {}
          }
        }
      } catch {}

      const allTransientItems: any[] = [];
      const seenItemIds = new Set<string>();

      // 0. NATIVE BACKGROUND SPOOL İNCELEME (Uygulama kapalıyken Android FCM servisinin indirip mühürlediği paketler — İnternetsiz de çalışır!)
      try {
        const spoolDir = `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/wd_bg_spool`;
        if (await ReactNativeBlobUtil.fs.isDir(spoolDir)) {
          const spoolFiles = await ReactNativeBlobUtil.fs.ls(spoolDir);
          for (const fname of spoolFiles) {
            if (!fname.endsWith('.json')) continue;
            const fullPath = `${spoolDir}/${fname}`;
            try {
              const rawStr = await ReactNativeBlobUtil.fs.readFile(fullPath, 'utf8');
              const spooled = JSON.parse(rawStr);
              if (spooled && spooled.id && !seenItemIds.has(spooled.id)) {
                if (typeof spooled.encrypted_payload === 'string' && isWd1TextEnvelope(spooled.encrypted_payload)) {
                  try {
                    const privHex = await CryptoService.getPrivateKeyHex();
                    if (!privHex) {
                      spooled._decryptFailed = true;
                    } else {
                      const opened = openAndVerifySignedRelayMessage({
                        ownBlindId,
                        ownPrivateKeyHex: privHex,
                        envelope: spooled.encrypted_payload,
                        expectedTicketId: spooled.ticket_id,
                        allowedLogicalRecipients: Array.from(recipientIdsToCheck),
                      });
                      if (opened && typeof opened.body === 'string') {
                        spooled.encrypted_payload = opened.body;
                        spooled._attachmentKeys = opened.attachmentKeys;
                        spooled._verifiedSenderBlindId = opened.senderBlindId;
                      } else {
                        spooled._decryptFailed = true;
                      }
                    }
                  } catch (decErr) {
                    console.warn('[helpDeskRelayService] Native spool WD1 decrypt failed:', spooled.id, decErr);
                    spooled._decryptFailed = true;
                  }
                }
                spooled._fromBgSpool = true;
                spooled._spoolFilePath = fullPath;
                seenItemIds.add(spooled.id);
                allTransientItems.push(spooled);
              }
            } catch (sfErr) {
              console.warn('[helpDeskRelayService] Failed reading spool file:', fname, sfErr);
            }
          }
        }
      } catch {}

      // Kurucu ise tek çağrıda tüm D1 havuzunu çeker
      if (isFounder) {
        try {
          const founderItems = await apiClient.fetchRelayInbox({ is_founder: true });
          if (founderItems && founderItems.length > 0) {
            for (const it of founderItems) {
              if (!seenItemIds.has(it.id)) {
                seenItemIds.add(it.id);
                allTransientItems.push(it);
              }
            }
          }
        } catch (e) {
          console.warn('[helpDeskRelayService] syncRelayInbox founder fetch error:', e);
        }
      } else {
        // Kullanıcı veya normal admin: Alıcı ID'lerini tek sorguda virgülle birleştirip çeker
        try {
          const recList = Array.from(recipientIdsToCheck).filter(Boolean).join(',');
          if (recList) {
            const transientItems = await apiClient.fetchRelayInbox({ recipient_blind_id: recList });
            if (transientItems && transientItems.length > 0) {
              for (const it of transientItems) {
                if (!seenItemIds.has(it.id)) {
                  seenItemIds.add(it.id);
                  allTransientItems.push(it);
                }
              }
            }
          }
        } catch (e) {
          console.warn('[helpDeskRelayService] syncRelayInbox fetch error:', e);
        }
      }

      if (allTransientItems.length > 0) {
        console.log(`[helpDeskRelayService] syncRelayInbox found ${allTransientItems.length} items to ingest`);
        for (const item of allTransientItems) {
          try {
            // Cihazın kendi gönderdiği mesajı kendisinin tüketip silmesini (vaporization) engelle!
            if (WhiteDeskCrypto.generateBlindId(item.sender_blind_id || '') === ownBlindId) {
              continue;
            }
            if (item._undelivered) {
              await ticketOutbox.expired(item.ticket_id, String(item.id).replace(/^und_/, ''));
              await apiClient.confirmRelayAck(item.id, null, ownBlindId);
              hasChanges = true;
              continue;
            }
            if ((item as any)._decryptFailed) {
              console.warn('[helpDeskRelayService] Skipping ACK for item with failed E2EE decryption:', item.id);
              continue;
            }
            let payloadData: any = null;
            try {
              payloadData = normalizeLegacyUnitFields(JSON.parse(item.encrypted_payload));
            } catch {
              payloadData = { message: item.encrypted_payload };
            }

            // A) BİLET BAŞLIĞI VE İLK MESAJI
            if (payloadData.type === 'ticket_header' && payloadData.ticket) {
              const { r2Key, fileKeyHex } = resolveSignedAttachment(
                item,
                payloadData.ticket?.attachment_r2_key || payloadData.initial_message?.attachment_r2_key
              );
              let downloadedBase64: string | null = null;
              if (r2Key) {
                if (item._spooled_r2_base64) {
                  downloadedBase64 = relayClient.decryptSpooledR2Base64(item._spooled_r2_base64, {
                    senderBlindId: item.sender_blind_id,
                    recipientBlindId: item.recipient_blind_id,
                    fileKeyHex,
                  });
                } else {
                  try {
                    console.log(`[helpDeskRelayService] Downloading encrypted ticket attachment from R2 (${r2Key})...`);
                    downloadedBase64 = await apiClient.fetchRelayAttachment(r2Key, {
                      senderBlindId: item.sender_blind_id,
                      recipientBlindId: item.recipient_blind_id,
                      fileKeyHex,
                    });
                  } catch (r2Err) {
                    console.warn('[helpDeskRelayService] Failed to download R2 attachment:', r2Err);
                  }
                }
                if (!downloadedBase64) {
                  console.warn('[helpDeskRelayService] Ticket R2 attachment download/decrypt failed — skipping ACK:', item.id);
                  continue;
                }
              }

              // A ticket that moved to this admin brings its whole conversation; the file then holds all attachments
              const history: HelpDeskMessage[] | null = Array.isArray(payloadData.messages) ? payloadData.messages : null;
              if (history) {
                await mergeTicketMessages(payloadData.ticket.id, unpackTicketHistory(history, downloadedBase64));
                downloadedBase64 = null;
              }

              const attData = downloadedBase64 || payloadData.initial_message?.attachment_data || payloadData.ticket?.attachment_data || null;
              const attName = payloadData.initial_message?.attachment_name || payloadData.ticket?.attachment_name || null;
              const attType = payloadData.initial_message?.attachment_type || payloadData.ticket?.attachment_type || null;
              let attachmentsList: any[] | undefined = payloadData.initial_message?.attachments || payloadData.ticket?.attachments;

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

              payloadData.ticket.attachment_data = attData;
              payloadData.ticket.attachment_name = attName;
              payloadData.ticket.attachment_type = attType;
              payloadData.ticket.attachments = attachmentsList;

              if (payloadData.initial_message) {
                payloadData.initial_message.attachment_data = attData;
                payloadData.initial_message.attachment_name = attName;
                payloadData.initial_message.attachment_type = attType;
                payloadData.initial_message.attachments = attachmentsList;
              }

              // Shared out from the pool by the server: from now on this admin's ticket
              const cameFromPool =
                isAdmin &&
                String(item.recipient_blind_id || '').toLowerCase() === ownBlindId.toLowerCase() &&
                (payloadData.ticket.assigned_admin_blind_id || 'unassigned') === 'unassigned';
              if (cameFromPool) {
                payloadData.ticket.assigned_admin_blind_id = ownBlindId;
                payloadData.ticket.assigned_at = Date.now();
              }

              const assignedAdminBlind = WhiteDeskCrypto.generateBlindId(payloadData.ticket?.assigned_admin_blind_id || '');
              const isAssignedToMe = Boolean(assignedAdminBlind && assignedAdminBlind === ownBlindId);
              if (isPrivilegedMonitor && !isAssignedToMe) {
                payloadData.ticket.is_relay_pending = true;
                payloadData.ticket.relay_item_id = item.id;
                payloadData.ticket.relay_attachment_r2_key = item.attachment_r2_key || payloadData.ticket?.attachment_r2_key || null;
              } else {
                payloadData.ticket.is_relay_pending = false;
              }

              await keystoreTicketVault.upsertTicket(payloadData.ticket);
              if (payloadData.initial_message) {
                await keystoreTicketVault.appendMessage(payloadData.ticket.id, payloadData.initial_message);
              }
              if (cameFromPool) {
                // The owner writes to this admin from now on
                await notifyTicketCounterparties(
                  payloadData.ticket,
                  ownWhiteId,
                  {
                    type: 'ticket_status_update',
                    ticket_id: payloadData.ticket.id,
                    status: payloadData.ticket.status,
                    assigned_admin_blind_id: ownBlindId,
                  },
                  'taken_over'
                ).catch(() => false);
              }
              hasChanges = true;
            }
            // B) BİLET YANITI
            else if (payloadData.type === 'ticket_reply') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              const { r2Key, fileKeyHex } = resolveSignedAttachment(item, payloadData.message?.attachment_r2_key);
              let downloadedBase64: string | null = null;
              if (r2Key && payloadData.message) {
                if (item._spooled_r2_base64) {
                  downloadedBase64 = relayClient.decryptSpooledR2Base64(item._spooled_r2_base64, {
                    senderBlindId: item.sender_blind_id,
                    recipientBlindId: item.recipient_blind_id,
                    fileKeyHex,
                  });
                } else {
                  try {
                    console.log(`[helpDeskRelayService] Downloading encrypted reply attachment from R2 (${r2Key})...`);
                    downloadedBase64 = await apiClient.fetchRelayAttachment(r2Key, {
                      senderBlindId: item.sender_blind_id,
                      recipientBlindId: item.recipient_blind_id,
                      fileKeyHex,
                    });
                  } catch (r2Err) {
                    console.warn('[helpDeskRelayService] Failed to download reply R2 attachment:', r2Err);
                  }
                }
                if (!downloadedBase64) {
                  console.warn('[helpDeskRelayService] Reply R2 attachment download/decrypt failed — skipping ACK:', item.id);
                  continue;
                }
              }

              if (payloadData.message) {
                const attData = downloadedBase64 || payloadData.message.attachment_data || null;
                const attName = payloadData.message.attachment_name || null;
                const attType = payloadData.message.attachment_type || null;
                let attachmentsList: any[] | undefined = payloadData.message.attachments;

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

                payloadData.message.attachment_data = attData;
                payloadData.message.attachment_name = attName;
                payloadData.message.attachment_type = attType;
                payloadData.message.attachments = attachmentsList;
              }

              const tickets = await keystoreTicketVault.getTickets();
              const target = tickets.find(t => t.id === ticketId);
              if (target) {
                const isNote = payloadData.message?.is_internal || payloadData.message?.is_whisper;
                if (payloadData.status && !isNote) setStatusFields(target, payloadData.status, Date.now());
                target.updated_at = payloadData.updated_at || Date.now();
                if (payloadData.message?.is_admin && !isNote) {
                  target.last_admin_reply_at = payloadData.updated_at || Date.now();
                }
                if (payloadData.message) {
                  const mAttType = payloadData.message.attachment_type;
                  const mAttName = payloadData.message.attachment_name;
                  const mAttData = payloadData.message.attachment_data;
                  const mAttList = payloadData.message.attachments;
                  const hasDiag =
                    mAttType === 'diagnostic' ||
                    mAttName?.includes('diagnostics.whitedesk') ||
                    (Array.isArray(mAttList) &&
                      mAttList.some((a: any) => a.type === 'diagnostic' || a.name?.includes('diagnostics.whitedesk')));
                  if (hasDiag && mAttData) {
                    target.attachment_data = mAttData;
                    target.attachment_name = mAttName || 'diagnostics.whitedesk';
                    target.attachment_type = mAttType || 'diagnostic';
                    target.attachments = mAttList;
                  }
                  if (mAttData || (Array.isArray(mAttList) && mAttList.length > 0)) {
                    target.has_attachments = true;
                  }
                }
                await keystoreTicketVault.upsertTicket(target);
              }
              if (payloadData.message) {
                await keystoreTicketVault.appendMessage(ticketId, payloadData.message);
              }
              hasChanges = true;
            }
            // B2) SİSTEM TANISI SİLME
            else if (payloadData.type === 'ticket_diagnostic_delete') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              const tickets = await keystoreTicketVault.getTickets();
              const target = tickets.find(t => t.id === ticketId);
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
              const msgs = await keystoreTicketVault.getMessages(ticketId);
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
                await keystoreTicketVault.saveMessages(ticketId, msgs);
              }
              hasChanges = true;
            }
            // C) DURUM / SİLME BİLDİRİMLERİ (yalnızca bilet sahibinden veya kuruluşun yöneticisinden kabul edilir)
            else if (
              payloadData.type === 'ticket_status_update' ||
              payloadData.type === 'ticket_delete' ||
              payloadData.type === 'ticket_deletion_started' ||
              payloadData.type === 'ticket_deletion_canceled' ||
              payloadData.type === 'ticket_receipt_signed' ||
              payloadData.type === 'ticket_message_edited'
            ) {
              const outcome = await applyTicketLifecycleNotice(
                { ...payloadData, ticket_id: payloadData.ticket_id || item.ticket_id },
                item.sender_blind_id || '',
                ownWhiteId
              );
              if (outcome === 'retry') continue;
              if (outcome === 'changed') hasChanges = true;
            }
            // C2) YANIT SÜRESİ DOLDU: bilet sıradaki yöneticiye geçti
            else if (payloadData.type === 'ticket_moved') {
              const outcome = await applyTicketMovedNotice(
                { ...payloadData, ticket_id: item.ticket_id },
                item.sender_blind_id || '',
                ownWhiteId
              );
              if (outcome === 'changed') hasChanges = true;
            }
            // D2) UZAK MASAÜSTÜ DAVET SİNYALİ (0-Polling anlık tetikleyici)
            else if (payloadData.type === 'rd_invite_signal') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              if (ticketId) {
                const inviteTs = Number(payloadData.timestamp || item.created_at || 0) || undefined;
                void remoteDesktopService.receiveIncomingInvite(
                  ticketId,
                  payloadData.admin_alias || i18nService.t('relay_service.default_support_specialist'),
                  true,
                  inviteTs
                );
              }
            }
            // D3) UZAK MASAÜSTÜ İPTAL SİNYALİ (Admin vazgeçtiğinde kullanıcı onay modalını kapatır)
            else if (payloadData.type === 'rd_cancel_signal') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              if (ticketId) {
                remoteDesktopService.dismissIncomingOffer(ticketId);
              }
            }
            // D4) BİLET DEVİR (TRANSFER) İSTEMİ ALINDI (Hedef Admin)
            else if (payloadData.type === 'ticket_transfer_request' && payloadData.ticket) {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              const incomingTicket = payloadData.ticket;
              incomingTicket.transfer_status = 'pending';
              incomingTicket.transfer_sender_blind_id = payloadData.sender_blind_id;
              incomingTicket.transfer_sender_alias = payloadData.sender_alias || i18nService.t('helpdesk.admin_role_short');
              incomingTicket.transfer_target_blind_id = ownBlindId;
              incomingTicket.transfer_note = payloadData.transfer_note || null;
              const { r2Key, fileKeyHex } = resolveSignedAttachment(item);
              let files: string | null = null;
              if (r2Key) {
                files = await apiClient.fetchRelayAttachment(r2Key, {
                  senderBlindId: item.sender_blind_id,
                  recipientBlindId: item.recipient_blind_id,
                  fileKeyHex,
                });
                if (!files) {
                  console.warn('[helpDeskRelayService] Files of the transferred ticket not available yet — skipping ACK:', item.id);
                  continue;
                }
              }
              await keystoreTicketVault.upsertTicket(incomingTicket);
              if (Array.isArray(payloadData.messages) && payloadData.messages.length > 0) {
                await mergeTicketMessages(ticketId, unpackTicketHistory(payloadData.messages, files));
              }
              hasChanges = true;
            }
            // D5) BİLET DEVİR İPTAL EDİLDİ (Hedef Admin)
            else if (payloadData.type === 'ticket_transfer_canceled') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              if (ticketId) {
                const tickets = await keystoreTicketVault.getTickets();
                const target = tickets.find(t => t.id === ticketId);
                if (target && target.assigned_admin_blind_id !== ownBlindId) {
                  await keystoreTicketVault.deleteTicket(ticketId);
                } else if (target) {
                  target.transfer_status = null;
                  target.transfer_note = null;
                  await keystoreTicketVault.upsertTicket(target);
                }
                hasChanges = true;
              }
            }
            // D6) BİLET DEVİR KABUL EDİLDİ (Gönderen Admin)
            else if (payloadData.type === 'ticket_transfer_accepted') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              if (ticketId) {
                const tickets = await keystoreTicketVault.getTickets();
                const target = tickets.find(t => t.id === ticketId);
                if (target) {
                  target.transfer_status = 'accepted';
                  target.assigned_admin_blind_id = payloadData.accepted_by_blind_id;
                  target.assigned_at = Number(payloadData.created_at || Date.now());
                  await keystoreTicketVault.upsertTicket(target);
                  const acceptNote: HelpDeskMessage = {
                    id: 'msg_' + Math.random().toString(36).substring(2, 10),
                    ticket_id: ticketId,
                    app_id: target.app_id || 'inwhite',
                    sender_white_id: payloadData.accepted_by_blind_id || '',
                    sender_alias: payloadData.accepted_by_alias || i18nService.t('helpdesk.admin_role_short'),
                    sender_blind_id: payloadData.accepted_by_blind_id,
                    is_admin: true,
                    is_internal: true,
                    visibility_level: 'internal',
                    message: i18nService.t('relay_service.transfer_completed_note', {
                      alias: payloadData.accepted_by_alias || i18nService.t('helpdesk.admin_role_short'),
                    }),
                    created_at: Number(payloadData.created_at || Date.now()),
                  };
                  await keystoreTicketVault.appendMessage(ticketId, acceptNote);
                  hasChanges = true;
                }
              }
            }
            // D7) BİLET DEVİR REDDEDİLDİ (Gönderen Admin)
            else if (payloadData.type === 'ticket_transfer_rejected') {
              const ticketId = payloadData.ticket_id || item.ticket_id;
              if (ticketId) {
                const tickets = await keystoreTicketVault.getTickets();
                const target = tickets.find(t => t.id === ticketId);
                if (target) {
                  target.transfer_status = 'rejected';
                  target.transfer_note = payloadData.rejection_reason || null;
                  await keystoreTicketVault.upsertTicket(target);
                  const rejectNote: HelpDeskMessage = {
                    id: 'msg_' + Math.random().toString(36).substring(2, 10),
                    ticket_id: ticketId,
                    app_id: target.app_id || 'inwhite',
                    sender_white_id: item.sender_blind_id || '',
                    sender_alias: payloadData.rejected_by_alias || i18nService.t('helpdesk.admin_role_short'),
                    sender_blind_id: item.sender_blind_id,
                    is_admin: true,
                    is_internal: true,
                    visibility_level: 'internal',
                    message: i18nService.t('relay_service.transfer_rejected_note', {
                      alias: payloadData.rejected_by_alias || i18nService.t('helpdesk.admin_role_short'),
                      reason: payloadData.rejection_reason || i18nService.t('relay_service.no_reason_provided'),
                    }),
                    created_at: Number(payloadData.created_at || Date.now()),
                  };
                  await keystoreTicketVault.appendMessage(ticketId, rejectNote);
                  hasChanges = true;
                }
              }
            }
            // E) STANDART MESAJ RELAY (Eski uyumluluk)
            else {
              const ticketId = item.ticket_id;
              const newMsg: HelpDeskMessage = {
                id: item.id,
                ticket_id: ticketId,
                app_id: payloadData.app_id || 'inwhite',
                sender_white_id: payloadData.sender_white_id || '',
                sender_alias: payloadData.sender_alias || null,
                sender_blind_id: item.sender_blind_id,
                is_admin: Boolean(payloadData.is_admin),
                sender_role: payloadData.sender_role || null,
                message: payloadData.message || '',
                attachment_data: payloadData.attachment_data || null,
                attachment_name: payloadData.attachment_name || null,
                attachment_type: payloadData.attachment_type || null,
                attachments: payloadData.attachments || undefined,
                created_at: Number(item.created_at || Date.now()),
              };
              await keystoreTicketVault.appendMessage(ticketId, newMsg);
              hasChanges = true;
            }

            // Native spool dosyası işlendiyse temizle
            if (item._fromBgSpool && item._spoolFilePath) {
              try {
                await ReactNativeBlobUtil.fs.unlink(item._spoolFilePath);
              } catch {}
            }

            // ⚡ INSTANT VAPORIZATION: D1 ve R2'den anında sil (Sunucuda 0 iz!)
            // Global adminler ve kurucu başka admine atanmış bileti izlerken sunucuda kalır; doğrudan kendisine atanmışsa veya normal admin çektiğinde buharlaşır
            const shouldKeepInRelayForSubAdmin = isPrivilegedMonitor && payloadData?.type === 'ticket_header' && payloadData?.ticket?.is_relay_pending === true;
            if (!shouldKeepInRelayForSubAdmin && !item._already_acked) {
              await apiClient.confirmRelayAck(item.id, item.attachment_r2_key, ownBlindId);
            }
          } catch (itemErr) {
            console.warn('[helpDeskRelayService] syncRelayInbox item error:', itemErr);
          }
        }
      }
    } catch (err) {
      console.warn('[helpDeskRelayService] syncRelayInbox error:', err);
    }
    await helpDeskAuthService.sendUnsentAlias();
    if (await ticketOutbox.flush().catch(() => false)) hasChanges = true;
    return hasChanges;
  },
};
