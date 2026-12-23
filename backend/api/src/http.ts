export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 502 | 503,
    readonly code: string,
  ) {
    super(code);
  }
}

export async function withinDeadline<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const signal = AbortSignal.timeout(ms);
  try {
    signal.throwIfAborted();
    const expired = new Promise<undefined>(resolve => {
      signal.addEventListener("abort", () => { resolve(undefined); }, { once: true });
    });
    const result = await Promise.race([work(signal), expired]);
    return signal.aborted ? undefined : result;
  } catch {
    return;
  }
}

const MAX_BYTES = 64 * 1024;

export async function readLimitedJson(response: Response, maxBytes = MAX_BYTES): Promise<unknown> {
  if (!response.body || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const buffer = new Uint8Array(maxBytes);
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size))) as unknown;
      const value: unknown = chunk.value;
      if (!(value instanceof Uint8Array) || size + value.byteLength > maxBytes) return null;
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    await reader.cancel();
  }
}
