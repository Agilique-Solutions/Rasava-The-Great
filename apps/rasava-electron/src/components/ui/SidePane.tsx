import type { ReactNode } from 'react';
import { Drawer, DrawerHeader } from '@astryxdesign/core/Drawer';
import type { DialogPurpose } from '@astryxdesign/core/Dialog';
import {
  Layout,
  LayoutContent,
  LayoutFooter,
  type SpacingStep,
} from '@astryxdesign/core/Layout';

export interface SidePaneProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  label?: string;
  title: ReactNode;
  subtitle?: ReactNode;
  headerStartContent?: ReactNode;
  headerEndContent?: ReactNode;
  footer?: ReactNode;
  side?: 'start' | 'end';
  width?: number | string;
  hasScrim?: boolean;
  purpose?: DialogPurpose;
  contentPadding?: SpacingStep;
  footerPadding?: SpacingStep;
  isScrollable?: boolean;
  children: ReactNode;
}

/**
 * Standardized slide-over side pane matching Rusty Rasava's SidePane on Astryx Drawer.
 */
export function SidePane({
  isOpen,
  onOpenChange,
  label,
  title,
  subtitle,
  headerStartContent,
  headerEndContent,
  footer,
  side = 'end',
  width = 480,
  hasScrim = true,
  purpose = 'info',
  contentPadding = 4,
  footerPadding = 4,
  isScrollable = true,
  children,
}: SidePaneProps) {
  const accessibleLabel =
    label ?? (typeof title === 'string' && title.trim() ? title : 'Side pane');

  return (
    <Drawer
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      side={side}
      width={width}
      hasScrim={hasScrim}
      purpose={purpose}
      label={accessibleLabel}
      experimental={{ isFullWidthOnMobile: true }}
    >
      <Layout
        height="fill"
        header={
          <DrawerHeader
            title={title}
            subtitle={subtitle}
            startContent={headerStartContent}
            endContent={headerEndContent}
            onOpenChange={onOpenChange}
            hasDivider
          />
        }
        content={
          <LayoutContent padding={contentPadding} isScrollable={isScrollable}>
            {children}
          </LayoutContent>
        }
        footer={
          footer ? (
            <LayoutFooter hasDivider padding={footerPadding}>
              {footer}
            </LayoutFooter>
          ) : undefined
        }
      />
    </Drawer>
  );
}
