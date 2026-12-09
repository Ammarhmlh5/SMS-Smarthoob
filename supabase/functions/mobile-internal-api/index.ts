import { createClient } from 'npm:@supabase/supabase-js@2';
import { parseTrustedPublicKeys } from '../serviceIdentity.mjs';
import { createMobileInternalApiHandler } from './handler.mjs';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const trustedPublicKeysRaw = Deno.env.get('MOBILE_INTERNAL_TRUSTED_PUBLIC_KEYS') ?? '';

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error('Mobile internal API Supabase environment is incomplete.');
}

const service = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const trustedPublicKeys = parseTrustedPublicKeys(trustedPublicKeysRaw);

const handler = createMobileInternalApiHandler({
  trustedPublicKeys,
  consumeJti: async ({ issuer, jti, expiresAt }) => {
    const { data, error } = await service.rpc('consume_internal_service_jti', {
      p_issuer: issuer,
      p_jti: jti,
      p_expires_at: expiresAt,
    });
    if (error) throw error;
    return data === true;
  },
  applyEntitlementEvent: async (input) => {
    const { data, error } = await service.rpc('apply_mobile_entitlement_event', {
      p_user_id: input.userId,
      p_product_code: input.productCode,
      p_status: input.status,
      p_starts_at: input.startsAt,
      p_ends_at: input.endsAt,
      p_version: input.version,
      p_event_id: input.eventId,
      p_event_at: input.eventAt,
    });
    if (error) throw error;
    return Array.isArray(data) ? data[0] : data;
  },
  setAccountStatus: async ({ userId, status, reason }) => {
    const { error } = await service
      .from('account_controls')
      .upsert({
        user_id: userId,
        status,
        reason,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id' });
    if (error) throw error;
    return { userId, status };
  },
  listDefaultTemplates: async () => {
    const { data, error } = await service
      .from('message_templates')
      .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
      .eq('is_default', true)
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return data ?? [];
  },
  saveDefaultTemplate: async ({ id, actorId, title, body, variableMappings }) => {
    if (id) {
      const { data, error } = await service
        .from('message_templates')
        .update({
          title,
          body,
          variable_mappings: variableMappings,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id)
        .eq('is_default', true)
        .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
        .single();
      if (error) throw error;
      return data;
    }
    const { data, error } = await service
      .from('message_templates')
      .insert({
        title,
        body,
        variable_mappings: variableMappings,
        is_default: true,
        user_id: actorId,
      })
      .select('id, title, body, variable_mappings, user_id, is_default, created_at, updated_at')
      .single();
    if (error) throw error;
    return data;
  },
  deleteDefaultTemplate: async ({ id }) => {
    const { error } = await service
      .from('message_templates')
      .delete()
      .eq('id', id)
      .eq('is_default', true);
    if (error) throw error;
  },
});

Deno.serve(handler);
