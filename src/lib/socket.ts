export type SocketState = 'connecting' | 'connected' | 'reconnecting' | 'closed';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SocketMessage = Record<string, any>;

type Handler = (msg: SocketMessage) => void;

/**
 * Auto-reconnecting JSON WebSocket client. Reconnection uses exponential
 * backoff with jitter so viewers survive network interruptions and hosts
 * re-announce their broadcast automatically.
 */
export class LiveSocket {
  private url: string;
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private anyHandlers = new Set<Handler>();
  private stateHandlers = new Set<(state: SocketState) => void>();
  private openHandlers = new Set<() => void>();
  private onlineHandler = () => {
    if (!this.closedByUser && this.getState() !== 'connected') this.reconnectNow();
  };
  private state: SocketState = 'connecting';

  constructor(url: string) {
    this.url = url;
    window.addEventListener('online', this.onlineHandler);
  }

  getState(): SocketState {
    return this.state;
  }

  private setState(state: SocketState): void {
    if (this.state === state) return;
    this.state = state;
    for (const handler of this.stateHandlers) handler(state);
  }

  onState(handler: (state: SocketState) => void): () => void {
    this.stateHandlers.add(handler);
    handler(this.state);
    return () => this.stateHandlers.delete(handler);
  }

  onAny(handler: Handler): () => void {
    this.anyHandlers.add(handler);
    return () => this.anyHandlers.delete(handler);
  }

  onOpen(handler: () => void): () => void {
    this.openHandlers.add(handler);
    return () => this.openHandlers.delete(handler);
  }

  connect(): void {
    if (this.closedByUser) return;
    try {
      this.ws = new WebSocket(this.url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.state !== 'reconnecting') this.setState('connecting');
    this.ws.onopen = () => {
      this.attempt = 0;
      this.setState('connected');
      for (const handler of this.openHandlers) handler();
    };
    this.ws.onmessage = (event) => {
      let msg: SocketMessage;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;
      for (const handler of this.anyHandlers) handler(msg);
    };
    this.ws.onclose = () => {
      if (this.closedByUser) {
        this.setState('closed');
        return;
      }
      this.setState('reconnecting');
      this.scheduleReconnect();
    };
    this.ws.onerror = () => {
      try {
        this.ws?.close();
      } catch {
        /* ignore */
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.closedByUser || this.reconnectTimer) return;
    this.attempt += 1;
    const delay = Math.min(8000, 500 * 2 ** Math.min(this.attempt - 1, 4)) + Math.random() * 400;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser) this.connect();
    }, delay);
  }

  reconnectNow(): void {
    if (this.closedByUser) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.connect();
  }

  send(msg: SocketMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  close(): void {
    this.closedByUser = true;
    window.removeEventListener('online', this.onlineHandler);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    try {
      this.ws?.close(1000, 'client_closed');
    } catch {
      /* ignore */
    }
    this.setState('closed');
  }
}
