import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export type FieldError = {
  path: string;
  message: string;
};

export type ProblemBody = {
  type: string;
  title: string;
  status: number;
  detail: string;
  instance: string;
  requestId: string;
  errors: FieldError[];
};

const TITLES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  410: 'Gone',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

const SLUGS: Record<number, string> = {
  400: 'bad-request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not-found',
  409: 'conflict',
  410: 'gone',
  413: 'payload-too-large',
  415: 'unsupported-media-type',
  422: 'unprocessable-entity',
  500: 'internal-server-error',
  503: 'service-unavailable',
};

export class ProblemError extends Error {
  readonly status: ContentfulStatusCode;
  readonly detail: string;
  readonly errors: FieldError[];
  readonly title: string;
  readonly type: string;

  constructor(status: ContentfulStatusCode, detail: string, errors: FieldError[] = []) {
    super(detail);
    this.name = 'ProblemError';
    this.status = status;
    this.detail = detail;
    this.errors = errors;
    this.title = TITLES[status] ?? 'Error';
    this.type = `https://unkey.com/problems/${SLUGS[status] ?? 'error'}`;
  }

  toBody(instance: string, requestId: string): ProblemBody {
    return {
      type: this.type,
      title: this.title,
      status: this.status,
      detail: this.detail,
      instance,
      requestId,
      errors: this.errors,
    };
  }
}

export function badRequest(detail: string, errors: FieldError[] = []): ProblemError {
  return new ProblemError(400, detail, errors);
}

export function unauthorized(detail = 'Invalid API key'): ProblemError {
  return new ProblemError(401, detail);
}

export function forbidden(detail: string): ProblemError {
  return new ProblemError(403, detail);
}

export function notFound(detail: string): ProblemError {
  return new ProblemError(404, detail);
}

export function conflict(detail: string): ProblemError {
  return new ProblemError(409, detail);
}

export function gone(detail: string): ProblemError {
  return new ProblemError(410, detail);
}

export function payloadTooLarge(detail = 'Request body is too large'): ProblemError {
  return new ProblemError(413, detail);
}

export function unsupportedMediaType(detail: string): ProblemError {
  return new ProblemError(415, detail);
}

export function unprocessable(detail: string, errors: FieldError[] = []): ProblemError {
  return new ProblemError(422, detail, errors);
}

export function serverError(detail = 'An unexpected error occurred'): ProblemError {
  return new ProblemError(500, detail);
}

export function requestIdOf(c: Context): string {
  const fromVar = c.get('requestId') as unknown;
  if (typeof fromVar === 'string' && fromVar.length > 0) return fromVar;
  const fromHeader = c.req.header('x-request-id');
  if (fromHeader && fromHeader.length > 0) return fromHeader;
  return 'unknown';
}

export function problemResponse(c: Context, error: ProblemError): Response {
  const url = new URL(c.req.url);
  const instance = url.pathname + url.search;
  const body = error.toBody(instance, requestIdOf(c));
  const headers: Record<string, string> = {
    'Content-Type': 'application/problem+json',
  };
  if (error.status === 401) {
    headers['WWW-Authenticate'] = 'Bearer';
  }
  return c.json(body, error.status, headers);
}

export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ('code' in error && (error as { code?: unknown }).code === '23505') return true;
  if ('cause' in error) return isUniqueViolation((error as { cause?: unknown }).cause);
  return false;
}
