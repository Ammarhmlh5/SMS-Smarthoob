# دليل تشغيل وطوارئ الذكاء الاصطناعي (AI Operations Runbook)

## 1. إيقاف المزود الخارجي فوراً (Kill Switch / Rollback)
عند حدوث ارتفاع غير طبيعي في التكلفة أو أخطاء متكررة من المزود الخارجي:
- اضبط متغير البيئة في أسرار Edge Functions:
  `TEMPLATE_AI_DISABLE_EXTERNAL=true`
- النتيجة: يتوقف استدعاء Gemini وOpenAI فوراً دون حذف المفاتيح، ويعود النظام للعمل بالمحرك الداخلي (`internal`) فقط.

## 2. تعطل المزود الأساسي أو تجاوز الحصة (429 / Timeout)
- في وضع `auto`: يعيد النظام المحاولة مع Exponential Backoff + Jitter، ثم ينتقل تلقائياً إلى المزود الثانوي (Gemini <-> OpenAI) إذا كان مهيأً.
- في وضع `external`: يرجع رمز الخطأ الموحد (`provider_error` أو `provider_timeout`) دون كشف تفاصيل المزود.

## 3. مراقبة الحصص والاستهلاك
- تُسجل الطلبات في جدول `ai_usage_logs` بدون حفظ نصوص الرسائل الحساسة.
- عند تجاوز الحصة الشهرية يرجع الخادم `429` برمز `quota_exceeded`.

## 4. فحص الجودة قبل النشر (Smoke & Golden Check)
```bash
npx tsx scripts/eval-template-ai.ts
npx tsx --test tests/template-ai.test.ts
node --test tests/template-ai-provider.test.mjs tests/ai-governance-migration.test.mjs
```
