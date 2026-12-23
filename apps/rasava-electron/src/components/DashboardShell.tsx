import { useEffect, useState, type ComponentType, type ReactNode } from 'react';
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
import { IconButton } from '@astryxdesign/core/IconButton';
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutFooter,
  VStack,
} from '@astryxdesign/core/Layout';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import {
  SideNav,
  SideNavHeading,
  SideNavItem,
  SideNavSection,
  useSideNavCollapse,
  useSideNavRenderMode,
} from '@astryxdesign/core/SideNav';
import { Heading, Text } from '@astryxdesign/core/Text';
import { StatusDot } from '@astryxdesign/core/StatusDot';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import {
  BarChart3,
  BookOpenText,
  CalendarClock,
  ClipboardList,
  Flame,
  KeyRound,
  LogOut,
  Maximize2,
  Minimize2,
  Plus,
  Server,
  Settings,
  ShoppingBag,
  Truck,
  Users,
  UtensilsCrossed,
} from 'lucide-react';
import { RasavaLogo } from '@/icons';
import {
  DashboardToolbar,
  DashboardToolbarProvider,
} from '@/components/dashboard/DashboardToolbarContext';
import { rasavaApi } from '@/lib/api';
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
  kots: Flame,
  orders: ClipboardList,
  menu: BookOpenText,
  customers: Users,
  reservations: CalendarClock,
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
  onSelectRoute: (route: WorkspaceRouteId, channel?: string) => void;
  onOpenServerConfig: () => void;
  onSessionChanged: (next: LoginResponse) => void;
  onLoggedOut: () => void;
  toolbarEndContent?: ReactNode;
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
  onSelectRoute,
  onOpenServerConfig,
  onSessionChanged,
  onLoggedOut,
}: {
  config: TerminalConfig;
  session: LoginResponse;
  onSelectRoute: (route: WorkspaceRouteId) => void;
  onOpenServerConfig: () => void;
  onSessionChanged: (next: LoginResponse) => void;
  onLoggedOut: () => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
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
        {canOpenSettings && (
          <DropdownMenuItem
            icon={Settings}
            label="Settings"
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
  onSelectRoute,
  onOpenServerConfig,
  onSessionChanged,
  onLoggedOut,
  toolbarEndContent,
  children,
}: DashboardShellProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const bridge = window.rasavaElectron;
    if (!bridge) return;
    void bridge.getWindowState().then((st) => setIsFullscreen(st.isFullScreen));
    return bridge.onWindowStateChanged((st) => setIsFullscreen(st.isFullScreen));
  }, []);

  const groups: NavGroupId[] = ['floor', 'operations', 'admin'];
  const activeMeta = ROUTE_MANIFEST.find((r) => r.id === activeRoute);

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
    <DashboardToolbarProvider>
      <AppShell
        variant="elevated"
        contentPadding={0}
        height="fill"
        sideNav={
          <SideNav
            collapsible={{ defaultIsCollapsed: false }}
            header={
              <SideNavHeading
                icon={
                  <NavIcon
                    icon={<Icon icon={RasavaLogo} size="md" />}
                    style={{ width: 32, height: 32 }}
                  />
                }
                heading={outlet?.name || 'Rasava'}
                subheading={outlet ? `${outlet.country_code} · ${outlet.currency_code}` : 'POS Terminal'}
                headingHref="#tables"
                as={({ href, className, style, children: linkChildren }) => (
                  <a
                    href={href}
                    className={className}
                    style={style}
                    onClick={(e) => {
                      e.preventDefault();
                      onSelectRoute('tables');
                    }}
                  >
                    {linkChildren}
                  </a>
                )}
              />
            }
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
                  item.group === group && hasAnyPermission(session, item.requiredAnyPermissions)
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
        <Layout
          height="fill"
          header={
            <DashboardToolbar
              fallbackTitle={activeMeta?.title ?? 'Workspace'}
              trailingExtra={
                <HStack gap={1.5} vAlign="center">
                  {toolbarEndContent}
                  <Button
                    label={
                      wsStatus === 'connected'
                        ? config.hubCode || 'LAN Hub'
                        : wsStatus === 'connecting'
                          ? 'Connecting...'
                          : 'Hub Offline'
                    }
                    variant="ghost"
                    size="sm"
                    icon={
                      <StatusDot
                        variant={
                          wsStatus === 'connected'
                            ? 'success'
                            : wsStatus === 'connecting'
                              ? 'warning'
                              : 'error'
                        }
                        label="Hub connection status"
                      />
                    }
                    onClick={onOpenServerConfig}
                  />
                  {window.rasavaElectron && (
                    <IconButton
                      icon={<Icon icon={isFullscreen ? Minimize2 : Maximize2} size="sm" />}
                      label={isFullscreen ? 'Exit Fullscreen (F11)' : 'Fullscreen POS Mode (F11)'}
                      variant="ghost"
                      size="sm"
                      onClick={() => void window.rasavaElectron?.toggleFullscreen()}
                    />
                  )}
                </HStack>
              }
            />
          }
          content={
            <LayoutContent padding={0} isScrollable={false}>
              <Layout height="fill">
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
                <LayoutContent padding={0} isScrollable={false}>
                  {children}
                </LayoutContent>
              </Layout>
            </LayoutContent>
          }
        />
      </AppShell>
    </DashboardToolbarProvider>
  );
}
