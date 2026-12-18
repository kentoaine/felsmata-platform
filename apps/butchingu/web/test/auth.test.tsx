import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserRouter } from "react-router-dom";

type Listener = (event: string, session: { user: { id: string; email: string } } | null) => void;
const sdk = vi.hoisted(() => ({
  subscribe: vi.fn<(listener: Listener) => void>(),
  unsubscribe: vi.fn(),
  signInWithOAuth: vi.fn(() => Promise.resolve({ error: null })),
  signOut: vi.fn(() => Promise.resolve({ error: null })),
  getSession: vi.fn<() => Promise<{ data: { session: { access_token: string } | null }; error: null }>>(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: {
    ...sdk,
    onAuthStateChange(listener: Listener) {
      sdk.subscribe(listener);
      return { data: { subscription: { unsubscribe: sdk.unsubscribe } } };
    },
  } }),
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "<public-anon-key>");
  vi.stubEnv("VITE_API_BASE_URL", "https://api.example.invalid");
});
afterEach(cleanup);

it.each(["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY", "VITE_API_BASE_URL"])(
  "%s の未設定時はログイン画面に設定が必要と表示する", async name => {
    vi.stubEnv(name, "");
    const { AuthGate } = await import("../src/AuthGate");
    render(<AuthGate>{() => <p>保護された画面</p>}</AuthGate>, { wrapper: BrowserRouter });
    expect(screen.getByRole("status").textContent).toBe("設定が必要です");
    expect(screen.getByRole("button", { name: "Google でログイン" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Apple でログイン" }).hasAttribute("disabled")).toBe(true);
    expect(screen.queryByText("保護された画面")).toBeNull();
    expect(sdk.subscribe).not.toHaveBeenCalled();
  },
);

it("Google ログインを開始し、セッションに従ってアカウントの表示とログアウトを切り替える", async () => {
  const { AuthGate } = await import("../src/AuthGate");
  const { unmount } = render(<AuthGate>{({ email, onSignOut }) =>
    <button onClick={() => void onSignOut()}>{email}</button>
  }</AuthGate>, { wrapper: BrowserRouter });
  const listener = sdk.subscribe.mock.calls[0]?.[0];
  if (!listener) throw new Error("セッションの購読が必要です");
  act(() => listener("INITIAL_SESSION", null));
  fireEvent.click(screen.getByRole("button", { name: "Google でログイン" }));
  await waitFor(() => expect(sdk.signInWithOAuth).toHaveBeenCalledWith(expect.objectContaining({ provider: "google" })));
  act(() => listener("SIGNED_IN", { user: { id: "a", email: "member@example.invalid" } }));
  fireEvent.click(screen.getByRole("button", { name: "member@example.invalid" }));
  await waitFor(() => expect(sdk.signOut).toHaveBeenCalledWith({ scope: "local" }));
  act(() => listener("SIGNED_OUT", null));
  expect(screen.queryByText("member@example.invalid")).toBeNull();
  expect(screen.getByRole("button", { name: "Google でログイン" })).toBeTruthy();
  unmount();
  expect(sdk.unsubscribe).toHaveBeenCalledOnce();
});

it("Apple ログインは Apple を指定して開始し、Google 用のアカウント選択は付けない", async () => {
  const { AuthGate } = await import("../src/AuthGate");
  render(<AuthGate>{() => <p>保護された画面</p>}</AuthGate>, { wrapper: BrowserRouter });
  const listener = sdk.subscribe.mock.calls[0]?.[0];
  if (!listener) throw new Error("セッションの購読が必要です");
  act(() => listener("INITIAL_SESSION", null));
  fireEvent.click(screen.getByRole("button", { name: "Apple でログイン" }));
  await waitFor(() => expect(sdk.signInWithOAuth).toHaveBeenCalledWith({
    provider: "apple", options: { redirectTo: window.location.origin + "/" },
  }));
});

it("API は現在の認証情報を付け、ログアウト後は送信しない", async () => {
  const { apiRequest } = await import("../src/api");
  sdk.getSession.mockResolvedValueOnce({ data: { session: { access_token: "<access-token>" } }, error: null })
    .mockResolvedValueOnce({ data: { session: null }, error: null });
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", send);
  await apiRequest("/v1/me");
  const [url, init] = send.mock.calls[0] ?? [];
  expect(url).toBe("https://api.example.invalid/v1/me");
  expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer <access-token>");
  await expect(apiRequest("/v1/me")).rejects.toThrow("ログインが必要です");
  expect(send).toHaveBeenCalledOnce();
});
