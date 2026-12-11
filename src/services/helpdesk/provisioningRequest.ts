/**
 * Küresel Yönetici provizyon konsolunun kod üretim mantığı (UI'dan bağımsız, saf modül).
 * `ProvisioningHashModal` ve `tests/codes-parity.test.ts` aynı fonksiyonu kullanır; böylece
 * konsolun ürettiği kodlar derleme kapısında wdrun ile karşılaştırılarak doğrulanır.
 */
import { CURRENT_APP_ID } from './types';

export type ProvisionRole = 'global_admin' | 'admin' | 'user';

/** UI'daki "Tüm uygulamalar" seçimi; sunucuya ürün uygulaması olarak gönderilir (wdrun ve Worker varsayılanıyla aynı). */
export const ALL_APPS_SENTINEL = '__all_apps__';

/** Konsolun ürettiği kullanıcı kodunun kullanım hakkı (wdrun varsayılanıyla aynı). */
export const PROVISION_USER_CODE_MAX_USES = 25;

export interface ProvisionSelection {
  unitId?: string | null;
  appId?: string | null;
  categoryIds?: string[] | null;
}

export interface ProvisionCodeService {
  generateNewGlobalAdminHash(enterpriseBlindId: string): Promise<ProvisionCodeResult>;
  generateNewAdminHash(
    enterpriseBlindId: string,
    maxUses?: number,
    orgId?: string,
    appId?: string,
    invitedAlias?: string,
    categories?: string[]
  ): Promise<ProvisionCodeResult>;
  generateNewUserHash(
    enterpriseBlindId: string,
    maxUses?: number,
    orgId?: string,
    appId?: string
  ): Promise<ProvisionCodeResult>;
}

export interface ProvisionCodeResult {
  success: boolean;
  hash?: string;
  expiresAt?: number;
  message?: string;
}

export function resolveProvisionSelection(sel: ProvisionSelection): {
  unitId: string;
  appId: string;
  categories: string[];
} {
  const unitId = String(sel.unitId || '').trim() || 'default';
  const rawApp = String(sel.appId || '').trim();
  const appId = !rawApp || rawApp === ALL_APPS_SENTINEL ? CURRENT_APP_ID : rawApp;
  const categories = Array.isArray(sel.categoryIds) && sel.categoryIds.length > 0 ? sel.categoryIds : ['all'];
  return { unitId, appId, categories };
}

/** Konsolun "Kod Oluştur" düğmesinin çağırdığı tek yol. */
export async function generateProvisionCode(
  service: ProvisionCodeService,
  role: ProvisionRole,
  enterpriseBlindId: string,
  selection: ProvisionSelection
): Promise<ProvisionCodeResult> {
  const { unitId, appId, categories } = resolveProvisionSelection(selection);
  if (role === 'global_admin') {
    return service.generateNewGlobalAdminHash(enterpriseBlindId);
  }
  if (role === 'admin') {
    return service.generateNewAdminHash(enterpriseBlindId, 1, unitId, appId, undefined, categories);
  }
  return service.generateNewUserHash(enterpriseBlindId, PROVISION_USER_CODE_MAX_USES, unitId, appId);
}
