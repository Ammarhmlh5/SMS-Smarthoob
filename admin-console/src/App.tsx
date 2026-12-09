import { Authenticated, Refine, usePermissions } from '@refinedev/core';
import { dataProvider } from '@refinedev/supabase';
import routerProvider from '@refinedev/react-router';
import { BrowserRouter, Navigate, Outlet, Route, Routes } from 'react-router';
import { Result, Spin } from 'antd';
import type { ReactNode } from 'react';
import { AdminLayout } from './components/AdminLayout';
import { AdminChangesPage } from './pages/AdminChangesPage';
import { AdminsPage } from './pages/AdminsPage';
import { AccountsPage } from './pages/AccountsPage';
import { AuditPage } from './pages/AuditPage';
import { DefaultTemplatesPage } from './pages/DefaultTemplatesPage';
import { LoginPage } from './pages/LoginPage';
import { PlansPage } from './pages/PlansPage';
import { authProvider } from './authProvider';
import { isLocalAdminPreview } from './localPreview';
import { supabase } from './supabase';
import type { AdminRole } from './adminApi';

const accountRoles: AdminRole[] = ['system_owner', 'support_admin', 'billing_admin'];
const billingRoles: AdminRole[] = ['system_owner', 'billing_admin'];

function RoleGuard({
  roles,
  children,
}: {
  roles: AdminRole[];
  children: ReactNode;
}) {
  const { data: role, isLoading } = usePermissions<AdminRole>({});
  if (isLoading) return <Spin fullscreen />;
  if (!role || !roles.includes(role)) {
    return <Result status="403" title="لا تملك صلاحية عرض هذه الصفحة" />;
  }
  return children;
}

function RoleHomeRedirect() {
  const { data: role, isLoading } = usePermissions<AdminRole>({});
  if (isLoading) return <Spin fullscreen />;
  const path = role === 'audit_reader' ? '/audit' : role === 'billing_admin' ? '/plans' : '/accounts';
  return <Navigate to={path} replace />;
}

export default function App() {
  return (
    <BrowserRouter>
      <Refine
        routerProvider={routerProvider}
        dataProvider={dataProvider(supabase)}
        authProvider={authProvider}
        resources={[
          { name: 'accounts', list: '/accounts', meta: { label: 'الحسابات' } },
          { name: 'plans', list: '/plans', meta: { label: 'الباقات' } },
          { name: 'templates', list: '/templates', meta: { label: 'القوالب الافتراضية' } },
          { name: 'admin-changes', list: '/admin-changes', meta: { label: 'طلبات التغيير' } },
          { name: 'admins', list: '/admins', meta: { label: 'المديرون' } },
          { name: 'audit', list: '/audit', meta: { label: 'سجل الإدارة' } },
        ]}
        options={{
          syncWithLocation: true,
          warnWhenUnsavedChanges: true,
          disableTelemetry: true,
        }}
      >
          <Routes>
            <Route
              path="/login"
              element={isLocalAdminPreview ? <Navigate to="/accounts" replace /> : <LoginPage />}
            />
            <Route
              element={
                <Authenticated key="admin-protected" fallback={<Navigate to="/login" replace />}>
                  <AdminLayout>
                    <Outlet />
                  </AdminLayout>
                </Authenticated>
              }
            >
              <Route index element={<RoleHomeRedirect />} />
              <Route path="/accounts" element={<RoleGuard roles={accountRoles}><AccountsPage /></RoleGuard>} />
              <Route path="/plans" element={<RoleGuard roles={billingRoles}><PlansPage /></RoleGuard>} />
              <Route
                path="/templates"
                element={<RoleGuard roles={['system_owner']}><DefaultTemplatesPage /></RoleGuard>}
              />
              <Route
                path="/admin-changes"
                element={<RoleGuard roles={billingRoles}><AdminChangesPage /></RoleGuard>}
              />
              <Route path="/admins" element={<RoleGuard roles={['system_owner']}><AdminsPage /></RoleGuard>} />
              <Route
                path="/audit"
                element={<RoleGuard roles={['system_owner', 'audit_reader']}><AuditPage /></RoleGuard>}
              />
            </Route>
            <Route path="*" element={<RoleHomeRedirect />} />
          </Routes>
      </Refine>
    </BrowserRouter>
  );
}
