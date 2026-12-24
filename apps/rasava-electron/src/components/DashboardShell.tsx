import { useState, type ComponentType, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AppShell } from '@astryxdesign/core/AppShell';
import { Avatar } from '@astryxdesign/core/Avatar';
import { Badge } from '@astryxdesign/core/Badge';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import {
  DropdownMenu,
  DropdownMenuDivider,
  DropdownMenuItem,
} from '@astryxdesign/core/DropdownMenu';
import { Icon } from '@astryxdesign/core/Icon';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutFooter,
  VStack,
} from '@astryxdesign/core/Layout';
import {
  SideNav,
  SideNavItem,
  SideNavSection,
  useSideNavCollapse,
  useSideNavRenderMode,
} from '@astryxdesign/core/SideNav';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  BarChart3,
  BookOpenText,
  CalendarClock,
  ClipboardList,
  Clock,
  Flame,
  KeyRound,
  LogOut,
  Moon,
  Plus,
  Server,
  Settings,
  ShoppingBag,
  Sun,
  Truck,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { WindowTitleBar } from '@/components/WindowTitleBar';
import { rasavaApi } from '@/lib/api';
import { useThemeMode } from '@/lib/theme';
import {
  hasAnyPermission,
  hasPermission,
  NAV_GROUP_LABELS,
  ROUTE_MANIFEST,
  type NavGroupId,
  type WorkspaceRouteId,
} from '@/lib/permissions';
import type {
  LoginResponse,
  OutletSettingsDto,
  TerminalConfig,
  WsConnectionStatus,
} from '@/lib/types';

const ROUTE_ICONS: Record<WorkspaceRouteId, ComponentType<{ className?: string }>> = {
  tables: UtensilsCrossed,
  pos: ShoppingBag,
  orders: ClipboardList,
  kots: Flame,
  customers: Users,
  reservations: CalendarClock,
  waitlist: Clock,
  menu: BookOpenText,
  reports: BarChart3,
  settings: Settings,
};

export interface DashboardShellProps {
  config: TerminalConfig;
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  wsStatus?: WsConnectionStatus;
  activeRoute: WorkspaceRouteId;
  activeOrdersCount: number;
  activeKotsCount: number;
  failedPrintJobsCount?: number;
  onRetryFailedPrints?: () => void;
  onDismissFailedPrints?: () => void;
  isRetryingPrints?: boolean;
  onSelectRoute: (route: WorkspaceRouteId, channel?: string) => void;
  onOpenServerConfig: () => void;
  onSessionChanged: (next: LoginResponse) => void;
  onLoggedOut: () => void;
  children: ReactNode;
}

function SideNavCreateMenu({
  session,
  outlet,
  onSelectRoute,
}: {
  session: LoginResponse;
  outlet?: OutletSettingsDto;
  onSelectRoute: (route: WorkspaceRouteId, channel?: string) => void;
}) {
  const { isCollapsed } = useSideNavCollapse();
  if (!hasPermission(session, 'pos.order')) {
    return null;
  }

  const counterChannels = (outlet?.channels ?? [])
    .filter((c) => c.is_active && !c.requires_table)
    .sort((a, b) => a.display_order - b.display_order);

  return (
    <DropdownMenu
      placement={isCollapsed ? 'end' : 'below'}
      alignment="start"
      menuWidth={210}
      renderTrigger={(triggerProps) => (
        <Button
          label="New Order"
          icon={<Icon icon={Plus} size="sm" />}
          variant="primary"
          isIconOnly={isCollapsed}
          width={isCollapsed ? undefined : '100%'}
          {...triggerProps}
        />
      )}
    >
      {counterChannels.map((ch) => (
        <DropdownMenuItem
          key={ch.code}
          icon={ch.requires_address ? Truck : ShoppingBag}
          label={`New ${ch.label}`}
          onClick={() => onSelectRoute('pos', ch.code)}
        />
      ))}
      {counterChannels.length > 0 && <DropdownMenuDivider />}
      <DropdownMenuItem
        icon={UtensilsCrossed}
        label="New Dine-In (Tables)"
        onClick={() => onSelectRoute('tables')}
      />
    </DropdownMenu>
  );
}

function SideNavUserMenu({
  config,
  session,
  activeRoute,
  onSelectRoute,
  onOpenServerConfig,
  onSessionChanged,
  onLoggedOut,
}: {
  config: TerminalConfig;
  session: LoginResponse;
  activeRoute: WorkspaceRouteId;
  onSelectRoute: (route: WorkspaceRouteId) => void;
  onOpenServerConfig: () => void;
  onSessionChanged: (next: LoginResponse) => void;
  onLoggedOut: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { mode, toggleMode } = useThemeMode();
  const renderMode = useSideNavRenderMode();
  const { isCollapsed } = useSideNavCollapse();

  const [isPinDialogOpen, setIsPinDialogOpen] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const pinMutation = useMutation({
    mutationFn: (pin: string) =>
      rasavaApi.pinSwitch(config.serverUrl, {
        pin,
        device_id: config.deviceId,
      }),
    onSuccess: (nextSession) => {
      onSessionChanged(nextSession);
      void queryClient.invalidateQueries();
      setIsPinDialogOpen(false);
      setPinInput('');
      setPinError(null);
      toast({
        body: `Switched operator to ${nextSession.name} (${nextSession.role_name})`,
      });
    },
    onError: (err) => {
      setPinError(err instanceof Error ? err.message : 'Invalid staff PIN.');
    },
  });

  const placement =
    renderMode === 'topbar'
      ? 'below'
      : renderMode === 'default' && isCollapsed
        ? 'end'
        : 'above';
  const alignment =
    renderMode === 'topbar' || (renderMode === 'default' && isCollapsed) ? 'end' : 'start';

  const canOpenSettings = hasAnyPermission(session, ['settings.manage', 'staff.manage']);

  return (
    <>
      <DropdownMenu
        placement={placement}
        alignment={alignment}
        menuWidth={268}
        renderTrigger={(triggerProps) => (
          <Avatar name={session.name} size={28} shape="circle" {...triggerProps} />
        )}
        header={
          <HStack gap={3} vAlign="center" paddingInline={2} paddingBlock={1.5}>
            <Avatar name={session.name} size={40} shape="circle" />
            <VStack gap={0.5} style={{ minWidth: 0, flex: 1 }}>
              <HStack gap={1.5} vAlign="center">
                <Text type="body" weight="semibold" maxLines={1}>
                  {session.name}
                </Text>
                <Badge label={session.role_name} variant="info" />
              </HStack>
              <Text type="label" color="secondary" maxLines={1}>
                @{session.username} · {config.hubCode || 'LAN Hub'}
              </Text>
            </VStack>
          </HStack>
        }
      >
        <DropdownMenuDivider />
        <DropdownMenuItem
          icon={KeyRound}
          label="Switch Staff (PIN)"
          onClick={() => {
            setPinInput('');
            setPinError(null);
            setIsPinDialogOpen(true);
          }}
        />
        <DropdownMenuItem
          icon={Server}
          label="Hub Connection"
          onClick={onOpenServerConfig}
        />
        <DropdownMenuItem
          icon={mode === 'dark' ? Sun : Moon}
          label={mode === 'dark' ? 'Light Mode' : 'Dark Mode'}
          onClick={toggleMode}
        />
        {canOpenSettings && (
          <DropdownMenuItem
            icon={Settings}
            label="Settings"
            isDisabled={activeRoute === 'settings'}
            onClick={() => onSelectRoute('settings')}
          />
        )}
        <DropdownMenuDivider />
        <DropdownMenuItem
          icon={LogOut}
          label="Logout"
          variant="destructive"
          onClick={() => {
            void rasavaApi
              .logout(config.serverUrl, session.token)
              .catch(() => undefined)
              .finally(() => {
                queryClient.clear();
                onLoggedOut();
              });
          }}
        />
      </DropdownMenu>

      <Dialog
        isOpen={isPinDialogOpen}
        onOpenChange={(open) => {
          if (!open) {
            setIsPinDialogOpen(false);
            setPinError(null);
          }
        }}
        purpose="form"
        width={380}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (pinInput.trim().length >= 4 && !pinMutation.isPending) {
              pinMutation.mutate(pinInput.trim());
            }
          }}
        >
          <Layout height="auto">
            <DialogHeader
              title="Switch Active Staff (PIN)"
              subtitle="Attribute orders, bills, and RBAC permissions to your staff account."
              onOpenChange={(open) => !open && setIsPinDialogOpen(false)}
              hasDivider
            />
            <LayoutContent padding={4}>
              <TextInput
                label="Staff PIN (4–6 digits)"
                type="password"
                placeholder="Enter staff PIN"
                value={pinInput}
                onChange={(v) => {
                  setPinInput(v.replace(/\D+/g, '').slice(0, 6));
                  setPinError(null);
                }}
                status={pinError ? { type: 'error', message: pinError } : undefined}
                autoComplete="one-time-code"
                width="100%"
              />
            </LayoutContent>
            <LayoutFooter padding={4} hasDivider>
              <HStack justify="end" gap={2} width="100%">
                <Button
                  label="Cancel"
                  variant="ghost"
                  size="sm"
                  onClick={() => setIsPinDialogOpen(false)}
                />
                <Button
                  label="Switch Operator"
                  variant="primary"
                  size="sm"
                  type="submit"
                  isLoading={pinMutation.isPending}
                  isDisabled={pinInput.trim().length < 4}
                />
              </HStack>
            </LayoutFooter>
          </Layout>
        </form>
      </Dialog>
    </>
  );
}

export function DashboardShell({
  config,
  session,
  outlet,
  wsStatus = 'disconnected',
  activeRoute,
  activeOrdersCount,
  activeKotsCount,
  failedPrintJobsCount = 0,
  onRetryFailedPrints,
  onDismissFailedPrints,
  isRetryingPrints = false,
  onSelectRoute,
  onOpenServerConfig,
  onSessionChanged,
  onLoggedOut,
  children,
}: DashboardShellProps) {
  const groups: Array<Exclude<NavGroupId, 'system'>> = ['floor', 'guests', 'backoffice'];

  const badgeById: Partial<Record<WorkspaceRouteId, ReactNode>> = {
    orders:
      activeOrdersCount > 0 ? (
        <Badge label={String(activeOrdersCount)} variant="neutral" />
      ) : undefined,
    kots:
      activeKotsCount > 0 ? (
        <Badge label={String(activeKotsCount)} variant="warning" />
      ) : undefined,
  };

  return (
    <AppShell
      variant="elevated"
      contentPadding={0}
      height="fill"
      topNav={
        window.rasavaElectron ? <WindowTitleBar surfaceMode="transparent" /> : undefined
      }
      banner={
        wsStatus === 'disconnected' || failedPrintJobsCount > 0 ? (
          <VStack gap={0} width="100%">
            {wsStatus === 'disconnected' && (
              <Banner
                status="warning"
                container="section"
                title="Live connection to Rasava Hub interrupted"
                description={`Reconnecting to ${config.serverUrl}. Live table, order, and KDS updates will resume automatically.`}
                endContent={
                  <Button
                    label="Switch Hub"
                    variant="ghost"
                    size="sm"
                    onClick={onOpenServerConfig}
                  />
                }
              />
            )}
            {failedPrintJobsCount > 0 && (
              <Banner
                status="error"
                container="section"
                title={`${failedPrintJobsCount} kitchen/bill print ${failedPrintJobsCount === 1 ? 'job' : 'jobs'} failed`}
                description="Check thermal printer power/LAN connection and retry queued tickets."
                endContent={
                  <HStack gap={1.5}>
                    {onDismissFailedPrints && (
                      <Button
                        label="Dismiss"
                        variant="ghost"
                        size="sm"
                        onClick={onDismissFailedPrints}
                      />
                    )}
                    {onRetryFailedPrints && (
                      <Button
                        label="Retry All"
                        variant="secondary"
                        size="sm"
                        isLoading={isRetryingPrints}
                        onClick={onRetryFailedPrints}
                      />
                    )}
                  </HStack>
                }
              />
            )}
          </VStack>
        ) : undefined
      }
      sideNav={
        <SideNav
          collapsible={{ defaultIsCollapsed: false }}
          topContent={
            <SideNavCreateMenu
              session={session}
              outlet={outlet}
              onSelectRoute={onSelectRoute}
            />
          }
          footerIcons={
            <SideNavUserMenu
              config={config}
              session={session}
              activeRoute={activeRoute}
              onSelectRoute={(r) => onSelectRoute(r)}
              onOpenServerConfig={onOpenServerConfig}
              onSessionChanged={onSessionChanged}
              onLoggedOut={onLoggedOut}
            />
          }
        >
          {groups.map((group) => {
            const visible = ROUTE_MANIFEST.filter(
              (item) =>
                item.group === group &&
                item.showInSidebar !== false &&
                hasAnyPermission(session, item.requiredAnyPermissions)
            );
            if (visible.length === 0) return null;
            return (
              <SideNavSection key={group} title={NAV_GROUP_LABELS[group]}>
                {visible.map((item) => (
                  <SideNavItem
                    key={item.id}
                    label={item.title}
                    icon={ROUTE_ICONS[item.id]}
                    isSelected={activeRoute === item.id}
                    endContent={badgeById[item.id]}
                    onClick={() => onSelectRoute(item.id)}
                  />
                ))}
              </SideNavSection>
            );
          })}
        </SideNav>
      }
    >
      {children}
    </AppShell>
  );
}
