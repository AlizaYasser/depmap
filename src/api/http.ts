/**
 * Small fetch wrapper shared by the OSV and npm registry clients.
 *
 * Network features are optional extras, so every failure becomes an ApiError
 * with a `kind` the UI can turn into a friendly notice, never a crash.
 */
export type ApiErrorKind = 'offline' | 'rate-limited' | 'server' | 'bad-response';

export class ApiError extends Error {
  kind: ApiErrorKind;
  service: string;
  constructor(kind: ApiErrorKind, service: string, message: string) {
    super(message);
    this.kind = kind;
    this.service = service;
  }
}

export interface HttpOptions {
  /** Injectable for tests. */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  /** Extra attempts after the first one (network errors, 429, 5xx). */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Human-readable text for the notice shown in the UI. */
export function describeApiError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.kind) {
      case 'offline':
        return `Could not reach ${err.service}. Check your internet connection; everything else still works.`;
      case 'rate-limited':
        return `${err.service} is limiting requests right now. Please try again in a minute.`;
      case 'server':
        return `${err.service} is having problems at the moment. Please try again later.`;
      case 'bad-response':
        return `${err.service} sent an answer DepMap could not understand.`;
    }
  }
  return 'The online check failed unexpectedly. Everything else still works.';
}

/**
 * Fetch and parse JSON. Returns null for HTTP 404 (callers decide what
 * "not found" means); throws ApiError for everything else that goes wrong.
 */
export async function fetchJson(
  service: string,
  url: string,
  init: RequestInit = {},
  opts: HttpOptions = {},
): Promise<unknown | null> {
  const fetchFn = opts.fetchFn ?? fetch;
  const retries = opts.retries ?? 1;
  const sleep = opts.sleep ?? defaultSleep;
  const timeoutMs = opts.timeoutMs ?? 15000;

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= retries;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchFn(url, { ...init, signal: controller.signal });
    } catch {
      clearTimeout(timer);
      if (last) throw new ApiError('offline', service, 'network error or timeout');
      await sleep(500 * 2 ** attempt);
      continue;
    }
    clearTimeout(timer);

    if (res.status === 404) return null;
    if (res.status === 429 || res.status >= 500) {
      if (!last) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : 500 * 2 ** attempt;
        await sleep(wait);
        continue;
      }
      throw new ApiError(res.status === 429 ? 'rate-limited' : 'server', service, `HTTP ${res.status}`);
    }
    if (!res.ok) throw new ApiError('server', service, `HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new ApiError('bad-response', service, 'invalid JSON');
    }
  }
}

/** Run `fn` over `items` with at most `limit` running at once. Keeps order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
