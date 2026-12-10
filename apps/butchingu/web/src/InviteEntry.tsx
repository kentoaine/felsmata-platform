import { useEffect, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export const inviteStorageKey = "butchingu.join.invite";

export function InviteEntry({ children }: { children: ReactNode }) {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const invite = pathname === "/join" && !new URLSearchParams(hash.slice(1)).has("error") ? hash.slice(1) : "";
  useEffect(() => {
    if (!invite) return;
    sessionStorage.setItem(inviteStorageKey, invite);
    void navigate({ pathname, search }, { replace: true });
  }, [invite, navigate, pathname, search]);
  return invite ? null : children;
}
