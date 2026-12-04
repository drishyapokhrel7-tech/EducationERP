// HTTP client for the cloud API's sync routes (services/api/src/modules/sync).

export interface CloudChange {
  table: string;
  id: string;
  op: "U" | "D";
  row?: Record<string, unknown>;
}

export interface PushChange extends CloudChange {
  changedAt: string;
}

export class CloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
  /** No answer at all: the PC is offline or the server is unreachable. */
  get offline(): boolean {
    return this.status === 0;
  }
}

export function normalizeCloudUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  return url;
}

async function request<T>(url: string, init: RequestInit, timeoutMs = 30_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new CloudError("Can't reach the web system. Check the internet connection.", 0);
  }
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const message =
      (body as { message?: string | string[] } | undefined)?.message ?? `The web system answered ${res.status}.`;
    throw new CloudError(Array.isArray(message) ? message.join(" ") : message, res.status);
  }
  return body as T;
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

// ---- Before linking: an admin signs in to the web system -------------

export const cloudCaptcha = (cloudUrl: string) =>
  request<{ captchaId: string; svg: string }>(`${cloudUrl}/auth/captcha`, {});

export const cloudLogin = (
  cloudUrl: string,
  input: { identifier: string; password: string; captchaId: string; captchaAnswer: string },
) => request<{ accessToken: string; user: { organizationId: string } }>(`${cloudUrl}/auth/login`, json(input));

export const cloudLinkDevice = (cloudUrl: string, accessToken: string, input: { name: string; platform: string }) =>
  request<{ deviceId: string; organizationId: string; token: string; schema: string }>(`${cloudUrl}/sync/devices`, {
    ...json(input),
    headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` },
  });

// ---- A linked device --------------------------------------------------

export class CloudClient {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly schema: string,
  ) {}

  private headers(extra: Record<string, string> = {}) {
    return { authorization: `Device ${this.token}`, "x-sync-schema": this.schema, ...extra };
  }

  snapshotPlan() {
    return request<{ tables: { name: string; mode: string }[]; cursor: string; schema: string }>(
      `${this.baseUrl}/sync/snapshot`,
      { headers: this.headers() },
    );
  }

  snapshotPage(table: string, after: string | null) {
    const q = new URLSearchParams({ limit: "1000", ...(after ? { after } : {}) });
    return request<{ rows: Record<string, unknown>[]; next: string | null }>(
      `${this.baseUrl}/sync/snapshot/${encodeURIComponent(table)}?${q}`,
      { headers: this.headers() },
      60_000,
    );
  }

  pull(since: string) {
    return request<{ changes: CloudChange[]; cursor: string; hasMore: boolean }>(
      `${this.baseUrl}/sync/changes?since=${encodeURIComponent(since)}&limit=500`,
      { headers: this.headers() },
      60_000,
    );
  }

  fileConfig() {
    return request<{ prefixes: string[] }>(`${this.baseUrl}/sync/files/config`, { headers: this.headers() });
  }

  uploadFile(bytes: Buffer, name: string, mimetype: string) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: mimetype }), name);
    return request<{ url: string }>(
      `${this.baseUrl}/sync/files`,
      { method: "POST", headers: this.headers(), body: form },
      120_000,
    );
  }

  push(baseSeq: string, changes: PushChange[]) {
    return request<{ applied: number; conflicts: number; errors: { table: string; id: string; message: string }[] }>(
      `${this.baseUrl}/sync/changes`,
      { method: "POST", headers: this.headers({ "content-type": "application/json" }), body: JSON.stringify({ baseSeq, changes }) },
      60_000,
    );
  }
}
