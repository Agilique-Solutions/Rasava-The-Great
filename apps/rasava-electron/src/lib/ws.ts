import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WsFloorEvent } from '@/lib/types';

export function useFloorEvents(serverUrl: string, enabled: boolean) {
  const queryClient = useQueryClient();

  useEffect(() => {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
    if (!enabled || !cleanUrl) return;

    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const wsUrl = cleanUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:') + '/ws/floor';
      ws = new WebSocket(wsUrl);

      ws.onmessage = (msg) => {
        try {
          const evt = JSON.parse(msg.data) as WsFloorEvent;
          for (const topic of evt.topics ?? []) {
            void queryClient.invalidateQueries({ queryKey: [topic] });
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (!closed) {
          retryTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) ws.close();
    };
  }, [enabled, queryClient, serverUrl]);
}
