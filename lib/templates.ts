import { supabase } from '@/lib/supabase';
import { database, type MessageTemplate as DatabaseMessageTemplate } from '@/lib/database';
import { createUuid } from '@/lib/ids';
import {
  type TemplateVariableMappings,
} from '@/lib/templateMappings';
import { createTemplateLoadError } from './templateErrors';
import { decodeTemplateRecord } from './templateRecord';
import type { MessageTemplate } from './templateRecord';
export {
  extractPlaceholders,
  getTemplateReadiness,
  hasPlaceholder,
  renderMessage,
  renderTemplatePreview,
} from '@/lib/templateContent';
export type { MessageTemplate } from './templateRecord';

export type TemplateInput = {
  title: string;
  body: string;
  variable_mappings?: TemplateVariableMappings;
  is_default?: boolean;
};

const GENERIC_ERROR = 'تعذر الاتصال بالخادم. حاول مرة أخرى.';

function syncInBackground(): void {
  void syncTemplates().then((result) => {
    if (!result.success) console.warn('Template background sync failed:', result.message);
  }).catch((error) => {
    console.warn('Template background sync error:', error);
  });
}

export function syncTemplates(): Promise<{ success: boolean; message: string }> {
  return database.syncWithSupabase();
}

export async function fetchTemplates(
  userId?: string,
  options: { sync?: boolean } = {},
): Promise<MessageTemplate[]> {
  const { data: { session }, error: authError } = await supabase.auth.getSession();
  if (authError) throw new Error('تعذر التحقق من الحساب الحالي.', { cause: authError });

  const effectiveUserId = userId || session?.user.id || 'default';
  let localTemplates: DatabaseMessageTemplate[];
  try {
    localTemplates = await database.getTemplates(effectiveUserId);
  } catch (localError) {
    if (!session) {
      throw new Error('تعذر تحميل القوالب من التخزين المحلي.', { cause: localError });
    }
    console.warn('SQLite fetchTemplates error, falling back to Supabase:', localError);
    try {
      return await fetchTemplatesFromCloud(session.user.id);
    } catch (cloudError) {
      throw createTemplateLoadError(localError, cloudError);
    }
  }

  if (!session) return localTemplates.map((template) => decodeTemplateRecord(template));

  if (options.sync !== false) syncInBackground();
  try {
    const cloudTemplates = await fetchTemplatesFromCloud(session.user.id);
    const templatesById = new Map(cloudTemplates.map((template) => [template.id, template]));
    for (const localTemplate of localTemplates) {
      if (localTemplate.sync_status === 'pending') {
        const template = decodeTemplateRecord(localTemplate);
        templatesById.set(template.id, template);
      }
    }
    return [...templatesById.values()].sort(
      (left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at),
    );
  } catch (cloudError) {
    if (localTemplates.length > 0) {
      console.warn('Using locally cached templates because cloud loading failed:', cloudError);
      return localTemplates.map((template) => decodeTemplateRecord(template));
    }
    throw cloudError;
  }
}

async function fetchTemplatesFromCloud(userId: string): Promise<MessageTemplate[]> {
  const columns = 'id, title, body, variable_mappings, user_id, is_default, created_at, updated_at';
  const [ownedResult, defaultsResult] = await Promise.all([
    supabase.from('message_templates').select(columns).eq('user_id', userId),
    supabase.from('message_templates').select(columns).eq('is_default', true),
  ]);
  if (ownedResult.error) throw new Error('تعذر تحميل قوالب الحساب من الخادم.', { cause: ownedResult.error });
  if (defaultsResult.error) throw new Error('تعذر تحميل القوالب الافتراضية من الخادم.', { cause: defaultsResult.error });
  if (!ownedResult.data || !defaultsResult.data) {
    throw new Error('لم يُرجع الخادم بيانات القوالب.');
  }
  const templatesById = new Map(
    [...ownedResult.data, ...defaultsResult.data]
      .map((template) => [template.id, decodeTemplateRecord(template, 'synced')] as const),
  );
  return [...templatesById.values()].sort(
    (left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at),
  );
}

export async function createTemplate(input: TemplateInput, userId?: string): Promise<MessageTemplate> {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw new Error('تعذر التحقق من الحساب الحالي.', { cause: sessionError });
  const effectiveUserId = userId || session?.user.id || 'default';
  const now = new Date().toISOString();
  const id = createUuid();

  const newTemplate: MessageTemplate = {
    id,
    title: input.title.trim(),
    body: input.body.trim(),
    variable_mappings: input.variable_mappings ?? {},
    user_id: effectiveUserId,
    is_default: input.is_default === true,
    created_at: now,
    updated_at: now,
    sync_status: 'pending',
  };

  try {
    const localTemplate: Omit<DatabaseMessageTemplate, 'sync_status'> = {
      id,
      title: newTemplate.title,
      body: newTemplate.body,
      variable_mappings: JSON.stringify(newTemplate.variable_mappings),
      user_id: effectiveUserId,
      is_default: input.is_default === true,
      created_at: now,
      updated_at: now,
    };
    await database.createTemplate(localTemplate);
    if (session) syncInBackground();
    return newTemplate;
  } catch (dbErr) {
    console.warn('Local create failed, trying cloud direct:', dbErr);
    const { data, error } = await supabase
      .from('message_templates')
      .insert({
        title: input.title.trim(),
        body: input.body.trim(),
        variable_mappings: input.variable_mappings ?? {},
        is_default: input.is_default === true,
      })
      .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
      .single();
    if (error) throw new Error(GENERIC_ERROR);
    return decodeTemplateRecord(data, 'synced');
  }
}

export async function updateTemplate(id: string, input: TemplateInput): Promise<MessageTemplate> {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw new Error('تعذر التحقق من الحساب الحالي.', { cause: authError });
  if (!user) throw new Error('يجب تسجيل الدخول لتعديل القوالب.');

  const now = new Date().toISOString();
  let updated: DatabaseMessageTemplate | null = null;
  try {
    await database.updateTemplate(
      id,
      user.id,
      {
        title: input.title.trim(),
        body: input.body.trim(),
        variable_mappings: JSON.stringify(input.variable_mappings ?? {}),
      },
    );
    updated = await database.getTemplate(id);
  } catch (dbErr) {
    console.warn('Local update failed, trying cloud direct:', dbErr);
  }

  if (updated) {
    const decoded = decodeTemplateRecord(updated);
    void supabase.auth.getSession().then(({ data, error }) => {
      if (error) {
        console.warn('Could not check authentication for template sync:', error);
      } else if (data.session) {
        syncInBackground();
      }
    }).catch((error) => {
      console.warn('Could not check authentication for template sync:', error);
    });
    return decoded;
  }

  const { data, error } = await supabase
    .from('message_templates')
    .update({
      title: input.title.trim(),
      body: input.body.trim(),
      variable_mappings: input.variable_mappings ?? {},
      ...(input.is_default === undefined ? {} : { is_default: input.is_default }),
      updated_at: now,
    })
    .eq('id', id)
    .eq('user_id', user.id)
    .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
    .single();
  if (error) throw new Error('تعذر تحديث القالب. تحقق من ملكيته وصلاحية الحساب.', { cause: error });
  return decodeTemplateRecord(data, 'synced');
}

export async function deleteTemplate(id: string): Promise<void> {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw new Error('تعذر التحقق من الحساب الحالي.', { cause: authError });
  if (!user) throw new Error('يجب تسجيل الدخول لحذف القوالب.');

  try {
    await database.deleteTemplate(id, user.id);
  } catch (dbErr) {
    console.warn('Local delete failed, trying cloud direct:', dbErr);
    const { data, error } = await supabase
      .from('message_templates')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id)
      .select('id')
      .maybeSingle();
    if (error) throw new Error('تعذر حذف القالب. تحقق من ملكيته وصلاحية الحساب.', { cause: error });
    if (!data) throw new Error('لا تملك صلاحية حذف هذا القالب.');
    return;
  }

  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) {
    console.warn('Could not check authentication for template sync:', error);
  } else if (session) {
    syncInBackground();
  }
}
