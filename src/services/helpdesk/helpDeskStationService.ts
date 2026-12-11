import { signedApiFetch, generateCosmoAlias, clearCategoryCache, _categoryCache } from './db';
import { keystoreConfigVault } from '../keystoreConfigVault';
import { i18nService } from '../i18nService';
import { federalHarvestService } from '../harvest/federalHarvestService';
import { WhiteDeskCrypto } from '../../whitedesk-sdk';
import { csprngHex } from '../../whitedesk-sdk/core/wdEnvelopeCrypto';
import {
  CURRENT_APP_ID,
  HelpDeskCategory,
  AppCatEntry,
  AppRegStatus,
  AppRequestEntry,
  AdminEntry,
  OrgEntry,
  ApprovalEntry,
  AdminAllocEntry,
} from './types';

/**
 * WhiteDesk Station Service (Signed REST API — Zero Raw SQL):
 * Handles multi-tenant organizations, applications, category trees,
 * admin allocations, approval queues, and SDK bridge keys.
 */
export const helpDeskStationService = {
  async ensureSchema(): Promise<void> {
    return;
  },

  async getPendingApprovals(_role: string, _enterpriseBlindId?: string): Promise<ApprovalEntry[]> {
    try {
      const res = await signedApiFetch<{ success?: boolean; approvals?: any[] }>('/api/station/approvals');
      const rows = Array.isArray(res.data?.approvals) ? res.data.approvals : [];
      return rows.map((r: any) => ({
        id: Number(r.id),
        type: String(r.type) as 'global_admin' | 'admin' | 'user' | 'delete_app' | 'delete_org',
        enterprise_blind_id: String(r.enterprise_blind_id),
        enterprise_name: r.enterprise_name ? String(r.enterprise_name) : undefined,
        candidate_white_id: r.candidate_white_id ? String(r.candidate_white_id) : undefined,
        candidate_blind_id: String(r.candidate_blind_id),
        candidate_alias: r.candidate_alias ? String(r.candidate_alias) : undefined,
        target_unit_id: r.target_unit_id ? String(r.target_unit_id) : undefined,
        target_app_id: r.target_app_id ? String(r.target_app_id) : undefined,
        status: String(r.status) as 'pending' | 'approved' | 'rejected',
        requested_at: Number(r.requested_at),
        reviewed_at: r.reviewed_at ? Number(r.reviewed_at) : undefined,
        reviewed_by: r.reviewed_by ? String(r.reviewed_by) : undefined,
      }));
    } catch (e) {
      console.warn('[HelpDeskStationService] getPendingApprovals error:', e);
      return [];
    }
  },

  async requestDeletionApproval(
    type: 'delete_app' | 'delete_org',
    targetId: string,
    _candidateWhiteId: string,
    _tenantBlindId?: string,
    _candidateAlias?: string
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/approvals', {
        method: 'POST',
        body: {
          action: 'request_deletion',
          type,
          target_id: targetId.trim().toLowerCase(),
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] requestDeletionApproval error:', e);
      return false;
    }
  },

  async reviewApproval(approvalId: number, approve: boolean, _reviewerWhiteId: string): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/approvals', {
        method: 'POST',
        body: {
          action: 'review',
          approval_id: approvalId,
          approve: Boolean(approve),
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] reviewApproval error:', e);
      return false;
    }
  },

  async checkAppRegistration(appId: string): Promise<AppRegStatus> {
    const cleanApp = appId.trim().toLowerCase();
    try {
      const res = await signedApiFetch<{ success?: boolean; status?: string }>(
        `/api/station/app-requests?app_id=${encodeURIComponent(cleanApp)}`
      );
      const s = String(res.data?.status || 'unregistered');
      if (s === 'registered' || s === 'approved') return 'registered';
      if (s === 'pending') return 'pending';
      if (s === 'rejected') return 'rejected';
    } catch (e) {
      console.warn('[HelpDeskStationService] checkAppRegistration error:', e);
    }
    return 'unregistered';
  },

  async requestAppRegistration(
    appId: string,
    appName: string,
    _requestorWhiteId: string,
    description: string = ''
  ): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/app-requests', {
        method: 'POST',
        body: {
          action: 'submit',
          app_id: appId.trim().toLowerCase(),
          app_name: appName.trim(),
          description: description.trim(),
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] requestAppRegistration error:', e);
      return false;
    }
  },

  async getPendingAppRequests(): Promise<AppRequestEntry[]> {
    try {
      const res = await signedApiFetch<{ success?: boolean; requests?: any[] }>('/api/station/app-requests');
      const rows = Array.isArray(res.data?.requests) ? res.data.requests : [];
      return rows.map((r: any) => ({
        id: Number(r.id),
        app_id: String(r.app_id),
        app_name: String(r.app_name || r.app_id),
        description: String(r.description || ''),
        requestor_id: String(r.requestor_id),
        status: String(r.status || 'pending') as 'pending' | 'approved' | 'rejected',
        created_at: Number(r.created_at),
        reviewed_at: r.reviewed_at ? Number(r.reviewed_at) : undefined,
        reviewed_by: r.reviewed_by ? String(r.reviewed_by) : undefined,
      }));
    } catch (e) {
      console.warn('[HelpDeskStationService] getPendingAppRequests error:', e);
      return [];
    }
  },

  async approveAppRequest(appId: string, _reviewerWhiteId: string): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/app-requests', {
        method: 'POST',
        body: { action: 'approve', app_id: appId.trim().toLowerCase() },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] approveAppRequest error:', e);
      return false;
    }
  },

  async rejectAppRequest(appId: string, _reviewerWhiteId: string): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/app-requests', {
        method: 'POST',
        body: { action: 'reject', app_id: appId.trim().toLowerCase() },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] rejectAppRequest error:', e);
      return false;
    }
  },

  async getAppCatList(tenantBlindId?: string): Promise<AppCatEntry[]> {
    try {
      const qs = tenantBlindId ? `?enterprise_blind_id=${encodeURIComponent(tenantBlindId)}` : '';
      const [appsRes, catsRes] = await Promise.all([
        signedApiFetch<{ success?: boolean; apps?: any[] }>(`/api/station/apps${qs}`),
        signedApiFetch<{ success?: boolean; categories?: any[] }>(`/api/station/categories${qs}`),
      ]);
      const rows = Array.isArray(appsRes.data?.apps) ? appsRes.data.apps : [];
      if (rows.length === 0) return [];
      const catRows = Array.isArray(catsRes.data?.categories) ? catsRes.data.categories : [];
      const catsByApp: Record<string, HelpDeskCategory[]> = {};

      for (const row of catRows) {
        const appKey = String(row.app_id || '').toLowerCase();
        const parsed = typeof row.categories === 'string' ? JSON.parse(row.categories || '[]') : row.categories || [];
        if (Array.isArray(parsed) && parsed.length > 0) {
          const mapped: HelpDeskCategory[] = parsed.map((c: any) => ({
            id: String(c.id || c.key),
            key: String(c.key || c.id),
            labelTr: String(c.labelTr || c.name_tr || c.id),
            labelEn: String(c.labelEn || c.name_en || c.id),
            icon: String(c.icon || 'HelpCircle'),
            unit_id: row.unit_id ? String(row.unit_id) : undefined,
            app_id: row.app_id ? String(row.app_id) : undefined,
            enterprise_blind_id: row.enterprise_blind_id ? String(row.enterprise_blind_id) : undefined,
          }));
          if (appKey && appKey !== 'all') {
            catsByApp[appKey] = mapped;
          } else {
            catsByApp['all'] = mapped;
          }
        }
      }

      return rows.map((r: any) => ({
        app_id: String(r.app_id),
        name: String(r.name || r.app_id),
        enterprise_blind_id: r.enterprise_blind_id ? String(r.enterprise_blind_id) : undefined,
        unit_id: r.unit_id ? String(r.unit_id) : undefined,
        categories: catsByApp[String(r.app_id).toLowerCase()] || catsByApp['all'] || [],
        updated_at: Number(r.created_at || Date.now()),
      }));
    } catch (e) {
      console.warn('[HelpDeskStationService] getAppCatList error:', e);
      return [];
    }
  },

  async getAppCategories(
    appId: string = CURRENT_APP_ID,
    tenantBlindId?: string,
    orgId?: string
  ): Promise<HelpDeskCategory[]> {
    const cleanApp = (appId || CURRENT_APP_ID).trim().toLowerCase();
    const cleanOrg = orgId ? orgId.trim().toLowerCase() : 'all';
    const cleanTenant = tenantBlindId || 'all';
    const cacheKey = `${cleanApp}_${cleanOrg}_${cleanTenant}`;

    if (_categoryCache[cacheKey] && _categoryCache[cacheKey].length > 0) {
      return _categoryCache[cacheKey];
    }

    const fetchRemote = async (): Promise<HelpDeskCategory[]> => {
      const qs = tenantBlindId ? `?enterprise_blind_id=${encodeURIComponent(tenantBlindId)}` : '';
      const res = await signedApiFetch<{ success?: boolean; categories?: any[] }>(`/api/station/categories${qs}`);
      const rows = Array.isArray(res.data?.categories) ? res.data.categories : [];
      const seenIds = new Set<string>();
      const collected: HelpDeskCategory[] = [];

      for (const r of rows) {
        const rowOrg = String(r.unit_id || 'all').toLowerCase();
        const rowApp = String(r.app_id || 'all').toLowerCase();

        if (orgId && cleanOrg !== 'all' && cleanOrg !== 'default') {
          if (rowOrg !== 'all' && rowOrg !== 'default' && rowOrg !== cleanOrg) continue;
        }
        if (appId && cleanApp !== 'all' && cleanApp !== 'default' && cleanApp !== CURRENT_APP_ID.toLowerCase()) {
          if (rowApp !== 'all' && rowApp !== 'default' && rowApp !== cleanApp) continue;
        }

        let parsed: any[] = [];
        try {
          parsed = typeof r.categories === 'string' ? JSON.parse(r.categories) : r.categories || [];
        } catch {
          parsed = [];
        }
        if (Array.isArray(parsed)) {
          for (const c of parsed) {
            const catId = String(c.id || c.key || r.category_id);
            if (!catId || seenIds.has(catId)) continue;
            seenIds.add(catId);
            collected.push({
              id: catId,
              key: String(c.key || catId),
              labelTr: String(c.labelTr || c.name_tr || catId),
              labelEn: String(c.labelEn || c.name_en || c.labelTr || catId),
              icon: String(c.icon || 'Tag'),
              unit_id: r.unit_id ? String(r.unit_id) : c.unit_id ? String(c.unit_id) : undefined,
              app_id: r.app_id ? String(r.app_id) : c.app_id ? String(c.app_id) : undefined,
              enterprise_blind_id: r.enterprise_blind_id ? String(r.enterprise_blind_id) : undefined,
            });
          }
        }
      }

      if (collected.length > 0) {
        _categoryCache[cacheKey] = collected;
        await keystoreConfigVault.setCategories(cleanTenant, collected);
      }
      return collected;
    };

    try {
      const cached = await keystoreConfigVault.getCategories(cleanTenant);
      if (cached && cached.length > 0) {
        _categoryCache[cacheKey] = cached;
        void fetchRemote().catch(() => {});
        return cached;
      }
      return await fetchRemote();
    } catch (e) {
      console.warn('[HelpDeskStationService] getAppCategories error:', e);
      return [];
    }
  },

  async getCategories(options?: {
    enterpriseBlindId?: string;
    orgId?: string | null;
    appId?: string | null;
  }): Promise<HelpDeskCategory[]> {
    return this.getAppCategories(options?.appId || 'all', options?.enterpriseBlindId, options?.orgId || undefined);
  },

  async addApp(appId: string, name?: string, enterpriseBlindId?: string, orgId?: string): Promise<boolean> {
    const cleanAppId = appId.trim().toLowerCase();
    if (!cleanAppId) return false;
    const res = await signedApiFetch('/api/station/apps', {
      method: 'POST',
      body: {
        action: 'add',
        app_id: cleanAppId,
        name: (name || cleanAppId).trim(),
        enterprise_blind_id: enterpriseBlindId,
        unit_id: orgId ? orgId.trim() : 'default',
      },
    });
    return res.ok;
  },

  async addCategory(
    name: string,
    enterpriseBlindId: string,
    orgId: string = 'all',
    appId: string = 'all'
  ): Promise<boolean> {
    const cleanName = name.trim();
    const cleanEnt = (enterpriseBlindId || 'default').trim();
    if (!cleanName) return false;
    const catId = `cat_${Date.now()}_${csprngHex(4)}`;
    const cat: HelpDeskCategory = {
      id: catId,
      key: catId,
      labelTr: cleanName,
      labelEn: cleanName,
      icon: 'Tag',
    };
    return this.addCategoryToApp(appId, cat, orgId, cleanEnt);
  },

  async addCategoryToApp(
    appId: string,
    category: HelpDeskCategory,
    orgId: string = 'all',
    enterpriseBlindId: string = 'default'
  ): Promise<boolean> {
    const cleanApp = (appId || 'all').trim().toLowerCase();
    const cleanOrg = orgId ? orgId.trim().toLowerCase() : 'all';
    const cleanEnt = (enterpriseBlindId || 'default').trim();
    const catId = String(category.id || category.key || `cat_${Date.now()}`);

    const catPayload = [
      {
        id: catId,
        key: category.key || catId,
        labelTr: category.labelTr,
        labelEn: category.labelEn || category.labelTr,
        icon: category.icon || 'Tag',
        unit_id: cleanOrg,
        app_id: cleanApp,
        sort: 1,
      },
    ];

    const res = await signedApiFetch('/api/station/categories', {
      method: 'POST',
      body: {
        action: 'add',
        category_id: catId,
        enterprise_blind_id: cleanEnt,
        unit_id: cleanOrg,
        app_id: cleanApp,
        categories: catPayload,
      },
    });
    if (!res.ok) return false;

    clearCategoryCache();
    try {
      const existing = await keystoreConfigVault.getCategories(cleanEnt);
      const filtered = existing.filter((c) => c.id !== catId && c.key !== catId);
      await keystoreConfigVault.setCategories(cleanEnt, [
        ...filtered,
        {
          id: catId,
          key: category.key || catId,
          labelTr: category.labelTr,
          labelEn: category.labelEn || category.labelTr,
          icon: category.icon || 'Tag',
          unit_id: cleanOrg,
          app_id: cleanApp,
        },
      ]);
    } catch {}
    return true;
  },

  async removeCategoryFromApp(
    appId: string,
    categoryId: string,
    orgId: string = 'all',
    enterpriseBlindId: string = 'default'
  ): Promise<boolean> {
    return this.deleteCategory(categoryId, appId, orgId, enterpriseBlindId);
  },

  async deleteCategory(
    categoryId: string,
    _appId?: string,
    _orgId?: string,
    enterpriseBlindId?: string
  ): Promise<boolean> {
    const cleanCat = categoryId.trim();
    if (!cleanCat) return false;

    const res = await signedApiFetch('/api/station/categories', {
      method: 'POST',
      body: {
        action: 'delete',
        category_id: cleanCat,
        enterprise_blind_id: enterpriseBlindId,
      },
    });
    if (!res.ok) return false;

    try {
      const config = await keystoreConfigVault.getConfig();
      if (config.categories) {
        for (const k of Object.keys(config.categories)) {
          config.categories[k] = (config.categories[k] || []).filter(
            (c: any) => c.id !== cleanCat && c.key !== cleanCat
          );
        }
        await keystoreConfigVault.saveConfig(config);
      }
    } catch {}
    clearCategoryCache();
    return true;
  },

  async getAdminsList(tenantBlindId?: string): Promise<AdminEntry[]> {
    try {
      const qs = tenantBlindId ? `?enterprise_blind_id=${encodeURIComponent(tenantBlindId)}` : '';
      const res = await signedApiFetch<{ success?: boolean; admins?: any[] }>(`/api/station/admins${qs}`);
      const rows = Array.isArray(res.data?.admins) ? res.data.admins : [];
      return rows.map((r: any) => ({
        white_id: WhiteDeskCrypto.generateBlindId(String(r.blind_id || r.white_id || '')),
        enterprise_blind_id: r.enterprise_blind_id ? String(r.enterprise_blind_id) : undefined,
        unit_id: r.unit_id ? String(r.unit_id) : 'all',
        app_id: r.app_id ? String(r.app_id) : 'all',
        enterprise_name: r.enterprise_name ? String(r.enterprise_name) : undefined,
        alias: String(r.alias || i18nService.t('helpdesk.admin_role_short')),
        role: String(r.role || 'operator'),
        pub_key: r.pub_key ? String(r.pub_key) : undefined,
        is_active: Boolean(r.is_active),
        granted_by: r.granted_by ? String(r.granted_by) : undefined,
        created_at: Number(r.created_at || Date.now()),
      }));
    } catch (e) {
      console.warn('[HelpDeskStationService] getAdminsList error:', e);
      return [];
    }
  },

  async addAdmin(
    whiteId: string,
    alias: string = '',
    role: string = 'operator',
    enterpriseBlindId?: string,
    orgId: string = 'all',
    appId: string = 'all',
    _grantedBy?: string
  ): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(whiteId.trim());
    if (!cleanId) return false;

    const genericAliases = [
      '',
      'admin',
      'Admin',
      'master admin',
      'Master Admin',
      i18nService.t('station_service.master_device_alias_tr'),
      i18nService.t('station_service.master_device_alias_en'),
    ];
    let resolvedAlias = alias.trim();
    if (!resolvedAlias || genericAliases.includes(resolvedAlias.toLowerCase())) {
      resolvedAlias = await generateCosmoAlias(role);
    }

    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'upsert',
        target_blind_id: cleanId,
        alias: resolvedAlias,
        role,
        enterprise_blind_id: enterpriseBlindId,
        unit_id: orgId ? orgId.trim() : 'all',
        app_id: appId ? appId.trim().toLowerCase() : 'all',
      },
    });
    return res.ok;
  },

  async toggleAdminActiveStatus(whiteId: string): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(whiteId.trim());
    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: { action: 'toggle_active', target_blind_id: cleanId },
    });
    return res.ok;
  },

  async removeAdmin(whiteId: string, alias?: string | null): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(whiteId.trim());
    // The tickets on that phone are requested while the authority to ask for them is still undisputed
    await federalHarvestService.startFinalHarvest(cleanId, alias || null);
    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: { action: 'remove', target_blind_id: cleanId },
    });
    return res.ok;
  },

  async getOrgsList(tenantBlindId?: string): Promise<OrgEntry[]> {
    const cleanTenant = tenantBlindId || 'all';
    const fetchRemote = async (): Promise<OrgEntry[]> => {
      const qs = tenantBlindId ? `?enterprise_blind_id=${encodeURIComponent(tenantBlindId)}` : '';
      const res = await signedApiFetch<{ success?: boolean; orgs?: any[] }>(`/api/station/orgs${qs}`);
      const rows = Array.isArray(res.data?.orgs) ? res.data.orgs : [];
      const mapped: OrgEntry[] = rows.map((r: any) => ({
        unit_id: String(r.unit_id),
        enterprise_blind_id: r.enterprise_blind_id ? String(r.enterprise_blind_id) : undefined,
        name: String(r.name),
        created_at: Number(r.created_at || Date.now()),
      }));
      if (mapped.length > 0) {
        await keystoreConfigVault.setOrgs(cleanTenant, mapped);
      }
      return mapped;
    };

    try {
      const cached = await keystoreConfigVault.getOrgs(cleanTenant);
      if (cached && cached.length > 0) {
        void fetchRemote().catch(() => {});
        return cached;
      }
      return await fetchRemote();
    } catch (e) {
      console.warn('[HelpDeskStationService] getOrgsList error:', e);
      return [];
    }
  },

  async getTenantMembers(tenantBlindId: string, orgId?: string): Promise<string[]> {
    try {
      if (!tenantBlindId) return [];
      const params = new URLSearchParams();
      params.set('enterprise_blind_id', tenantBlindId.trim());
      if (orgId && orgId !== 'all' && orgId !== '*' && orgId !== 'global') {
        params.set('unit_id', orgId.trim());
      }
      const res = await signedApiFetch<{ success?: boolean; members?: string[] }>(
        `/api/station/users?${params.toString()}`
      );
      return Array.isArray(res.data?.members) ? res.data.members : [];
    } catch (e) {
      console.warn('[HelpDeskStationService] getTenantMembers error:', e);
      return [];
    }
  },

  async addOrganization(orgId: string, name: string, enterpriseBlindId?: string): Promise<boolean> {
    const cleanName = (name || orgId).trim();
    if (!cleanName) return false;
    const entClean = (enterpriseBlindId || 'default').trim();
    const baseSlug =
      cleanName
        .toLowerCase()
        .replace(/ğ/g, 'g')
        .replace(/ü/g, 'u')
        .replace(/ş/g, 's')
        .replace(/ı/g, 'i')
        .replace(/ö/g, 'o')
        .replace(/ç/g, 'c')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '') || `org_${Date.now()}`;
    const entSuffix = entClean.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase() || 'def';
    const cleanId =
      orgId && orgId !== name && orgId.includes('_') ? orgId.trim().toLowerCase() : `${baseSlug}_${entSuffix}`;
    const now = Date.now();

    const res = await signedApiFetch('/api/station/orgs', {
      method: 'POST',
      body: {
        action: 'add',
        unit_id: cleanId,
        name: cleanName,
        enterprise_blind_id: entClean,
      },
    });
    if (!res.ok) return false;

    try {
      const config = await keystoreConfigVault.getConfig();
      if (!config.orgs) config.orgs = {};
      const currentOrgs = config.orgs[entClean] || [];
      const filtered = currentOrgs.filter((o: any) => o.unit_id !== cleanId);
      config.orgs[entClean] = [
        ...filtered,
        { unit_id: cleanId, enterprise_blind_id: entClean, name: cleanName, created_at: now },
      ];
      await keystoreConfigVault.saveConfig(config);
    } catch {}
    return true;
  },

  async removeOrganizationWithReassign(orgId: string, targetOrgId?: string): Promise<boolean> {
    const cleanSource = orgId.trim().toLowerCase();
    const cleanTarget = targetOrgId ? targetOrgId.trim().toLowerCase() : 'default';

    const res = await signedApiFetch('/api/station/orgs', {
      method: 'POST',
      body: {
        action: 'remove',
        unit_id: cleanSource,
        reassign_unit_id: cleanTarget,
      },
    });
    if (!res.ok) return false;

    try {
      const config = await keystoreConfigVault.getConfig();
      if (config.orgs) {
        for (const k of Object.keys(config.orgs)) {
          config.orgs[k] = (config.orgs[k] || []).filter((o: any) => o.unit_id?.toLowerCase() !== cleanSource);
        }
        await keystoreConfigVault.saveConfig(config);
      }
    } catch {}
    return true;
  },

  async removeOrganization(orgId: string): Promise<boolean> {
    return this.removeOrganizationWithReassign(orgId, 'default');
  },

  async removeApp(appId: string): Promise<boolean> {
    const cleanId = appId.trim().toLowerCase();
    if (cleanId === 'inwhite' || cleanId === 'whitedesk') return false;

    const res = await signedApiFetch('/api/station/apps', {
      method: 'POST',
      body: { action: 'remove', app_id: cleanId },
    });
    if (!res.ok) return false;

    delete _categoryCache[cleanId];
    try {
      const config = await keystoreConfigVault.getConfig();
      if (config.apps) {
        for (const k of Object.keys(config.apps)) {
          config.apps[k] = (config.apps[k] || []).filter((a: any) => a.app_id?.toLowerCase() !== cleanId);
        }
        await keystoreConfigVault.saveConfig(config);
      }
    } catch {}
    return true;
  },

  async saveAdminAlloc(
    adminWhiteId: string,
    orgId: string = 'all',
    appId: string = 'all',
    categories: string[] = ['all'],
    enterpriseBlindId?: string,
    _categoryId: string = 'all'
  ): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(adminWhiteId.trim());
    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'update_alloc',
        target_blind_id: cleanId,
        unit_id: orgId.trim().toLowerCase() || 'all',
        app_id: appId.trim().toLowerCase() || 'all',
        categories: Array.isArray(categories) && categories.length > 0 ? categories : ['all'],
        enterprise_blind_id: enterpriseBlindId,
      },
    });
    return res.ok;
  },

  async deleteAdminAlloc(adminWhiteId: string, _appId: string = 'all', _orgId: string = 'all'): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(adminWhiteId.trim());
    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'update_alloc',
        target_blind_id: cleanId,
        unit_id: 'all',
        app_id: 'all',
        categories: ['all'],
      },
    });
    return res.ok;
  },

  async getAdminAllocations(adminWhiteId?: string): Promise<AdminAllocEntry[]> {
    try {
      const admins = await this.getAdminsList();
      const targetClean = adminWhiteId ? WhiteDeskCrypto.generateBlindId(adminWhiteId.trim()) : null;
      const filtered = targetClean ? admins.filter((a) => a.white_id === targetClean) : admins;
      return filtered.map((r, idx) => ({
        id: idx + 1,
        admin_white_id: r.white_id,
        enterprise_blind_id: r.enterprise_blind_id,
        unit_id: r.unit_id || 'all',
        app_id: r.app_id || 'all',
        category_id: 'all',
        categories: ['all'],
        updated_at: r.created_at || Date.now(),
      }));
    } catch (e) {
      console.warn('[HelpDeskStationService] getAdminAllocations error:', e);
      return [];
    }
  },

  async createSdkBridge(
    enterpriseBlindId: string,
    orgId?: string | null,
    appName?: string
  ): Promise<{ success: boolean; bridgeKey: string; message?: string }> {
    try {
      if (!enterpriseBlindId) throw new Error(i18nService.t('station_service.invalid_enterprise_token'));
      const res = await signedApiFetch<any>('/api/station/bridges', {
        method: 'POST',
        body: {
          enterprise_blind_id: enterpriseBlindId,
          unit_id: orgId || null,
          app_name: appName?.trim() || i18nService.t('station_service.default_external_app'),
        },
      });
      if (!res.ok || !res.data?.bridge_key) {
        return {
          success: false,
          bridgeKey: '',
          message: res.error || i18nService.t('station_service.sdk_bridge_key_failed'),
        };
      }
      return { success: true, bridgeKey: String(res.data.bridge_key) };
    } catch (e: any) {
      console.warn('[HelpDeskStationService] createSdkBridge error:', e);
      return {
        success: false,
        bridgeKey: '',
        message: e?.message || i18nService.t('station_service.sdk_bridge_key_failed'),
      };
    }
  },

  async revokeSdkBridge(enterpriseBlindId: string, bridgeKeyOrAppId: string): Promise<boolean> {
    try {
      const res = await signedApiFetch('/api/station/bridges', {
        method: 'POST',
        body: {
          action: 'revoke',
          enterprise_blind_id: enterpriseBlindId,
          bridge_key: bridgeKeyOrAppId,
        },
      });
      return res.ok;
    } catch (e) {
      console.warn('[HelpDeskStationService] revokeSdkBridge error:', e);
      return false;
    }
  },

  async getSdkBridges(
    enterpriseBlindId: string
  ): Promise<Array<{ id: number; bridge_key: string; unit_id: string | null; app_name: string; created_at: number }>> {
    try {
      const res = await signedApiFetch<{ success?: boolean; bridges?: any[] }>(
        `/api/station/bridges?enterprise_blind_id=${encodeURIComponent(enterpriseBlindId)}`
      );
      const rows = Array.isArray(res.data?.bridges) ? res.data.bridges : [];
      return rows.map((r: any) => ({
        id: Number(r.id),
        bridge_key: String(r.bridge_key),
        unit_id: r.unit_id ? String(r.unit_id) : null,
        app_name: String(r.app_name || ''),
        created_at: Number(r.created_at || Date.now()),
      }));
    } catch {
      return [];
    }
  },

  async moveAdminToTarget(adminWhiteId: string, targetOrgId?: string, targetAppId?: string): Promise<boolean> {
    const cleanId = WhiteDeskCrypto.generateBlindId(adminWhiteId.trim());
    const cleanOrg = !targetOrgId || targetOrgId === 'all' || targetOrgId === 'default' ? 'default' : targetOrgId.trim();
    const cleanApp = !targetAppId || targetAppId === 'all' || targetAppId === 'default' ? 'all' : targetAppId.trim();
    const res = await signedApiFetch('/api/station/admins', {
      method: 'POST',
      body: {
        action: 'update_alloc',
        target_blind_id: cleanId,
        unit_id: cleanOrg,
        app_id: cleanApp,
      },
    });
    return res.ok;
  },

  async moveAppToTarget(appId: string, targetOrgId?: string): Promise<boolean> {
    const cleanOrg = !targetOrgId || targetOrgId === 'all' || targetOrgId === 'default' ? 'default' : targetOrgId.trim();
    const res = await signedApiFetch('/api/station/apps', {
      method: 'POST',
      body: { action: 'move', app_id: appId, unit_id: cleanOrg },
    });
    return res.ok;
  },

  async assignCategoryToTarget(categoryKey: string, targetOrgId?: string, targetAppId?: string): Promise<boolean> {
    const cleanOrg = targetOrgId ? targetOrgId.trim().toLowerCase() : 'all';
    const cleanApp = targetAppId ? targetAppId.trim().toLowerCase() : 'all';
    const res = await signedApiFetch('/api/station/categories', {
      method: 'POST',
      body: {
        action: 'assign_target',
        category_id: categoryKey,
        unit_id: cleanOrg,
        app_id: cleanApp,
      },
    });
    if (res.ok) clearCategoryCache();
    return res.ok;
  },

  /**
   * Smart Load Balancing & Routing via server-side `/api/tickets/allocate`.
   */
  async findBestAdminForTicket(
    enterpriseBlindId?: string,
    categoryId?: string
  ): Promise<{ whiteId: string; blindId: string; alias: string; pubKey?: string } | null> {
    try {
      const ent = !enterpriseBlindId || enterpriseBlindId === 'all' ? 'default' : enterpriseBlindId.trim();
      const res = await signedApiFetch<any>('/api/tickets/allocate', {
        method: 'POST',
        body: {
          enterprise_blind_id: ent,
          category_id: categoryId || 'all',
        },
      });
      if (!res.ok || !res.data?.assigned || !res.data?.admin) return null;
      const adm = res.data.admin;
      const bId = WhiteDeskCrypto.generateBlindId(String(adm.blind_id || adm.white_id || ''));
      return {
        whiteId: bId,
        blindId: bId,
        alias: String(adm.alias || bId.substring(0, 10)),
        pubKey: adm.pub_key ? String(adm.pub_key) : undefined,
      };
    } catch (e) {
      console.warn('[HelpDeskStationService] findBestAdminForTicket error:', e);
      return null;
    }
  },

  async incrementAdminTicketCount(_adminWhiteId: string): Promise<boolean> {
    // Load counters are updated atomically on the server inside `/api/tickets/allocate` & `/api/tickets/claim-next-pool`.
    return true;
  },

  async decrementAdminTicketCount(_adminWhiteId: string): Promise<boolean> {
    return true;
  },

  async getEnterpriseAdmins(
    enterpriseBlindId?: string
  ): Promise<
    Array<{
      white_id: string;
      blind_id: string;
      alias: string;
      role: string;
      pub_key?: string;
      assigned_tickets_count: number;
    }>
  > {
    try {
      const ent = !enterpriseBlindId || enterpriseBlindId === 'all' ? 'default' : enterpriseBlindId.trim();
      const res = await signedApiFetch<{ success?: boolean; roster?: any[] }>(
        `/api/roster/list?enterprise_blind_id=${encodeURIComponent(ent)}`
      );
      // The roster also carries TheWhite founders (certificate signers); they are not admins of this enterprise
      const rows = (Array.isArray(res.data?.roster) ? res.data.roster : []).filter(
        (r: any) => r.is_active && String(r.enterprise_blind_id || '') === ent
      );
      return rows.map((r: any) => {
        const bId = WhiteDeskCrypto.generateBlindId(String(r.blind_id || r.white_id || ''));
        return {
          white_id: bId,
          blind_id: bId,
          alias: String(r.alias || r.name || bId.substring(0, 10)),
          role: String(r.role || 'admin'),
          pub_key: r.pub_key ? String(r.pub_key) : undefined,
          assigned_tickets_count: Number(r.active_tickets_count || r.assigned_tickets_count || 0),
        };
      });
    } catch (e) {
      console.warn('[HelpDeskStationService] getEnterpriseAdmins error:', e);
      return [];
    }
  },
};
