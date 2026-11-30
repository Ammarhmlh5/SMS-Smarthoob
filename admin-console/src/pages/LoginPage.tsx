import { useState } from 'react';
import { Alert, Button, Card, Form, Input, Typography } from 'antd';
import { LockOutlined, MailOutlined } from '@ant-design/icons';
import { useNavigate } from 'react-router';
import { getErrorMessage, invokeAdmin } from '../adminApi';
import { isSupabaseConfigured, supabase } from '../supabase';

type LoginValues = { email: string; password: string };
type MfaValues = { code: string };
type MfaStep =
  | { kind: 'challenge'; factorId: string; challengeId: string }
  | { kind: 'enroll'; factorId: string; qrCode: string; secret: string };

export function LoginPage() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [mfaStep, setMfaStep] = useState<MfaStep | null>(null);

  const finishLogin = async () => {
    await invokeAdmin<{ userId: string }>({ action: 'me' });
    setMfaStep(null);
    navigate('/accounts', { replace: true });
  };

  const beginMfa = async () => {
    const status = await invokeAdmin<{ userId: string; mfaVerified: boolean }>({
      action: 'auth.status',
    });
    if (status.mfaVerified) {
      await finishLogin();
      return;
    }

    const { data: factors, error: factorsError } = await supabase.auth.mfa.listFactors();
    if (factorsError) throw factorsError;

    const verifiedTotp = factors.totp.find((factor) =>
      factor.status === 'verified' && typeof factor.id === 'string' && factor.id.length > 0
    );
    if (verifiedTotp) {
      const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({
        factorId: verifiedTotp.id,
      });
      if (challengeError) throw challengeError;
      setMfaStep({
        kind: 'challenge',
        factorId: verifiedTotp.id,
        challengeId: challenge.id,
      });
      return;
    }

    const { data: enrollment, error: enrollmentError } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      friendlyName: 'هدهد - إدارة النظام',
      issuer: 'هدهد الفواتير',
    });
    if (enrollmentError) throw enrollmentError;
    setMfaStep({
      kind: 'enroll',
      factorId: enrollment.id,
      qrCode: enrollment.totp.qr_code,
      secret: enrollment.totp.secret,
    });
  };

  const submit = async ({ email, password }: LoginValues) => {
    setLoading(true);
    setError(null);
    try {
      const { error: signInError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (signInError) {
        setError('بيانات الدخول غير صحيحة.');
        return;
      }

      try {
        await beginMfa();
      } catch (adminError) {
        await supabase.auth.signOut();
        throw adminError;
      }
    } catch (submitError) {
      setError(getErrorMessage(submitError));
    } finally {
      setLoading(false);
    }
  };

  const submitMfa = async ({ code }: MfaValues) => {
    if (!mfaStep) return;
    setLoading(true);
    setError(null);
    try {
      let challengeId: string;
      if (mfaStep.kind === 'enroll') {
        const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({
          factorId: mfaStep.factorId,
        });
        if (challengeError) throw challengeError;
        challengeId = challenge.id;
      } else {
        challengeId = mfaStep.challengeId;
      }

      const { error: verifyError } = await supabase.auth.mfa.verify({
        factorId: mfaStep.factorId,
        challengeId,
        code,
      });
      if (verifyError) throw verifyError;
      await finishLogin();
    } catch (verifyError) {
      setError(getErrorMessage(verifyError));
    } finally {
      setLoading(false);
    }
  };

  const cancelMfa = async () => {
    setLoading(true);
    try {
      const { error: signOutError } = await supabase.auth.signOut();
      if (signOutError) throw signOutError;
      setMfaStep(null);
      setError(null);
    } catch (signOutError) {
      setError(getErrorMessage(signOutError));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-page">
      <Card className="login-card">
        <div className="login-brand">
          <span className="brand-mark">هـ</span>
          <div>
            <Typography.Title level={3}>إدارة هدهد الفواتير</Typography.Title>
            <Typography.Text type="secondary">دخول مخصص لمدير النظام</Typography.Text>
          </div>
        </div>
        {!isSupabaseConfigured ? (
          <Alert
            type="warning"
            showIcon
            message="يلزم إعداد اتصال Supabase"
            description="انسخ .env.example إلى .env.local وأدخل ADMIN_SUPABASE_URL وADMIN_SUPABASE_PUBLISHABLE_KEY لمشروع الإدارة فقط."
            className="login-alert"
          />
        ) : null}
        {error ? <Alert type="error" showIcon message={error} className="login-alert" /> : null}
        {mfaStep ? (
          <>
            <Alert
              type="info"
              showIcon
              message={mfaStep.kind === 'enroll' ? 'إعداد المصادقة متعددة العوامل' : 'تحقق إضافي مطلوب'}
              description={
                mfaStep.kind === 'enroll'
                  ? 'امسح رمز QR بتطبيق مصادقة، ثم أدخل الرمز المكوّن من 6 أرقام لإكمال الإعداد.'
                  : 'أدخل الرمز الحالي من تطبيق المصادقة لإكمال تسجيل الدخول.'
              }
              className="login-alert"
            />
            {mfaStep.kind === 'enroll' ? (
              <div className="mfa-enrollment">
                <img
                  src={`data:image/svg+xml;utf-8,${mfaStep.qrCode}`}
                  alt="رمز إعداد المصادقة متعددة العوامل"
                  width={200}
                  height={200}
                />
                <Typography.Text type="secondary">إذا تعذر المسح، أدخل المفتاح يدوياً:</Typography.Text>
                <Typography.Text code copyable>{mfaStep.secret}</Typography.Text>
              </div>
            ) : null}
            <Form<MfaValues> layout="vertical" onFinish={submitMfa} requiredMark={false}>
              <Form.Item
                label="رمز التحقق"
                name="code"
                rules={[
                  { required: true, message: 'أدخل رمز التحقق.' },
                  { pattern: /^[0-9]{6}$/, message: 'أدخل ستة أرقام.' },
                ]}
              >
                <Input
                  autoComplete="one-time-code"
                  inputMode="numeric"
                  maxLength={6}
                  dir="ltr"
                />
              </Form.Item>
              <Button type="primary" htmlType="submit" block loading={loading}>
                تأكيد الرمز
              </Button>
              <Button block type="text" disabled={loading} onClick={() => void cancelMfa()}>
                إلغاء وتسجيل الخروج
              </Button>
            </Form>
          </>
        ) : (
          <Form<LoginValues> layout="vertical" onFinish={submit} requiredMark={false}>
            <Form.Item
              label="البريد الإلكتروني"
              name="email"
              rules={[
                { required: true, message: 'أدخل البريد الإلكتروني.' },
                { type: 'email', message: 'صيغة البريد الإلكتروني غير صحيحة.' },
              ]}
            >
              <Input autoComplete="username" prefix={<MailOutlined />} inputMode="email" />
            </Form.Item>
            <Form.Item
              label="كلمة المرور"
              name="password"
              rules={[{ required: true, message: 'أدخل كلمة المرور.' }]}
            >
              <Input.Password autoComplete="current-password" prefix={<LockOutlined />} />
            </Form.Item>
            <Button type="primary" htmlType="submit" block loading={loading} disabled={!isSupabaseConfigured}>
              تسجيل الدخول
            </Button>
          </Form>
        )}
        <p className="login-footnote">لا يوجد تسجيل ذاتي من هذه الواجهة.</p>
      </Card>
    </main>
  );
}
