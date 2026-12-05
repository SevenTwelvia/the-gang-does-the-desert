import type { ApiErrorBody, ApiErrorCode } from '@dg/shared/client';

export type ClientErrorCode = ApiErrorCode | 'network';

/** An error from the server, with a message that's fine to show as-is. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ClientErrorCode,
    message: string,
    readonly field?: string,
    /** Seconds to wait, for "too many tries" answers. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function isApiError(err: unknown, code?: ClientErrorCode): err is ApiError {
  return err instanceof ApiError && (code === undefined || err.code === code);
}

const OFFLINE_MESSAGE = 'Can’t reach the app right now. Check your connection and try again.';

/** `as`: the person this request is for; the server refuses it (401) if someone else is signed in. */
export interface RequestOptions {
  as?: string;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  opts: RequestOptions = {},
): Promise<T> {
  // Changes always carry a body (Fastify refuses empty JSON); DELETE carries none.
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const headers: Record<string, string> = { 'x-requested-with': 'fetch' };
  if (opts.as) headers['x-dg-user'] = opts.as;
  const raw = body instanceof Blob;
  if (hasBody) headers['content-type'] = raw ? body.type : 'application/json';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(hasBody ? { body: raw ? body : JSON.stringify(body ?? {}) } : {}),
    });
  } catch {
    throw new ApiError(0, 'network', OFFLINE_MESSAGE);
  }
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    const retryAfter = Number.isFinite(retry) && retry > 0 ? retry : undefined;
    const err = (data as ApiErrorBody | null)?.error;
    if (err) throw new ApiError(res.status, err.code, err.message, err.field, retryAfter);
    // Plain-text answers: a blocked address, an address not allowed, a gateway hiccup.
    if (res.status === 403) throw new ApiError(403, 'blocked', text.slice(0, 300));
    if (res.status >= 502 && res.status <= 504)
      throw new ApiError(res.status, 'network', OFFLINE_MESSAGE);
    throw new ApiError(
      res.status,
      'server_error',
      text && text.length < 300 ? text : 'Something went wrong. Try again.',
    );
  }
  return data as T;
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) =>
    request<T>('POST', path, body, opts),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
  /** Sends a file as-is (a photo), with its own content type. */
  putFile: <T>(path: string, file: Blob) => request<T>('PUT', path, file),
  del: <T>(path: string) => request<T>('DELETE', path),
};

/** A friendly line for any error. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'rate_limited' && err.retryAfter) {
      const minutes = Math.ceil(err.retryAfter / 60);
      return minutes > 1 ? `${err.message} (about ${minutes} minutes)` : err.message;
    }
    return err.message;
  }
  return 'Something went wrong. Try again.';
}
