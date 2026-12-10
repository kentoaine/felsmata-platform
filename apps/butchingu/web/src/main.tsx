import { createRoot } from "react-dom/client";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthGate } from "./AuthGate";
import { SlackCallbackPage } from "./SlackPage";
import { TeamShell } from "./TeamShell";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("アプリの表示先が見つかりません。");
createRoot(root).render(
  <BrowserRouter>
    <AuthGate>{(account) => <Routes>
      <Route path="/slack/callback" element={<SlackCallbackPage />} />
      <Route path="*" element={<TeamShell {...account} />} />
    </Routes>}</AuthGate>
  </BrowserRouter>,
);
