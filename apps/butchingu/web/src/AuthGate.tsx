import { Fragment, useEffect, useState, type ReactNode } from "react";
import type { User } from "@supabase/supabase-js";
import { InviteEntry } from "./InviteEntry";
import { auth } from "./auth";

type Account = { userId: string; email: string; onSignOut: () => Promise<void> };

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

  async function changeSession() {
    if (!auth || pending) return;
    setPending(true);
    setError("");
    try {
      const result = user
        ? await auth.signOut({ scope: "local" })
        : await auth.signInWithOAuth({ provider: "google", options: {
          redirectTo: window.location.origin + (window.location.pathname === "/slack/callback" ? "/" : window.location.pathname),
          queryParams: { prompt: "select_account" },
        } });
      if (result.error) throw result.error;
    } catch {
      setError(user ? "ログアウトできませんでした。" : "ログインできませんでした。");
    } finally {
      setPending(false);
    }
  }

  if (user) return <Fragment key={user.id}>
    {error && <p role="alert">{error}</p>}
    {children({ userId: user.id, email: user.email ?? "", onSignOut: changeSession })}
  </Fragment>;
  const loading = Boolean(auth && user === undefined);
  return <main className="login"><section className="login-card">
    <h1>ブッチング</h1>
    <p>FELSMATA アプリと同じ Google アカウントで入ります。</p>
    <button disabled={!auth || loading || pending} onClick={() => void changeSession()}>Google でログイン</button>
    {!auth && <p role="status">設定が必要です</p>}
    {loading && <p role="status">ログイン状態を確認しています。</p>}
    {error && <p role="alert">{error}</p>}
    <small>iPhone アプリで Apple を使っている方は、先にアプリの設定で Google を連携してください。</small>
  </section></main>;
}
