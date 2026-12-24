import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { Layout, LayoutContent } from '@astryxdesign/core/Layout';
import { DashboardShell } from '@/components/DashboardShell';
import { LoginBackground } from '@/components/LoginBackground';
import { ServerConfigDialog } from '@/components/ServerConfigDialog';
import { WindowTitleBar } from '@/components/WindowTitleBar';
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
import type {
  CartLine,
  HealthResponse,
  LoginResponse,
  TerminalConfig,
} from '@/lib/types';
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
  const [isCheckingServer, setIsCheckingServer] = useState(false);
  const [showSetupWizard, setShowSetupWizard] = useState(false);
  const [activeRoute, setActiveRoute] = useState<WorkspaceRouteId>('tables');
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [pendingNewOrderRequest, setPendingNewOrderRequest] = useState<{
    channel: string;
    nonce: number;
  } | null>(null);
  const [stagedCarts, setStagedCarts] = useState<Record<string, CartLine[]>>({});
  const [stagedNotes, setStagedNotes] = useState<Record<string, string>>({});

  const verifyServerAndSession = useCallback(async (cfgSnapshot: TerminalConfig) => {
    if (!cfgSnapshot.serverUrl) return null;
    setIsCheckingServer(true);
    try {
      let currentCfg = cfgSnapshot;
      let probe = await probeServerUrl(currentCfg.serverUrl);
      // If a saved LAN IP became unreachable (e.g. Wi-Fi disabled), seamlessly fail over to matching loopback hub.
      if (!probe.ok && currentCfg.hubCode) {
        const hubs = await discoverMdnsServers(false);
        const localMatch = hubs.find(
          (h) => h.source === 'loopback' && h.hubCode === currentCfg.hubCode
        );
        if (localMatch) {
          const localProbe = await probeServerUrl(localMatch.url);
          if (localProbe.ok && localProbe.health) {
            currentCfg = await saveTerminalConfig({ serverUrl: localMatch.url });
            setConfig(currentCfg);
            probe = localProbe;
          }
        }
      }
      if (!probe.ok || !probe.health) {
        setHealth(null);
        return null;
      }
      setHealth(probe.health);
      if (probe.health.initialized && currentCfg.authToken) {
        try {
          const me = await rasavaApi.me(currentCfg.serverUrl, currentCfg.authToken);
          setSession(me);
          setActiveRoute(resolveDefaultRoute(me));
        } catch {
          const cleared = await saveTerminalConfig({ authToken: null });
          setConfig(cleared);
        }
      }
      return probe.health;
    } finally {
      setIsCheckingServer(false);
    }
  }, []);

  // Boot: load terminal config, auto-connect only when a single unambiguous hub exists, verify token
  useEffect(() => {
    let active = true;
    const init = async () => {
      let cfg = await getTerminalConfig();
      if (!cfg.serverUrl) {
        const hubs = await discoverMdnsServers(true);
        if (hubs.length === 1) {
          const onlyHub = hubs[0]!;
          cfg = await saveTerminalConfig({
            serverUrl: onlyHub.url,
            hubCode: onlyHub.hubCode,
            outletName: onlyHub.outletName,
          });
        } else {
          // Prompt operator to select which hub to join before showing login when 0 or 2+ hubs are present.
          if (active) {
            setIsServerDialogOpen(true);
          }
        }
      }
      if (!active) return;
      setConfig(cfg);

      if (cfg.serverUrl) {
        await verifyServerAndSession(cfg);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [verifyServerAndSession]);

  // Cold-boot background retry: if server starts slightly after Electron, connect automatically when reachable.
  useEffect(() => {
    if (session || !config?.serverUrl || health !== null) return;
    const timer = setInterval(() => {
      void verifyServerAndSession(config);
    }, 2500);
    return () => clearInterval(timer);
  }, [config, health, session, verifyServerAndSession]);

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

  const wsStatus = useFloorEvents(serverUrl, isAuthenticated);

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
    queryFn: () => rasavaApi.listKots(serverUrl, token, 'ALL'),
    enabled: isAuthenticated,
  });

  const { data: customers = [] } = useQuery({
    queryKey: ['customers', serverUrl],
    queryFn: () => rasavaApi.listCustomers(serverUrl, token),
    enabled: isAuthenticated,
  });

  const { data: printJobs = [] } = useQuery({
    queryKey: ['print-jobs', serverUrl],
    queryFn: () => rasavaApi.listPrintJobs(serverUrl, token),
    enabled: isAuthenticated,
    refetchInterval: 20_000,
  });
  const [isRetryingPrints, setIsRetryingPrints] = useState(false);
  const failedPrintJobs = useMemo(
    () => printJobs.filter((j) => j.status === 'FAILED'),
    [printJobs]
  );

  const handleRetryFailedPrints = useCallback(async () => {
    if (!serverUrl || !token) return;
    setIsRetryingPrints(true);
    try {
      await rasavaApi.retryAllFailedPrintJobs(serverUrl, token);
      await queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
    } finally {
      setIsRetryingPrints(false);
    }
  }, [queryClient, serverUrl, token]);

  const handleDismissFailedPrints = useCallback(async () => {
    if (!serverUrl || !token || failedPrintJobs.length === 0) return;
    await Promise.all(
      failedPrintJobs.map((j) =>
        rasavaApi
          .ackPrintJob(serverUrl, token, j.id, {
            success: true,
            error: 'Dismissed from floor alert',
          })
          .catch(() => undefined)
      )
    );
    await queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
  }, [failedPrintJobs, queryClient, serverUrl, token]);

  const activeOrdersCount = useMemo(
    () => orders.filter((o) => !['CLOSED', 'CANCELLED'].includes(o.status)).length,
    [orders]
  );
  const activeKotsCount = useMemo(
    () => kots.filter((k) => k.kds_status !== 'SERVED').length,
    [kots]
  );

  const handleChangeStagedCart = useCallback(
    (orderKey: string, updater: CartLine[] | ((prev: CartLine[]) => CartLine[])) => {
      setStagedCarts((prev) => {
        const current = prev[orderKey] ?? [];
        const nextList = typeof updater === 'function' ? updater(current) : updater;
        if (nextList.length === 0) {
          const { [orderKey]: _removed, ...rest } = prev;
          return rest;
        }
        return { ...prev, [orderKey]: nextList };
      });
    },
    []
  );

  const handleChangeStagedNote = useCallback((orderKey: string, note: string) => {
    setStagedNotes((prev) => {
      if (!note) {
        const { [orderKey]: _removed, ...rest } = prev;
        return rest;
      }
      return { ...prev, [orderKey]: note };
    });
  }, []);

  const handleMigrateDraftCart = useCallback((targetOrderId: string) => {
    setStagedCarts((prev) => {
      const draft = prev.__draft__;
      if (!draft || draft.length === 0) return prev;
      const { __draft__: _removed, ...rest } = prev;
      return {
        ...rest,
        [targetOrderId]: [...(rest[targetOrderId] ?? []), ...draft],
      };
    });
    setStagedNotes((prev) => {
      const draftNote = prev.__draft__;
      if (!draftNote) return prev;
      const { __draft__: _removed, ...rest } = prev;
      return {
        ...rest,
        [targetOrderId]: rest[targetOrderId] || draftNote,
      };
    });
  }, []);

  if (!config) {
    return (
      <Layout
        height="fill"
        style={{ backgroundColor: 'var(--color-background-muted)' }}
        header={window.rasavaElectron ? <WindowTitleBar surfaceMode="transparent" /> : undefined}
        content={
          <LayoutContent padding={0} isScrollable={false}>
            <Center axis="both" style={{ height: '100%', minHeight: '100%' }}>
              <EmptyState
                icon={<Icon icon={RasavaLogo} size="lg" color="accent" />}
                title="Starting Rasava POS"
                description="Loading terminal configuration and discovering local servers..."
              />
            </Center>
          </LayoutContent>
        }
      />
    );
  }

  const handleDisconnectServer = async () => {
    if (config.serverUrl && session?.token) {
      await rasavaApi.logout(config.serverUrl, session.token).catch(() => undefined);
    }
    const cleared = await saveTerminalConfig({
      serverUrl: '',
      hubCode: '',
      outletName: '',
      authToken: null,
    });
    setConfig(cleared);
    setHealth(null);
    setSession(null);
    setStagedCarts({});
    setStagedNotes({});
    setShowSetupWizard(false);
    queryClient.clear();
  };

  const handleServerConnected = async (info: { serverUrl: string; health: HealthResponse }) => {
    const normCurrent = config.serverUrl.replace(/\/+$/, '');
    const normNext = info.serverUrl.replace(/\/+$/, '');
    const sameHub =
      normCurrent === normNext &&
      (!config.hubCode || !info.health.hub_code || config.hubCode === info.health.hub_code);

    if (sameHub && info.health.initialized) {
      const updated = await saveTerminalConfig({
        serverUrl: info.serverUrl,
        hubCode: info.health.hub_code ?? config.hubCode,
      });
      setConfig(updated);
      setHealth(info.health);
      setShowSetupWizard(false);
      return;
    }

    const updated = await saveTerminalConfig({
      serverUrl: info.serverUrl,
      hubCode: info.health.hub_code ?? '',
      authToken: null,
    });
    setConfig(updated);
    setHealth(info.health);
    setSession(null);
    setStagedCarts({});
    setStagedNotes({});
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
        <LoginBackground>
          <Layout
            height="fill"
            style={{ background: 'transparent' }}
            header={
              window.rasavaElectron ? (
                <WindowTitleBar surfaceMode="transparent" />
              ) : undefined
            }
            content={
              <LayoutContent padding={0} isScrollable={false}>
                {showSetupWizard ? (
                  <SetupWizardPage
                    config={config}
                    onBack={() => setShowSetupWizard(false)}
                    onInitialized={(s) => void handleLoggedIn(s)}
                  />
                ) : (
                  <LoginPage
                    config={config}
                    health={health}
                    isCheckingServer={isCheckingServer}
                    onRetryConnect={() => void verifyServerAndSession(config)}
                    onOpenServerConfig={() => setIsServerDialogOpen(true)}
                    onOpenSetupWizard={() => setShowSetupWizard(true)}
                    onLoggedIn={(s) => void handleLoggedIn(s)}
                  />
                )}
              </LayoutContent>
            }
          />
        </LoginBackground>
      ) : (
        <DashboardShell
          config={config}
          session={session}
          outlet={outlet}
          wsStatus={wsStatus}
          activeRoute={activeRoute}
          activeOrdersCount={activeOrdersCount}
          activeKotsCount={activeKotsCount}
          failedPrintJobsCount={failedPrintJobs.length}
          isRetryingPrints={isRetryingPrints}
          onRetryFailedPrints={() => void handleRetryFailedPrints()}
          onDismissFailedPrints={() => void handleDismissFailedPrints()}
          onSelectRoute={(r, channel) => {
            setActiveRoute(r);
            if (r === 'pos' && channel) {
              setPendingNewOrderRequest({ channel, nonce: Date.now() });
            }
          }}
          onOpenServerConfig={() => setIsServerDialogOpen(true)}
          onSessionChanged={(next) => {
            void saveTerminalConfig({ authToken: next.token }).then(setConfig);
            setSession(next);
          }}
          onLoggedOut={() => {
            void saveTerminalConfig({ authToken: null }).then(setConfig);
            setSession(null);
            setStagedCarts({});
            setStagedNotes({});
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
              tables={tables}
              customers={customers}
              selectedOrderId={selectedOrderId}
              onSelectOrderId={(id) => setSelectedOrderId(id)}
              orders={orders}
              menu={menu}
              stagedCarts={stagedCarts}
              stagedNotes={stagedNotes}
              onChangeStagedCart={handleChangeStagedCart}
              onChangeStagedNote={handleChangeStagedNote}
              onMigrateDraftCart={handleMigrateDraftCart}
              pendingNewOrderRequest={pendingNewOrderRequest}
              onConsumeNewOrderRequest={() => setPendingNewOrderRequest(null)}
              onNavigateTables={() => setActiveRoute('tables')}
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
              key="reservations"
              serverUrl={serverUrl}
              session={session}
              tables={tables}
              mode="reservations"
            />
          )}
          {activeRoute === 'waitlist' && (
            <ReservationsPage
              key="waitlist"
              serverUrl={serverUrl}
              session={session}
              tables={tables}
              mode="waitlist"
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
        isCurrentHubOnline={Boolean(health)}
        onClose={() => setIsServerDialogOpen(false)}
        onConnected={(info) => void handleServerConnected(info)}
        onDisconnect={() => handleDisconnectServer()}
      />
    </>
  );
}
