import { useState, type CSSProperties } from "react";
import { memberInitial, typeColor, type Member, type Task, type TaskType } from "./tasks";
import { layoutTimeline, type Scale } from "./timelineLayout";
import { TaskDateGroup } from "./TaskViews";
import "./timeline.css";

interface Props {
  tasks: readonly Task[];
  types: readonly TaskType[];
  members: readonly Member[];
  onOpen: (task: Task) => void;
  kind?: Task["kind"];
}
const monthDay = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("ja-JP", { weekday: "short", timeZone: "UTC" });

export function Timeline({ tasks, types, members, kind = "team", onOpen }: Props) {
  const [scale, setScale] = useState<Scale>("day");
  const names = kind === "team" ? [...members, { id: "", name: "担当なし" }] : members;
  const { days, todayIndex, ticks, rows, undated, outOfRange } = layoutTimeline(tasks, names, scale, new Date());
  const geometry = { "--days": days, "--ticks": ticks.length, "--today": `${(todayIndex + 0.5) / days * 100}%` };
  return <section className="timeline" aria-label="タスクのガントチャート">
    <header className="timeline-tools">
      {types.map(type => <span key={type.id}><i style={{ color: typeColor(type) }} aria-hidden="true">●</i> {type.name}</span>)}
      <span>◆ 期限のみ</span>
      <div role="group" aria-label="目盛り">{(["day", "week"] as const).map(value =>
        <button key={value} aria-pressed={scale === value} onClick={() => setScale(value)}>{value === "day" ? "日" : "週"}</button>)}</div>
    </header>
    <div className="timeline-scroll" tabIndex={0} aria-label="担当別の日程" role="region">
      <div className="timeline-grid" style={geometry as CSSProperties}>
        <div className="timeline-name">担当</div>
        <div className="timeline-ticks">{ticks.map((date, i) =>
          <span key={date.getTime()} aria-current={i === Math.floor(todayIndex * ticks.length / days) ? "date" : undefined}>
            {monthDay.format(date)}<small>{scale === "day" ? weekday.format(date) : "の週"}</small>
          </span>)}</div>
        {rows.map(({ member, items }) => <div className="timeline-row" key={member.id} role="group" aria-label={member.name}>
          <div className="timeline-name"><i aria-hidden="true">{member.id && memberInitial(member.name)}</i>{member.name}</div>
          <div className="timeline-track">{items.map(({ task, start, end, left, right, point, labelOutside, labelFirst, lane }) =>
            <button key={task.id} className={labelOutside ? "timeline-labeled" : "timeline-bar"} data-done={task.status === "done"}
              title={`${task.title}（${task.startAt ? task.startAt + "〜" : "期限 "}${task.dueAt}）`} onClick={() => onOpen(task)}
              style={{ gridColumn: `${left + 1} / ${right + 1}`, gridRow: lane + 1, "--tone": typeColor(types.find(type => type.id === task.typeId)),
                "--mark-width": `${(end - start) / (right - left) * 100}%`, flexDirection: labelFirst ? "row-reverse" : "row" } as CSSProperties}>
              {labelOutside && <i className={point ? undefined : "timeline-bar"} aria-hidden="true">{point && "◆"}</i>}<span>{task.title}</span>
            </button>)}</div>
        </div>)}
      </div>
    </div>
    <TaskDateGroup label="期限未設定" tasks={undated} onOpen={onOpen} />
    <TaskDateGroup label="表示期間外のタスク" tasks={outOfRange} onOpen={onOpen} />
  </section>;
}
