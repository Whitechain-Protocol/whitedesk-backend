import { SafeSecureStore } from '../storageService';

export interface ButtonThemeItem {
  bg: string;
  text: string;
  border: string;
}

export type ThemeEditTargetKey = 'theme' | 'disc' | 'radio' | 'ticket' | 'adminBubble' | 'userBubble';

export interface ThemeTargetSlotConfig {
  familyIdx: number; // 0: Mavi, 1: Yeşil (Garanti BBVA), 2: Turuncu
  swatchIdx: number; // 0..5
  customBaseHex?: string | null;
  mixSwatch?: { familyIdx: number; swatchIdx: number } | null;
  mixRatio?: number; // 0.35 (65/35), 0.5 (50/50), 0.65 (35/65)
  step: number; // -3 .. +3
}

export interface CorporateThemeConfig {
  version: 2;
  targets: Record<ThemeEditTargetKey, ThemeTargetSlotConfig>;
}

export interface ButtonTheme {
  id: number;
  group?: number;
  name: string;
  primaryHex: string;
  primaryTintHex: string;
  ticket: ButtonThemeItem;
  disc: ButtonThemeItem;
  radio: ButtonThemeItem;
  adminBubble: ButtonThemeItem;
  userBubble: ButtonThemeItem;
  corporateConfig?: CorporateThemeConfig;
}

export interface ThemeColorSwatch {
  id: string;
  hex: string;
  tint: string;
}

export interface ThemeColorFamily {
  key: 'blue' | 'green' | 'orange';
  i18nKey: string;
  swatches: ThemeColorSwatch[];
}

/**
 * 3 Ana Renk Ailesi × 6 Kurumsal Ana Ton (18 Baz Renk)
 * Yeşil ailesi doğrudan Garanti BBVA resmi CSS yeşil ve zümrüt-turkuaz türevlerinden oluşur.
 */
export const CORPORATE_COLOR_FAMILIES: ThemeColorFamily[] = [
  {
    key: 'blue',
    i18nKey: 'settings.station.color_family_blue',
    swatches: [
      { id: 'blue_0', hex: '#1F6CE7', tint: '#DBEAFE' },
      { id: 'blue_1', hex: '#1E5FD0', tint: '#DCE8FD' },
      { id: 'blue_2', hex: '#1D51B7', tint: '#DDE7FC' },
      { id: 'blue_3', hex: '#1B439E', tint: '#E0E7FF' },
      { id: 'blue_4', hex: '#0F172A', tint: '#F1F5F9' },
      { id: 'blue_5', hex: '#0F4C81', tint: '#E0F2FE' },
    ],
  },
  {
    key: 'green',
    i18nKey: 'settings.station.color_family_green',
    swatches: [
      { id: 'green_0', hex: '#009242', tint: '#D9EFE0' },
      { id: 'green_1', hex: '#1E9B58', tint: '#D9EFE0' },
      { id: 'green_2', hex: '#33A868', tint: '#E2F4EA' },
      { id: 'green_3', hex: '#007635', tint: '#D5ECE0' },
      { id: 'green_4', hex: '#16A085', tint: '#DDF5F0' },
      { id: 'green_5', hex: '#028484', tint: '#D9F2F2' },
    ],
  },
  {
    key: 'orange',
    i18nKey: 'settings.station.color_family_orange',
    swatches: [
      { id: 'orange_0', hex: '#D95B16', tint: '#FFEDD5' },
      { id: 'orange_1', hex: '#C75112', tint: '#FFEDD5' },
      { id: 'orange_2', hex: '#B5470E', tint: '#FED7AA' },
      { id: 'orange_3', hex: '#A33D0B', tint: '#FED7AA' },
      { id: 'orange_4', hex: '#291206', tint: '#FFF7ED' },
      { id: 'orange_5', hex: '#9A3B12', tint: '#FFEDD5' },
    ],
  },
];

export const DEFAULT_CORPORATE_THEME_CONFIG: CorporateThemeConfig = {
  version: 2,
  targets: {
    theme: { familyIdx: 0, swatchIdx: 0, customBaseHex: null, mixSwatch: null, mixRatio: 0.35, step: 0 }, // #1F6CE7
    disc: { familyIdx: 0, swatchIdx: 0, customBaseHex: null, mixSwatch: null, mixRatio: 0.35, step: 0 }, // #1F6CE7
    radio: { familyIdx: 1, swatchIdx: 0, customBaseHex: null, mixSwatch: null, mixRatio: 0.35, step: 0 }, // #009242
    ticket: { familyIdx: 0, swatchIdx: 0, customBaseHex: null, mixSwatch: null, mixRatio: 0.35, step: 0 }, // #1F6CE7
    adminBubble: { familyIdx: 0, swatchIdx: 0, customBaseHex: null, mixSwatch: null, mixRatio: 0.35, step: 0 }, // #1F6CE7
    userBubble: { familyIdx: 0, swatchIdx: 0, customBaseHex: '#F1F5F9', mixSwatch: null, mixRatio: 0.35, step: 0 }, // #F1F5F9
  },
};

export function normalizeHexColor(raw?: string | null): string | null {
  if (!raw) return null;
  const cleaned = String(raw).trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return `#${cleaned
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`;
  }
  return null;
}

export function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const valid = normalizeHexColor(hex) || '#1F6CE7';
  const r = parseInt(valid.slice(1, 3), 16) / 255;
  const g = parseInt(valid.slice(3, 5), 16) / 255;
  const b = parseInt(valid.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}

export function hslToHex(h: number, s: number, l: number): string {
  const nh = ((h % 360) + 360) % 360;
  const ns = Math.max(0, Math.min(100, s)) / 100;
  const nl = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * nl - 1)) * ns;
  const x = c * (1 - Math.abs(((nh / 60) % 2) - 1));
  const m = nl - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (nh < 60) {
    r = c;
    g = x;
  } else if (nh < 120) {
    r = x;
    g = c;
  } else if (nh < 180) {
    g = c;
    b = x;
  } else if (nh < 240) {
    g = x;
    b = c;
  } else if (nh < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toHex = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function shiftTrueTone(hex: string, step: number): string {
  const valid = normalizeHexColor(hex) || '#1F6CE7';
  const clampedStep = Math.max(-3, Math.min(3, Math.round(step || 0)));
  if (clampedStep === 0) return valid;
  const { h, s, l } = hexToHsl(valid);
  const newS =
    clampedStep > 0
      ? Math.min(96, s + clampedStep * 3.5)
      : Math.min(94, s + Math.abs(clampedStep) * 2.5);
  const newL = Math.max(10, Math.min(62, l + clampedStep * 5.2));
  const effectiveS = s < 35 && clampedStep > 0 ? Math.min(82, s + clampedStep * 18) : newS;
  return hslToHex(h - clampedStep * 1.5, effectiveS, newL);
}

export function deriveSoftTint(hex: string): string {
  const { h, s } = hexToHsl(hex);
  return hslToHex(h, Math.min(65, Math.max(25, s * 0.65)), 93.5);
}

export function mixCorporateColors(hexA: string, hexB: string, ratio: number = 0.35): string {
  const cleanA = normalizeHexColor(hexA) || '#1F6CE7';
  const cleanB = normalizeHexColor(hexB) || '#009242';
  const rWeight = Math.max(0.1, Math.min(0.9, ratio));
  const a = parseInt(cleanA.slice(1), 16);
  const b = parseInt(cleanB.slice(1), 16);
  const ar = (a >> 16) & 255;
  const ag = (a >> 8) & 255;
  const ab = a & 255;
  const br = (b >> 16) & 255;
  const bg = (b >> 8) & 255;
  const bb = b & 255;
  const r = Math.round(ar * (1 - rWeight) + br * rWeight);
  const g = Math.round(ag * (1 - rWeight) + bg * rWeight);
  const bl = Math.round(ab * (1 - rWeight) + bb * rWeight);
  const rawHex = `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${bl
    .toString(16)
    .padStart(2, '0')}`.toUpperCase();

  const hslA = hexToHsl(cleanA);
  const hslB = hexToHsl(cleanB);
  const hslMix = hexToHsl(rawHex);
  const targetMinSat = Math.min(hslA.s, hslB.s) * 0.78;
  if (hslMix.s < targetMinSat) {
    return hslToHex(hslMix.h, targetMinSat, hslMix.l);
  }
  return rawHex;
}

export function hueToCorporateHex(hue: number): string {
  const h = ((Number(hue) || 0) % 360 + 360) % 360;
  const smartL = h >= 42 && h <= 170 ? 31 : 40;
  return hslToHex(h, 80, smartL);
}

export function sanitizeSlotConfig(
  raw: Partial<ThemeTargetSlotConfig> | undefined,
  fallback: ThemeTargetSlotConfig
): ThemeTargetSlotConfig {
  if (!raw || typeof raw !== 'object') return { ...fallback };
  const fIdx =
    typeof raw.familyIdx === 'number' && raw.familyIdx >= 0 && raw.familyIdx < CORPORATE_COLOR_FAMILIES.length
      ? Math.floor(raw.familyIdx)
      : fallback.familyIdx;
  const fam = CORPORATE_COLOR_FAMILIES[fIdx];
  const sIdx =
    typeof raw.swatchIdx === 'number' && raw.swatchIdx >= 0 && raw.swatchIdx < fam.swatches.length
      ? Math.floor(raw.swatchIdx)
      : fallback.swatchIdx;
  const customBaseHex = normalizeHexColor(raw.customBaseHex) || null;
  let mixSwatch: { familyIdx: number; swatchIdx: number } | null = null;
  if (
    raw.mixSwatch &&
    typeof raw.mixSwatch.familyIdx === 'number' &&
    typeof raw.mixSwatch.swatchIdx === 'number' &&
    raw.mixSwatch.familyIdx >= 0 &&
    raw.mixSwatch.familyIdx < CORPORATE_COLOR_FAMILIES.length &&
    raw.mixSwatch.swatchIdx >= 0 &&
    raw.mixSwatch.swatchIdx < CORPORATE_COLOR_FAMILIES[raw.mixSwatch.familyIdx].swatches.length
  ) {
    mixSwatch = {
      familyIdx: Math.floor(raw.mixSwatch.familyIdx),
      swatchIdx: Math.floor(raw.mixSwatch.swatchIdx),
    };
  }
  const mixRatio =
    typeof raw.mixRatio === 'number' && raw.mixRatio >= 0.15 && raw.mixRatio <= 0.85
      ? raw.mixRatio
      : 0.35;
  const step =
    typeof raw.step === 'number' ? Math.max(-3, Math.min(3, Math.round(raw.step))) : fallback.step;

  return {
    familyIdx: fIdx,
    swatchIdx: sIdx,
    customBaseHex,
    mixSwatch,
    mixRatio,
    step,
  };
}

export function isLightHex(hex: string): boolean {
  const clean = normalizeHexColor(hex) || '#1F6CE7';
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b > 175;
}

export function sanitizeCorporateThemeConfig(raw?: any): CorporateThemeConfig {
  const srcTargets = raw?.targets && typeof raw.targets === 'object' ? raw.targets : {};
  return {
    version: 2,
    targets: {
      theme: sanitizeSlotConfig(srcTargets.theme, DEFAULT_CORPORATE_THEME_CONFIG.targets.theme),
      disc: sanitizeSlotConfig(srcTargets.disc, DEFAULT_CORPORATE_THEME_CONFIG.targets.disc),
      radio: sanitizeSlotConfig(srcTargets.radio, DEFAULT_CORPORATE_THEME_CONFIG.targets.radio),
      ticket: sanitizeSlotConfig(srcTargets.ticket, DEFAULT_CORPORATE_THEME_CONFIG.targets.ticket),
      adminBubble: sanitizeSlotConfig(
        srcTargets.adminBubble,
        DEFAULT_CORPORATE_THEME_CONFIG.targets.adminBubble
      ),
      userBubble: sanitizeSlotConfig(
        srcTargets.userBubble,
        DEFAULT_CORPORATE_THEME_CONFIG.targets.userBubble
      ),
    },
  };
}

export function resolveSlotColors(slot: ThemeTargetSlotConfig): {
  baseHex: string;
  secHex: string | null;
  baseMixedHex: string;
  finalHex: string;
  finalTint: string;
  isMixed: boolean;
  isCustom: boolean;
  mixRatio: number;
} {
  const swatch = CORPORATE_COLOR_FAMILIES[slot.familyIdx]?.swatches[slot.swatchIdx] || CORPORATE_COLOR_FAMILIES[0].swatches[0];
  const isCustom = Boolean(slot.customBaseHex);
  const baseHex = slot.customBaseHex || swatch.hex;

  if (!slot.mixSwatch) {
    const finalHex = shiftTrueTone(baseHex, slot.step);
    const finalTint = slot.step === 0 && !isCustom ? swatch.tint : deriveSoftTint(finalHex);
    return {
      baseHex,
      secHex: null,
      baseMixedHex: baseHex,
      finalHex,
      finalTint,
      isMixed: false,
      isCustom,
      mixRatio: slot.mixRatio ?? 0.35,
    };
  }

  const secSwatch =
    CORPORATE_COLOR_FAMILIES[slot.mixSwatch.familyIdx]?.swatches[slot.mixSwatch.swatchIdx] || swatch;
  const ratio = typeof slot.mixRatio === 'number' ? slot.mixRatio : 0.35;
  const baseMixedHex = mixCorporateColors(baseHex, secSwatch.hex, ratio);
  const finalHex = shiftTrueTone(baseMixedHex, slot.step);
  const finalTint = deriveSoftTint(finalHex);

  return {
    baseHex,
    secHex: secSwatch.hex,
    baseMixedHex,
    finalHex,
    finalTint,
    isMixed: true,
    isCustom,
    mixRatio: ratio,
  };
}

export function buildButtonThemeFromConfig(rawConfig?: any): ButtonTheme {
  const cfg = sanitizeCorporateThemeConfig(rawConfig);
  const themeRes = resolveSlotColors(cfg.targets.theme);
  const ticketRes = resolveSlotColors(cfg.targets.ticket);
  const discRes = resolveSlotColors(cfg.targets.disc);
  const radioRes = resolveSlotColors(cfg.targets.radio);
  const adminBubbleRes = resolveSlotColors(cfg.targets.adminBubble);
  const userBubbleRes = resolveSlotColors(cfg.targets.userBubble);

  const adminLight = isLightHex(adminBubbleRes.finalHex);
  const userLight = isLightHex(userBubbleRes.finalHex);

  return {
    id: 1,
    group: 1,
    name: 'WhiteDesk Corporate',
    primaryHex: themeRes.finalHex,
    primaryTintHex: themeRes.finalTint,
    ticket: { bg: ticketRes.finalHex, text: '#FFFFFF', border: 'transparent' },
    disc: { bg: discRes.finalHex, text: '#FFFFFF', border: 'transparent' },
    radio: { bg: radioRes.finalHex, text: '#FFFFFF', border: 'transparent' },
    adminBubble: {
      bg: adminBubbleRes.finalHex,
      text: adminLight ? '#0F172A' : '#FFFFFF',
      border: adminLight ? '#E2E8F0' : 'transparent',
    },
    userBubble: {
      bg: userBubbleRes.finalHex,
      text: userLight ? '#0F172A' : '#FFFFFF',
      border: userLight ? '#E2E8F0' : 'transparent',
    },
    corporateConfig: cfg,
  };
}

const DEFAULT_BUILT_THEME: ButtonTheme = buildButtonThemeFromConfig(DEFAULT_CORPORATE_THEME_CONFIG);

// Backward-compatible legacy exports in case any utility references them
export const BUTTON_THEME_PALETTES_G1: ButtonTheme[] = [DEFAULT_BUILT_THEME];
export const BUTTON_THEME_PALETTES_G2: ButtonTheme[] = [DEFAULT_BUILT_THEME];
export const BUTTON_THEME_PALETTES: ButtonTheme[] = [DEFAULT_BUILT_THEME];

const STORAGE_KEY_V2 = 'whitedesk_corporate_theme_v2';
const listeners = new Set<(theme: ButtonTheme) => void>();

export const buttonThemeService = {
  getDefaultTheme(): ButtonTheme {
    return DEFAULT_BUILT_THEME;
  },

  getDefaultConfig(): CorporateThemeConfig {
    return sanitizeCorporateThemeConfig(DEFAULT_CORPORATE_THEME_CONFIG);
  },

  getThemeById(_id: number): ButtonTheme {
    return DEFAULT_BUILT_THEME;
  },

  fromCorporateConfig(rawConfig?: any): ButtonTheme {
    return buildButtonThemeFromConfig(rawConfig);
  },

  async getSavedTheme(): Promise<ButtonTheme> {
    try {
      const saved = await SafeSecureStore.getItemAsync(STORAGE_KEY_V2);
      if (saved) {
        const parsed = JSON.parse(saved);
        return buildButtonThemeFromConfig(parsed);
      }
    } catch (e) {
      console.warn('[buttonThemeService] getSavedTheme error:', e);
    }
    return this.getDefaultTheme();
  },

  async saveCorporateConfig(rawConfig: CorporateThemeConfig): Promise<ButtonTheme> {
    const cleanCfg = sanitizeCorporateThemeConfig(rawConfig);
    const theme = buildButtonThemeFromConfig(cleanCfg);
    try {
      await SafeSecureStore.setItemAsync(STORAGE_KEY_V2, JSON.stringify(cleanCfg));
      listeners.forEach((fn) => fn(theme));
    } catch (e) {
      console.warn('[buttonThemeService] saveCorporateConfig error:', e);
    }
    return theme;
  },

  async saveTheme(_id: number): Promise<ButtonTheme> {
    return this.getSavedTheme();
  },

  notifyTheme(theme: ButtonTheme): void {
    listeners.forEach((fn) => fn(theme));
  },

  subscribe(callback: (theme: ButtonTheme) => void): () => void {
    listeners.add(callback);
    return () => {
      listeners.delete(callback);
    };
  },
};
