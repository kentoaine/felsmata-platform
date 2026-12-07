export class HttpError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502,
    readonly code: string,
  ) {
    super(code);
  }
}

export function logUpstreamStatus(service: "PostgREST" | "ElevenLabs", status: number, dbPath?: string): void {
  const table = dbPath?.split("?", 1)[0];
  const source = table ? `${service} ${table}` : service;
  console.error(source, status);
}
