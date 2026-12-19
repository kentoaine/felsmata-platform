import { startTransition, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Bell, CalendarDays, ChartNoAxesColumn, Check, ChevronDown, Eye, House, ListTodo, Menu as MenuIcon, Plug, Plus, Settings, Settings2,
  ShieldCheck, SquareCheck, UserRound, Users, type LucideIcon,
} from "lucide-react";
import { Link, Navigate, NavLink, useLocation, useMatch, useNavigate } from "react-router-dom";
import { listTeams as defaultListTeams, type ListTeams, type Team } from "./teams";
import { AssignedTasksPage } from "./AssignedTasksPage";
import { ConditionPage } from "./ConditionPage";
import { ConnectorsPage } from "./ConnectorsPage";
import { TasksPage } from "./TasksPage";
import { MeetingsPage } from "./MeetingsPage";
import { MuripoPage } from "./MuripoPage";
import { MuripoDestination } from "./MuripoDestination";
import { MuripoConsentPage } from "./MuripoConsent";
import { NoticesPage } from "./NoticeCard";
import { CreateTeamPage } from "./CreateTeamPage";
import { JoinPage } from "./JoinPage";
import { MembersPage } from "./MembersPage";
import { MemberDetailPage } from "./MemberDetailPage";
import { PageHeader } from "./PageHeader";
import { SettingsPage, SharePage } from "./SettingsPage";
import { TeamSettingsPage } from "./TeamSettingsPage";
import { TodayPage } from "./TodayPage";

interface NavItem { path: string; label: string; Icon: LucideIcon; needsTeam: boolean }
const navigation: { label: string; items: NavItem[] }[] = [
  { label: "チーム", items: [
    { path: "today", label: "今日", Icon: House, needsTeam: true },
    { path: "condition", label: "状態", Icon: ChartNoAxesColumn, needsTeam: true }, // TODO(Q1): 状態の共有範囲
    { path: "tasks", label: "タスク", Icon: SquareCheck, needsTeam: true },
    { path: "meetings", label: "会議", Icon: CalendarDays, needsTeam: true },
    { path: "team", label: "チーム設定", Icon: Settings2, needsTeam: true },
  ] },
  { label: "人", items: [
    { path: "members", label: "メンバー", Icon: Users, needsTeam: true }, // TODO(Q6) TODO(Q17): 招待の承認とリンクの受け渡し
  ] },
  { label: "連携", items: [
    { path: "connectors", label: "コネクタ", Icon: Plug, needsTeam: true },
    { path: "notices", label: "通知", Icon: Bell, needsTeam: true },
  ] },
  { label: "自分", items: [
    { path: "my-tasks", label: "自分の担当", Icon: ListTodo, needsTeam: false },
    { path: "share", label: "共有範囲", Icon: Eye, needsTeam: true },
    { path: "ai-consent", label: "無理ぽAI", Icon: ShieldCheck, needsTeam: false },
    { path: "settings", label: "設定", Icon: Settings, needsTeam: false },
  ] },
];
const items = navigation.flatMap(group => group.items);
const legacySettings = new Map([["#share", "share"], ["#ai-consent", "ai-consent"], ["#account", "settings"]]);
const narrowScreen = "(max-width: 900px)";

interface MenuProps {
  label: string;
  description: string;
  className: string;
  trigger: ReactNode;
  children: ReactNode;
}

function Menu({ label, description, className, trigger, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const selector = '[role^="menuitem"]';
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    const close = () => setOpen(false);
    const closeFromOutside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", closeFromOutside);
    document.addEventListener("scroll", closeFromOutside, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", closeFromOutside);
      document.removeEventListener("scroll", closeFromOutside, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function closeAndFocusButton() {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  }
  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      if (open) event.preventDefault();
      closeAndFocusButton();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(selector));
    const index = items.findIndex(item => item === event.target);
    let next = index + (event.key === "ArrowDown" ? 1 : -1);
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = items.length - 1;
    items[(next + items.length) % items.length]?.focus();
  }
  return (
    <div className={className} ref={root} onKeyDown={handleKey} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button className="menu-trigger" ref={button} aria-label={label} aria-description={description}
        aria-controls={open ? id : undefined} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {trigger}
      </button>
      {open && <div className="menu" role="menu" aria-label={label} id={id} onClick={closeAndFocusButton}>{children}</div>}
    </div>
  );
}

function useDrawer(pathname: string) {
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const open = openedAt === pathname;
  const toggle = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<"toggle" | "content" | null>(null);
  useEffect(() => {
    if (open) {
      returnFocus.current = "content";
      sidebar.current?.querySelector<HTMLElement>("button, a[href]")?.focus({ preventScroll: true });
      const closeOnEscape = (event: globalThis.KeyboardEvent) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        returnFocus.current = "toggle";
        setOpenedAt(null);
      };
      const wide = window.matchMedia?.(narrowScreen);
      const closeWhenWide = () => { if (!wide?.matches) setOpenedAt(null); };
      document.addEventListener("keydown", closeOnEscape);
      wide?.addEventListener("change", closeWhenWide);
      return () => {
        document.removeEventListener("keydown", closeOnEscape);
        wide?.removeEventListener("change", closeWhenWide);
      };
    }
    const target = returnFocus.current;
    returnFocus.current = null;
    if (target === "toggle") toggle.current?.focus({ preventScroll: true });
    if (target === "content") content.current?.focus({ preventScroll: true });
  }, [open]);
  return {
    open, toggle, sidebar, content,
    show: () => setOpenedAt(pathname),
    hide: () => { returnFocus.current = "toggle"; setOpenedAt(null); },
  };
}

interface Props {
  userId: string;
  email?: string;
  googleLogin?: boolean;
  onSignOut: () => Promise<void>;
  listTeams?: ListTeams;
}
interface TeamResult {
  loader: ListTeams;
  attempt: number;
  teams: readonly Team[] | null;
}

const teamPath = (team: Pick<Team, "id">, page: string) => `/t/${encodeURIComponent(team.id)}/${page}`;
const itemPath = (team: Team | undefined, page: string) => team ? teamPath(team, page) : `/${page}`;
// TODO(Q5): iPhone アプリの利用条件の確認は、参加側は #50 で実装済み、作成側は未実装。
const createPath = "/teams/new";

export function TeamShell({ userId, email, googleLogin, onSignOut, listTeams = defaultListTeams }: Props) {
  const [result, setResult] = useState<TeamResult>();
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const drawer = useDrawer(location.pathname);
  const detail = useMatch("/t/:teamId/members/:memberId");
  const muripo = useMatch("/t/:teamId/meetings/:meetingId/muripo");
  const shallow = useMatch("/t/:teamId/:page?");
  const topLevel = useMatch("/:page");
  const params = muripo ? { teamId: muripo.params.teamId, page: "meetings" }
    : detail ? { teamId: detail.params.teamId, page: "members" }
      : shallow?.params ?? { teamId: undefined, page: topLevel?.params.page };
  useEffect(() => {
    let active = true;
    async function load() {
      let teams: readonly Team[] | null;
      try {
        teams = await listTeams();
      } catch {
        teams = null;
      }
      if (active) setResult({ loader: listTeams, attempt, teams });
    }
    void load();
    return () => { active = false; };
  }, [attempt, listTeams]);
  if (result?.loader !== listTeams || result.attempt !== attempt) {
    return <main className="content"><p role="status">チームを読み込み中</p></main>;
  }
  const { teams } = result;
  if (!teams) {
    return <main className="content">
      <p role="alert">チーム一覧を読み込めませんでした。</p>
      <button onClick={() => setAttempt(value => value + 1)}>再試行</button>
    </main>;
  }
  if (location.pathname === "/join") return <JoinPage teams={teams} listTeams={listTeams} onJoined={updated =>
    setResult({ loader: listTeams, attempt, teams: updated })} />;
  const creating = location.pathname === createPath;
  const selectedId = creating ? new URLSearchParams(location.search).get("team") : params.teamId;
  const team = teams.find(item => item.id === selectedId) ?? teams[0];
  if (team && team.id === params.teamId && params.page === "muripo") return <Navigate replace to={teamPath(team, "meetings")} />;
  const legacy = params.page === "settings" ? legacySettings.get(location.hash) : undefined;
  if (legacy) return <Navigate replace to={itemPath(team, legacy)} />;
  const page = items.find(item => item.path === params.page && (team || !item.needsTeam));
  const accountPage = page && !page.needsTeam && !params.teamId;
  if (team && !creating && (!params.teamId || team.id !== params.teamId || !page)) {
    return <Navigate replace to={teamPath(team, accountPage ? page.path : "today")} />;
  }
  if (!team && !creating && !accountPage && location.pathname !== "/") return <Navigate replace to="/" />;
  const section = page?.path ?? "today";
  const createLink = team ? createPath + "?" + new URLSearchParams({ team: team.id }).toString() : createPath;
  const caption = team?.memberCount === undefined ? "ブッチング" : `ブッチング・${team.memberCount}人`;
  const readOnly = team?.status === "stopped";
  const current = creating ? "チームを作成" : page?.label ?? "チーム";
  const updateTeams = (updated: readonly Team[]) => setResult({ loader: listTeams, attempt, teams: updated });

  // 画面の移動は Router が transition で反映する。一覧の読み直しも同じ transition に入れ、
  // 移動前の画面（作成フォームなど）を読み直しの結果で作り直さないようにする。
  const reloadTeamsAt = (path: string) => startTransition(() => {
    setAttempt(value => value + 1);
    void navigate(path, { replace: true });
  });
  let content: ReactNode;
  if (creating) content = <CreateTeamPage onCreated={created => reloadTeamsAt(teamPath(created, "today"))} />;
  else if (section === "settings") content = <SettingsPage email={email} onSignOut={onSignOut} />;
  else if (section === "ai-consent") content = <MuripoConsentPage />;
  else if (section === "my-tasks") content = <AssignedTasksPage />;
  else if (!team) content = <main className="content task-page">
    <PageHeader title="チーム" Icon={Users} />
    <p className="empty-state">所属しているチームはありません。</p>
    <Link className="text-link" to={createPath}>チームを作成</Link>
  </main>;
  else if (section === "team") content = <TeamSettingsPage key={team.id} team={team} userId={userId}
    onRenamed={name => updateTeams(teams.map(item => item.id === team.id ? { ...item, name } : item))}
    onLeft={() => reloadTeamsAt("/")} />;
  else if (section === "share") content = <SharePage key={team.id} team={team} teams={teams} userId={userId} />;
  else if (section === "notices") content = <NoticesPage key={team.id} team={team} />;
  else if (section === "condition") content = <ConditionPage key={team.id} groupId={team.id} userId={userId} stopped={readOnly} />;
  else if (section === "connectors") content = <ConnectorsPage key={team.id} groupId={team.id} stopped={readOnly} />;
  else if (section === "members" && detail) content = <MemberDetailPage key={`${team.id}:${detail.params.memberId}`} team={team}
    userId={userId} memberId={detail.params.memberId ?? ""} />;
  else if (section === "members") content = <MembersPage key={team.id} team={team} userId={userId} onModeChange={mode =>
    updateTeams(teams.map(item => item.id === team.id ? { ...item, join_approval: mode } : item))} />;
  else if (section === "meetings" && muripo) content = <MuripoPage key={`${team.id}:${muripo.params.meetingId}`} groupId={team.id}
    meetingId={muripo.params.meetingId ?? ""} readOnly={readOnly} Destination={MuripoDestination} />;
  else if (section === "meetings") content = <MeetingsPage key={team.id} groupId={team.id} teamName={team.name} userId={userId}
    googleLogin={googleLogin} readOnly={readOnly} />;
  else if (section === "tasks") content = <TasksPage key={team.id} groupId={team.id} userId={userId} readOnly={readOnly} />;
  else content = <TodayPage key={team.id} groupId={team.id} userId={userId} readOnly={readOnly} googleLogin={googleLogin} />;

  return (
    <div className="shell" data-drawer={drawer.open ? "open" : "closed"}>
      <header className="topbar" inert={drawer.open}>
        <button ref={drawer.toggle} className="drawer-toggle" aria-label="メニューを開く" aria-expanded={drawer.open}
          aria-controls="app-sidebar" onClick={drawer.show}><MenuIcon aria-hidden="true" /></button>
        <strong>{current}</strong>
      </header>
      <div className="scrim" aria-hidden="true" onClick={drawer.hide} />
      <aside className="sidebar" id="app-sidebar" ref={drawer.sidebar}>
        <Menu className="team-switch" label="チームを切り替え" description={team?.name ?? "チーム"} trigger={<>
          <span className="team-initial" aria-hidden="true">{team ? Array.from(team.name)[0] : <Users />}</span>
          <span className="identity"><strong>{team?.name ?? "チーム"}</strong><small>{caption}</small></span>
          <ChevronDown aria-hidden="true" />
        </>}>
          <small role="presentation">所属しているチーム</small>
          {teams.map(item => (
            <Link role="menuitemradio" aria-checked={item.id === team?.id} tabIndex={-1} key={item.id} to={teamPath(item, section)}>
              <span className="team-initial" aria-hidden="true">{Array.from(item.name)[0]}</span>
              <span className="identity">{item.name}{item.memberCount !== undefined && <small>{item.memberCount}人</small>}</span>
              {team?.id === item.id && <Check aria-hidden="true" />}
            </Link>
          ))}
          <Link role="menuitem" tabIndex={-1} to={createLink}><Plus aria-hidden="true" />チームを作成</Link>
        </Menu>
        <nav aria-label="メニュー" className="team-nav">
          {navigation.map(group => <section key={group.label} aria-labelledby={`nav-${group.label}`}>
            <h2 id={`nav-${group.label}`}>{group.label}</h2>
            {group.items.map(({ path, label, Icon, needsTeam }) => {
              const content = <><Icon aria-hidden="true" />{label}</>;
              return team || !needsTeam
                ? <NavLink key={path} to={itemPath(team, path)} className="nav-link">{content}</NavLink>
                : <span key={path} aria-disabled="true" className="nav-link">{content}</span>;
            })}
          </section>)}
        </nav>
        <Menu className="account" label="自分のメニュー" description={email ?? "あなた"} trigger={<>
          <span className="avatar"><UserRound aria-hidden="true" /></span>
          <span className="identity"><strong>あなた</strong><small>{email}</small></span><ChevronDown aria-hidden="true" />
        </>}>
          <Link role="menuitem" tabIndex={-1} to={itemPath(team, "settings")}>設定</Link>
          <button role="menuitem" tabIndex={-1} onClick={() => void onSignOut()}>ログアウト</button>
        </Menu>
      </aside>
      <div className="main" ref={drawer.content} tabIndex={-1} inert={drawer.open}>{content}</div>
    </div>
  );
}
