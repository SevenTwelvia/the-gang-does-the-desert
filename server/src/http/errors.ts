import type { ApiErrorCode } from '@dg/shared';
import type { z } from 'zod';

/** An error with a status, a stable code for the app and a message a person can read. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly field: string | undefined;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    opts: { field?: string; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = opts.field;
    this.headers = opts.headers;
  }
}

export const badRequest = (message: string, field?: string) =>
  new HttpError(400, 'bad_request', message, field ? { field } : {});
export const unauthorized = (message = 'Please sign in.') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message = "You can't do that.") =>
  new HttpError(403, 'forbidden', message);
export const notFound = (message = 'Not found.') => new HttpError(404, 'not_found', message);
export const conflict = (message: string) => new HttpError(409, 'conflict', message);
export const tooMany = (message: string, retryAfterSeconds = 60) =>
  new HttpError(429, 'rate_limited', message, {
    headers: { 'retry-after': String(retryAfterSeconds) },
  });

/** Parses input with a zod schema; the first problem becomes a 400 with the field name. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.map(String).join('.') || undefined;
  const message =
    issue && issue.code !== 'invalid_type' && issue.message
      ? issue.message
      : 'Some details are missing or wrong.';
  throw badRequest(message, field);
}
