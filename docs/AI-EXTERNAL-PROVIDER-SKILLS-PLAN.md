# خطة تطوير ربط النموذج الخارجي وملف مهارات اختيار البيانات

**تاريخ الخطة:** 2026-12-09

## 1. الهدف
فصل تعليمات وقواعد اختيار البيانات لنموذج الذكاء الاصطناعي الخارجي (Gemini / OpenAI) في ملف مهارات مستقل وقابل للتحديث، وضمان توصيل كامل وموحد للبيانات والخيارات بين العميل ([lib/templateAiClient.ts](file:///e:/SMS-Smarthoob/lib/templateAiClient.ts)) ودوال Supabase ([handler.mjs](file:///e:/SMS-Smarthoob/supabase/functions/template-ai/handler.mjs) و[provider.mjs](file:///e:/SMS-Smarthoob/supabase/functions/template-ai/provider.mjs)).

## 2. مراحل التنفيذ

### المرحلة 1: إنشاء ملف المهارات والسياسات (`supabase/functions/template-ai/aiSkills.mjs`)
- **المهام:**
  1. تعريف هيكل مهارات النموذج:
     - قواعد اختيار الأعمدة: استخدام الأعمدة المتاحة فقط، ومنع ربط أعمدة الهواتف أو المعرفات الداخلية كمتغيرات نصية.
     - قواعد الصياغة: الالتزام بحد مقطعي SMS (134 حرفاً للعربية / 306 للإنجليزية).
     - تنسيق المخرجات: إرجاع JSON صارم يحتوي `title`, `body`, `variableMappings` فقط.
     - أمثلة مرجعية (Few-shot) للنوايا الأساسية (فاتورة، إنذار فصل، إيصال سداد).
  2. توفير دالة `buildSkillSystemPrompt(language, skillsConfig)` لبناء موجه النظام ديناميكياً من ملف المهارات.

### المرحلة 2: ربط ملف المهارات مع `provider.mjs`
- **المكان:** [supabase/functions/template-ai/provider.mjs](file:///e:/SMS-Smarthoob/supabase/functions/template-ai/provider.mjs)
- **المهام:**
  1. استبدال النص الثابت داخل `buildSystemPrompt` بالاستدعاء من `aiSkills.mjs`.
  2. تمرير `validationMode` (`strict` | `balanced`) إلى موجه المستخدم لتشديد التوجيه عند تفعيل الوضع الصارم.

### المرحلة 3: استكمال توصيل البيانات في العميل والخادم
- **الأماكن:** [lib/templateAiClient.ts](file:///e:/SMS-Smarthoob/lib/templateAiClient.ts) و[supabase/functions/template-ai/handler.mjs](file:///e:/SMS-Smarthoob/supabase/functions/template-ai/handler.mjs)
- **المهام:**
  1. تمرير `mode` و`validationMode` في جسم الطلب من `templateAiClient.ts` إلى دالة `template-ai`.
  2. تمرير `validationMode` إلى `normalizeExternalAiSuggestion` عند استقبال رد الخادم.

### المرحلة 4: الاختبارات والتحقق
- **الأماكن:** [tests/template-ai-provider.test.mjs](file:///e:/SMS-Smarthoob/tests/template-ai-provider.test.mjs)
- **المهام:**
  1. اختبار توليد `buildSkillSystemPrompt` باللغتين العربية والإنجليزية.
  2. التحقق من تضمين قواعد منع الهواتف وحدود SMS في الموجه المرسل للمزود الخارجي.
  3. تشغيل جميع اختبارات المزود والمحرك دون الحاجة لمفاتيح إنتاج حقيقية.

## 3. معيار الاكتمال
- فصل كامل لقواعد اختيار البيانات في `aiSkills.mjs`.
- تمرير `mode` و`validationMode` من العميل إلى الخادم والمزود بنجاح.
- اجتياز جميع اختبارات [tests/template-ai-provider.test.mjs](file:///e:/SMS-Smarthoob/tests/template-ai-provider.test.mjs) و[tests/template-ai.test.ts](file:///e:/SMS-Smarthoob/tests/template-ai.test.ts).
