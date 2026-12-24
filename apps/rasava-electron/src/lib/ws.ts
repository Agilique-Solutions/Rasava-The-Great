import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WsConnectionStatus, WsFloorEvent } from '@/lib/types';

export function useFloorEvents(serverUrl: string, enabled: boolean): WsConnectionStatus {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<WsConnectionStatus>('disconnected');

  useEffect(() => {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
    if (!enabled || !cleanUrl) {
      setStatus('disconnected');
      return;
    }

    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let hasConnectedOnce = false;

    const connect = () => {
      if (closed) return;
      setStatus('connecting');
      const wsUrl = cleanUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/ws/floor';
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (closed) return;
        setStatus('connected');
        if (hasConnectedOnce) {
          void queryClient.invalidateQueries({ queryKey: ['tables'] });
          void queryClient.invalidateQueries({ queryKey: ['orders'] });
          void queryClient.invalidateQueries({ queryKey: ['kots'] });
          void queryClient.invalidateQueries({ queryKey: ['customers'] });
          void queryClient.invalidateQueries({ queryKey: ['reservations'] });
        }
        hasConnectedOnce = true;
      };

      ws.onmessage = (msg) => {
        try {
          const evt = JSON.parse(msg.data) as WsFloorEvent;
          for (const topic of evt.topics ?? []) {
            void queryClient.invalidateQueries({ queryKey: [topic] });
            if (topic === 'print_jobs' || topic === 'settings') {
              void queryClient.invalidateQueries({ queryKey: ['print-jobs'] });
            }
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        if (!closed) {
          setStatus('disconnected');
        }
      };

      ws.onclose = () => {
        if (!closed) {
          setStatus('disconnected');
          retryTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) ws.close();
      setStatus('disconnected');
    };
  }, [enabled, queryClient, serverUrl]);

  return status;
}
