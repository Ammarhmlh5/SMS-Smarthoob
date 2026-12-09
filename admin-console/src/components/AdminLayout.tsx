import type { ReactNode } from 'react';
import { useState } from 'react';
import { useNavigate, useLocation } from 'react-router';
import { Alert, Layout, Menu, Button, Drawer } from 'antd';
import {
  AuditOutlined,
  FileTextOutlined,
  LogoutOutlined,
  MenuOutlined,
  SafetyCertificateOutlined,
  FileProtectOutlined,
  UserSwitchOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useLogout, usePermissions } from '@refinedev/core';
import type { AdminRole } from '../adminApi';
import { isLocalAdminPreview } from '../localPreview';

const navigation = [
  {
    key: '/accounts',
    icon: <TeamOutlined />,
    label: 'الحسابات',
    roles: ['system_owner', 'support_admin', 'billing_admin'] as AdminRole[],
  },
  {
    key: '/plans',
    icon: <SafetyCertificateOutlined />,
    label: 'الباقات والاشتراكات',
    roles: ['system_owner', 'billing_admin'] as AdminRole[],
  },
  {
    key: '/templates',
    icon: <FileTextOutlined />,
    label: 'القوالب الافتراضية',
    roles: ['system_owner'] as AdminRole[],
  },
  {
    key: '/admin-changes',
    icon: <FileProtectOutlined />,
    label: 'طلبات التغيير',
    roles: ['system_owner', 'billing_admin'] as AdminRole[],
  },
  {
    key: '/admins',
    icon: <UserSwitchOutlined />,
    label: 'المديرون',
    roles: ['system_owner'] as AdminRole[],
  },
  {
    key: '/audit',
    icon: <AuditOutlined />,
    label: 'سجل الإدارة',
    roles: ['system_owner', 'audit_reader'] as AdminRole[],
  },
];

export function AdminLayout({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { mutate: logout, isPending: isLoading } = useLogout();
  const { data: role } = usePermissions<AdminRole>({});
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const visibleNavigation = navigation.filter((item) => role && item.roles.includes(role));

  const menu = (
    <Menu
      mode="inline"
      selectedKeys={[pathname]}
      items={visibleNavigation}
      onClick={({ key }) => {
        navigate(key);
        setMobileMenuOpen(false);
      }}
    />
  );

  return (
    <Layout className="admin-shell">
      <Layout.Sider className="admin-sider" width={252} theme="light">
        <div className="admin-brand">
          <span className="brand-mark">هـ</span>
          <span>
            <strong>هدهد الفواتير</strong>
            <small>إدارة النظام</small>
          </span>
        </div>
        <div className="nav-caption">إدارة الخدمة</div>
        {menu}
        <div className="sider-foot">
          <SafetyCertificateOutlined />
          <span>وصول مخصص للمديرين المعتمدين</span>
        </div>
      </Layout.Sider>
      <Layout className="admin-main">
        <Layout.Header className="admin-header">
          <Button
            className="mobile-menu-button"
            icon={<MenuOutlined />}
            aria-label="فتح قائمة الإدارة"
            onClick={() => setMobileMenuOpen(true)}
          />
          <div className="header-title">لوحة إدارة النظام</div>
          <div className="header-actions">
            <span className="admin-identity">
              <span className="online-dot" />
              {isLocalAdminPreview
                ? 'معاينة محلية'
                : ({
                    system_owner: 'مالك النظام',
                    support_admin: 'دعم الحسابات',
                    billing_admin: 'إدارة الفوترة',
                    audit_reader: 'مراجع التدقيق',
                  }[role ?? 'support_admin'])}
            </span>
            {!isLocalAdminPreview ? (
              <Button
                type="text"
                icon={<LogoutOutlined />}
                loading={isLoading}
                onClick={() => logout()}
              >
                تسجيل الخروج
              </Button>
            ) : null}
          </div>
        </Layout.Header>
        <Layout.Content className="admin-content">
          {isLocalAdminPreview ? (
            <Alert
              type="warning"
              showIcon
              message="وضع معاينة محلي — بيانات وهمية"
              description="لا يتصل هذا الوضع بـSupabase. حفظ قوالب المعاينة يبقى مؤقتاً في ذاكرة الصفحة ويُمحى عند تحديثها."
              className="page-alert"
            />
          ) : null}
          {children}
        </Layout.Content>
      </Layout>
      <Drawer
        title="إدارة النظام"
        placement="right"
        open={mobileMenuOpen}
        onClose={() => setMobileMenuOpen(false)}
        className="mobile-nav-drawer"
      >
        {menu}
      </Drawer>
    </Layout>
  );
}
