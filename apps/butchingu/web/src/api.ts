import { apiBase, auth } from "./auth";

export class ApiError extends Error {
  constructor(readonly response: Response) {
    super(`API リクエストに失敗しました (${response.status})`);
  }
}

export const groupPath = (id: string) => `/v1/groups/${encodeURIComponent(id)}` as const;
export const json = (method: string, body: object) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function apiRequest(path: `/v1/${string}`, init: RequestInit = {}): Promise<Response> {
  if (!auth || !apiBase) throw new Error("設定が必要です");
  const { data, error } = await auth.getSession();
  if (error || !data.session) throw new Error("ログインが必要です");
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${data.session.access_token}`);
  const endpoint = `${apiBase}/${path.replace(/^\/+/, "")}`;
  const response = await fetch(endpoint, { ...init, headers, redirect: "error" });
  if (!response.ok) throw new ApiError(response);
  return response;
}

export async function readJson<T>(response: Promise<Response>, schema: { parse: (input: unknown) => T }): Promise<T> {
  return schema.parse(await (await response).json());
}
