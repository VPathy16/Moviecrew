/**
 * fetch with a timeout and an error message fit to show. Providers put
 * their reason in different places ({error: {message}}, {error: "..."},
 * {message}); the first one found is used.
 */

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export function reasonOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { error?: unknown; message?: unknown };
  if (typeof b.error === 'string') return b.error;
  if (b.error && typeof b.error === 'object' && typeof (b.error as { message?: unknown }).message === 'string') {
    return (b.error as { message: string }).message;
  }
  return typeof b.message === 'string' ? b.message : null;
}

export async function fetchJson<T>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), init.timeoutMs ?? 30_000);
  const outer = init.signal;
  outer?.addEventListener('abort', () => abort.abort());
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: abort.signal });
  } catch {
    clearTimeout(timer);
    throw new ProviderError(outer?.aborted ? 'Cancelled.' : 'No connection. Check your internet and try again.', null);
  }
  clearTimeout(timer);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = reasonOf(body);
    // Status codes everyone can act on get plain words; the rest say what the provider said.
    const message =
      response.status === 401 ? 'The key was refused. Check it in Settings.'
      : response.status === 402 ? 'Your OpenRouter account is out of credit. Top it up and try again.'
      : response.status === 429 && !reason ? 'Too many requests at once. Wait a moment and try again.'
      : reason ?? `The request failed (${response.status}).`;
    throw new ProviderError(message, response.status);
  }
  return body as T;
}
