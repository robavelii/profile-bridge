import type {
  GetStateResponse,
  PairCompleteResponse,
  PairStartResponse,
  PutStateRequest,
  PutStateResponse,
  ServerEvent,
} from '@profile-bridge/shared';

export class ApiClient {
  constructor(private serverUrl: string, private deviceToken?: string) {}

  setToken(token: string): void {
    this.deviceToken = token;
  }

  private base(): string {
    return this.serverUrl.replace(/\/$/, '');
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    auth = true,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (auth && this.deviceToken) {
      headers.Authorization = `Bearer ${this.deviceToken}`;
    }
    const res = await fetch(`${this.base()}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new ApiError(res.status, (err as { error?: string }).error ?? 'Request failed', err);
    }
    return res.json() as Promise<T>;
  }

  async pairStart(): Promise<PairStartResponse> {
    return this.request('POST', '/pair/start', undefined, false);
  }

  async pairComplete(pairingCode: string, label: string): Promise<PairCompleteResponse> {
    return this.request('POST', '/pair/complete', { pairingCode, label }, false);
  }

  async getState(): Promise<GetStateResponse> {
    return this.request('GET', '/state');
  }

  async putState(body: PutStateRequest): Promise<PutStateResponse> {
    return this.request('PUT', '/state', body);
  }

  async getGroupSalt(): Promise<{ salt: string | null }> {
    return this.request('GET', '/group/salt');
  }

  async setGroupSalt(salt: string): Promise<{ salt: string | null }> {
    return this.request('PUT', '/group/salt', { salt });
  }

  subscribeEvents(onEvent: (event: ServerEvent) => void): () => void {
    const url = `${this.base()}/events`;
    const controller = new AbortController();

    (async () => {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${this.deviceToken}` },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const event = JSON.parse(line.slice(6)) as ServerEvent;
                onEvent(event);
              } catch {
                /* ignore malformed */
              }
            }
          }
        }
      } catch {
        /* reconnect handled by caller */
      }
    })();

    return () => controller.abort();
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public body: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}
