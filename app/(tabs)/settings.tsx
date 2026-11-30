import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  Bot,
  CircleCheck,
  CircleDashed,
  CreditCard,
  Database,
  Globe,
  LogOut,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Trash2,
  User,
} from 'lucide-react-native';
import * as WebBrowser from 'expo-web-browser';
import { ConnectionCard } from '@/components/ConnectionCard';
import { ConnectionForm } from '@/components/ConnectionForm';
import { SendingPreferencesForm } from '@/components/SendingPreferencesForm';
import { fetchGatewaySettings, saveDefaultGatewayConnection } from '@/lib/gatewaySettings';
import type { GatewayConnection, GatewaySettings } from '@/lib/gatewaySettings';
import { database } from '@/lib/database';
import { checkHealth, setApiBaseUrl } from '@/lib/api';
import { isLocalApiConfigured, supabase } from '@/lib/supabase';
import { loadSettings, saveApiBaseUrl, DEFAULT_SETTINGS } from '@/lib/settingsStore';
import type { AppSettings } from '@/lib/settingsStore';
import { invokeBilling, type BillingPlan, type BillingSubscription } from '@/lib/billing';
import { colors, fonts, spacing } from '@/constants/theme';

type FormState = { mode: 'closed' } | { mode: 'create' } | { mode: 'edit'; connection: GatewayConnection };

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();

  // ─── حالة المستخدم ──────────────────────────────────────────────────────────
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  // ─── إعدادات البوابات ────────────────────────────────────────────────────────
  const [settings, setSettings] = useState<GatewaySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [gatewayLoading, setGatewayLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [gatewayLoadError, setGatewayLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({ mode: 'closed' });
  const [savingDefaultConnectionId, setSavingDefaultConnectionId] = useState<string | null>(null);
  const [defaultConnectionError, setDefaultConnectionError] = useState<string | null>(null);

  // ─── إعدادات التطبيق المحلية ─────────────────────────────────────────────────
  const [appSettings, setAppSettings] = useState<AppSettings>(DEFAULT_SETTINGS);

  // ─── الاشتراكات والبوابة ──────────────────────────────────────────────────
  const [billingPlans, setBillingPlans] = useState<BillingPlan[]>([]);
  const [billingSubscription, setBillingSubscription] = useState<BillingSubscription>(null);
  const [billingLoading, setBillingLoading] = useState(true);
  const [billingBusy, setBillingBusy] = useState(false);
  const [billingLoadError, setBillingLoadError] = useState<string | null>(null);
  const [billingActionError, setBillingActionError] = useState<string | null>(null);

  // ─── المزامنة ────────────────────────────────────────────────────────────────
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [lastSyncTime, setLastSyncTime] = useState<Date | null>(null);

  // ─── خادم الذكاء الاصطناعي ──────────────────────────────────────────────────
  const [apiUrl, setApiUrl] = useState<string>(DEFAULT_SETTINGS.apiBaseUrl);
  const [checkingBackend, setCheckingBackend] = useState<boolean>(false);
  const [backendStatus, setBackendStatus] = useState<'idle' | 'online' | 'offline'>('idle');

  // ─── تحميل البيانات ──────────────────────────────────────────────────────────

  const refreshSyncCount = useCallback(async () => {
    try {
      const count = await database.getPendingSyncCount();
      setPendingSyncCount(count);
    } catch {
      // تجاهل
    }
  }, []);

  const loadBilling = useCallback(async () => {
    setBillingLoading(true);
    setBillingLoadError(null);
    try {
      const billing = await invokeBilling<{
        plans: BillingPlan[];
        subscription: BillingSubscription;
      }>('status');
      setBillingPlans(billing.plans);
      setBillingSubscription(billing.subscription);
    } catch (error: unknown) {
      setBillingPlans([]);
      setBillingSubscription(null);
      setBillingLoadError(error instanceof Error ? error.message : 'تعذر تحميل اشتراكك.');
    } finally {
      setBillingLoading(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setGatewayLoading(true);
    setLoadError(null);
    setGatewayLoadError(null);
    const gatewayTask = fetchGatewaySettings()
      .then((gatewayData) => {
        setSettings(gatewayData);
      })
      .catch((error: unknown) => {
        setSettings(null);
        setGatewayLoadError(
          error instanceof Error ? error.message : 'تعذر تحميل إعدادات خدمة الإرسال.',
        );
      })
      .finally(() => setGatewayLoading(false));

    const billingTask = loadBilling();

    const [localSettingsResult, userResult] = await Promise.allSettled([
      loadSettings(),
      supabase.auth.getUser(),
    ]);

    if (localSettingsResult.status === 'fulfilled') {
      setAppSettings(localSettingsResult.value);
      setApiUrl(localSettingsResult.value.apiBaseUrl);
      setApiBaseUrl(localSettingsResult.value.apiBaseUrl);
    } else {
      setLoadError(
        localSettingsResult.reason instanceof Error
          ? localSettingsResult.reason.message
          : 'تعذر تحميل الإعدادات المحلية.',
      );
    }

    if (userResult.status === 'fulfilled') {
      const { data: { user }, error } = userResult.value;
      if (error) {
        setLoadError((current) => current ?? error.message);
      } else {
        setUserEmail(user?.email ?? null);
      }
    } else {
      setLoadError((current) =>
        current ??
        (userResult.reason instanceof Error
          ? userResult.reason.message
          : 'تعذر تحميل بيانات الحساب.'),
      );
    }

    await refreshSyncCount();
    setLoading(false);
    await gatewayTask;
    await billingTask;
  }, [loadBilling, refreshSyncCount]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(timer);
  }, [load]);

  // ─── معالجات البوابات ────────────────────────────────────────────────────────

  const hasConnections = settings !== null && settings.connections.length > 0;

  const isFormOpen = form.mode !== 'closed';

  const handleConnectionSaved = (saved: GatewayConnection) => {
    if (!settings) {
      setForm({ mode: 'closed' });
      void load();
      return;
    }

    setSettings((current) => {
      if (!current) return current;
      const exists = current.connections.some((c) => c.id === saved.id);
      const connections = exists
        ? current.connections.map((c) => (c.id === saved.id ? saved : c))
        : [...current.connections, saved];
      return {
        ...current,
        connections,
        default_connection_id: current.default_connection_id ?? saved.id,
      };
    });
    setForm({ mode: 'closed' });
  };

  const handleConnectionDeleted = async (id: string) => {
    await load();
    setForm((current) => (current.mode === 'edit' && current.connection.id === id ? { mode: 'closed' } : current));
  };

  const handleSetDefaultConnection = async (id: string) => {
    setSavingDefaultConnectionId(id);
    setDefaultConnectionError(null);
    try {
      setSettings(await saveDefaultGatewayConnection(id));
    } catch (error) {
      setDefaultConnectionError(
        error instanceof Error ? error.message : 'تعذر حفظ خدمة الإرسال الافتراضية.',
      );
    } finally {
      setSavingDefaultConnectionId(null);
    }
  };

  // ─── معالجات المزامنة ────────────────────────────────────────────────────────

  const handleManualSync = async () => {
    setSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await database.syncWithSupabase();
      await refreshSyncCount();
      setSyncFeedback(res.message);
      setLastSyncTime(new Date());
    } catch (error) {
      const message = error instanceof Error ? error.message : 'خطأ غير معروف';
      console.error('Manual database sync failed:', error);
      setSyncFeedback(`تعذر إتمام المزامنة مع الخادم: ${message}`);
    } finally {
      setSyncing(false);
    }
  };

  const handleClearLocalData = () => {
    Alert.alert(
      'مسح البيانات المحلية',
      `هل أنت متأكد من مسح البيانات المخزنة محلياً وإعادة المزامنة؟ لن يتم مسح بيانات ${isLocalApiConfigured ? 'قاعدة PostgreSQL المحلية' : 'السحابة'}.`,
      [
        { text: 'إلغاء', style: 'cancel' },
        {
          text: 'مسح وإعادة تحميل',
          style: 'destructive',
          onPress: async () => {
            try {
              await database.clearAllData();
              await load();
              Alert.alert('تم', 'تم مسح البيانات المحلية بنجاح');
            } catch {
              Alert.alert('خطأ', 'تعذر مسح البيانات');
            }
          },
        },
      ]
    );
  };

  // ─── معالجات الاشتراك والدفع ────────────────────────────────────────────────

  const openBillingUrl = async (url: string) => {
    if (Platform.OS === 'web') {
      window.location.assign(url);
      return;
    }
    await WebBrowser.openBrowserAsync(url);
    await load();
  };

  const handleSubscribe = async (planId: string, provider: 'stripe' | 'paypal') => {
    setBillingBusy(true);
    setBillingActionError(null);
    try {
      const result = await invokeBilling<{ url: string }>('checkout', { planId, provider });
      await openBillingUrl(result.url);
    } catch (error) {
      setBillingActionError(error instanceof Error ? error.message : 'تعذر بدء عملية الاشتراك.');
    } finally {
      setBillingBusy(false);
    }
  };

  const handleBillingPortal = async () => {
    setBillingBusy(true);
    setBillingActionError(null);
    try {
      const result = await invokeBilling<{ url: string }>('portal');
      await openBillingUrl(result.url);
    } catch (error) {
      setBillingActionError(error instanceof Error ? error.message : 'تعذر فتح إدارة الاشتراك.');
    } finally {
      setBillingBusy(false);
    }
  };

  // ─── معالجات خادم الذكاء الاصطناعي ──────────────────────────────────────────

  const handleTestBackend = async () => {
    setCheckingBackend(true);
    const trimmedUrl = apiUrl.trim();
    setApiBaseUrl(trimmedUrl);
    try {
      await saveApiBaseUrl(trimmedUrl);
      setAppSettings((prev) => ({ ...prev, apiBaseUrl: trimmedUrl }));
      await checkHealth();
      setBackendStatus('online');
    } catch {
      setBackendStatus('offline');
    } finally {
      setCheckingBackend(false);
    }
  };

  // ─── تسجيل الخروج ────────────────────────────────────────────────────────────

  const confirmSignOut = async () => {
    setSigningOut(true);
    setSignOutError(null);
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'تعذر تسجيل الخروج. حاول مرة أخرى.');
    } finally {
      setSigningOut(false);
    }
  };

  const handleSignOut = () => {
    if (signingOut) return;

    if (Platform.OS === 'web') {
      if (window.confirm('هل أنت متأكد من تسجيل الخروج؟')) {
        void confirmSignOut();
      }
      return;
    }

    Alert.alert('تسجيل الخروج', 'هل أنت متأكد من تسجيل الخروج؟', [
      { text: 'إلغاء', style: 'cancel' },
      {
        text: 'تسجيل الخروج',
        style: 'destructive',
        onPress: () => { void confirmSignOut(); },
      },
    ]);
  };

  // ─── تنسيق وقت المزامنة ──────────────────────────────────────────────────────

  const formatSyncTime = (date: Date): string => {
    return date.toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit' });
  };

  // ─── الواجهة ──────────────────────────────────────────────────────────────────

  return (
    <>
      <ScrollView
        style={styles.screen}
        contentContainerStyle={[styles.content, { paddingTop: insets.top + spacing.md }]}
        keyboardShouldPersistTaps="handled"
      >
        {/* الرأس */}
        <View style={styles.header}>
          <Text style={styles.heading}>الإعدادات</Text>
          <Text style={styles.subheading}>إدارة الاتصالات، المزامنة المحلية، وخادم الذكاء الاصطناعي</Text>
        </View>

        {loading ? (
          <View style={styles.card}>
            <View style={styles.centered}>
              <ActivityIndicator color={colors.primary[700]} />
              <Text style={styles.loadingText}>جارٍ تحميل الإعدادات…</Text>
            </View>
          </View>
        ) : (
          <>
            {loadError ? (
              <View style={styles.card}>
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{loadError}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إعادة المحاولة"
                    onPress={load}
                    style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                  >
                    <RotateCw size={16} color={colors.primary[700]} strokeWidth={2} />
                    <Text style={styles.retryText}>إعادة المحاولة</Text>
                  </Pressable>
                </View>
              </View>
            ) : null}

            {/* ── 0. بطاقة الحساب ── */}
            <View style={styles.card}>
              <View style={styles.accountCardRow}>
                <View style={styles.accountInfo}>
                  <View style={styles.accountIconWrap}>
                    <User size={22} color={colors.primary[700]} strokeWidth={2} />
                  </View>
                  <View style={styles.accountTextBlock}>
                    <Text style={styles.accountLabel}>الحساب</Text>
                    {userEmail ? (
                      <Text style={styles.accountEmail} numberOfLines={1}>{userEmail}</Text>
                    ) : (
                      <Text style={styles.accountEmailPlaceholder}>غير مسجّل</Text>
                    )}
                  </View>
                </View>
                {!isLocalApiConfigured ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="تسجيل الخروج"
                    onPress={handleSignOut}
                    disabled={signingOut}
                    style={({ pressed }) => [styles.logoutCompactButton, pressed && styles.pressed, signingOut && styles.disabled]}
                  >
                    {signingOut ? (
                      <ActivityIndicator color={colors.error[600]} size="small" />
                    ) : (
                      <>
                        <LogOut size={16} color={colors.error[600]} strokeWidth={2} />
                        <Text style={styles.logoutCompactText}>خروج</Text>
                      </>
                    )}
                  </Pressable>
                ) : null}
              </View>
              {signOutError ? (
                <Text accessibilityRole="alert" style={styles.signOutErrorText}>
                  {signOutError}
                </Text>
              ) : null}
            </View>

            {/* ── بطاقة الاشتراك والباقات ── */}
            <View style={styles.card}>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionTitleGroup}>
                  <CreditCard size={20} color={colors.primary[700]} strokeWidth={2} />
                  <Text style={styles.sectionTitle}>الباقة والاشتراك الشهري</Text>
                </View>
              </View>

              {billingLoading ? (
                <View style={styles.centered}>
                  <ActivityIndicator color={colors.primary[700]} />
                  <Text style={styles.loadingText}>جارٍ تحميل الباقات…</Text>
                </View>
              ) : billingLoadError ? (
                <View style={styles.errorBox}>
                  <Text accessibilityRole="alert" style={styles.errorText}>{billingLoadError}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إعادة تحميل الاشتراك"
                    onPress={() => void loadBilling()}
                    disabled={billingLoading}
                    style={({ pressed }) => [
                      styles.retryButton,
                      pressed && styles.pressed,
                      billingLoading && styles.disabled,
                    ]}
                  >
                    <RotateCw size={16} color={colors.primary[700]} strokeWidth={2} />
                    <Text style={styles.retryText}>إعادة المحاولة</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  {billingActionError ? (
                    <Text accessibilityRole="alert" style={styles.errorText}>
                      {billingActionError}
                    </Text>
                  ) : null}

                  {billingSubscription?.status === 'active' ? (
                    <View style={[styles.statusRow, styles.statusOk]}>
                      <CircleCheck size={18} color={colors.success[600]} strokeWidth={2} />
                      <Text style={styles.statusText}>
                        اشتراك نشط
                        {billingSubscription.cancel_at_period_end ? ' — سينتهي عند نهاية الفترة' : ''}
                      </Text>
                    </View>
                  ) : billingSubscription?.status === 'pending' ? (
                    <View style={[styles.statusRow, styles.statusPending]}>
                      <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                      <Text style={styles.statusText}>اشتراكك بانتظار الدفع — أكمل الدفع لتفعيل الباقة</Text>
                    </View>
                  ) : billingSubscription?.status === 'past_due' ? (
                    <View style={[styles.statusRow, styles.statusPending]}>
                      <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                      <Text style={styles.statusText}>تعذر تحصيل دفعة الاشتراك — حدّث وسيلة الدفع</Text>
                    </View>
                  ) : billingSubscription?.status === 'cancelled' || billingSubscription?.status === 'expired' ? (
                    <View style={[styles.statusRow, styles.statusPending]}>
                      <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                      <Text style={styles.statusText}>اشتراكك ملغي أو منتهي — اختر باقة لإعادة الاشتراك</Text>
                    </View>
                  ) : (
                    <View style={[styles.statusRow, styles.statusPending]}>
                      <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                      <Text style={styles.statusText}>لا يوجد اشتراك نشط حالياً</Text>
                    </View>
                  )}

                  {billingPlans.map((plan) => {
                    const active =
                      (billingSubscription?.status === 'active' || billingSubscription?.status === 'past_due') &&
                      billingSubscription.plan_id === plan.id;
                    const price = plan.monthly_price_cents === null
                      ? null
                      : (plan.monthly_price_cents / 100).toLocaleString('en-US', {
                          style: 'currency',
                          currency: 'USD',
                          maximumFractionDigits: 2,
                        });
                    return (
                      <View key={plan.id} style={[styles.planRow, active && styles.planRowActive]}>
                        <View style={styles.planTextBlock}>
                          <Text style={styles.planName}>{plan.name}</Text>
                          {plan.description ? (
                            <Text style={styles.planDescription}>{plan.description}</Text>
                          ) : null}
                          {price ? <Text style={styles.planPrice}>{price} شهرياً</Text> : null}
                        </View>
                        {active && billingSubscription?.provider === 'stripe' && billingSubscription.provider_customer_id ? (
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel="إدارة الاشتراك"
                            onPress={handleBillingPortal}
                            disabled={billingBusy}
                            style={({ pressed }) => [styles.planButton, pressed && styles.pressed, billingBusy && styles.disabled]}
                          >
                            {billingBusy
                              ? <ActivityIndicator color={colors.primary[700]} size="small" />
                              : <Text style={styles.planButtonText}>إدارة الاشتراك</Text>}
                          </Pressable>
                        ) : billingSubscription?.status === 'active' || billingSubscription?.status === 'past_due' ? (
                          <Text style={styles.planButtonText}>
                            {billingSubscription.provider === 'paypal' ? 'إدارة من حساب PayPal' : 'اشتراك قائم'}
                          </Text>
                        ) : (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`الاشتراك في ${plan.name} عبر Stripe`}
                              onPress={() => void handleSubscribe(plan.id, 'stripe')}
                              disabled={billingBusy || !plan.stripe_price_id}
                              style={({ pressed }) => [
                                styles.planButton,
                                pressed && styles.pressed,
                                (billingBusy || !plan.stripe_price_id) && styles.disabled,
                              ]}
                            >
                              {billingBusy
                                ? <ActivityIndicator color={colors.primary[700]} size="small" />
                                : <Text style={styles.planButtonText}>Stripe</Text>}
                            </Pressable>
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={`الاشتراك في ${plan.name} عبر PayPal`}
                              onPress={() => void handleSubscribe(plan.id, 'paypal')}
                              disabled={billingBusy || !plan.paypal_plan_id}
                              style={({ pressed }) => [
                                styles.planButton,
                                pressed && styles.pressed,
                                (billingBusy || !plan.paypal_plan_id) && styles.disabled,
                              ]}
                            >
                              {billingBusy
                                ? <ActivityIndicator color={colors.primary[700]} size="small" />
                                : <Text style={styles.planButtonText}>PayPal</Text>}
                            </Pressable>
                          </View>
                        )}
                      </View>
                    );
                  })}

                  {billingPlans.length === 0 ? (
                    <Text style={styles.cardDescription}>لم تُنشأ باقات اشتراك نشطة بعد.</Text>
                  ) : null}
                </>
              )}
            </View>

            {/* ── 1. إدارة بوابات الإرسال ── */}
            <View style={styles.card}>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionTitleGroup}>
                  <Server size={20} color={colors.primary[700]} strokeWidth={2} />
                  <Text style={styles.sectionTitle}>الخدمات المرتبطة (البوابات)</Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="تحديث قائمة البوابات"
                  onPress={load}
                  style={({ pressed }) => [styles.refreshIconButton, pressed && styles.pressed]}
                >
                  <RefreshCw size={16} color={colors.primary[700]} strokeWidth={2} />
                </Pressable>
              </View>

              <View style={[styles.statusRow, hasConnections ? styles.statusOk : styles.statusPending]}>
                {hasConnections ? (
                  <CircleCheck size={18} color={colors.success[600]} strokeWidth={2} />
                ) : (
                  <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                )}
                <Text style={styles.statusText}>
                  {gatewayLoading
                    ? 'جارٍ تحميل خدمات الإرسال…'
                    : settings
                    ? hasConnections
                      ? `${settings.connections.length} ${settings.connections.length === 1 ? 'خدمة مرتبطة' : 'خدمات مرتبطة'}`
                      : 'لا توجد خدمات مرتبطة بعد'
                    : 'تعذر تحميل خدمات الإرسال'}
                </Text>
              </View>

              {gatewayLoading ? (
                <View style={styles.centered}>
                  <ActivityIndicator color={colors.primary[700]} />
                </View>
              ) : null}

              {gatewayLoadError ? (
                <View style={styles.errorBox}>
                  <Text accessibilityRole="alert" style={styles.errorText}>{gatewayLoadError}</Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="إعادة تحميل خدمات الإرسال"
                    onPress={load}
                    style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}
                  >
                    <RotateCw size={16} color={colors.primary[700]} strokeWidth={2} />
                    <Text style={styles.retryText}>إعادة المحاولة</Text>
                  </Pressable>
                </View>
              ) : null}

              {settings && !settings.default_connection_ready ? (
                <View style={[styles.statusRow, styles.statusPending]}>
                  <CircleDashed size={18} color={colors.warning[600]} strokeWidth={2} />
                  <Text style={styles.statusText}>
                    طبّق ترحيل 20261110145500_add_default_gateway_connection.sql لتثبيت الخدمة الافتراضية أو تغييرها.
                  </Text>
                </View>
              ) : null}

              {defaultConnectionError ? (
                <Text accessibilityRole="alert" style={styles.errorText}>{defaultConnectionError}</Text>
              ) : null}

              {settings?.connections.map((connection) => (
                <ConnectionCard
                  key={connection.id}
                  connection={connection}
                  disabled={savingDefaultConnectionId !== null}
                  isDefault={settings.default_connection_id === connection.id}
                  defaultConnectionReady={settings.default_connection_ready}
                  settingDefault={savingDefaultConnectionId === connection.id}
                  onEdit={() => setForm({ mode: 'edit', connection })}
                  onDeleted={handleConnectionDeleted}
                  onSetDefault={() => void handleSetDefaultConnection(connection.id)}
                />
              ))}

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="إضافة خدمة جديدة"
                onPress={() => setForm({ mode: 'create' })}
                style={({ pressed }) => [styles.addButton, pressed && styles.pressed]}
              >
                <Plus size={18} color={colors.primary[700]} strokeWidth={2} />
                <Text style={styles.addText}>إضافة خدمة جديدة</Text>
              </Pressable>
            </View>

            {/* ── 2. إعدادات الإرسال والدفعات ── */}
            <View style={styles.card}>
              <Text style={styles.sectionTitle}>إعدادات الإرسال والدفعات</Text>
              {settings ? (
                <SendingPreferencesForm
                  initial={settings}
                  appSettings={appSettings}
                  onSaved={setSettings}
                  onAppSettingsSaved={setAppSettings}
                />
              ) : (
                <Text style={styles.cardDescription}>
                  إعدادات الدفعات غير متاحة حتى يتم تحميل إعدادات خدمة الإرسال.
                </Text>
              )}
            </View>

            {/* ── 3. المزامنة وقاعدة البيانات المحلية ── */}
            <View style={styles.card}>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionTitleGroup}>
                  <Database size={20} color={colors.primary[700]} strokeWidth={2} />
                  <Text style={styles.sectionTitle}>المزامنة وقاعدة البيانات المحلية</Text>
                </View>
              </View>
              <Text style={styles.cardDescription}>
                يعمل التطبيق بدون اتصال بالإنترنت (Offline-First) ويخزن القوالب والحملات محلياً في SQLite.
              </Text>

              <View style={styles.syncRow}>
                <Text style={styles.syncCountLabel}>سجلات معلقة بانتظار المزامنة:</Text>
                <View style={[styles.badge, pendingSyncCount > 0 ? styles.badgePending : styles.badgeSynced]}>
                  <Text
                    style={[styles.badgeText, pendingSyncCount > 0 ? styles.badgePendingText : styles.badgeSyncedText]}
                  >
                    {pendingSyncCount} سجل
                  </Text>
                </View>
              </View>

              {lastSyncTime ? (
                <View style={styles.lastSyncRow}>
                  <CircleCheck size={14} color={colors.success[600]} strokeWidth={2} />
                  <Text style={styles.lastSyncText}>آخر مزامنة: {formatSyncTime(lastSyncTime)}</Text>
                </View>
              ) : null}

              {syncFeedback ? <Text style={styles.syncFeedbackText}>{syncFeedback}</Text> : null}

              <View style={styles.buttonGrid}>
                <Pressable
                  onPress={handleManualSync}
                  disabled={syncing}
                  style={({ pressed }) => [styles.actionButton, pressed && styles.pressed, syncing && styles.disabled]}
                >
                  {syncing ? (
                    <ActivityIndicator color={colors.neutral[0]} size="small" />
                  ) : (
                    <>
                      <RefreshCw size={16} color={colors.neutral[0]} strokeWidth={2} />
                      <Text style={styles.actionButtonText}>
                        {isLocalApiConfigured ? 'مزامنة الآن مع PostgreSQL' : 'مزامنة الآن مع السحابة'}
                      </Text>
                    </>
                  )}
                </Pressable>

                <Pressable
                  onPress={handleClearLocalData}
                  style={({ pressed }) => [styles.dangerButton, pressed && styles.pressed]}
                >
                  <Trash2 size={16} color={colors.error[600]} strokeWidth={2} />
                  <Text style={styles.dangerButtonText}>مسح المحلي</Text>
                </Pressable>
              </View>
            </View>

            {/* ── 4. خادم الذكاء الاصطناعي ── */}
            <View style={styles.card}>
              <View style={styles.sectionHeaderRow}>
                <View style={styles.sectionTitleGroup}>
                  <Bot size={20} color={colors.primary[700]} strokeWidth={2} />
                  <Text style={styles.sectionTitle}>خادم الذكاء الاصطناعي (FastAPI Backend)</Text>
                </View>
              </View>
              <Text style={styles.cardDescription}>
                يستخدم لتحليل مستندات PDF/Excel واكتشاف الأعمدة تلقائياً واقتراح القوالب باللغة العربية.
              </Text>

              <View style={styles.inputWrap}>
                <Text style={styles.inputLabel}>عنوان الخادم (API Base URL):</Text>
                <TextInput
                  value={apiUrl}
                  onChangeText={(text) => {
                    setApiUrl(text);
                    setBackendStatus('idle');
                  }}
                  placeholder="http://10.0.2.2:8000"
                  placeholderTextColor={colors.neutral[400]}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.textInput}
                />
              </View>

              <View style={styles.backendStatusRow}>
                <Pressable
                  onPress={handleTestBackend}
                  disabled={checkingBackend}
                  style={({ pressed }) => [
                    styles.testButton,
                    pressed && styles.pressed,
                    checkingBackend && styles.disabled,
                  ]}
                >
                  {checkingBackend ? (
                    <ActivityIndicator color={colors.primary[700]} size="small" />
                  ) : (
                    <>
                      <Globe size={16} color={colors.primary[700]} strokeWidth={2} />
                      <Text style={styles.testButtonText}>حفظ واختبار الاتصال</Text>
                    </>
                  )}
                </Pressable>

                {backendStatus === 'online' ? (
                  <View style={[styles.statusBadge, styles.statusBadgeOnline]}>
                    <CircleCheck size={14} color={colors.success[600]} strokeWidth={2} />
                    <Text style={styles.statusBadgeTextOnline}>متصل وجاهز</Text>
                  </View>
                ) : backendStatus === 'offline' ? (
                  <View style={[styles.statusBadge, styles.statusBadgeOffline]}>
                    <CircleDashed size={14} color={colors.error[600]} strokeWidth={2} />
                    <Text style={styles.statusBadgeTextOffline}>غير متصل (المحلل المحلي نشط)</Text>
                  </View>
                ) : null}
              </View>
            </View>
          </>
        )}
      </ScrollView>

      {/* Modal نموذج إضافة/تعديل البوابة */}
      <Modal
        visible={isFormOpen}
        animationType="slide"
        transparent
        onRequestClose={() => setForm({ mode: 'closed' })}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalSheet, { paddingBottom: insets.bottom + spacing.md }]}>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.modalContent}
              showsVerticalScrollIndicator={false}
            >
              {isFormOpen ? (
                <ConnectionForm
                  key={form.mode === 'edit' ? form.connection.id : 'create'}
                  connection={form.mode === 'edit' ? form.connection : null}
                  onSaved={handleConnectionSaved}
                  onCancel={() => setForm({ mode: 'closed' })}
                />
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.neutral[50],
  },
  content: {
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.lg,
    gap: spacing.md,
  },
  header: {
    gap: spacing.xs / 2,
    paddingHorizontal: spacing.xs / 2,
  },
  heading: {
    fontFamily: fonts.bold,
    fontSize: 28,
    lineHeight: 34,
    color: colors.neutral[900],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  subheading: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 24,
    color: colors.neutral[500],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  card: {
    backgroundColor: colors.neutral[0],
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.neutral[200],
    padding: spacing.sm,
    gap: spacing.sm,
  },
  // ─── بطاقة الحساب ────────────────────────────────────────────────────────────
  accountCardRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  accountInfo: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: spacing.xs,
    flex: 1,
  },
  accountIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 14,
    backgroundColor: colors.primary[50],
    borderWidth: 1,
    borderColor: colors.primary[100],
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountTextBlock: {
    flex: 1,
    alignItems: 'flex-end',
    gap: 2,
  },
  accountLabel: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.neutral[400],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  accountEmail: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.neutral[800],
    textAlign: 'right',
    writingDirection: 'ltr',
  },
  accountEmailPlaceholder: {
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.neutral[400],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  logoutCompactButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing.sm,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.error[100],
    backgroundColor: colors.error[50],
  },
  logoutCompactText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.error[600],
    writingDirection: 'rtl',
  },
  signOutErrorText: {
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.error[700],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  planRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs,
    padding: spacing.xs,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.neutral[200],
    backgroundColor: colors.neutral[0],
  },
  planRowActive: {
    borderColor: colors.primary[300],
    backgroundColor: colors.primary[50],
  },
  planTextBlock: {
    flex: 1,
    alignItems: 'flex-end',
    gap: 2,
  },
  planName: {
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.neutral[900],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  planDescription: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 18,
    color: colors.neutral[500],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  planPrice: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.primary[700],
    textAlign: 'right',
  },
  planButton: {
    minWidth: 96,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.primary[300],
    backgroundColor: colors.primary[50],
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xs,
  },
  planButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.primary[700],
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  // ─── رأس الأقسام ─────────────────────────────────────────────────────────────
  sectionHeaderRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs / 2,
  },
  sectionTitleGroup: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: spacing.xs / 2,
    flex: 1,
  },
  sectionTitle: {
    fontFamily: fonts.bold,
    fontSize: 18,
    lineHeight: 26,
    color: colors.neutral[900],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  refreshIconButton: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.primary[200],
    backgroundColor: colors.primary[50],
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardDescription: {
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 20,
    color: colors.neutral[500],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  centered: {
    paddingVertical: spacing.md,
    alignItems: 'center',
    gap: spacing.xs,
  },
  loadingText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.neutral[500],
    writingDirection: 'rtl',
  },
  errorBox: {
    gap: spacing.sm,
    alignItems: 'center',
    padding: spacing.md,
  },
  errorText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.error[600],
    textAlign: 'center',
  },
  retryButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: spacing.xs / 2,
    paddingHorizontal: spacing.sm,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.primary[200],
    backgroundColor: colors.primary[50],
  },
  retryText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.primary[700],
    writingDirection: 'rtl',
  },
  statusRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: spacing.xs / 2,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: 12,
  },
  statusOk: {
    backgroundColor: colors.success[50],
  },
  statusPending: {
    backgroundColor: colors.warning[500] + '1A',
  },
  statusText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 21,
    color: colors.neutral[900],
    writingDirection: 'rtl',
  },
  addButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs / 2,
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.primary[200],
    backgroundColor: colors.primary[50],
  },
  addText: {
    fontFamily: fonts.semibold,
    fontSize: 15,
    color: colors.primary[700],
    writingDirection: 'rtl',
  },
  // ─── المزامنة ─────────────────────────────────────────────────────────────────
  syncRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  syncCountLabel: {
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.neutral[700],
    textAlign: 'right',
  },
  badge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 10,
  },
  badgeText: {
    fontFamily: fonts.semibold,
    fontSize: 12,
  },
  badgeSynced: {
    backgroundColor: colors.success[50],
  },
  badgePending: {
    backgroundColor: colors.warning[500] + '20',
  },
  badgeSyncedText: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.success[600],
  },
  badgePendingText: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.warning[600],
  },
  lastSyncRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 5,
  },
  lastSyncText: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.success[600],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  syncFeedbackText: {
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.primary[700],
    textAlign: 'center',
  },
  buttonGrid: {
    flexDirection: 'row-reverse',
    gap: spacing.xs,
    marginTop: 4,
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    borderRadius: 12,
    backgroundColor: colors.primary[600],
  },
  actionButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.neutral[0],
  },
  dangerButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.error[500],
    backgroundColor: colors.error[50],
  },
  dangerButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.error[600],
  },
  // ─── خادم الذكاء الاصطناعي ───────────────────────────────────────────────────
  inputWrap: {
    gap: 4,
  },
  inputLabel: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.neutral[700],
    textAlign: 'right',
  },
  textInput: {
    fontFamily: fonts.regular,
    fontSize: 14,
    paddingHorizontal: spacing.sm,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.neutral[200],
    backgroundColor: colors.neutral[50],
    color: colors.neutral[900],
    writingDirection: 'ltr',
  },
  backendStatusRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  testButton: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.primary[200],
    backgroundColor: colors.primary[50],
  },
  testButtonText: {
    fontFamily: fonts.semibold,
    fontSize: 13,
    color: colors.primary[700],
  },
  statusBadge: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
  statusBadgeOnline: {
    backgroundColor: colors.success[50],
  },
  statusBadgeOffline: {
    backgroundColor: colors.neutral[100],
  },
  statusBadgeTextOnline: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.success[600],
  },
  statusBadgeTextOffline: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.neutral[600],
  },
  // ─── Modal ───────────────────────────────────────────────────────────────────
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalSheet: {
    backgroundColor: colors.neutral[0],
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
  },
  modalContent: {
    padding: spacing.md,
  },
  // ─── عام ─────────────────────────────────────────────────────────────────────
  disabled: {
    opacity: 0.6,
  },
  pressed: {
    opacity: 0.8,
  },
});
