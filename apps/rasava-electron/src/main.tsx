import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Theme } from '@astryxdesign/core/theme';
import { LayerProvider } from '@astryxdesign/core/Layer';
import { defaultThemeSlug, themes } from '@/astryx-themes';
import { App } from '@/App';
import '@/styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: 1,
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Theme theme={themes[defaultThemeSlug]} mode="light">
      <LayerProvider toast={{ position: 'topEnd', maxVisible: 3 }}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </LayerProvider>
    </Theme>
  </React.StrictMode>
);
