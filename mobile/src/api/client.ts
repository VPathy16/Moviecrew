import Constants from 'expo-constants';
import type { z } from 'zod';

/**
 * One HTTP client for the MovieCrew API. Every call goes through `request`,
 * which adds the access code, applies a timeout, and validates the body
 * against its schema, so screens only ever see typed data or an ApiError.
 */

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly kind: 'network' | 'timeout' | 'http' | 'shape',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type Config = { baseUrl: string; accessCode: string | null };

const config: Config = {
  baseUrl: String(Constants.expoConfig?.extra?.apiBaseUrl ?? 'http://127.0.0.1:8000').replace(/\/$/, ''),
  accessCode: null,
};

/** Point the app at another server (the account settings screen calls this). */
export function configureApi(next: Partial<Config>) {
  if (next.baseUrl !== undefined) config.baseUrl = next.baseUrl.replace(/\/$/, '');
  if (next.accessCode !== undefined) config.accessCode = next.accessCode;
}

export function apiUrl(path: string) {
  return `${config.baseUrl}${path}`;
}

/** A server media path as a source for expo-image or expo-video, with the access code when one is set. */
export function mediaSource(path: string) {
  return { uri: apiUrl(path), headers: config.accessCode ? { 'X-MovieCrew-Access': config.accessCode } : undefined };
}

/** Thrown for 409: the film changed elsewhere. Carries the server's latest revision. */
export class ConflictError extends Error {
  constructor(readonly latest: unknown) {
    super('This film was changed somewhere else. Showing the latest version.');
    this.name = 'ConflictError';
  }
}

const TIMEOUT_MS = 20_000;

export async function request<S extends z.ZodType>(
  path: string,
  schema: S,
  init: { method?: 'GET' | 'POST'; body?: unknown; signal?: AbortSignal } = {},
): Promise<z.infer<S>> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  init.signal?.addEventListener('abort', () => timeout.abort());

  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      method: init.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(config.accessCode ? { 'X-MovieCrew-Access': config.accessCode } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: timeout.signal,
    });
  } catch {
    const timedOut = timeout.signal.aborted && !init.signal?.aborted;
    throw new ApiError(timedOut ? 'The studio took too long to answer.' : 'Can’t reach the studio. Check your connection.', null, timedOut ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (response.status === 409 && body && typeof body === 'object' && 'sequence' in body) {
    throw new ConflictError(body);
  }
  if (!response.ok) {
    // The studio answers errors as {"error": "..."}; FastAPI's own validation as {"detail": ...}.
    const record = typeof body === 'object' && body ? (body as Record<string, unknown>) : {};
    const detail = typeof record.error === 'string' ? record.error : typeof record.detail === 'string' ? record.detail : null;
    throw new ApiError(detail ?? `The studio answered ${response.status}.`, response.status, 'http');
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError('The studio sent something this version of the app doesn’t understand. Update the app.', response.status, 'shape');
  }
  return parsed.data;
}
