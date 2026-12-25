import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserRouter, Route, Routes } from "react-router-dom";

type Listener = (event: string, session: { user: { id: string; email: string } } | null) => void;
const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  subscribe: vi.fn<(listener: Listener) => void>(),
  unsubscribe: vi.fn(),
  signInWithOAuth: vi.fn(() => Promise.resolve({ error: null })),
  signOut: vi.fn(() => Promise.resolve({ error: null })),
  getSession: vi.fn<() => Promise<{ data: { session: { access_token: string } | null }; error: null }>>(),
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, _key: string, options: unknown) => {
    sdk.init(options);
    return { auth: {
      ...sdk,
      onAuthStateChange(listener: Listener) {
        sdk.subscribe(listener);
        return { data: { subscription: { unsubscribe: sdk.unsubscribe } } };
      },
    } };
  },
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "<public-anon-key>");
  vi.stubEnv("VITE_API_BASE_URL", "https://api.example.invalid");
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
  window.sessionStorage.clear();
});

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

it.each([
  ["slack", "/slack/callback", "Google"], ["discord", "/connectors/discord/callback", "Apple"],
] as const)("%s の接続中にログインを挟んでも認可コードを混ぜずに一度だけ完了する", async (name, path, login) => {
  window.history.replaceState(null, "", path + "?code=connector&state=once&guild_id=99");
  const { AuthGate } = await import("../src/AuthGate");
  const first = render(<AuthGate>{() => null}</AuthGate>, { wrapper: BrowserRouter });
  expect(sdk.init.mock.lastCall?.[0]).toMatchObject({ auth: { flowType: "pkce", detectSessionInUrl: false } });
  expect(window.location.search).toBe("");
  act(() => sdk.subscribe.mock.calls[0]?.[0]("INITIAL_SESSION", null));
  fireEvent.click(screen.getByRole("button", { name: login + " でログイン" }));
  await waitFor(() => expect(sdk.signInWithOAuth).toHaveBeenCalledWith({
    provider: login.toLowerCase(), options: {
      redirectTo: window.location.origin + "/", ...(login === "Google" ? { queryParams: { prompt: "select_account" } } : {}),
    },
  }));
  first.unmount();
  vi.resetModules();
  window.history.replaceState(null, "", "/?code=login");
  const { AuthGate: LoggedIn } = await import("../src/AuthGate");
  const { ResumeConnector, ConnectorCallbackPage } = await import("../src/ConnectorCallbackPage");
  const group = crypto.randomUUID();
  const send = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ group_id: group }));
  vi.stubGlobal("fetch", send);
  sdk.getSession.mockResolvedValueOnce({ data: { session: { access_token: "fixture" } }, error: null });
  render(<LoggedIn>{() => <Routes>
    <Route path={path} element={<ConnectorCallbackPage />} />
    <Route path="/" element={<ResumeConnector><p>チーム</p></ResumeConnector>} />
    <Route path={`/t/${group}/connectors`} element={<p>接続先の確認</p>} />
  </Routes>}</LoggedIn>, { wrapper: BrowserRouter });
  expect(sdk.init.mock.lastCall?.[0]).toMatchObject({ auth: { flowType: "pkce", detectSessionInUrl: true } });
  expect(window.location.search).toBe("?code=login");
  act(() => sdk.subscribe.mock.calls[1]?.[0]("INITIAL_SESSION", { user: { id: "sample", email: "" } }));
  await screen.findByText("接続先の確認");
  expect(send).toHaveBeenCalledExactlyOnceWith(`https://api.example.invalid/v1/groups/connectors/${name}/complete`,
    expect.objectContaining({ method: "POST", body: JSON.stringify({ code: "connector", state: "once" }) }));
  expect(window.sessionStorage.length).toBe(0);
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

it("Slack の本人連携を認証より先に URL から外し、ログイン後も同じチームでの確認を待つ", async () => {
  const path = "/t/g/settings";
  const code = "ac".repeat(32);
  window.history.replaceState(null, "", path + "#slack-link=" + code);
  const { AuthGate } = await import("../src/AuthGate");
  expect(window.location.hash).toBe("");
  expect(window.sessionStorage.length).toBe(0);
  const first = render(<AuthGate>{() => null}</AuthGate>, { wrapper: BrowserRouter });
  act(() => sdk.subscribe.mock.calls[0]?.[0]("INITIAL_SESSION", null));
  fireEvent.click(screen.getByRole("button", { name: "Google でログイン" }));
  await waitFor(() => expect(sdk.signInWithOAuth).toHaveBeenCalledWith({
    provider: "google", options: { redirectTo: window.location.origin + path, queryParams: { prompt: "select_account" } },
  }));
  first.unmount();
  vi.resetModules();
  window.history.replaceState(null, "", path + "?code=login");
  const { AuthGate: LoggedIn } = await import("../src/AuthGate");
  const { SlackLinkSettings } = await import("../src/SlackLinkSettings");
  expect(window.sessionStorage.length).toBe(0);
  expect(window.location.search).toBe("?code=login");
  const send = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  render(<LoggedIn>{({ userId }) => <SlackLinkSettings team={{ id: "g", name: "例", join_approval: "none" }} userId={userId} />}</LoggedIn>,
    { wrapper: BrowserRouter });
  act(() => sdk.subscribe.mock.calls[1]?.[0]("INITIAL_SESSION", { user: { id: "me", email: "" } }));
  await screen.findByText("Slack のアカウントとつなぎますか？");
  expect(send).not.toHaveBeenCalled();
  expect(document.body.innerHTML).not.toContain(code);
});
