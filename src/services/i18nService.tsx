import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback } from 'react';
import { Platform, NativeModules } from 'react-native';
import { SafeSecureStore } from './storageService';
import translations from '../locales';
import { LanguageOption, SUPPORTED_LANGUAGES, RTL_LANGUAGE_CODES, isRtlLanguage } from '../i18n/languages';

let _lazyGetLocalizedLanguageName: ((currentLang: string, targetCode: string) => string) | null = null;
export function getLocalizedLanguageName(currentLang: string, targetCode: string): string {
  if (!_lazyGetLocalizedLanguageName) {
    // Lazy-load 3,734-line 60x60 language names matrix ONLY when language selector is opened
    const mod = require('../locales/languageNames');
    _lazyGetLocalizedLanguageName = mod.getLocalizedLanguageName;
  }
  return _lazyGetLocalizedLanguageName!(currentLang, targetCode);
}
export { LanguageOption, SUPPORTED_LANGUAGES, RTL_LANGUAGE_CODES, isRtlLanguage };

interface I18nContextType {
  language: string;
  setLanguage: (lang: string) => Promise<void>;
  t: (key: string, paramsOrFallback?: Record<string, string | number> | string, maybeParams?: Record<string, string | number>) => string;
  languages: LanguageOption[];
  currentLanguageDetails: LanguageOption;
  getLanguageName: (targetCode: string) => string;
}

const I18nContext = createContext<I18nContextType>({
  language: 'en',
  setLanguage: async () => {},
  t: (key: string) => key,
  languages: SUPPORTED_LANGUAGES,
  currentLanguageDetails: SUPPORTED_LANGUAGES[0],
  getLanguageName: (code: string) => code,
});

function matchSupportedLocale(rawLocale?: string | null): string | null {
  if (!rawLocale) return null;
  const tag = String(rawLocale).trim().replace(/_/g, '-');
  if (!tag) return null;

  const lower = tag.toLowerCase();

  // 1. Exact regional match (e.g., zh-CN, zh-TW, zh-HK, zh-SG)
  const exact = SUPPORTED_LANGUAGES.find(l => l.code.toLowerCase() === lower);
  if (exact) return exact.code;

  // 2. Chinese script + region resolution (iOS/Android: zh-Hant-TW, zh-Hant-HK, zh-Hans-CN, zh-Hans-SG)
  if (lower.startsWith('zh-')) {
    if (lower.includes('-hk') || lower.includes('-mo')) return 'zh-HK';
    if (lower.includes('-tw') || lower.includes('-hant')) return 'zh-TW';
    if (lower.includes('-sg')) return 'zh-SG';
    if (lower.includes('-cn') || lower.includes('-hans')) return 'zh-CN';
    return 'zh';
  }

  // 3. Primary language subtag + OS ISO legacy alias mapping
  const primary = lower.split('-')[0];
  const aliasMap: Record<string, string> = {
    nb: 'no',  // Norwegian Bokmål -> no
    nn: 'no',  // Norwegian Nynorsk -> no
    fil: 'tl', // Filipino -> Tagalog (tl)
    iw: 'he',  // Legacy Android Hebrew -> he
    in: 'id',  // Legacy Android Indonesian -> id
  };
  const resolvedCode = aliasMap[primary] || primary;
  if (SUPPORTED_LANGUAGES.some(l => l.code === resolvedCode)) {
    return resolvedCode;
  }

  return null;
}

export function detectDeviceLanguage(): string {
  try {
    // 1. ECMAScript Intl API (Supported natively in Hermes, V8, and Web)
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
    const matchedIntl = matchSupportedLocale(intlLocale);
    if (matchedIntl) {
      return matchedIntl;
    }
  } catch (_) {}

  try {
    // 2. React Native NativeModules system locale fallback
    const systemLocale =
      Platform.OS === 'ios'
        ? NativeModules.SettingsManager?.settings?.AppleLocale ||
          NativeModules.SettingsManager?.settings?.AppleLanguages?.[0]
        : NativeModules.I18nManager?.localeIdentifier;

    const matchedSystem = matchSupportedLocale(systemLocale);
    if (matchedSystem) {
      return matchedSystem;
    }
  } catch (_) {}

  return 'en';
}

let currentActiveLanguage = detectDeviceLanguage();

export const i18nService = {
  getCurrentLanguage: () => currentActiveLanguage,
  getLanguageName: (targetCode: string) => getLocalizedLanguageName(currentActiveLanguage, targetCode),
  
  t: (key: string, paramsOrFallback?: Record<string, string | number> | string, maybeParams?: Record<string, string | number>): string => {
    return resolveTranslation(currentActiveLanguage, key, paramsOrFallback, maybeParams);
  }
};

function lookupInLang(lang: string, key: string): string | undefined {
  const dict = translations[lang];
  if (!dict) return undefined;

  const keys = key.split('.');
  const value: any = keys.reduce((obj, k) => (obj && typeof obj === 'object' ? obj[k] : undefined), dict);
  if (typeof value === 'string') return value;

  if (!key.startsWith('helpdesk.') && dict.helpdesk && typeof dict.helpdesk === 'object') {
    const hdValue: any = keys.reduce((obj, k) => (obj && typeof obj === 'object' ? obj[k] : undefined), dict.helpdesk);
    if (typeof hdValue === 'string') return hdValue;
  }

  return undefined;
}

function resolveTranslation(
  lang: string,
  key: string,
  paramsOrFallback?: Record<string, string | number> | string,
  maybeParams?: Record<string, string | number>
): string {
  const fallbackStr = typeof paramsOrFallback === 'string' ? paramsOrFallback : undefined;
  const params = typeof paramsOrFallback === 'object' && paramsOrFallback !== null ? paramsOrFallback : maybeParams;

  // Try selected language (loads ONLY this language into memory)
  let value = lookupInLang(lang, key);

  // Fallback strictly to English if key is not found in selected language
  if (value === undefined && lang !== 'en') {
    value = lookupInLang('en', key);
  }

  // Fallback to provided fallback string or raw key if still not found
  if (value === undefined) {
    value = fallbackStr !== undefined ? fallbackStr : key;
  }

  // Replace parameters like {count}, {name} or {{count}}, {{name}}
  if (params) {
    let result = value;
    for (const [paramKey, paramVal] of Object.entries(params)) {
      result = result.replace(new RegExp(`\\{\\{?${paramKey}\\}?\\}`, 'g'), String(paramVal));
    }
    return result;
  }

  return value;
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [language, setLangState] = useState<string>(() => {
    return detectDeviceLanguage();
  });

  useEffect(() => {
    const initLanguage = async () => {
      try {
        const savedLang = await SafeSecureStore.getItemAsync('user_language');
        if (savedLang && SUPPORTED_LANGUAGES.some(l => l.code === savedLang)) {
          setLangState(savedLang);
          currentActiveLanguage = savedLang;
          return;
        }

        // On fresh installation, automatically initialize with the detected device language
        const detected = detectDeviceLanguage();
        setLangState(detected);
        currentActiveLanguage = detected;
      } catch (e) {
        console.warn('I18nProvider: Failed to load stored language, using detected device language', e);
        const detected = detectDeviceLanguage();
        setLangState(detected);
        currentActiveLanguage = detected;
      }
    };
    initLanguage();
  }, []);

  const setLanguage = useCallback(async (newLang: string) => {
    try {
      if (SUPPORTED_LANGUAGES.some(l => l.code === newLang)) {
        setLangState(newLang);
        currentActiveLanguage = newLang;
        await SafeSecureStore.setItemAsync('user_language', newLang);

        // Sync preferred notification language to backend
        try {
          const ownWhiteId =
            (await SafeSecureStore.getItemAsync('inwhite_id')) ||
            (await SafeSecureStore.getItemAsync('wb_white_id'));
          if (ownWhiteId) {
            const { apiClient } = require('./apiClient');
            apiClient.updatePushLanguage(ownWhiteId, newLang).catch(() => {});
          }
        } catch (_) {}
      }
    } catch (e) {
      console.warn('I18nProvider: Failed to persist language', e);
    }
  }, []);

  const t = useCallback((key: string, paramsOrFallback?: Record<string, string | number> | string, maybeParams?: Record<string, string | number>): string => {
    return resolveTranslation(language, key, paramsOrFallback, maybeParams);
  }, [language]);

  const getLanguageName = useCallback((targetCode: string): string => {
    return getLocalizedLanguageName(language, targetCode);
  }, [language]);

  const currentLanguageDetails = SUPPORTED_LANGUAGES.find(l => l.code === language) || SUPPORTED_LANGUAGES[0];

  return (
    <I18nContext.Provider value={{ language, setLanguage, t, languages: SUPPORTED_LANGUAGES, currentLanguageDetails, getLanguageName }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useTranslation() {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error('useTranslation must be used within an I18nProvider');
  }
  return context;
}
