import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { HStack } from '@astryxdesign/core/Layout';
import { Toolbar, type ToolbarSize } from '@astryxdesign/core/Toolbar';
import { Heading } from '@astryxdesign/core/Text';

export interface DashboardToolbarConfig {
  label: string;
  title?: string;
  startContent?: ReactNode;
  centerContent?: ReactNode;
  endContent?: ReactNode;
  size?: ToolbarSize;
}

interface DashboardToolbarEntry extends DashboardToolbarConfig {
  ownerId: string;
}

interface DashboardToolbarDispatch {
  setToolbar: (entry: DashboardToolbarEntry) => void;
  clearToolbar: (ownerId: string) => void;
}

const DashboardToolbarStateContext = createContext<DashboardToolbarEntry | null>(null);
const DashboardToolbarDispatchContext = createContext<DashboardToolbarDispatch | null>(null);

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export function DashboardToolbarProvider({ children }: { children: ReactNode }) {
  const [entry, setEntry] = useState<DashboardToolbarEntry | null>(null);

  const setToolbar = useCallback((next: DashboardToolbarEntry) => {
    setEntry(next);
  }, []);

  const clearToolbar = useCallback((ownerId: string) => {
    setEntry((prev) => (prev?.ownerId === ownerId ? null : prev));
  }, []);

  const dispatch = useMemo<DashboardToolbarDispatch>(
    () => ({ setToolbar, clearToolbar }),
    [setToolbar, clearToolbar]
  );

  return (
    <DashboardToolbarDispatchContext.Provider value={dispatch}>
      <DashboardToolbarStateContext.Provider value={entry}>
        {children}
      </DashboardToolbarStateContext.Provider>
    </DashboardToolbarDispatchContext.Provider>
  );
}

/**
 * Registers the active page's title and actions into the AppShell's shared Toolbar.
 */
export function useDashboardToolbar(config: DashboardToolbarConfig) {
  const dispatch = useContext(DashboardToolbarDispatchContext);
  if (!dispatch) {
    throw new Error('useDashboardToolbar must be used within a DashboardToolbarProvider');
  }

  const ownerId = useId();
  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;

  useIsomorphicLayoutEffect(() => {
    dispatch.setToolbar({ ownerId, ...latestConfigRef.current });
  });

  useIsomorphicLayoutEffect(() => {
    return () => {
      dispatch.clearToolbar(ownerId);
    };
  }, [dispatch, ownerId]);
}

export function DashboardToolbar({
  fallbackTitle,
  trailingExtra,
}: {
  fallbackTitle: string;
  trailingExtra?: ReactNode;
}) {
  const entry = useContext(DashboardToolbarStateContext);
  const resolvedLabel = entry?.label ?? fallbackTitle;
  const resolvedTitle = entry?.title ?? fallbackTitle;
  const resolvedStartContent =
    entry?.startContent !== undefined ? (
      entry.startContent
    ) : (
      <Heading level={4} weight="semibold">
        {resolvedTitle}
      </Heading>
    );

  return (
    <Toolbar
      label={resolvedLabel}
      size={entry?.size ?? 'md'}
      dividers={['bottom']}
      startContent={resolvedStartContent}
      centerContent={entry?.centerContent}
      endContent={
        entry?.endContent || trailingExtra ? (
          <HStack gap={2} vAlign="center">
            {entry?.endContent}
            {trailingExtra}
          </HStack>
        ) : undefined
      }
    />
  );
}
