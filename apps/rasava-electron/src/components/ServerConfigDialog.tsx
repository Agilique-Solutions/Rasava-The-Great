import { useEffect, useState } from 'react';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, Layout, LayoutContent, LayoutFooter, VStack } from '@astryxdesign/core/Layout';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useToast } from '@astryxdesign/core/Toast';
import { RefreshCw, Server, Wifi, WifiOff } from 'lucide-react';
import { discoverMdnsServers, probeServerUrl } from '@/lib/api';
import type { DiscoveredHub, HealthResponse } from '@/lib/types';

export interface ServerConfigDialogProps {
  isOpen: boolean;
  currentServerUrl: string;
  isCurrentHubOnline?: boolean;
  onClose: () => void;
  onConnected: (info: { serverUrl: string; health: HealthResponse }) => void;
  onDisconnect?: () => void | Promise<void>;
}

export function ServerConfigDialog({
  isOpen,
  currentServerUrl,
  isCurrentHubOnline = false,
  onClose,
  onConnected,
  onDisconnect,
}: ServerConfigDialogProps) {
  const toast = useToast();
  const [manualUrl, setManualUrl] = useState(currentServerUrl || 'http://127.0.0.1:8443');
  const [hubs, setHubs] = useState<DiscoveredHub[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isProbing, setIsProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    setManualUrl(currentServerUrl || 'http://127.0.0.1:8443');
    setProbeError(null);
  }, [currentServerUrl, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;

    const refresh = async (rescan: boolean) => {
      setIsScanning(true);
      try {
        const list = await discoverMdnsServers(rescan);
        if (active) setHubs(list);
      } finally {
        if (active) setIsScanning(false);
      }
    };

    void refresh(true);
    const unsub = window.rasavaElectron?.onMdnsUpdated((list) => {
      if (active) setHubs(list);
    });

    return () => {
      active = false;
      unsub?.();
    };
  }, [isOpen]);

  const connectToUrl = async (targetUrl: string) => {
    setProbeError(null);
    setIsProbing(true);
    try {
      const result = await probeServerUrl(targetUrl);
      if (!result.ok || !result.health || !result.url) {
        setProbeError(result.error || 'Unable to reach Rasava Local Server.');
        return;
      }
      toast({
        body: `Connected to ${result.health.hub_code ?? result.url}`,
      });
      onConnected({ serverUrl: result.url, health: result.health });
      onClose();
    } finally {
      setIsProbing(false);
    }
  };

  const hasConfiguredServer = Boolean(currentServerUrl.trim());
  const normalizedCurrent = currentServerUrl.trim().replace(/\/+$/, '');
  const hasOnlineCurrentInList =
    hasConfiguredServer &&
    isCurrentHubOnline &&
    hubs.some((h) => h.url.replace(/\/+$/, '') === normalizedCurrent);

  const handleDisconnect = async () => {
    if (!onDisconnect) return;
    await onDisconnect();
    setProbeError(null);
    toast({ body: 'Disconnected from Rasava Hub' });
  };

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={520}
    >
      <Layout height="auto">
        <DialogHeader
          title="Connect to Rasava Local Server"
          subtitle="Select a local or LAN Rasava Hub, or enter a server address."
          onOpenChange={(open) => !open && onClose()}
          hasDivider
        />
        <LayoutContent padding={4}>
          <VStack gap={4} width="100%">
            <HStack justify="between" vAlign="center" width="100%">
              <HStack gap={2} vAlign="center">
                <Icon icon={Wifi} size="sm" />
                <Text type="body" weight="semibold">
                  Discovered Hubs (This Device & LAN)
                </Text>
              </HStack>
              <Button
                label="Rescan"
                variant="ghost"
                size="sm"
                icon={<Icon icon={RefreshCw} size="sm" />}
                isLoading={isScanning}
                onClick={async () => {
                  setIsScanning(true);
                  try {
                    const list = await discoverMdnsServers(true);
                    setHubs(list);
                  } finally {
                    setIsScanning(false);
                  }
                }}
              />
            </HStack>

            {hubs.length === 0 ? (
              <Card variant="muted" padding={4} elevation="none" width="100%">
                <EmptyState
                  icon={<Icon icon={Server} size="md" />}
                  title="No Rasava hubs discovered yet"
                  description="Start rasava-local-server on this device or on your LAN, then Rescan or enter the URL below."
                />
              </Card>
            ) : (
              <VStack gap={2} width="100%">
                {hubs.map((hub) => {
                  const isCurrent =
                    currentServerUrl.replace(/\/+$/, '') === hub.url.replace(/\/+$/, '');
                  return (
                    <Card
                      key={hub.instanceName}
                      variant="muted"
                      padding={3}
                      elevation="none"
                      width="100%"
                    >
                      <HStack justify="between" vAlign="center" gap={3} width="100%">
                        <VStack gap={0.5} style={{ minWidth: 0, flex: 1 }}>
                          <HStack gap={2} vAlign="center">
                            <Text type="body" weight="semibold">
                              {hub.outletName || hub.hubCode}
                            </Text>
                            {hub.source === 'loopback' ? (
                              <Badge label="This Device" variant="success" />
                            ) : (
                              <Badge label="LAN · mDNS" variant="info" />
                            )}
                            <Badge label={hub.hubCode} variant="info" />
                            {hub.initialized === false && (
                              <Badge label="Needs Setup" variant="warning" />
                            )}
                            {isCurrent && <Badge label="Active" variant="success" />}
                          </HStack>
                          <Text type="label" color="secondary">
                            {hub.url} · API v{hub.apiVersion || '?'}
                          </Text>
                        </VStack>
                        {isCurrent && isCurrentHubOnline ? (
                          onDisconnect ? (
                            <Button
                              label="Disconnect"
                              variant="secondary"
                              size="sm"
                              icon={<Icon icon={WifiOff} size="sm" />}
                              onClick={() => void handleDisconnect()}
                            />
                          ) : (
                            <Button
                              label="Connected"
                              variant="secondary"
                              size="sm"
                              isDisabled
                            />
                          )
                        ) : (
                          <Button
                            label="Connect"
                            variant={isCurrent ? 'secondary' : 'primary'}
                            size="sm"
                            isLoading={isProbing}
                            onClick={() => void connectToUrl(hub.url)}
                          />
                        )}
                      </HStack>
                    </Card>
                  );
                })}
              </VStack>
            )}

            <form
              style={{ width: '100%' }}
              onSubmit={(e) => {
                e.preventDefault();
                if (manualUrl.trim()) {
                  void connectToUrl(manualUrl.trim());
                }
              }}
            >
              <VStack gap={3} width="100%">
                <TextInput
                  label="Manual Server URL"
                  placeholder="http://192.168.1.50:8443"
                  value={manualUrl}
                  onChange={(v) => {
                    setManualUrl(v);
                    if (probeError) setProbeError(null);
                  }}
                  status={probeError ? { type: 'error', message: probeError } : undefined}
                  width="100%"
                />
                <HStack
                  justify={hasConfiguredServer && !hasOnlineCurrentInList && onDisconnect ? 'between' : 'end'}
                  gap={2}
                  width="100%"
                >
                  {hasConfiguredServer && !hasOnlineCurrentInList && onDisconnect && (
                    <Button
                      label="Disconnect Server"
                      variant="secondary"
                      size="sm"
                      icon={<Icon icon={WifiOff} size="sm" />}
                      onClick={() => void handleDisconnect()}
                    />
                  )}
                  <HStack gap={2}>
                    <Button label="Cancel" variant="ghost" size="sm" onClick={onClose} />
                    <Button
                      type="submit"
                      label="Test & Connect"
                      variant="primary"
                      size="sm"
                      isLoading={isProbing}
                      isDisabled={!manualUrl.trim()}
                    />
                  </HStack>
                </HStack>
              </VStack>
            </form>
          </VStack>
        </LayoutContent>
        <LayoutFooter padding={3} hasDivider>
          <Text type="label" color="secondary">
            Automatically detects hubs on this device (127.0.0.1) offline and on the LAN via mDNS (_rasava-hub._tcp.local).
          </Text>
        </LayoutFooter>
      </Layout>
    </Dialog>
  );
}
