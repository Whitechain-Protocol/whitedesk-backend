/**
 * WhiteDesk Sovereign Zero-Knowledge Crypto Vault Service
 *
 * MİMARİ VE KRİPTOGRAFİK İLKELER (Aşama 1–3 Güncellemesi):
 * 1. Asymmetric KeyPair: Cihaz özel anahtarı YALNIZCA 12 sözcüklü BIP-39 kurtarma ifadesinden türetilir.
 * 2. Yetki Kodları (Invite/Recovery Codes): Sunucuda CSPRNG 24 bayt (48 hex) olarak üretilir;
 *    asla özel anahtar türetmek için kullanılmaz, yalnızca cihazın kendi P-256 kimliğine ROL bağlar.
 * 3. Blind ID: Yalnızca cihazın kendi 66-hex sıkıştırılmış P-256 açık anahtarından HMAC-SHA256 ile türetilir.
 */

import { CryptoService } from './cryptoService';
import { WhiteDeskCrypto, csprngHex } from '../whitedesk-sdk';
import { i18nService } from './i18nService';

export interface KeyPairVault {
  mnemonic: string;
  whiteId: string;
  blindId: string;
  publicKey: string;
  privateKey?: string;
}

export interface GenesisBundle {
  tenantName: string;
  workspaceName: string;
  createdAt: number;
  founderBlindId: string;
  adminRecoveryKey: string;
  userAccessKeys: string[];
}

export class CryptoVaultService {
  /**
   * 12 Sözcüklü yeni bir kök kurtarma ifadesi ve P-256 anahtar kümesi türetir
   */
  static async generateRootVault(): Promise<KeyPairVault> {
    const mnemonic = CryptoService.generateMnemonic();
    return await this.deriveVaultFromMnemonic(mnemonic);
  }

  /**
   * 12 Sözcükten deterministik olarak P-256 KeyPair ve Blind ID türetir
   */
  static async deriveVaultFromMnemonic(mnemonic: string): Promise<KeyPairVault> {
    const cleanMnemonic = mnemonic.trim().toLowerCase();
    const publicKey = CryptoService.derivePublicKeyHexFromMnemonic(cleanMnemonic);
    const blindId = WhiteDeskCrypto.deriveBlindIdStrict(publicKey);

    return {
      mnemonic: cleanMnemonic,
      whiteId: blindId,
      blindId,
      publicKey,
    };
  }

  /**
   * 12 Sözcüğün geçerli bir BIP-39 kurtarma ifadesi olup olmadığını denetler
   */
  static validateMnemonic(mnemonic: string): boolean {
    const words = mnemonic.trim().toLowerCase().split(/\s+/);
    if (words.length !== 12) return false;
    return CryptoService.validateMnemonic(mnemonic.trim().toLowerCase());
  }

  /**
   * CSPRNG 48-hex kodu ön ekle üretir (yerel önizleme / sunucu yedek biçimi; gerçek tescil sunucudadır)
   */
  static generateCsprngPrefixedCode(prefix: string): string {
    const cleanPrefix = prefix.replace(/_+$/, '');
    return `${cleanPrefix}_${csprngHex(24)}`;
  }

  /**
   * Kuruluş Kurulumu (Genesis Ceremony) için sunucudan dönen anahtarları paketler.
   */
  static buildGenesisBundleFromServer(params: {
    tenantName: string;
    workspaceName: string;
    enterpriseBlindId: string;
    adminRecoveryKey: string;
    userAccessKeys: string[];
  }): GenesisBundle {
    return {
      tenantName: params.tenantName,
      workspaceName: params.workspaceName,
      createdAt: Date.now(),
      founderBlindId: params.enterpriseBlindId,
      adminRecoveryKey: params.adminRecoveryKey,
      userAccessKeys: params.userAccessKeys,
    };
  }

  /**
   * Başlangıç paketini insan ve makine tarafından okunabilir metin formatına dönüştürür
   */
  static formatGenesisBundleText(bundle: GenesisBundle): string {
    return `=======================================================
${i18nService.t('crypto_vault.export_header')}
=======================================================
${i18nService.t('crypto_vault.export_field_tenant')} ${bundle.tenantName}
${i18nService.t('crypto_vault.export_field_workspace')} ${bundle.workspaceName}
${i18nService.t('crypto_vault.export_field_created_at')} ${new Date(bundle.createdAt).toLocaleString()}
${i18nService.t('crypto_vault.export_field_tenant_id')} ${bundle.founderBlindId}

-------------------------------------------------------
${i18nService.t('crypto_vault.export_trial_header')}
-------------------------------------------------------
${i18nService.t('crypto_vault.export_admin_key_section')}
${bundle.adminRecoveryKey}

${i18nService.t('crypto_vault.export_user_keys_section')}
${bundle.userAccessKeys.map((k, idx) => `${String(idx + 1).padStart(2, '0')}. ${k}`).join('\n')}

=======================================================
${i18nService.t('crypto_vault.export_security_notice_title')}
${i18nService.t('crypto_vault.export_security_notice_body')}
=======================================================`;
  }

  static validateRecoveryKeyFormat(key: string): boolean {
    const trimmed = key.trim();
    return trimmed.length >= 10;
  }

  static validateAccessKeyFormat(key: string): boolean {
    const trimmed = key.trim();
    return trimmed.length >= 10;
  }
}
