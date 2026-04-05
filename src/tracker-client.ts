const DEFAULT_BASE = "https://api.tracker.yandex.net/v3";
const DEFAULT_ORG_HEADER = "X-Org-ID";

export class TrackerClient {
  readonly baseUrl: string;
  private readonly headers: Headers;

  constructor() {
    const token = process.env.TRACKER_TOKEN?.trim();
    const orgId = process.env.TRACKER_ORG_ID?.trim();
    if (!token) {
      throw new Error("Missing required environment variable: TRACKER_TOKEN");
    }
    if (!orgId) {
      throw new Error("Missing required environment variable: TRACKER_ORG_ID");
    }

    const base = process.env.TRACKER_BASE_URL?.trim() || DEFAULT_BASE;
    this.baseUrl = base.replace(/\/+$/, "");

    const orgHeaderName =
      process.env.TRACKER_ORG_HEADER?.trim() || DEFAULT_ORG_HEADER;
    if (!/^X-(Cloud-)?Org-ID$/i.test(orgHeaderName)) {
      throw new Error(
        `TRACKER_ORG_HEADER must be X-Org-ID or X-Cloud-Org-ID, got: ${orgHeaderName}`,
      );
    }

    const scheme = (process.env.TRACKER_AUTH_SCHEME || "OAuth").trim().toLowerCase();
    const authValue = scheme === "bearer" ? `Bearer ${token}` : `OAuth ${token}`;

    const h = new Headers();
    h.set("Authorization", authValue);
    h.set(orgHeaderName, orgId);
    h.set("Content-Type", "application/json");
    h.set("Accept-Language", "en");
    this.headers = h;
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    init?: RequestInit,
  ): Promise<unknown> {
    const url =
      path.startsWith("http") ?
        path
      : `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;

    const res = await fetch(url, {
      method,
      headers: this.headers,
      body:
        body === undefined ? undefined
        : typeof body === "string" ? body
        : JSON.stringify(body),
      ...init,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `Tracker API ${method} ${path} failed: ${res.status} ${res.statusText} — ${text}`,
      );
    }

    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }

  async requestWithHeaders(
    method: string,
    path: string,
    body?: unknown,
    init?: RequestInit,
  ): Promise<{ data: unknown; headers: Headers }> {
    const url =
      path.startsWith("http") ?
        path
      : `${this.baseUrl}${path.startsWith("/") ? path : `/${path}`}`;

    const res = await fetch(url, {
      method,
      headers: this.headers,
      body:
        body === undefined ? undefined
        : typeof body === "string" ? body
        : JSON.stringify(body),
      ...init,
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `Tracker API ${method} ${path} failed: ${res.status} ${res.statusText} — ${text}`,
      );
    }

    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = text;
      }
    }
    return { data, headers: res.headers };
  }

  get(path: string, init?: RequestInit): Promise<unknown> {
    return this.request("GET", path, undefined, init);
  }

  post(path: string, body?: unknown, init?: RequestInit): Promise<unknown> {
    return this.request("POST", path, body, init);
  }

  postWithHeaders(
    path: string,
    body?: unknown,
    init?: RequestInit,
  ): Promise<{ data: unknown; headers: Headers }> {
    return this.requestWithHeaders("POST", path, body, init);
  }

  patch(path: string, body?: unknown, init?: RequestInit): Promise<unknown> {
    return this.request("PATCH", path, body, init);
  }

  delete(path: string, init?: RequestInit): Promise<unknown> {
    return this.request("DELETE", path, undefined, init);
  }
}
