import { invokeAdmin } from './adminApi';
import {
  generateInternalTemplateSuggestion,
  normalizeExternalAiSuggestion,
  type AiTemplateRequest,
  type AiTemplateSuggestion,
} from '../../lib/templateAi';

export type AdminAiMode = 'auto' | 'internal' | 'external';

export async function generateAdminTemplateWithAi(
  request: AiTemplateRequest,
  mode: AdminAiMode = 'auto',
): Promise<AiTemplateSuggestion> {
  if (mode === 'internal') {
    return generateInternalTemplateSuggestion(request);
  }

  try {
    const response = await invokeAdmin<{ suggestion: Record<string, unknown> }>({
      action: 'templates.aiSuggest',
      prompt: request.prompt,
      tone: request.tone,
      language: request.language,
      columns: request.columns,
      existingTitle: request.existingTitle,
      existingBody: request.existingBody,
    });

    return normalizeExternalAiSuggestion(
      response?.suggestion,
      request,
      'قالب افتراضي مقترح',
    );
  } catch (err) {
    if (mode === 'external') {
      throw err instanceof Error ? err : new Error('تعذر الاتصال بنموذج الذكاء الخارجي.');
    }
    const fallback = generateInternalTemplateSuggestion(request);
    const reason = err instanceof Error ? err.message : 'النموذج الخارجي غير مهيأ';
    return {
      ...fallback,
      warnings: [
        `تم التوليد عبر الطبقة الداخلية (${reason}).`,
        ...fallback.warnings,
      ],
    };
  }
}
