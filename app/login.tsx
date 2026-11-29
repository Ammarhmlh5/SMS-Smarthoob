import { useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Mail, Lock, Eye, EyeOff, CheckCircle2 } from 'lucide-react-native';
import { isLocalApiConfigured, isSupabaseConfigured, supabase } from '@/lib/supabase';
import { colors, fonts, spacing } from '@/constants/theme';

type Mode = 'signin' | 'signup';

function validate(
  email: string,
  password: string,
  mode: Mode,
  confirmPassword: string,
): string | null {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim())) {
    return 'أدخل بريداً إلكترونياً صحيحاً';
  }
  if (password.length < 6) return 'كلمة المرور يجب أن تكون 6 أحرف على الأقل';
  if (mode === 'signup' && !confirmPassword) return 'أعد إدخال كلمة المرور للتأكيد';
  if (mode === 'signup' && password !== confirmPassword) {
    return 'كلمتا المرور غير متطابقتين';
  }
  return null;
}

function getAuthErrorMessage(
  message: string,
  code: string | undefined,
  mode: Mode,
): string {
  const normalizedMessage = message.toLowerCase();
  const normalizedCode = code?.toLowerCase() ?? '';

  if (
    mode === 'signin' &&
    (normalizedCode === 'invalid_credentials' || normalizedMessage.includes('invalid login'))
  ) {
    return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
  }
  if (
    normalizedCode === 'email_not_confirmed' ||
    normalizedMessage.includes('email not confirmed')
  ) {
    return 'أكد بريدك الإلكتروني من الرسالة التي وصلتك، ثم سجّل الدخول.';
  }
  if (
    normalizedCode === 'user_already_exists' ||
    normalizedCode === 'email_exists' ||
    normalizedMessage.includes('already registered')
  ) {
    return 'هذا البريد مسجل بالفعل. انتقل إلى تسجيل الدخول.';
  }
  if (
    normalizedCode === 'weak_password' ||
    normalizedMessage.includes('password should be')
  ) {
    return 'كلمة المرور ضعيفة. استخدم كلمة مرور أقوى.';
  }
  if (
    normalizedCode === 'email_address_invalid' ||
    normalizedMessage.includes('invalid email')
  ) {
    return 'تحقق من كتابة البريد الإلكتروني بشكل صحيح.';
  }
  if (
    normalizedCode === 'over_email_send_rate_limit' ||
    normalizedMessage.includes('rate limit')
  ) {
    return 'تم إرسال طلبات كثيرة. انتظر قليلًا ثم حاول مجددًا.';
  }
  if (
    normalizedCode === 'signup_disabled' ||
    normalizedCode === 'email_provider_disabled'
  ) {
    return 'إنشاء الحسابات غير متاح حاليًا. تواصل مع مدير النظام.';
  }
  return mode === 'signin'
    ? 'تعذر تسجيل الدخول. تحقق من بياناتك وحاول مرة أخرى.'
    : 'تعذر إنشاء الحساب. تحقق من بياناتك وحاول مرة أخرى.';
}

export default function LoginScreen() {
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);
  const [confirmationPending, setConfirmationPending] = useState(false);

  const switchMode = (newMode: Mode) => {
    setMode(newMode);
    setConfirmPassword('');
    setShowConfirmPassword(false);
    setFeedback(null);
    setConfirmationPending(false);
  };

  const handleSubmit = async () => {
    const validationError = validate(email, password, mode, confirmPassword);
    if (validationError) {
      setFeedback({ type: 'error', message: validationError });
      return;
    }
    if (!isSupabaseConfigured && !isLocalApiConfigured) {
      setFeedback({
        type: 'error',
        message: 'المصادقة غير مهيأة. أضف إعدادات Supabase لتفعيل إنشاء الحسابات.',
      });
      return;
    }

    setBusy(true);
    setFeedback(null);
    setConfirmationPending(false);
    try {
      if (mode === 'signin') {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: email.trim(),
          password,
        });
        if (authError) {
          setFeedback({
            type: 'error',
            message: getAuthErrorMessage(authError.message, authError.code, mode),
          });
        }
      } else {
        const { data, error: authError } = await supabase.auth.signUp({
          email: email.trim(),
          password,
        });
        if (authError) {
          setFeedback({
            type: 'error',
            message: getAuthErrorMessage(authError.message, authError.code, mode),
          });
        } else if (data.session) {
          setConfirmationPending(false);
        } else if (data.user) {
          setConfirmationPending(true);
          setFeedback({
            type: 'success',
            message: 'تم إنشاء الحساب. أرسلنا رسالة تأكيد إلى بريدك الإلكتروني؛ افتحها ثم سجّل الدخول.',
          });
        } else {
          throw new Error('لم يُرجع خادم المصادقة حسابًا جديدًا.');
        }
      }
    } catch {
      setFeedback({
        type: 'error',
        message: 'تعذر الاتصال بخدمة المصادقة. تحقق من الإنترنت وحاول مرة أخرى.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResendConfirmation = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const { error: resendError } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
      });
      if (resendError) {
        setFeedback({
          type: 'error',
          message: getAuthErrorMessage(resendError.message, resendError.code, 'signup'),
        });
      } else {
        setFeedback({
          type: 'success',
          message: 'إذا كان الحساب بحاجة إلى تأكيد، فستصلك رسالة جديدة قريبًا.',
        });
      }
    } catch {
      setFeedback({
        type: 'error',
        message: 'تعذر إعادة إرسال رسالة التأكيد. تحقق من الإنترنت وحاول مرة أخرى.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        style={styles.flex}
      >
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.brandBlock}>
            <Text style={styles.brand}>هدهد الفواتير</Text>
            <Text style={styles.welcome}>
              {mode === 'signin' ? 'أهلاً بعودتك' : 'أنشئ حسابك'}
            </Text>
            <Text style={styles.subtitle}>
              {mode === 'signin'
                ? 'سجّل الدخول للوصول إلى لوحة التحكم'
                : 'سجّل بحساب جديد للبدء في إرسال الفواتير'}
            </Text>
          </View>

          <View style={styles.card}>
            <View style={styles.field}>
              <View style={styles.labelRow}>
                <Mail size={16} color={colors.neutral[500]} strokeWidth={2} />
                <Text style={styles.label}>البريد الإلكتروني</Text>
              </View>
              <TextInput
                value={email}
                onChangeText={(v) => {
                  setEmail(v);
                  setFeedback(null);
                  setConfirmationPending(false);
                }}
                placeholder="name@example.com"
                placeholderTextColor={colors.neutral[400]}
                accessibilityLabel="البريد الإلكتروني"
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                editable={!busy}
                style={[styles.input, styles.ltrText]}
              />
            </View>

            <View style={styles.field}>
              <View style={styles.labelRow}>
                <Lock size={16} color={colors.neutral[500]} strokeWidth={2} />
                <Text style={styles.label}>كلمة المرور</Text>
              </View>
              <View style={styles.passwordRow}>
                <TextInput
                  value={password}
                  onChangeText={(v) => {
                    setPassword(v);
                    setFeedback(null);
                  }}
                  placeholder="••••••••"
                  placeholderTextColor={colors.neutral[400]}
                  accessibilityLabel="كلمة المرور"
                  secureTextEntry={!showPassword}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  editable={!busy}
                  style={[styles.input, styles.ltrText, styles.passwordInput]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  onPress={() => setShowPassword((v) => !v)}
                  disabled={busy}
                  style={styles.eyeButton}
                >
                  {showPassword ? (
                    <EyeOff size={18} color={colors.neutral[500]} strokeWidth={2} />
                  ) : (
                    <Eye size={18} color={colors.neutral[500]} strokeWidth={2} />
                  )}
                </Pressable>
              </View>
              {mode === 'signup' ? (
                <Text style={styles.passwordHint}>استخدم 6 أحرف على الأقل.</Text>
              ) : null}
            </View>

            {mode === 'signup' ? (
              <View style={styles.field}>
                <View style={styles.labelRow}>
                  <Lock size={16} color={colors.neutral[500]} strokeWidth={2} />
                  <Text style={styles.label}>تأكيد كلمة المرور</Text>
                </View>
                <View style={styles.passwordRow}>
                  <TextInput
                    value={confirmPassword}
                    onChangeText={(value) => {
                      setConfirmPassword(value);
                      setFeedback(null);
                    }}
                    placeholder="••••••••"
                    placeholderTextColor={colors.neutral[400]}
                    accessibilityLabel="تأكيد كلمة المرور"
                    secureTextEntry={!showConfirmPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="new-password"
                    editable={!busy}
                    style={[styles.input, styles.ltrText, styles.passwordInput]}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      showConfirmPassword ? 'إخفاء تأكيد كلمة المرور' : 'إظهار تأكيد كلمة المرور'
                    }
                    onPress={() => setShowConfirmPassword((visible) => !visible)}
                    disabled={busy}
                    style={styles.eyeButton}
                  >
                    {showConfirmPassword ? (
                      <EyeOff size={18} color={colors.neutral[500]} strokeWidth={2} />
                    ) : (
                      <Eye size={18} color={colors.neutral[500]} strokeWidth={2} />
                    )}
                  </Pressable>
                </View>
              </View>
            ) : null}

            {feedback ? (
              <View
                accessibilityLiveRegion="polite"
                accessibilityRole={feedback.type === 'error' ? 'alert' : 'text'}
                style={[
                  styles.feedback,
                  feedback.type === 'error' ? styles.errorFeedback : styles.successFeedback,
                ]}
              >
                {feedback.type === 'success' ? (
                  <CheckCircle2 size={18} color={colors.success[700]} />
                ) : null}
                <Text
                  style={[
                    styles.feedbackText,
                    feedback.type === 'error' ? styles.errorText : styles.successText,
                  ]}
                >
                  {feedback.message}
                </Text>
              </View>
            ) : null}

            {confirmationPending ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleResendConfirmation}
                disabled={busy}
                style={({ pressed }) => [styles.resendLink, pressed && styles.pressed]}
              >
                <Text style={styles.switchLink}>إعادة إرسال رسالة التأكيد</Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={mode === 'signin' ? 'تسجيل الدخول' : 'إنشاء حساب'}
              onPress={handleSubmit}
              disabled={busy}
              style={({ pressed }) => [styles.submitButton, pressed && styles.pressed, busy && styles.disabled]}
            >
              {busy ? (
                <ActivityIndicator color={colors.neutral[0]} />
              ) : (
                <Text style={styles.submitText}>
                  {mode === 'signin' ? 'تسجيل الدخول' : 'إنشاء حساب'}
                </Text>
              )}
            </Pressable>

            <View style={styles.switchRow}>
              <Text style={styles.switchText}>
                {mode === 'signin' ? 'ليس لديك حساب؟ ' : 'لديك حساب بالفعل؟ '}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => switchMode(mode === 'signin' ? 'signup' : 'signin')}
                disabled={busy}
              >
                <Text style={styles.switchLink}>
                  {mode === 'signin' ? 'إنشاء حساب' : 'تسجيل الدخول'}
                </Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.neutral[50],
  },
  flex: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.lg,
    justifyContent: 'center',
    gap: spacing.lg,
  },
  brandBlock: {
    alignItems: 'center',
    gap: spacing.xs / 2,
  },
  brand: {
    fontFamily: fonts.bold,
    fontSize: 24,
    lineHeight: 32,
    color: colors.primary[700],
    writingDirection: 'rtl',
  },
  welcome: {
    fontFamily: fonts.bold,
    fontSize: 28,
    lineHeight: 36,
    color: colors.neutral[900],
    writingDirection: 'rtl',
  },
  subtitle: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 24,
    color: colors.neutral[500],
    textAlign: 'center',
    writingDirection: 'rtl',
  },
  card: {
    backgroundColor: colors.neutral[0],
    borderRadius: 20,
    borderWidth: 1,
    borderColor: colors.neutral[200],
    padding: spacing.md,
    gap: spacing.sm,
  },
  field: {
    gap: spacing.xs / 2,
  },
  labelRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    gap: spacing.xs / 2,
  },
  label: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 21,
    color: colors.neutral[700],
    writingDirection: 'rtl',
  },
  input: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.neutral[900],
    backgroundColor: colors.neutral[50],
    borderWidth: 1,
    borderColor: colors.neutral[200],
    borderRadius: 14,
    paddingHorizontal: spacing.sm,
    paddingVertical: 12,
    textAlign: 'right',
  },
  ltrText: {
    textAlign: 'left',
    writingDirection: 'ltr',
  },
  passwordRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  passwordInput: {
    flex: 1,
  },
  eyeButton: {
    position: 'absolute',
    right: spacing.xs,
    padding: spacing.xs / 2,
  },
  errorText: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 21,
    color: colors.error[600],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  feedback: {
    flexDirection: 'row-reverse',
    alignItems: 'flex-start',
    gap: spacing.xs / 2,
    padding: spacing.sm,
    borderRadius: 12,
    borderWidth: 1,
  },
  errorFeedback: {
    backgroundColor: colors.error[50],
    borderColor: colors.error[100],
  },
  successFeedback: {
    backgroundColor: colors.success[50],
    borderColor: colors.success[100],
  },
  feedbackText: {
    flex: 1,
    fontFamily: fonts.semibold,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  successText: {
    color: colors.success[700],
  },
  passwordHint: {
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 18,
    color: colors.neutral[600],
    textAlign: 'right',
    writingDirection: 'rtl',
  },
  resendLink: {
    alignSelf: 'center',
    paddingVertical: spacing.xs / 2,
  },
  submitButton: {
    height: 52,
    borderRadius: 14,
    backgroundColor: colors.primary[700],
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: spacing.xs / 2,
  },
  submitText: {
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.neutral[0],
    writingDirection: 'rtl',
  },
  switchRow: {
    flexDirection: 'row-reverse',
    justifyContent: 'center',
    alignItems: 'center',
    gap: spacing.xs / 4,
    marginTop: spacing.xs / 2,
  },
  switchText: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 21,
    color: colors.neutral[500],
    writingDirection: 'rtl',
  },
  switchLink: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    lineHeight: 21,
    color: colors.primary[700],
    writingDirection: 'rtl',
  },
  pressed: {
    opacity: 0.85,
  },
  disabled: {
    opacity: 0.6,
  },
});
