/**
 * WhiteDesk Single Source of Truth for Supported Languages (60 Locales)
 * Includes English name, native name, RTL direction flag, and Unicode Script metadata
 * used by both runtime i18nService and build-time scripts/i18n-audit.mjs.
 */

export interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
  rtl?: boolean;
  /** Non-Latin Unicode script name (e.g. 'Arabic', 'Cyrillic', 'Han') for automated script integrity checks */
  script?: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe' },
  { code: 'it', name: 'Italian', nativeName: 'Italiano' },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'fr', name: 'French', nativeName: 'Français' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português' },
  { code: 'nl', name: 'Dutch', nativeName: 'Nederlands' },
  { code: 'sv', name: 'Swedish', nativeName: 'Svenska' },
  { code: 'no', name: 'Norwegian', nativeName: 'Norsk' },
  { code: 'fi', name: 'Finnish', nativeName: 'Suomi' },
  { code: 'pl', name: 'Polish', nativeName: 'Polski' },
  { code: 'cs', name: 'Czech', nativeName: 'Čeština' },
  { code: 'hu', name: 'Hungarian', nativeName: 'Magyar' },
  { code: 'ro', name: 'Romanian', nativeName: 'Română' },
  { code: 'et', name: 'Estonian', nativeName: 'Eesti' },
  { code: 'lv', name: 'Latvian', nativeName: 'Latviešu' },
  { code: 'lt', name: 'Lithuanian', nativeName: 'Lietuvių' },
  { code: 'uk', name: 'Ukrainian', nativeName: 'Українська', script: 'Cyrillic' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский', script: 'Cyrillic' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية', rtl: true, script: 'Arabic' },
  { code: 'fa', name: 'Persian', nativeName: 'فارسی', rtl: true, script: 'Arabic' },
  { code: 'he', name: 'Hebrew', nativeName: 'עברית', rtl: true, script: 'Hebrew' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', script: 'Devanagari' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو', rtl: true, script: 'Arabic' },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語', script: 'Japanese' },
  { code: 'ko', name: 'Korean', nativeName: '한국어', script: 'Hangul' },
  { code: 'my', name: 'Burmese', nativeName: 'မြန်မာဘာသာ', script: 'Myanmar' },
  { code: 'th', name: 'Thai', nativeName: 'ภาษาไทย', script: 'Thai' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Tiếng Việt' },
  { code: 'zh', name: 'Chinese', nativeName: '简体中文', script: 'Han' },
  { code: 'zh-CN', name: 'Chinese (Simplified)', nativeName: '简体中文', script: 'Han' },
  { code: 'zh-TW', name: 'Chinese (Traditional)', nativeName: '繁體中文', script: 'Han' },
  { code: 'zh-HK', name: 'Chinese (Traditional, Hong Kong)', nativeName: '繁體中文（香港）', script: 'Han' },
  { code: 'zh-SG', name: 'Chinese (Simplified, Singapore)', nativeName: '简体中文（新加坡）', script: 'Han' },
  { code: 'da', name: 'Danish', nativeName: 'Dansk' },
  { code: 'el', name: 'Greek', nativeName: 'Ελληνικά', script: 'Greek' },
  { code: 'tl', name: 'Tagalog', nativeName: 'Tagalog' },
  { code: 'ms', name: 'Malay', nativeName: 'Bahasa Melayu' },
  { code: 'sk', name: 'Slovak', nativeName: 'Slovenčina' },
  { code: 'bg', name: 'Bulgarian', nativeName: 'Български', script: 'Cyrillic' },
  { code: 'hr', name: 'Croatian', nativeName: 'Hrvatski' },
  { code: 'sr', name: 'Serbian', nativeName: 'Srpski' },
  { code: 'sl', name: 'Slovenian', nativeName: 'Slovenščina' },
  { code: 'kk', name: 'Kazakh', nativeName: 'Қазақ тілі', script: 'Cyrillic' },
  { code: 'az', name: 'Azerbaijani', nativeName: 'Azərbaycan dili' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', script: 'Bengali' },
  { code: 'ka', name: 'Georgian', nativeName: 'ქართული', script: 'Georgian' },
  { code: 'uz', name: 'Uzbek', nativeName: 'Oʻzbek tili' },
  { code: 'ca', name: 'Catalan', nativeName: 'Català' },
  { code: 'eu', name: 'Basque', nativeName: 'Euskara' },
  { code: 'is', name: 'Icelandic', nativeName: 'Íslenska' },
  { code: 'sw', name: 'Swahili', nativeName: 'Kiswahili' },
  { code: 'am', name: 'Amharic', nativeName: 'አማርኛ', script: 'Ethiopic' },
  { code: 'ha', name: 'Hausa', nativeName: 'Hausa' },
  { code: 'ky', name: 'Kyrgyz', nativeName: 'Кыргызча', script: 'Cyrillic' },
  { code: 'mn', name: 'Mongolian', nativeName: 'Монгол хэл', script: 'Cyrillic' },
  { code: 'sq', name: 'Albanian', nativeName: 'Shqip' },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்', script: 'Tamil' },
];

export const RTL_LANGUAGE_CODES = new Set(
  SUPPORTED_LANGUAGES.filter((l) => l.rtl).map((l) => l.code)
);

export function isRtlLanguage(code?: string | null): boolean {
  if (!code) return false;
  return RTL_LANGUAGE_CODES.has(code) || RTL_LANGUAGE_CODES.has(code.split('-')[0]);
}
