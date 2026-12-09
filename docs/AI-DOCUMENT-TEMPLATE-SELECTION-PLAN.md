# خطة تطوير اختيار القالب المناسب تلقائياً عند رفع مستند

**تاريخ الخطة:** 2026-12-09

## 1. نتائج فحص البنية الحالية
بعد فحص مسار رفع المستندات وربطها بالقوالب في المشروع:
- **تحليل المستندات:** يتم عبر [lib/documentParser.ts](file:///e:/SMS-Smarthoob/lib/documentParser.ts) و[lib/templateDocumentParser.ts](file:///e:/SMS-Smarthoob/lib/templateDocumentParser.ts) لاستخراج الأعمدة وقيم العينة (Excel / CSV / PDF).
- **واجهات الرفع:**
  - تطبيق الهاتف: [components/DocumentImportModal.tsx](file:///e:/SMS-Smarthoob/components/DocumentImportModal.tsx) و[components/TemplateForm.tsx](file:///e:/SMS-Smarthoob/components/TemplateForm.tsx).
  - لوحة الإدارة: [admin-console/src/TemplateFromDocumentModal.tsx](file:///e:/SMS-Smarthoob/admin-console/src/TemplateFromDocumentModal.tsx).
- **محرك الذكاء الحالي ([lib/templateAi.ts](file:///e:/SMS-Smarthoob/lib/templateAi.ts)):** يركز على **توليد قالب جديد** (`generateInternalTemplateSuggestion`) أو ربط المتغيرات لقالب محدد (`suggestTemplateVariableMappings`)، ولا توجد طبقة مخصصة لـ **ترتيب واختيار أفضل قالب موجود** بناءً على المستند المرفوع.

## 2. الهدف
تمكين الذكاء الاصطناعي الداخلي من تحليل أي مستند مرفوع (أسماء الأعمدة، قيم العينة، اسم الملف، واللغة) وترتيب القوالب المحفوظة والافتراضية لاقتراح **أفضل قالب مناسب** مع درجة ثقة وأسباب واضحة، أو التوصية بإنشاء قالب جديد عند انخفاض التطابق.

## 3. مراحل التنفيذ المقترحة

### المرحلة 1: محرك تقييم وترتيب القوالب (`rankTemplatesForDocument`)
- **المكان:** [lib/templateAi.ts](file:///e:/SMS-Smarthoob/lib/templateAi.ts)
- **المهام:**
  1. تعريف دالة `rankTemplatesForDocument(documentHint, templates)` تعيد قائمة مرتبة من المرشحين مع:
     - `templateId` و`score` (0–100) و`confidence` (`high` | `medium` | `low`).
     - `matchedPlaceholders` و`unmatchedPlaceholders`.
     - `reasons` (أسباب الاختيار بالعربية/الإنجليزية).
  2. حساب النقاط الموزونة بناءً على:
     - **تغطية المتغيرات (50%):** نسبة متغيرات القالب التي يمكن ربطها بأعمدة المستند عبر `suggestTemplateVariableMappings`.
     - **تطابق النية (30%):** مقارنة نية المستند (`detectIntent`) مع نية القالب (عنوانه ونصه).
     - **تطابق اللغة والسلامة (20%):** مطابقة لغة المستند وتجنب ربط أعمدة الهواتف كمتغيرات نصية.
  3. إذا كانت أعلى نتيجة أقل من عتبة الثقة (مثلاً `< 45`)، يُرجع المحرك توصية `shouldGenerateNew: true`.

### المرحلة 2: التكامل مع واجهات رفع المستندات
- **الأماكن:** [components/DocumentImportModal.tsx](file:///e:/SMS-Smarthoob/components/DocumentImportModal.tsx) و[admin-console/src/TemplateFromDocumentModal.tsx](file:///e:/SMS-Smarthoob/admin-console/src/TemplateFromDocumentModal.tsx)
- **المهام:**
  1. تمرير الأعمدة المستخرجة فور رفع المستند إلى `rankTemplatesForDocument`.
  2. عرض بطاقة **"القالب المقترح تلقائياً"** مع نسبة التطابق وزر اعتماد سريع (One-Click Apply) أو التبديل لقائمة القوالب الأخرى.
  3. في حال `shouldGenerateNew: true`، إظهار خيار **"توليد قالب جديد بالذكاء الاصطناعي"** مباشرة.

### المرحلة 3: الاختبارات المرجعية وقياس الدقة
- **الأماكن:** [tests/template-ai.test.ts](file:///e:/SMS-Smarthoob/tests/template-ai.test.ts) و[scripts/eval-template-ai.ts](file:///e:/SMS-Smarthoob/scripts/eval-template-ai.ts)
- **المهام:**
  1. إضافة اختبارات لترتيب القوالب (فاتورة كهرباء، إنذار فصل، إيصال سداد، ومستند غير مطابق).
  2. التحقق من عدم اختيار قالب يحتوي متغيرات غير موجودة في المستند على حساب قالب مكتمل التغطية.

## 4. عقد البيانات المقترح (Data Contract)
- **المدخلات (`DocumentSelectionHint`):**
  - `fileName?: string` (اسم الملف لاستنتاج السياق مثل "كشف_فصل_أكتوبر.xlsx").
  - `columns: AiTemplateColumnHint[]` (الأعمدة المستخرجة مع `type` و`sampleValues`).
  - `preferredLanguage?: AiTemplateLanguage` (`'ar' | 'en'`).
- **المخرجات (`DocumentTemplateSelectionResult`):**
  - `recommendedTemplate: TemplateMatchCandidate | null`
  - `candidates: TemplateMatchCandidate[]` (مرتبة تنازلياً حسب `score`).
  - `shouldGenerateNew: boolean` (تكون `true` عندما تكون أعلى نتيجة `< 45` أو لا توجد قوالب متوافقة).

## 5. معايير الاكتمال وحالات الحافة (Gate Criteria & Edge Cases)
- **حالات الحافة المغطاة:**
  - مستند بأعمدة هواتف فقط -> لا يختار قالباً يتطلب اسماً أو مبلغاً، ويوصي بقالب عام أو توليد جديد.
  - مستند مختلط (أعمدة عربية + إنجليزية) -> يطابق المتغيرات دلالياً دون اشتراط تطابق حرفي.
  - ملفات PDF ذات المناطق المحددة (`pdfRegions`) -> تُعامل المناطق كأعمدة متاحة للربط.
- **معيار القبول النهائي:** اجتياز جميع اختبارات الترتيب في [tests/template-ai.test.ts](file:///e:/SMS-Smarthoob/tests/template-ai.test.ts) بنسبة دقة 100% على الحالات المرجعية، مع عدم كسر أي اختبار حالي.
