import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { AuthGate } from "./AuthGate";
import { TeamShell } from "./TeamShell";
import { InviteEntry } from "./InviteEntry";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("アプリの表示先が見つかりません。");
createRoot(root).render(
  <BrowserRouter>
    <InviteEntry><AuthGate>{account => <TeamShell {...account} />}</AuthGate></InviteEntry>
  </BrowserRouter>,
);
