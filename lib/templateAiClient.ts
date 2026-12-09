import { supabase } from './supabase';
import {
  generateInternalTemplateSuggestion,
  normalizeExternalAiSuggestion,
  type AiTemplateRequest,
  type AiTemplateSuggestion,
} from './templateAi';

export type AiGenerationMode = 'auto' | 'internal' | 'external';

export async function generateTemplateWithAi(
  request: AiTemplateRequest,
  mode: AiGenerationMode = 'auto',
): Promise<AiTemplateSuggestion> {
  if (mode === 'internal') {
    return generateInternalTemplateSuggestion(request);
  }

  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData.session?.access_token;
    if (!accessToken) {
      throw new Error('لا توجد جلسة سحابية نشطة.');
    }

    const { data, error } = await supabase.functions.invoke<{
      suggestion?: Record<string, unknown>;
      error?: string;
    }>('template-ai', {
      body: {
        prompt: request.prompt,
        tone: request.tone,
        language: request.language,
        columns: request.columns,
        existingTitle: request.existingTitle,
        existingBody: request.existingBody,
        mode,
        validationMode: request.validationMode,
      },
    });

    if (error || !data?.suggestion) {
      throw new Error(data?.error || error?.message || 'تعذر الاتصال بالمساعد السحابي.');
    }

    return normalizeExternalAiSuggestion(data.suggestion, request);
  } catch (err) {
    if (mode === 'external') {
      throw err instanceof Error ? err : new Error('تعذر الاتصال بنموذج الذكاء الخارجي.');
    }
    const fallback = generateInternalTemplateSuggestion(request);
    const reason = err instanceof Error ? err.message : 'النموذج الخارجي غير متاح';
    return {
      ...fallback,
      warnings: [
        `تم التوليد عبر الطبقة الداخلية المحلية (${reason}).`,
        ...fallback.warnings,
      ],
    };
  }
}
