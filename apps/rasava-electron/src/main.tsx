import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Button } from '@astryxdesign/core/Button';
import { Center } from '@astryxdesign/core/Center';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Theme } from '@astryxdesign/core/theme';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { defaultThemeSlug, themes } from '@/astryx-themes';
import { App } from '@/App';
import { ThemeModeProvider, useThemeMode } from '@/lib/theme';
import '@/styles.css';

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Rasava UI Error]', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <Center axis="both" padding={6} style={{ minHeight: '100vh' }}>
          <EmptyState
            title="Something went wrong in Rasava POS"
            description={this.state.error.message || 'An unexpected UI error occurred.'}
            actions={
              <Button
                label="Reload Terminal"
                variant="primary"
                size="md"
                onClick={() => window.location.reload()}
              />
            }
          />
        </Center>
      );
    }
    return this.props.children;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

function ThemedRoot() {
  const { mode } = useThemeMode();
  return (
    <Theme theme={themes[defaultThemeSlug]} mode={mode}>
      <LayerProvider toast={{ position: 'topEnd', maxVisible: 3 }}>
        <AppErrorBoundary>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </AppErrorBoundary>
      </LayerProvider>
    </Theme>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeModeProvider>
      <ThemedRoot />
    </ThemeModeProvider>
  </React.StrictMode>
);
