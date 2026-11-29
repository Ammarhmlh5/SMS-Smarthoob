import type { AuthProvider } from '@refinedev/core';
import { invokeAdmin, type AdminAuthStatus } from './adminApi';
import { supabase } from './supabase';

export const authProvider: AuthProvider = {
  login: async ({ email, password }) => {
    if (typeof email !== 'string' || typeof password !== 'string') {
      return {
        success: false,
        error: { name: 'LoginError', message: 'أدخل البريد الإلكتروني وكلمة المرور.' },
      };
    }
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      return { success: false, error: { name: 'LoginError', message: 'بيانات الدخول غير صحيحة.' } };
    }
    try {
      const status = await invokeAdmin<AdminAuthStatus>({ action: 'auth.status' });
      if (!status.mfaVerified) {
        return {
          success: false,
          error: {
            name: 'MFARequired',
            message: 'أكمل إعداد أو تحقق المصادقة متعددة العوامل.',
          },
        };
      }
      await invokeAdmin<{ userId: string }>({ action: 'me' });
      return { success: true, redirectTo: '/accounts' };
    } catch (adminError) {
      await supabase.auth.signOut();
      return {
        success: false,
        error: {
          name: 'AuthorizationError',
          message: adminError instanceof Error ? adminError.message : 'هذا الحساب غير مخول للإدارة.',
        },
      };
    }
  },
  logout: async () => {
    const { error } = await supabase.auth.signOut();
    return error
      ? { success: false, error: { name: 'LogoutError', message: error.message } }
      : { success: true, redirectTo: '/login' };
  },
  check: async () => {
    const { data, error } = await supabase.auth.getSession();
    if (error || !data.session) {
      return { authenticated: false, redirectTo: '/login' };
    }
    try {
      const status = await invokeAdmin<AdminAuthStatus>({ action: 'auth.status' });
      if (!status.mfaVerified) {
        return {
          authenticated: false,
          redirectTo: '/login',
          error: {
            name: 'MFARequired',
            message: 'أكمل التحقق متعدد العوامل للمتابعة.',
          },
        };
      }
      await invokeAdmin<{ userId: string }>({ action: 'me' });
      return { authenticated: true };
    } catch (adminError) {
      return {
        authenticated: false,
        logout: true,
        redirectTo: '/login',
        error: {
          name: 'AuthorizationError',
          message: adminError instanceof Error ? adminError.message : 'لا تملك صلاحية مدير النظام.',
        },
      };
    }
  },
  onError: async (error) => ({ error }),
  getIdentity: async () => {
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    return data.user
      ? { id: data.user.id, name: data.user.email ?? 'مدير النظام', email: data.user.email }
      : null;
  },
  getPermissions: async () => {
    const status = await invokeAdmin<AdminAuthStatus>({ action: 'auth.status' });
    return status.role;
  },
};
