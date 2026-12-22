import type { MiddlewareHandler } from 'hono';

import { forbidden, unauthorized } from '../http/errors.js';

export const LINKS_READ = 'links.read';
export const LINKS_WRITE = 'links.write';

export type GatewayPrincipal = {
  subject: string;
  keyId: string;
  keySpaceId: string;
  keyName: string | null;
  roles: string[];
  permissions: string[];
};

export type AppVariables = {
  requestId: string;
  principal?: GatewayPrincipal;
};

type PrincipalKey = {
  keyId?: unknown;
  keySpaceId?: unknown;
  name?: unknown;
  roles?: unknown;
  permissions?: unknown;
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function parsePrincipal(header: string): GatewayPrincipal {
  let parsed: unknown;
  try {
    parsed = JSON.parse(header);
  } catch {
    throw unauthorized('X-Unkey-Principal is malformed');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw unauthorized('X-Unkey-Principal is malformed');
  }

  const body = parsed as { version?: unknown; subject?: unknown; source?: { key?: PrincipalKey } };
  const key = body.source?.key;
  if (body.version !== 'v1' || typeof body.subject !== 'string' || body.subject.length === 0) {
    throw unauthorized('X-Unkey-Principal is malformed');
  }
  if (
    !key ||
    typeof key.keyId !== 'string' ||
    key.keyId.length === 0 ||
    typeof key.keySpaceId !== 'string' ||
    key.keySpaceId.length === 0
  ) {
    throw unauthorized('X-Unkey-Principal is malformed');
  }

  const roles = key.roles === undefined ? [] : key.roles;
  const permissions = key.permissions === undefined ? [] : key.permissions;
  if (!isStringArray(roles) || !isStringArray(permissions)) {
    throw unauthorized('X-Unkey-Principal is malformed');
  }
  if (key.name !== undefined && typeof key.name !== 'string') {
    throw unauthorized('X-Unkey-Principal is malformed');
  }

  return {
    subject: body.subject,
    keyId: key.keyId,
    keySpaceId: key.keySpaceId,
    keyName: typeof key.name === 'string' && key.name.length > 0 ? key.name : null,
    roles,
    permissions,
  };
}

export const requirePrincipal: MiddlewareHandler<{ Variables: AppVariables }> = async (c, next) => {
  const header = c.req.header('x-unkey-principal');
  if (header === undefined) {
    throw unauthorized('X-Unkey-Principal is missing');
  }
  if (header.length === 0) {
    throw unauthorized('X-Unkey-Principal is malformed');
  }
  c.set('principal', parsePrincipal(header));
  await next();
};

export function requirePermission(permission: string): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (c, next) => {
    const principal = c.get('principal');
    if (!principal) {
      throw unauthorized('X-Unkey-Principal is missing');
    }
    if (!principal.permissions.includes(permission)) {
      throw forbidden(`Missing permission ${permission}`);
    }
    await next();
  };
}
