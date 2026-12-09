export const TEMPLATE_AI_SKILLS = {
  version: '1.0.0',
  rules: {
    ar: [
      'اختر الأعمدة المتاحة فقط لربط المتغيرات ولا تخترع أعمدة غير موجودة.',
      'امنع ربط أعمدة أرقام الهواتف أو المعرفات الداخلية كمتغيرات نصية في الرسالة.',
      'التزم بحد مقطعي SMS (134 حرفاً كحد أقصى للغة العربية).',
      'أعد كائن JSON صالحاً يحتوي فقط على الحقول: title، body، variableMappings.',
    ],
    en: [
      'Use only the provided columns for variableMappings; never invent unavailable columns.',
      'Never map phone number columns or internal metadata IDs as text placeholders.',
      'Keep the SMS body concise within 2 SMS segments (306 GSM-7 characters max).',
      'Return a valid JSON object containing only: title, body, variableMappings.',
    ],
  },
  strictNote: {
    ar: 'الوضع الصارم مفعّل: أي متغير غير مرتبط بعمود متاح أو مرتبط برقم هاتف سيُرفض.',
    en: 'Strict mode is active: any unmapped placeholder or phone column mapping will be rejected.',
  },
};

export function buildSkillSystemPrompt(language = 'ar', validationMode = 'balanced') {
  const lang = language === 'en' ? 'en' : 'ar';
  const rules = TEMPLATE_AI_SKILLS.rules[lang].map((r, i) => `${i + 1}. ${r}`).join('\n');
  const strictLine = validationMode === 'strict' ? `\n${TEMPLATE_AI_SKILLS.strictNote[lang]}` : '';

  if (lang === 'en') {
    return `You are an SMS template assistant.\nFollow these data selection & formatting skills:\n${rules}${strictLine}`;
  }
  return `أنت مساعد ذكي لصياغة قوالب رسائل SMS.\nالتزم بمهارات وقواعد اختيار البيانات التالية:\n${rules}${strictLine}`;
}
