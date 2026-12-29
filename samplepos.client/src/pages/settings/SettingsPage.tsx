import { useState, useEffect } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import Layout from '../../components/Layout';
import * as Tabs from '@radix-ui/react-tabs';
import InvoiceSettingsTab from './tabs/InvoiceSettingsTab';
import UserManagementTab from './tabs/UserManagementTab';
import SystemSettingsTab from './tabs/SystemSettingsTab';
import DataManagementTab from './tabs/DataManagementTab';
import BrandingSettingsTab from './tabs/BrandingSettingsTab';
import PrintingSettingsTab from './tabs/PrintingSettingsTab';
import NotificationSettingsTab from './tabs/NotificationSettingsTab';
import TradingPartnersTab from './tabs/TradingPartnersTab';
import SalesDepartmentsTab from './tabs/SalesDepartmentsTab';
import OfflineSyncStatusPanel from '../../components/offline/OfflineSyncStatusPanel';
import GLIntegrityPanel from '../../components/GLIntegrityPanel';
import ErrorBoundary from '../../components/ErrorBoundary';
import { useHasPermission } from '../../authorization/useAuthorization';
import { useAuth } from '../../hooks/useAuth';
import { isSettingsTab, resolveSettingsTab, visibleSettingsTabs } from '../../authorization/settingsAccess';

export default function SettingsPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const tabParam = searchParams.get('tab');
  const [activeTab, setActiveTab] = useState<string>(isSettingsTab(tabParam) ? tabParam : 'invoice');

  const { permissions } = useAuth();
  const tabs = visibleSettingsTabs(permissions);
  const canAdminNotifications = useHasPermission('settings.update');
  const shownTab = resolveSettingsTab(activeTab, tabs);

  // Update tab if the URL search param changes (e.g. navigating from POS badge)
  useEffect(() => {
    if (isSettingsTab(tabParam)) {
      setActiveTab(tabParam);
    }
  }, [tabParam]);

  const onTabChange = (next: string) => {
    setActiveTab(next);
    navigate(next === 'invoice' ? '/settings' : `/settings?tab=${next}`, { replace: true });
  };

  return (
    <Layout>
      <div className="min-h-screen bg-gray-50 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          {/* Header */}
          <div className="mb-8">
            <h1 className="text-3xl font-bold text-gray-900">Settings</h1>
            <p className="mt-2 text-gray-600">
              Manage your system configuration and preferences.
            </p>
          </div>

          {/* Tabs */}
          {shownTab && <Tabs.Root value={shownTab} onValueChange={onTabChange}>
            <Tabs.List className="flex gap-1 sm:gap-2 border-b border-gray-200 mb-8 overflow-x-auto">
              {tabs.invoice && (<Tabs.Trigger
                value="invoice"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Invoice
              </Tabs.Trigger>)}
              {tabs.company && (<Tabs.Trigger
                value="company"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Company
              </Tabs.Trigger>)}
              {tabs['users'] && (<Tabs.Trigger
                value="users"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Users
              </Tabs.Trigger>)}
              {tabs.system && (<Tabs.Trigger
                value="system"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                System
              </Tabs.Trigger>)}
              {tabs.branding && (<Tabs.Trigger
                value="branding"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Branding
              </Tabs.Trigger>)}
              {tabs['printing'] && (
                <Tabs.Trigger
                  value="printing"
                  className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
                >
                  Printing
                </Tabs.Trigger>
              )}
              {tabs.notifications && (<Tabs.Trigger
                value="notifications"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Notifications
              </Tabs.Trigger>)}
              {tabs['partners'] && (
                <Tabs.Trigger
                  value="partners"
                  className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-violet-600 data-[state=active]:border-violet-600 transition-colors whitespace-nowrap"
                  data-testid="settings-tab-partners"
                >
                  Trading partners
                </Tabs.Trigger>
              )}
              {tabs['sales-departments'] && (
                <Tabs.Trigger
                  value="sales-departments"
                  className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
                  data-testid="settings-tab-sales-departments"
                >
                  Sales Departments
                </Tabs.Trigger>
              )}
              {tabs['data'] && (<Tabs.Trigger
                value="data"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-red-600 data-[state=active]:border-red-600 transition-colors whitespace-nowrap"
              >
                Data
              </Tabs.Trigger>)}
              {tabs.offline && (<Tabs.Trigger
                value="offline"
                className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-blue-600 data-[state=active]:border-blue-600 transition-colors whitespace-nowrap"
              >
                Offline
              </Tabs.Trigger>)}
              {tabs['gl-integrity'] && (
                <Tabs.Trigger
                  value="gl-integrity"
                  className="px-3 sm:px-6 py-3 text-sm font-medium text-gray-600 border-b-2 border-transparent hover:text-gray-900 hover:border-gray-300 data-[state=active]:text-purple-600 data-[state=active]:border-purple-600 transition-colors whitespace-nowrap"
                >
                  GL Integrity
                </Tabs.Trigger>
              )}
            </Tabs.List>

            {tabs.invoice && (<Tabs.Content value="invoice">
              <InvoiceSettingsTab />
            </Tabs.Content>)}

            {tabs.company && (<Tabs.Content value="company">
              <div className="bg-white rounded-lg shadow-sm p-6">
                <h2 className="text-xl font-semibold text-gray-900 mb-4">Company Profile</h2>
                <p className="text-gray-600">Company profile settings coming soon...</p>
              </div>
            </Tabs.Content>)}

            {tabs['users'] && (<Tabs.Content value="users">
              <UserManagementTab />
            </Tabs.Content>)}

            {tabs.system && (<Tabs.Content value="system">
              <SystemSettingsTab />
            </Tabs.Content>)}

            {tabs.branding && (<Tabs.Content value="branding">
              <BrandingSettingsTab />
            </Tabs.Content>)}

            {tabs['printing'] && (
              <Tabs.Content value="printing">
                <PrintingSettingsTab />
              </Tabs.Content>
            )}

            {tabs.notifications && (<Tabs.Content value="notifications">
              <ErrorBoundary section="Notifications">
                <NotificationSettingsTab canAdmin={canAdminNotifications} />
              </ErrorBoundary>
            </Tabs.Content>)}

            {tabs['partners'] && (
              <Tabs.Content value="partners">
                <ErrorBoundary section="Trading partners">
                  <TradingPartnersTab />
                </ErrorBoundary>
              </Tabs.Content>
            )}

            {tabs['sales-departments'] && (
              <Tabs.Content value="sales-departments">
                <ErrorBoundary section="Sales Departments">
                  <SalesDepartmentsTab />
                </ErrorBoundary>
              </Tabs.Content>
            )}

            {tabs['data'] && (<Tabs.Content value="data">
              <DataManagementTab />
            </Tabs.Content>)}

            {tabs.offline && (<Tabs.Content value="offline">
              <OfflineSyncStatusPanel />
            </Tabs.Content>)}

            {tabs['gl-integrity'] && (
              <Tabs.Content value="gl-integrity">
                <GLIntegrityPanel />
              </Tabs.Content>
            )}
          </Tabs.Root>}
        </div>
      </div>
    </Layout>
  );
}
