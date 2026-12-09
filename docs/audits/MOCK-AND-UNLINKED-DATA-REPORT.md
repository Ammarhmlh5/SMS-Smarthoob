# تقرير أماكن البيانات الوهمية والواجهات غير المرتبطة بقاعدة البيانات

**تاريخ الفحص:** 2026-12-09

## 1. وضع المعاينة المحلية والبيانات الوهمية في لوحة الإدارة (`admin-console`)
- **[admin-console/src/localPreview.ts](file:///e:/SMS-Smarthoob/admin-console/src/localPreview.ts):** يحتوي على بيانات معاينة وهمية/محلية تُستخدم عندما لا يكون الاتصال بـ Supabase مفعلاً.
- **الملفات المرتبطة بوضع المعاينة المحلية:**
  - [admin-console/src/adminApi.ts](file:///e:/SMS-Smarthoob/admin-console/src/adminApi.ts)
  - [admin-console/src/authProvider.ts](file:///e:/SMS-Smarthoob/admin-console/src/authProvider.ts)
  - [admin-console/src/supabase.ts](file:///e:/SMS-Smarthoob/admin-console/src/supabase.ts)
  - [admin-console/src/components/AdminLayout.tsx](file:///e:/SMS-Smarthoob/admin-console/src/components/AdminLayout.tsx)
  - [admin-console/src/pages/AdminChangesPage.tsx](file:///e:/SMS-Smarthoob/admin-console/src/pages/AdminChangesPage.tsx)

## 2. بيانات المعاينة في واجهات تطبيق الهاتف والويب
- **[components/TemplatePreviewModal.tsx](file:///e:/SMS-Smarthoob/components/TemplatePreviewModal.tsx):** يستخدم قيماً تجريبية/عينة افتراضية لمعاينة متغيرات القالب قبل ربط مستند فعلي.

## 3. طبقة الذكاء الاصطناعي المحلية (Fallback)
- **[lib/templateAi.ts](file:///e:/SMS-Smarthoob/lib/templateAi.ts):** يعمل كمحرك قواعد محلي (`internal`) عندما لا يكون هناك اتصال بـ Gemini أو OpenAI، ولا يعتمد على قاعدة بيانات لتوليد النصوص.

## 4. واجهة برمجة التطبيقات المحلية (`backend/server.mjs`)
- **[backend/server.mjs](file:///e:/SMS-Smarthoob/backend/server.mjs):** خادم PostgreSQL محلي للموبايل والويب (منفذ `3001`)، يعمل بشكل منفصل عن مصادقة Supabase Auth ودوال Edge Functions (`54321`).
