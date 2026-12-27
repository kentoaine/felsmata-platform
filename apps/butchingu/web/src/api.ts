import { apiBase, auth } from "./auth/auth";

export class ApiRequestError extends Error {
  constructor(readonly method: string, readonly status: number) {
    super(`API リクエストに失敗しました (${status})`);
  }
}

export class ApiError extends ApiRequestError {
  constructor(readonly response: Response, method = "GET") {
    super(method, response.status);
  }
}

/** API が返した `{ error }` の名前。読めなければ null。 */
export async function apiErrorCode(error: unknown): Promise<string | null> {
  if (!(error instanceof ApiError)) return null;
  const body: unknown = await error.response.clone().json().catch(() => null);
  return typeof body === "object" && body !== null && "error" in body && typeof body.error === "string" ? body.error : null;
}

export const json = (method: string, body: object) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function apiRequest(path: `/v1/${string}`, init: RequestInit = {}, expectedUserId?: string): Promise<Response> {
  if (!auth || !apiBase) throw new Error("設定が必要です");
  const { data, error } = await auth.getSession();
  if (error || !data.session || (expectedUserId && data.session.user.id !== expectedUserId)) throw new Error("ログインが必要です");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${data.session.access_token}`);
  const endpoint = `${apiBase}/${path.replace(/^\/+/, "")}`;
  const response = await fetch(endpoint, { ...init, headers, redirect: "error" });
  if (!response.ok) throw new ApiError(response, init.method);
  return response;
}

export async function readJson<T>(response: Promise<Response>, schema: { parse: (input: unknown) => T }): Promise<T> {
  return schema.parse(await (await response).json());
}
