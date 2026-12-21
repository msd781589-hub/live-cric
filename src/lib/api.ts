export class ApiError extends Error {
  status: number;
  code?: string;
  data?: unknown;

  constructor(message: string, status: number, code?: string, data?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  keepalive?: boolean;
}

export async function api<T = unknown>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, signal, keepalive } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
      keepalive,
    });
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error;
    throw new ApiError('Network error — please check your connection and try again.', 0);
  }
  let data: unknown = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const payload = (data || {}) as { error?: string; code?: string };
    throw new ApiError(payload.error || `Request failed (${response.status}).`, response.status, payload.code, data);
  }
  return data as T;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return 'Something went wrong. Please try again.';
}

const CLIENT_KEY = 'lx_client_id';
const GUEST_KEY = 'lx_guest_name';

export function getClientId(): string {
  try {
    let id = localStorage.getItem(CLIENT_KEY);
    if (!id) {
      const bytes = crypto.getRandomValues(new Uint8Array(9));
      id = `c_${Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')}`;
      localStorage.setItem(CLIENT_KEY, id);
    }
    return id;
  } catch {
    return `c_temp_${Math.floor(Math.random() * 1e9)}`;
  }
}

export function getGuestName(): string {
  try {
    let name = localStorage.getItem(GUEST_KEY);
    if (!name) {
      name = `Guest ${Math.floor(1000 + Math.random() * 9000)}`;
      localStorage.setItem(GUEST_KEY, name);
    }
    return name;
  } catch {
    return 'Guest';
  }
}

export function setGuestName(name: string): void {
  try {
    localStorage.setItem(GUEST_KEY, name);
  } catch {
    /* storage unavailable */
  }
}

export function streamShareUrl(origin: string, stream: { watchPath: string; visibility?: string; shareKey?: string }): string {
  const url = `${origin}${stream.watchPath}`;
  if (stream.visibility === 'private' && stream.shareKey) {
    return `${url}?key=${encodeURIComponent(stream.shareKey)}`;
  }
  return url;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
