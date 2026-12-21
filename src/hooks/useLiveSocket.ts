import { useCallback, useEffect, useRef, useState } from 'react';
import { LiveSocket, type SocketMessage, type SocketState } from '../lib/socket';

export interface LiveSocketOptions {
  role: 'host' | 'viewer';
  slug: string;
  token?: string;
  name?: string;
  clientId?: string;
  enabled: boolean;
}

export interface LiveSocketApi {
  state: SocketState;
  send: (msg: SocketMessage) => boolean;
  on: (type: string, handler: (msg: SocketMessage) => void, replay?: boolean) => () => void;
  onOpen: (handler: () => void) => () => void;
  reconnectNow: () => void;
}

/**
 * Manages a room socket for the component lifetime. Handlers are stored in a
 * ref so they survive reconnects; `replay` re-delivers the most recent message
 * of a given type (welcome / presence / chat-settings) to late subscribers.
 */
export function useLiveSocket(options: LiveSocketOptions): LiveSocketApi {
  const { role, slug, token, name, clientId, enabled } = options;
  const sockRef = useRef<LiveSocket | null>(null);
  const handlersRef = useRef(new Map<string, Set<(msg: SocketMessage) => void>>());
  const openHandlersRef = useRef(new Set<() => void>());
  const lastRef = useRef(new Map<string, SocketMessage>());
  const [state, setState] = useState<SocketState>('closed');

  useEffect(() => {
    if (!enabled || !slug) {
      setState('closed');
      return undefined;
    }
    const params = new URLSearchParams({ role, stream: slug });
    if (token) params.set('t', token);
    if (name) params.set('name', name);
    if (clientId) params.set('clientId', clientId);
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new LiveSocket(`${proto}://${window.location.host}/ws?${params.toString()}`);
    sockRef.current = socket;

    const offState = socket.onState(setState);
    const offAny = socket.onAny((msg) => {
      if (
        msg.type === 'welcome' ||
        msg.type === 'presence' ||
        msg.type === 'chat-settings' ||
        msg.type === 'tracks' ||
        msg.type === 'stream-state'
      ) {
        lastRef.current.set(msg.type, msg);
      }
      const set = handlersRef.current.get(msg.type);
      if (set) {
        for (const handler of Array.from(set)) {
          try {
            handler(msg);
          } catch (error) {
            console.error('[socket] handler error', error);
          }
        }
      }
    });
    const offOpen = socket.onOpen(() => {
      for (const handler of Array.from(openHandlersRef.current)) {
        try {
          handler();
        } catch (error) {
          console.error('[socket] open handler error', error);
        }
      }
    });
    socket.connect();

    return () => {
      offState();
      offAny();
      offOpen();
      socket.close();
      if (sockRef.current === socket) sockRef.current = null;
    };
  }, [enabled, role, slug, token, name, clientId]);

  const on = useCallback((type: string, handler: (msg: SocketMessage) => void, replay = false) => {
    let set = handlersRef.current.get(type);
    if (!set) {
      set = new Set();
      handlersRef.current.set(type, set);
    }
    set.add(handler);
    if (replay) {
      const last = lastRef.current.get(type);
      if (last) queueMicrotask(() => handler(last));
    }
    return () => {
      set?.delete(handler);
    };
  }, []);

  const onOpen = useCallback((handler: () => void) => {
    openHandlersRef.current.add(handler);
    return () => {
      openHandlersRef.current.delete(handler);
    };
  }, []);

  const send = useCallback((msg: SocketMessage) => sockRef.current?.send(msg) ?? false, []);
  const reconnectNow = useCallback(() => sockRef.current?.reconnectNow(), []);

  return { state, send, on, onOpen, reconnectNow };
}
