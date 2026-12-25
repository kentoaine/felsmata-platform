import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CalendarDays, ChartNoAxesColumn, Check, ChevronDown, SquareCheck, Plug, Plus, Settings, UserRound, Users } from "lucide-react";
import { Link, Navigate, NavLink, useLocation, useMatch, useNavigate } from "react-router-dom";
import { listTeams as defaultListTeams, type ListTeams, type Team } from "./teams";
import { ConditionPage } from "./ConditionPage";
import { ConnectorsPage } from "./ConnectorsPage";
import { TasksPage } from "./TasksPage";
import { useDayRefresh } from "./dayRefresh";
import { MeetingsPage } from "./MeetingsPage";
import { MuripoPage } from "./MuripoPage";
import { MuripoDestination } from "./MuripoDestination";
import { CreateTeamPage } from "./CreateTeamPage";
import { JoinPage } from "./JoinPage";
import { MembersPage } from "./MembersPage";
import { MemberDetailPage } from "./MemberDetailPage";
import { SettingsPage } from "./SettingsPage";
import { hasSlackLink, receiveSlackLink } from "./slack-link";

const navigation = [
  { path: "condition", label: "状態", title: "コンディション", Icon: ChartNoAxesColumn }, // TODO(Q1): 状態の共有範囲
  { path: "tasks", label: "タスク", title: "タスク", Icon: SquareCheck },
  { path: "meetings", label: "会議", title: "会議", Icon: CalendarDays },
  { path: "members", label: "メンバー", title: "メンバー", Icon: Users }, // TODO(Q6) TODO(Q17): 招待の承認とリンクの受け渡し
  { path: "connectors", label: "コネクタ", title: "コネクタ", Icon: Plug },
];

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
// TODO(Q5): iPhone アプリの利用条件の確認は、参加側は #50 で実装済み、作成側は未実装。
const createPath = "/teams/new";
const settingsSections = new Map([["#share", "共有設定"], ["#account", "アカウント"], ["#ai-consent", "無理ぽAI の同意"]]);

export function TeamShell({ userId, email, googleLogin, onSignOut, listTeams = defaultListTeams }: Props) {
  const [result, setResult] = useState<TeamResult>();
  const [attempt, setAttempt] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const linking = hasSlackLink(location.hash);
  useEffect(() => {
    const { pathname, search, hash } = location;
    receiveSlackLink(pathname, hash, userId);
    if (linking) void navigate({ pathname, search }, { replace: true });
  }, [linking, location, navigate, userId]);
  const [created, setCreated] = useState<{ from: string; path: string }>();
  const detail = useMatch("/t/:teamId/members/:memberId");
  const muripo = useMatch("/t/:teamId/meetings/:meetingId/muripo");
  const shallow = useMatch("/t/:teamId/:page?");
  const tick = useDayRefresh(Boolean(shallow || muripo || detail));
  const params = muripo ? { teamId: muripo.params.teamId, page: "meetings" }
    : detail ? { teamId: detail.params.teamId, page: "members" } : shallow?.params;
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
  }, [attempt, listTeams, tick, userId]);
  if (linking || result?.loader !== listTeams || result.attempt !== attempt) {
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
  if (creating && created?.from === location.key) return <Navigate replace to={created.path} />;
  const selectedId = creating ? new URLSearchParams(location.search).get("team") : params?.teamId;
  const team = teams.find(item => item.id === selectedId) ?? teams[0];
  if (team && team.id === params?.teamId && params.page === "muripo") return <Navigate replace to={teamPath(team, "meetings")} />;
  const page = navigation.find(item => item.path === params?.page);
  const accountSettings = location.pathname === "/settings";
  const settings = params?.page === "settings" || accountSettings;
  if (team && !creating && (!params || team.id !== params.teamId || (!page && !settings))) {
    const target = accountSettings ? teamPath(team, "settings") + location.hash : teamPath(team, "tasks");
    return <Navigate replace to={target} />;
  }
  if (!team && !creating && !accountSettings && location.pathname !== "/") return <Navigate replace to="/" />;
  const section = settings ? "settings" : page?.path ?? "tasks";
  const settingsPath = team ? teamPath(team, "settings") : "/settings";
  const createLink = team ? createPath + "?" + new URLSearchParams({ team: team.id }).toString() : createPath;
  const settingsTitle = settingsSections.get(location.hash) ?? "設定";
  const heading = page ?? { title: "チーム", Icon: Users };
  const caption = team?.memberCount === undefined ? "ブッチング" : `ブッチング・${team.memberCount}人`;
  return (
    <div className="shell">
      <aside className="sidebar">
        <Menu className="team-switch" label="チームを切り替え" description={team?.name ?? "チーム"} trigger={<>
          <span className="team-initial" aria-hidden="true">{team ? Array.from(team.name)[0] : <Users />}</span>
          <span className="identity"><strong>{team?.name ?? "チーム"}</strong><small>{caption}</small></span>
          <ChevronDown aria-hidden="true" />
        </>}>
          <small role="presentation">所属しているチーム</small>
          {teams.map(item => (
            <Link role="menuitemradio" aria-checked={item.id === team?.id} tabIndex={-1} key={item.id}
              to={teamPath(item, section) + (settings ? location.hash : "")}>
              <span className="team-initial" aria-hidden="true">{Array.from(item.name)[0]}</span>
              <span className="identity">{item.name}{item.memberCount !== undefined && <small>{item.memberCount}人</small>}</span>
              {team?.id === item.id && <Check aria-hidden="true" />}
            </Link>
          ))}
          <Link role="menuitem" tabIndex={-1} to={createLink}><Plus aria-hidden="true" />チームを作成</Link>
        </Menu>
        <nav aria-label="チーム" className="team-nav">
          {navigation.map(({ path, label, title, Icon }) => {
            const content = <><Icon aria-hidden="true" />{label}</>;
            return team
              ? <NavLink key={path} to={teamPath(team, path)} title={title} className="nav-link">{content}</NavLink>
              : <span key={path} aria-disabled="true" title={title} className="nav-link">{content}</span>;
          })}
        </nav>
        <Menu className="account" label="自分のメニュー" description={email ?? "あなた"} trigger={<>
          <span className="avatar"><UserRound aria-hidden="true" /></span>
          <span className="identity"><strong>あなた</strong><small>{email}</small></span><Settings aria-hidden="true" />
        </>}>
          {Array.from(settingsSections, ([hash, label]) => (
            <Link key={hash} role="menuitem" tabIndex={-1} to={settingsPath + hash}>{label}</Link>
          ))}
          <Link role="menuitem" tabIndex={-1} to={settingsPath}>設定</Link>
          <button role="menuitem" tabIndex={-1} onClick={() => void onSignOut()}>ログアウト</button>
        </Menu>
      </aside>
      {settings ? <SettingsPage team={team} teams={teams} userId={userId} email={email}
        hash={settingsSections.has(location.hash) ? location.hash : ""} title={settingsTitle} onSignOut={onSignOut} />
        : creating ? <CreateTeamPage onCreated={team => {
          setCreated({ from: location.key, path: teamPath(team, "tasks") });
          setAttempt(value => value + 1);
        }} />
        : team && section === "tasks"
        ? <TasksPage key={team.id} groupId={team.id} userId={userId} readOnly={team.status === "stopped"} />
        : team && section === "meetings" && muripo
        ? <MuripoPage key={`${team.id}:${muripo.params.meetingId}`} groupId={team.id} meetingId={muripo.params.meetingId ?? ""}
          userId={userId} readOnly={team.status === "stopped"} Destination={MuripoDestination} />
        : team && section === "meetings"
        ? <MeetingsPage key={team.id} groupId={team.id} teamName={team.name} userId={userId}
          googleLogin={googleLogin} readOnly={team.status === "stopped"} />
        : team && section === "members" && detail
        ? <MemberDetailPage key={`${team.id}:${detail.params.memberId}`} team={team} userId={userId} memberId={detail.params.memberId ?? ""} />
        : team && section === "members"
        ? <MembersPage key={team.id} team={team} userId={userId} onModeChange={mode =>
          setResult(current => current?.teams ? { ...current, teams: current.teams.map(item =>
            item.id === team.id ? { ...item, join_approval: mode } : item) } : current)} />
        : team && section === "condition"
        ? <ConditionPage key={team.id} groupId={team.id} userId={userId} stopped={team.status === "stopped"} />
        : team && section === "connectors" && !creating
        ? <ConnectorsPage key={team.id} groupId={team.id} stopped={team.status === "stopped"} />
        : <main className="content">
        <h1><heading.Icon aria-hidden="true" />{heading.title}</h1>
        {!team ? <Link to={createPath}>チームを作成</Link> : <p className="placeholder">準備中</p>}
      </main>}
    </div>
  );
}
