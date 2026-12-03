# WHITEDESK AGENT CONSTITUTION (`AGENTS.md`)

## ZORUNLU ZERO-LEAK & MICROSOFT TERMINOLOGY i18n KURALI
- Uygulamada yapılan **her kod ve arayüz düzenlemesinde** kullanıcıya görünen hiçbir sabit metin (JSX, `placeholder`, `title`, `alt`, `accessibilityLabel`, hata mesajı, bildirim, diyalog) doğrudan koda yazılamaz; tamamı `t('...')` / `getLabel('...')` anahtarı üzerinden çekilmek zorundadır.
- Eklenen veya güncellenen her metin anında anahtarlanmalı, **Microsoft Language Portal / Microsoft Terminology Collection** ve kurumsal BT/SaaS jargonu standartlarında (`scripts/i18n-glossary.json` uyumlu), doğal hedef dil sözdizimiyle, kısa, profesyonel ve parantez içi eş anlamlı dolgusuz şekilde `src/locales/*.json` altındaki **60 dilin tamamına** tercüme edilmelidir.
- Tekil dil kaynağı `src/i18n/languages.ts` dosyasıdır (`ar`, `fa`, `he`, `ur` RTL dahil 60 dil).
- İş tamamlanmadan önce `npx tsc --noEmit` ve `npm run i18n:check` (Aşama A ESLint AST + Aşama B Worker/Native tarama + Aşama C/D 60 dil alfabe, sızıntı ve Microsoft Terminoloji denetimi) çalıştırılarak **0 violation / 0 issue** sonucu doğrulanmadan hiçbir değişiklik teslim edilemez.
