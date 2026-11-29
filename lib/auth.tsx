import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { isLocalApiConfigured, isSupabaseConfigured, supabase } from '@/lib/supabase';
import { getMyAccountAccess, type MyAccountAccess } from '@/lib/accountAccess';

type AuthContextValue = {
  session: Session | null;
  loading: boolean;
  accountAccess: MyAccountAccess | null;
  accessError: string | null;
  refreshAccess: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue>({
  session: null,
  loading: true,
  accountAccess: null,
  accessError: null,
  refreshAccess: async () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [accessLoading, setAccessLoading] = useState(false);
  const [accountAccess, setAccountAccess] = useState<MyAccountAccess | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);

  useEffect(() => {
    const { data: subscription } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    let active = true;
    const initializeSession = async () => {
      try {
        if (isLocalApiConfigured) {
          const { data, error } = await supabase.auth.signInWithPassword({
            email: 'local@localhost',
            password: 'local',
          });
          if (error) throw error;
          if (active) setSession(data.session);
        } else if (isSupabaseConfigured) {
          const { data, error } = await supabase.auth.getSession();
          if (error) throw error;
          if (active) setSession(data.session);
        }
      } catch (error) {
        console.error('Unable to initialize the application session:', error);
      } finally {
        if (active) setLoading(false);
      }
    };
    void initializeSession();

    return () => {
      active = false;
      subscription.subscription.unsubscribe();
    };
  }, []);

  const refreshAccess = useCallback(async () => {
    if (!session) {
      setAccountAccess(null);
      setAccessError(null);
      setAccessLoading(false);
      return;
    }

    setAccessLoading(true);
    setAccessError(null);
    try {
      setAccountAccess(await getMyAccountAccess());
    } catch (error) {
      console.error('Unable to verify the current account access:', error);
      setAccountAccess(null);
      setAccessError('تعذر التحقق من صلاحية الحساب. تحقق من اتصالك أو تواصل مع مدير النظام.');
    } finally {
      setAccessLoading(false);
    }
  }, [session]);

  useEffect(() => {
    void refreshAccess();
  }, [refreshAccess]);

  const value = useMemo(
    () => ({
      session,
      loading: loading || accessLoading,
      accountAccess,
      accessError,
      refreshAccess,
    }),
    [session, loading, accessLoading, accountAccess, accessError, refreshAccess],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
