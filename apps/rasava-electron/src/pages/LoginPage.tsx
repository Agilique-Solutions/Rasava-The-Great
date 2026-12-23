import { useState, type CSSProperties, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { AspectRatio } from '@astryxdesign/core/AspectRatio';
import { Badge } from '@astryxdesign/core/Badge';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Grid } from '@astryxdesign/core/Grid';
import { Icon } from '@astryxdesign/core/Icon';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Layout';
import { Link } from '@astryxdesign/core/Link';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckCircle2, KeyRound, RefreshCw, Server, WifiOff } from 'lucide-react';
import { RasavaLogo } from '@/icons';
import { rasavaApi } from '@/lib/api';
import { ThemeToggleButton } from '@/lib/theme';
import type { HealthResponse, LoginResponse, TerminalConfig } from '@/lib/types';

const COVER_IMAGE_URL = './Rasava_Login_Image.png';

const pageStyle: CSSProperties = {
  minHeight: '100%',
  height: '100%',
};

export interface LoginPageProps {
  config: TerminalConfig;
  health: HealthResponse | null;
  isCheckingServer?: boolean;
  onRetryConnect?: () => void;
  onOpenServerConfig: () => void;
  onOpenSetupWizard: () => void;
  onLoggedIn: (session: LoginResponse) => void;
}

export function LoginPage({
  config,
  health,
  isCheckingServer = false,
  onRetryConnect,
  onOpenServerConfig,
  onOpenSetupWizard,
  onLoggedIn,
}: LoginPageProps) {
  const [authMode, setAuthMode] = useState<'password' | 'pin'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{
    username?: string;
    password?: string;
    pin?: string;
  }>({});

  const passwordLoginMutation = useMutation({
    mutationFn: () =>
      rasavaApi.login(config.serverUrl, {
        username: username.trim(),
        password,
        device_id: config.deviceId,
      }),
    onSuccess: (session) => {
      onLoggedIn(session);
    },
  });

  const pinLoginMutation = useMutation({
    mutationFn: () =>
      rasavaApi.pinSwitch(config.serverUrl, {
        pin: pin.trim(),
        device_id: config.deviceId,
      }),
    onSuccess: (session) => {
      onLoggedIn(session);
    },
  });

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const nextErrors: { username?: string; password?: string; pin?: string } = {};

    if (!config.serverUrl.trim() || !health) {
      onOpenServerConfig();
      return;
    }

    if (authMode === 'pin') {
      if (pin.trim().length < 4) {
        nextErrors.pin = 'Enter your 4–6 digit staff PIN.';
      }
      if (nextErrors.pin) {
        setFieldErrors(nextErrors);
        return;
      }
      setFieldErrors({});
      pinLoginMutation.mutate();
      return;
    }

    if (!username.trim()) {
      nextErrors.username = 'Please enter your username.';
    }
    if (!password) {
      nextErrors.password = 'Please enter your password.';
    }

    if (nextErrors.username || nextErrors.password) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    passwordLoginMutation.mutate();
  };

  const hasConfiguredServer = Boolean(config.serverUrl.trim());
  const isHubConnected = hasConfiguredServer && health !== null;
  const serverNeedsInit = health !== null && !health.initialized;
  const isSignedIn = passwordLoginMutation.isSuccess || pinLoginMutation.isSuccess;
  const activeErrorObj = authMode === 'pin' ? pinLoginMutation.error : passwordLoginMutation.error;
  const isPending =
    authMode === 'pin' ? pinLoginMutation.isPending : passwordLoginMutation.isPending;

  const serverError = activeErrorObj
    ? activeErrorObj instanceof Error
      ? activeErrorObj.message
      : 'Unable to sign in. Please try again.'
    : null;

  return (
    <Center axis="both" padding={6} style={pageStyle}>
      <Card padding={6} width="100%" maxWidth={960} elevation="low">
        <Grid columns={{ minWidth: 280, max: 2, repeat: 'fit' }} gap={8} align="stretch">
          {/* Form Column */}
          <VStack gap={6} height="100%" justify="between">
            <HStack gap={2} vAlign="center" justify="between" width="100%">
              <HStack gap={2} vAlign="center">
                <Icon icon={RasavaLogo} color="accent" />
                <Heading level={5} weight="bold">
                  Rasava
                </Heading>
              </HStack>

              <HStack gap={1.5} vAlign="center">
                <Badge
                  label={
                    health?.hub_code
                      ? health.hub_code
                      : hasConfiguredServer
                        ? 'Hub Offline'
                        : 'No Hub Selected'
                  }
                  variant={health?.hub_code ? 'success' : 'warning'}
                />
                <Button
                  label={hasConfiguredServer ? 'Switch Hub' : 'Select Hub'}
                  variant="ghost"
                  size="sm"
                  icon={<Icon icon={Server} size="sm" />}
                  onClick={onOpenServerConfig}
                />
                {!window.rasavaElectron && <ThemeToggleButton size="sm" variant="ghost" />}
              </HStack>
            </HStack>

            <StackItem size="fill">
              <Center axis="both" height="100%" width="100%">
                {isSignedIn ? (
                  <EmptyState
                    title="You're signed in"
                    description="Redirecting to restaurant workspace..."
                    icon={<Icon icon={CheckCircle2} size="lg" />}
                  />
                ) : !hasConfiguredServer ? (
                  <EmptyState
                    title="Select a Rasava Hub"
                    description="Choose a local or LAN Rasava server before signing in."
                    icon={<Icon icon={Server} size="lg" />}
                    actions={
                      <Button
                        label="Select Hub"
                        variant="primary"
                        size="lg"
                        icon={<Icon icon={Server} size="sm" />}
                        onClick={onOpenServerConfig}
                      />
                    }
                  />
                ) : !isHubConnected ? (
                  <EmptyState
                    title="Waiting for Rasava Hub"
                    description={`Unable to reach ${config.serverUrl}. Ensure rasava-local-server is running or switch hubs.`}
                    icon={<Icon icon={WifiOff} size="lg" />}
                    actions={
                      <HStack gap={2} justify="center" wrap="wrap">
                        {onRetryConnect && (
                          <Button
                            label="Retry Now"
                            variant="secondary"
                            size="md"
                            icon={<Icon icon={RefreshCw} size="sm" />}
                            isLoading={isCheckingServer}
                            onClick={onRetryConnect}
                          />
                        )}
                        <Button
                          label="Switch Hub"
                          variant="primary"
                          size="md"
                          icon={<Icon icon={Server} size="sm" />}
                          onClick={onOpenServerConfig}
                        />
                      </HStack>
                    }
                  />
                ) : serverNeedsInit ? (
                  <EmptyState
                    title="Fresh Server Detected"
                    description="This Rasava Local Server has not been configured yet. Run first-time outlet setup to create your Owner login and tax rules."
                    icon={<Icon icon={Server} size="lg" />}
                    actions={
                      <Button
                        label="Setup New Outlet"
                        variant="primary"
                        size="lg"
                        onClick={onOpenSetupWizard}
                      />
                    }
                  />
                ) : (
                  <form onSubmit={handleSubmit} style={{ width: '100%' }} noValidate>
                    <VStack gap={5} width="100%">
                      <VStack gap={2} width="100%">
                        <Heading level={2} weight="bold">
                          Welcome back
                        </Heading>
                        <Text type="body" color="secondary" size="sm">
                          Sign in to {config.outletName || health.hub_code || 'your Rasava hub'}
                        </Text>
                        <SegmentedControl
                          label="Sign in method"
                          value={authMode}
                          onChange={(next) => {
                            setAuthMode(next as 'password' | 'pin');
                            setFieldErrors({});
                            passwordLoginMutation.reset();
                            pinLoginMutation.reset();
                          }}
                        >
                          <SegmentedControlItem label="Password" value="password" />
                          <SegmentedControlItem label="Quick PIN" value="pin" />
                        </SegmentedControl>
                      </VStack>

                      {authMode === 'pin' ? (
                        <FormLayout>
                          <TextInput
                            label="Staff Quick PIN (4–6 digits)"
                            type="password"
                            placeholder="Enter 4–6 digit PIN"
                            value={pin}
                            onChange={(v) => {
                              setPin(v.replace(/\D+/g, '').slice(0, 6));
                              if (fieldErrors.pin) {
                                setFieldErrors((prev) => ({ ...prev, pin: undefined }));
                              }
                              if (pinLoginMutation.error) pinLoginMutation.reset();
                            }}
                            status={
                              fieldErrors.pin
                                ? { type: 'error', message: fieldErrors.pin }
                                : serverError
                                  ? { type: 'error', message: serverError }
                                  : undefined
                            }
                            startIcon={KeyRound}
                            size="lg"
                            width="100%"
                            autoComplete="one-time-code"
                            isRequired
                          />
                        </FormLayout>
                      ) : (
                        <FormLayout>
                          <TextInput
                            label="Username"
                            type="text"
                            placeholder="Enter your username"
                            value={username}
                            onChange={(v) => {
                              setUsername(v);
                              if (fieldErrors.username) {
                                setFieldErrors((prev) => ({ ...prev, username: undefined }));
                              }
                              if (passwordLoginMutation.error) passwordLoginMutation.reset();
                            }}
                            status={
                              fieldErrors.username
                                ? { type: 'error', message: fieldErrors.username }
                                : undefined
                            }
                            size="lg"
                            width="100%"
                            autoComplete="username"
                            isRequired
                          />
                          <TextInput
                            label="Password"
                            type="password"
                            placeholder="Enter your password"
                            value={password}
                            onChange={(v) => {
                              setPassword(v);
                              if (fieldErrors.password) {
                                setFieldErrors((prev) => ({ ...prev, password: undefined }));
                              }
                              if (passwordLoginMutation.error) passwordLoginMutation.reset();
                            }}
                            status={
                              fieldErrors.password
                                ? { type: 'error', message: fieldErrors.password }
                                : serverError
                                  ? { type: 'error', message: serverError }
                                  : undefined
                            }
                            size="lg"
                            width="100%"
                            autoComplete="current-password"
                            isRequired
                          />
                        </FormLayout>
                      )}

                      <Button
                        type="submit"
                        label={authMode === 'pin' ? 'Sign In with PIN' : 'Login'}
                        variant="primary"
                        size="lg"
                        width="100%"
                        isLoading={isPending}
                      />
                    </VStack>
                  </form>
                )}
              </Center>
            </StackItem>

            {!isSignedIn && (
              <VStack hAlign="center" width="100%">
                <Text type="supporting" color="secondary" justify="center">
                  By clicking continue, you agree to our{' '}
                  <Link href="#terms" type="supporting">
                    Terms of Service
                  </Link>{' '}
                  and{' '}
                  <Link href="#privacy" type="supporting">
                    Privacy Policy
                  </Link>
                  .
                </Text>
              </VStack>
            )}
          </VStack>

          {/* Split Image Column */}
          <Card variant="muted" padding={0} elevation="none" width="100%">
            <AspectRatio ratio={4 / 5} fit="cover">
              <img src={COVER_IMAGE_URL} alt="Rasava dining experience" />
            </AspectRatio>
          </Card>
        </Grid>
      </Card>
    </Center>
  );
}
