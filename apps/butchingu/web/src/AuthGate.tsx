import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { InviteEntry } from "./InviteEntry";
import { auth, googleLogin } from "./auth";
import { callbackProvider } from "./connector-callback";
import { forgetSavedSlackLink, saveSlackLinkForLogin } from "./slack-link";

type Account = { userId: string; email: string; googleLogin: boolean; onSignOut: () => Promise<void> };

type AuthGateProps = { children: (account: Account) => ReactNode };

export function AuthGate({ children }: AuthGateProps) {
  return <InviteEntry><SessionGate>{children}</SessionGate></InviteEntry>;
}

function SessionGate({ children }: AuthGateProps) {
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const { search, hash } = window.location;
    const returning = new URLSearchParams(search).has("code") || /[?#&]error=/.test(search + hash);
    const subscription = auth?.onAuthStateChange((event, session) => {
      setUser(session?.user.is_anonymous ? null : session?.user ?? null);
      setError(event === "INITIAL_SESSION" && returning && !session ? "ログインできませんでした。" : "");
    }).data.subscription;
    return () => subscription?.unsubscribe();
  }, []);

  async function changeSession(provider?: "google" | "apple") {
    if (!auth || pending) return;
    setPending(true);
    setError("");
    try {
      const redirectTo = window.location.origin + (callbackProvider() ? "/" : window.location.pathname);
      if (provider) saveSlackLinkForLogin();
      const result = provider
        ? await auth.signInWithOAuth({ provider, options: {
          redirectTo, ...(provider === "google" ? { queryParams: { prompt: "select_account" } } : {}),
        } })
        : await auth.signOut({ scope: "local" });
      if (result.error) throw result.error;
    } catch {
      if (provider) forgetSavedSlackLink();
      setError(provider ? "ログインできませんでした。" : "ログアウトできませんでした。");
    } finally {
      setPending(false);
    }
  }

  if (user) return <Fragment key={user.id}>
    {error && <p role="alert">{error}</p>}
    {children({ userId: user.id, email: user.email ?? "", googleLogin: googleLogin(user), onSignOut: () => changeSession() })}
  </Fragment>;
  const loading = Boolean(auth && user === undefined);
  return <main className="login"><section className="login-card">
    <h1>ブッチング</h1>
    <p>FELSMATA アプリと同じアカウントで入ります。</p>
    <button disabled={!auth || loading || pending} onClick={() => void changeSession("google")}>Google でログイン</button>
    <button disabled={!auth || loading || pending} onClick={() => void changeSession("apple")}>Apple でログイン</button>
    {!auth && <p role="status">設定が必要です</p>}
    {loading && <p role="status">ログイン状態を確認しています。</p>}
    {error && <p role="alert">{error}</p>}
  </section></main>;
}
