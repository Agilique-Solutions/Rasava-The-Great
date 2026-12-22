import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { DashboardShell } from '@/components/DashboardShell';
import { ServerConfigDialog } from '@/components/ServerConfigDialog';
import { RasavaLogo } from '@/icons';
import {
  discoverMdnsServers,
  getTerminalConfig,
  probeServerUrl,
  rasavaApi,
  saveTerminalConfig,
} from '@/lib/api';
import {
  hasAnyPermission,
  resolveDefaultRoute,
  type WorkspaceRouteId,
} from '@/lib/permissions';
import type { HealthResponse, LoginResponse, TerminalConfig } from '@/lib/types';
import { useFloorEvents } from '@/lib/ws';
import { CustomersPage } from '@/pages/CustomersPage';
import { LoginPage } from '@/pages/LoginPage';
import { MenuPage } from '@/pages/MenuPage';
import { OrdersBillingPage } from '@/pages/OrdersBillingPage';
import { ReportsPage } from '@/pages/ReportsPage';
import { ReservationsPage } from '@/pages/ReservationsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { SetupWizardPage } from '@/pages/SetupWizardPage';
import {
  KdsWorkspace,
  PosCartWorkspace,
  TablesWorkspace,
} from '@/pages/Workspaces';

export function App() {
  const queryClient = useQueryClient();
  const [config, setConfig] = useState<TerminalConfig | null>(null);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [session, setSession] = useState<LoginResponse | null>(null);
  const [isServerDialogOpen, setIsServerDialogOpen] = useState(false);
  const [showSetupWizard, setShowSetupWizard] = useState(false);
  const [activeRoute, setActiveRoute] = useState<WorkspaceRouteId>('tables');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);

  // Boot: load terminal config, probe server (or auto-pick single mDNS hub), verify saved token
  useEffect(() => {
    let active = true;
    const init = async () => {
      let cfg = await getTerminalConfig();
      if (!cfg.serverUrl) {
        const hubs = await discoverMdnsServers(true);
        const first = hubs[0];
        if (first) {
          cfg = await saveTerminalConfig({
            serverUrl: first.url,
            hubCode: first.hubCode,
            outletName: first.outletName,
          });
        }
      }
      if (!active) return;
      setConfig(cfg);

      if (cfg.serverUrl) {
        const probe = await probeServerUrl(cfg.serverUrl);
        if (!active) return;
        if (probe.ok && probe.health) {
          setHealth(probe.health);
          if (probe.health.initialized && cfg.authToken) {
            try {
              const me = await rasavaApi.me(cfg.serverUrl, cfg.authToken);
              if (active) {
                setSession(me);
                setActiveRoute(resolveDefaultRoute(me));
              }
            } catch {
              await saveTerminalConfig({ authToken: null });
              if (active) setConfig((c) => (c ? { ...c, authToken: null } : c));
            }
          }
        }
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const bridge = window.rasavaElectron;
    if (!bridge) return;
    const unsubSettings = bridge.onOpenSettings(() => {
      if (hasAnyPermission(session, ['settings.manage', 'staff.manage'])) {
        setActiveRoute('settings');
      }
    });
    const unsubHub = bridge.onOpenServerConfig(() => {
      setIsServerDialogOpen(true);
    });
    return () => {
      unsubSettings();
      unsubHub();
    };
  }, [session]);

  const serverUrl = config?.serverUrl ?? '';
  const token = session?.token ?? '';
  const isAuthenticated = Boolean(config?.serverUrl && session);

  useFloorEvents(serverUrl, isAuthenticated);

  const { data: outlet } = useQuery({
    queryKey: ['settings', serverUrl],
    queryFn: () => rasavaApi.getSettings(serverUrl, token),
    enabled: isAuthenticated,
  });

  const { data: tables = [] } = useQuery({
    queryKey: ['tables', serverUrl],
    queryFn: () => rasavaApi.listTables(serverUrl, token),
    enabled: isAuthenticated,
  });

  const { data: menu = [] } = useQuery({
    queryKey: ['menu', serverUrl],
    queryFn: () => rasavaApi.listMenu(serverUrl, token),
    enabled: isAuthenticated,
  });

  const { data: orders = [] } = useQuery({
    queryKey: ['orders', serverUrl],
    queryFn: () => rasavaApi.listOrders(serverUrl, token),
    enabled: isAuthenticated,
  });

  const { data: kots = [] } = useQuery({
    queryKey: ['kots', serverUrl],
    queryFn: () => rasavaApi.listKots(serverUrl, token),
    enabled: isAuthenticated,
  });

  const activeOrdersCount = useMemo(
    () => orders.filter((o) => !['CLOSED', 'CANCELLED'].includes(o.status)).length,
    [orders]
  );
  const activeKotsCount = useMemo(
    () => kots.filter((k) => k.kds_status !== 'SERVED').length,
    [kots]
  );

  if (!config) {
    return (
      <Center axis="both" style={{ minHeight: '100vh' }}>
        <EmptyState
          icon={<Icon icon={RasavaLogo} size="lg" color="accent" />}
          title="Starting Rasava POS"
          description="Loading terminal configuration and discovering local servers..."
        />
      </Center>
    );
  }

  const handleServerConnected = async (info: { serverUrl: string; health: HealthResponse }) => {
    const updated = await saveTerminalConfig({
      serverUrl: info.serverUrl,
      hubCode: info.health.hub_code ?? '',
      authToken: null,
    });
    setConfig(updated);
    setHealth(info.health);
    setSession(null);
    setShowSetupWizard(!info.health.initialized);
    queryClient.clear();
  };

  const handleLoggedIn = async (nextSession: LoginResponse) => {
    const updated = await saveTerminalConfig({ authToken: nextSession.token });
    setConfig(updated);
    setSession(nextSession);
    setShowSetupWizard(false);
    setActiveRoute(resolveDefaultRoute(nextSession));
    const probe = await probeServerUrl(updated.serverUrl);
    if (probe.ok && probe.health) setHealth(probe.health);
  };

  return (
    <>
      {!session ? (
        showSetupWizard ? (
          <SetupWizardPage
            config={config}
            onBack={() => setShowSetupWizard(false)}
            onInitialized={(s) => void handleLoggedIn(s)}
          />
        ) : (
          <LoginPage
            config={config}
            health={health}
            onOpenServerConfig={() => setIsServerDialogOpen(true)}
            onOpenSetupWizard={() => setShowSetupWizard(true)}
            onLoggedIn={(s) => void handleLoggedIn(s)}
          />
        )
      ) : (
        <DashboardShell
          config={config}
          session={session}
          outlet={outlet}
          activeRoute={activeRoute}
          activeOrdersCount={activeOrdersCount}
          activeKotsCount={activeKotsCount}
          onSelectRoute={(r) => setActiveRoute(r)}
          onOpenServerConfig={() => setIsServerDialogOpen(true)}
          onSessionChanged={(next) => {
            void saveTerminalConfig({ authToken: next.token }).then(setConfig);
            setSession(next);
          }}
          onLoggedOut={() => {
            void saveTerminalConfig({ authToken: null }).then(setConfig);
            setSession(null);
          }}
        >
          {activeRoute === 'tables' && (
            <TablesWorkspace
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
              tables={tables}
              onNavigatePosOrder={(orderId) => {
                setSelectedOrderId(orderId);
                setActiveRoute('pos');
              }}
              onNavigateOrderBilling={(orderId) => {
                setSelectedOrderId(orderId);
                setActiveRoute('orders');
              }}
            />
          )}
          {activeRoute === 'pos' && (
            <PosCartWorkspace
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
              selectedOrderId={selectedOrderId}
              onSelectOrderId={(id) => setSelectedOrderId(id)}
              orders={orders}
              menu={menu}
              onNavigateOrderBilling={(orderId) => {
                setSelectedOrderId(orderId);
                setActiveRoute('orders');
              }}
            />
          )}
          {activeRoute === 'kots' && (
            <KdsWorkspace
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
              kots={kots}
            />
          )}
          {activeRoute === 'orders' && (
            <OrdersBillingPage
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
              orders={orders}
              selectedOrderId={selectedOrderId}
              onSelectOrderId={(id) => setSelectedOrderId(id)}
              onOpenOrderInPos={(orderId) => {
                setSelectedOrderId(orderId);
                setActiveRoute('pos');
              }}
              onNewOrderInPos={() => setActiveRoute('pos')}
            />
          )}
          {activeRoute === 'menu' && (
            <MenuPage
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
              menu={menu}
            />
          )}
          {activeRoute === 'customers' && (
            <CustomersPage
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
            />
          )}
          {activeRoute === 'reservations' && (
            <ReservationsPage
              serverUrl={serverUrl}
              session={session}
              tables={tables}
            />
          )}
          {activeRoute === 'reports' && (
            <ReportsPage
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
            />
          )}
          {activeRoute === 'settings' && (
            <SettingsPage
              serverUrl={serverUrl}
              session={session}
              outlet={outlet}
            />
          )}
        </DashboardShell>
      )}

      <ServerConfigDialog
        isOpen={isServerDialogOpen}
        currentServerUrl={config.serverUrl}
        onClose={() => setIsServerDialogOpen(false)}
        onConnected={(info) => void handleServerConnected(info)}
      />
    </>
  );
}
