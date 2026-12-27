import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router-dom";
import { apiErrorCode } from "../api";
import { callbackProvider, forgetConnectorCallback, pendingCallbackPath, takeConnectorCallback } from "../auth/connector-callback";
import { connectorProblem, connectors, labels } from "./connectors";

export function ResumeConnector({ children }: { children: ReactNode }) {
  const path = pendingCallbackPath();
  return path ? <Navigate replace to={path} /> : children;
}

export function ConnectorCallbackPage() {
  const [callback] = useState(takeConnectorCallback);
  const [groupId, setGroupId] = useState("");
  const [problem, setProblem] = useState("");
  const completion = useRef<ReturnType<typeof connectors.complete> | null>(null);
  useEffect(() => {
    if (!callback?.code || !callback.state) {
      forgetConnectorCallback();
      return;
    }
    let active = true;
    completion.current ??= connectors.complete(callback.provider, callback.code, callback.state).finally(forgetConnectorCallback);
    void completion.current.then(({ group_id }) => { if (active) setGroupId(group_id); },
      async (error: unknown) => {
        const code = await apiErrorCode(error);
        if (active) setProblem(connectorProblem(callback.provider, code));
      });
    return () => { active = false; };
  }, [callback]);
  if (groupId) return <Navigate replace to={`/t/${groupId}/connectors`} />;
  const name = callbackProvider();
  return <main className="content"><h1>{name && labels[name]} の接続</h1>
    {problem || !callback?.code || !callback.state
      ? <><p role="alert">{problem || "接続を完了できませんでした。チームのコネクタからもう一度お試しください。"}</p><Link to="/">チームに戻る</Link></>
      : <p role="status">接続を確認しています。</p>}
  </main>;
}
