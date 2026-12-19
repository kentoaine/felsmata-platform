import { CalendarDays, ChevronRight, Eye, Plug, Smartphone, UserPlus, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import type { SetupItem, SetupStep } from "./setup";

interface StepView { title: string; note: string; Icon: LucideIcon; link?: { label: string; page: string } }

function stepView(id: SetupStep, googleLogin: boolean): StepView {
  switch (id) {
    case "invite": return {
      title: "メンバーを招待", note: "招待リンクを送ります。", Icon: UserPlus, link: { label: "招待リンクを作る", page: "members" },
    };
    case "share": return {
      title: "あなたの共有範囲", note: "いまは非公開です。", Icon: Eye, link: { label: "共有範囲を選ぶ", page: "share" },
    };
    case "record": return {
      title: "今日の余裕を記録", note: "iPhone の FELSMATA で記録します。Web からは記録できません。", Icon: Smartphone,
    };
    case "meeting": return {
      title: "会議を登録", note: "出にくい会議に、無理ぽで連絡文を用意できます。", Icon: CalendarDays,
      link: { label: googleLogin ? "Google カレンダーから読み込む" : "会議を登録", page: "meetings" },
    };
    case "connect": return {
      title: "連携先を選ぶ", note: "チームのお知らせを届ける先です。", Icon: Plug, link: { label: "連携先を選ぶ", page: "connectors" },
    };
  }
}

export function SetupChecklist({ items, base, googleLogin = false }: { items: SetupItem[]; base: string; googleLogin?: boolean }) {
  if (!items.length) return null;
  const done = items.filter(item => item.done).length;
  return <section className="today-card setup-card" aria-labelledby="today-setup">
    <header className="task-spread">
      <h2 id="today-setup">はじめに</h2>
      <strong className="today-count" aria-label={`${items.length}件中${done}件済み`}>{done}<small>/ {items.length}</small></strong>
    </header>
    <span className="setup-progress" aria-hidden="true">
      {items.map(item => <i key={item.id} data-done={item.done} />)}
    </span>
    <ol className="setup-steps">
      {items.flatMap((item, index) => {
        if (item.done) return [];
        const { title, note, Icon, link } = stepView(item.id, googleLogin);
        return [<li key={item.id}>
          <span className="setup-number" aria-hidden="true">{index + 1}</span>
          <Icon className="setup-icon" aria-hidden="true" />
          <span className="setup-text"><strong>{title}</strong><small>{note}</small></span>
          {link && <Link className="setup-link" to={`${base}/${link.page}`}>{link.label}<ChevronRight aria-hidden="true" /></Link>}
        </li>];
      })}
    </ol>
  </section>;
}
