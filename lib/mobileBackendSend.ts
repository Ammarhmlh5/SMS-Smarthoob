import {
  dispatchViaMobileBackend,
  type MobileBackendSendInput,
  type MobileBackendSendResult,
} from './mobileBackendSendCore.ts';
import { supabase } from './supabase';

export {
  dispatchViaMobileBackend,
  MobileBackendSendError,
  resolveMobileSendUrl,
  type MobileBackendDependencies,
  type MobileBackendRecipient,
  type MobileBackendSendInput,
  type MobileBackendSendResult,
} from './mobileBackendSendCore.ts';

export async function sendBatchViaMobileBackend(
  input: MobileBackendSendInput,
): Promise<MobileBackendSendResult> {
  return dispatchViaMobileBackend(input, {
    mobileSendUrl: process.env.EXPO_PUBLIC_MOBILE_SEND_URL,
    getAccessToken: async () => {
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;
      return data.session?.access_token ?? null;
    },
    invokeFunction: async (name, body) => {
      return supabase.functions.invoke(name, { body });
    },
  });
}
