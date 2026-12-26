import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthGate } from "./auth/AuthGate";
import { ConnectorCallbackPage, ResumeConnector } from "./connectors/ConnectorCallbackPage";
import { callbackPaths } from "./auth/connector-callback";
import { TeamShell } from "./TeamShell";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("アプリの表示先が見つかりません。");
createRoot(root).render(
  <BrowserRouter>
    <AuthGate>{account => <Routes>
      {Object.values(callbackPaths).map(path => <Route key={path} path={path} element={<ConnectorCallbackPage />} />)}
      <Route path="*" element={<ResumeConnector><TeamShell {...account} /></ResumeConnector>} />
    </Routes>}</AuthGate>
  </BrowserRouter>,
);
