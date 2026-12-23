import { useEffect, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { IconButton } from '@astryxdesign/core/IconButton';
import { HStack } from '@astryxdesign/core/Layout';
import { NavIcon } from '@astryxdesign/core/NavIcon';
import { Section } from '@astryxdesign/core/Section';
import { Text } from '@astryxdesign/core/Text';
import { Copy, Minus, Square, X } from 'lucide-react';
import { RasavaLogo } from '@/icons';
import { ThemeToggleButton } from '@/lib/theme';

export interface WindowTitleBarProps {
  surfaceMode?: 'transparent' | 'section';
}

/**
 * Custom frameless Electron titlebar displaying the circled Rasava logo
 * aligned with SideNav item geometry and "Rasava Orbit" branding.
 * Hides only the window controls (minimize/maximize/close) in fullscreen mode.
 */
export function WindowTitleBar({ surfaceMode = 'transparent' }: WindowTitleBarProps) {
  const bridge = typeof window !== 'undefined' ? window.rasavaElectron : undefined;
  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullScreen, setIsFullScreen] = useState(false);

  useEffect(() => {
    if (!bridge) return;
    void bridge.getWindowState().then((st) => {
      setIsMaximized(st.isMaximized);
      setIsFullScreen(st.isFullScreen);
    });
    return bridge.onWindowStateChanged((st) => {
      setIsMaximized(st.isMaximized);
      setIsFullScreen(st.isFullScreen);
    });
  }, [bridge]);

  if (!bridge) {
    return null;
  }

  return (
    <Section
      variant={surfaceMode}
      paddingInline={2}
      paddingBlock={2}
      dividers={surfaceMode === 'section' ? ['bottom'] : undefined}
      className={isFullScreen ? undefined : 'rasava-titlebar-drag'}
      aria-label="Window titlebar"
    >
      <HStack justify="between" vAlign="center" width="100%">
        <HStack gap={2} vAlign="center">
          <NavIcon
            icon={<Icon icon={RasavaLogo} size="md" />}
            style={{ width: 32, height: 32 }}
          />
          <Text type="large" size="xl" weight="bold">
            Rasava{' '}
            <Text display="inline" type="large" size="xl" weight="normal" color="secondary">
              Orbit
            </Text>
          </Text>
        </HStack>

        <HStack gap={0.5} vAlign="center" className="rasava-titlebar-no-drag">
          <ThemeToggleButton size="sm" variant="ghost" />
          {!isFullScreen && (
            <>
              <IconButton
                icon={<Icon icon={Minus} size="xsm" />}
                label="Minimize window"
                variant="ghost"
                size="sm"
                onClick={() => void bridge.minimizeWindow?.()}
              />
              <IconButton
                icon={<Icon icon={isMaximized ? Copy : Square} size="xsm" />}
                label={isMaximized ? 'Restore window' : 'Maximize window'}
                variant="ghost"
                size="sm"
                onClick={() => void bridge.toggleMaximizeWindow?.()}
              />
              <IconButton
                icon={<Icon icon={X} size="xsm" />}
                label="Close window"
                variant="ghost"
                size="sm"
                className="rasava-win-close-btn"
                onClick={() => void bridge.closeWindow?.()}
              />
            </>
          )}
        </HStack>
      </HStack>
    </Section>
  );
}
