import { useRef, useState, type ButtonHTMLAttributes, type CSSProperties } from "react";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { memberInitial, type Member } from "../teams/members";
import { canEditTask, typeColor, type Task, type TaskDates, type TaskType } from "./tasks";
import { layoutTimeline, shiftDates, type TimelinePeriod } from "./timelineLayout";
import { TaskDateGroup } from "./TaskViews";

interface Props {
  tasks: readonly Task[];
  types: readonly TaskType[];
  members: readonly Member[];
  onOpen: (task: Task, dates?: TaskDates) => void;
  onAdd: () => void;
  kind: Task["kind"];
  editor?: Member;
  period: TimelinePeriod;
  onPeriodChange: (period: TimelinePeriod) => void;
}
const monthDay = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", timeZone: "UTC" });
const weekday = new Intl.DateTimeFormat("ja-JP", { weekday: "short", timeZone: "UTC" });
const memberPrefix = "メンバー ";

const datesLabel = ({ startAt, dueAt }: TaskDates) => startAt ? `${startAt} 〜 ${dueAt}` : `期限 ${dueAt}`;

function useDateMove(onOpen: Props["onOpen"]) {
  const [move, setMove] = useState<{ task: Task; days: number }>();
  const drag = useRef<{ id: number; origin: number; dayWidth: number; moved: boolean } | null>(null);
  const ignoreClick = useRef(false);
  function cancel() {
    if (drag.current) ignoreClick.current = true;
    drag.current = null;
    setMove(undefined);
  }
  function controls(task: Task, width: number, movable: boolean): ButtonHTMLAttributes<HTMLButtonElement> {
    if (!movable) return { onClick: () => onOpen(task) };
    const days = move?.task === task ? move.days : 0;
    function open(delta: number) {
      cancel();
      onOpen(task, delta ? shiftDates(task, delta) : undefined);
    }
    return {
      "aria-keyshortcuts": "ArrowLeft ArrowRight Enter Escape",
      onClick(event) {
        if (!ignoreClick.current || !event.detail) open(days);
      },
      onKeyDown(event) {
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "Escape") cancel();
        else if (event.key === "Enter" && days) {
          event.preventDefault();
          open(days);
        } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const step = event.shiftKey ? 7 : 1;
          setMove({ task, days: days + (event.key === "ArrowLeft" ? -step : step) });
        }
      },
      onBlur: () => setMove(undefined),
      onPointerDown(event) {
        if (event.button !== 0 || drag.current) return;
        ignoreClick.current = false;
        const dayWidth = event.currentTarget.getBoundingClientRect().width / width;
        if (!dayWidth) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, origin: event.clientX, dayWidth, moved: false };
      },
      onPointerMove(event) {
        const pointer = drag.current;
        if (pointer?.id !== event.pointerId) return;
        const delta = Math.round((event.clientX - pointer.origin) / pointer.dayWidth);
        if (delta === days) return;
        pointer.moved = true;
        setMove({ task, days: delta });
      },
      onPointerUp(event) {
        const pointer = drag.current;
        if (pointer?.id !== event.pointerId) return;
        const delta = Math.round((event.clientX - pointer.origin) / pointer.dayWidth);
        if (delta) open(delta);
        else if (pointer.moved) cancel();
        else drag.current = null;
      },
      onPointerCancel: cancel,
      onLostPointerCapture(event) {
        if (drag.current?.id === event.pointerId) cancel();
      },
    };
  }
  return { move, controls };
}

export function Timeline({ tasks, types, members, kind, editor, onOpen, onAdd, period, onPeriodChange }: Props) {
  const { scale, weekOffset } = period;
  const { move, controls } = useDateMove(onOpen);
  if (!tasks.length) return <section className="timeline timeline-empty task-actions" aria-label="タスクのガントチャート">
    <p role="status">表示するタスクはありません。</p>
    {editor && <button aria-haspopup="dialog" onClick={onAdd}><Plus aria-hidden="true" />タスクを追加</button>}
  </section>;
  const names = kind === "team" ? [...members, { id: "", name: "担当なし" }] : members;
  const { days, first, last, todayIndex, ticks, rows, undated, outOfRange } = layoutTimeline(tasks, names, scale, new Date(), weekOffset);
  const geometry = { "--days": days, "--ticks": ticks.length, "--today": `${(todayIndex + 0.5) / days * 100}%` };
  const changeWeek = (weekOffset: number) => onPeriodChange({ scale, weekOffset });
  return <section className="timeline" aria-label="タスクのガントチャート">
    <header className="timeline-tools">
      <h2 aria-live="polite">{first.replaceAll("-", "/")} 〜 {last.replaceAll("-", "/")}</h2>
      <div role="group" aria-label="表示期間">
        <button aria-label="前の期間" onClick={() => changeWeek(weekOffset - days / 7)}><ChevronLeft aria-hidden="true" /></button>
        <button onClick={() => changeWeek(0)}>今週</button>
        <button aria-label="次の期間" onClick={() => changeWeek(weekOffset + days / 7)}><ChevronRight aria-hidden="true" /></button>
      </div>
      <div role="group" aria-label="目盛り">{(["day", "week"] as const).map(value =>
        <button key={value} aria-pressed={scale === value} onClick={() => onPeriodChange({ scale: value, weekOffset })}>{value === "day" ? "日" : "週"}</button>)}</div>
    </header>
    <div className="timeline-tools timeline-legend">
      {types.map(type => <span key={type.id}><i style={{ color: typeColor(type) }} aria-hidden="true">●</i> {type.name}</span>)}
      <span>◆ 期限のみ</span>
      {rows.some(row => row.items.some(item => canEditTask(item.task, editor))) && <small role="status">{move?.days
        ? `${datesLabel(shiftDates(move.task, move.days))} ・ Enter で確認、Esc で取消`
        : "ドラッグか左右キーで移動。Enter で確認、Esc で取消"}</small>}
    </div>
    <div className="timeline-scroll" tabIndex={0} aria-label="担当別の日程" role="region">
      <div className="timeline-grid" data-today={todayIndex >= 0 && todayIndex < days} style={geometry as CSSProperties}>
        <div className="timeline-name">担当</div>
        <div className="timeline-ticks">{ticks.map((date, i) =>
          <time key={date.getTime()} dateTime={date.toISOString().slice(0, 10)} aria-current={i === Math.floor(todayIndex * ticks.length / days) ? "date" : undefined}>
            {monthDay.format(date)}<small>{scale === "day" ? weekday.format(date) : "の週"}</small>
          </time>)}</div>
        {rows.map(({ member, items }) => <div className="timeline-row" key={member.id} role="group" aria-label={member.name}>
          <div className="timeline-name" title={member.name}>
            <i aria-hidden="true">{member.id && memberInitial(member.name)}</i>
            <span>{member.name.startsWith(memberPrefix)
              ? <><span className="timeline-prefix">{memberPrefix}</span>{member.name.slice(memberPrefix.length)}</> : member.name}</span>
          </div>
          <div className="timeline-track">{items.map(({ task, start, end, left, right, point, labelOutside, labelFirst, lane }) => {
            const movable = canEditTask(task, editor);
            const delta = movable && move?.task === task ? move.days : 0;
            return <button key={task.id} className={labelOutside ? "timeline-labeled" : "timeline-bar"} data-done={task.status === "done"}
              title={`${task.title}（${datesLabel(task)}）`} aria-description={datesLabel(task)} data-movable={movable} {...controls(task, right - left, movable)}
              style={{ gridColumn: `${left + 1} / ${right + 1}`, gridRow: lane + 1, "--tone": typeColor(types.find(type => type.id === task.typeId)),
                translate: delta ? `${delta / (right - left) * 100}%` : undefined,
                "--mark-width": `${(end - start) / (right - left) * 100}%`, flexDirection: labelFirst ? "row-reverse" : "row" } as CSSProperties}>
              {labelOutside && <i className={point ? undefined : "timeline-bar"} aria-hidden="true">{point && "◆"}</i>}<span>{task.title}</span>
            </button>;
          })}</div>
        </div>)}
      </div>
    </div>
    <TaskDateGroup label="期限未設定" tasks={undated} onOpen={onOpen} />
    <TaskDateGroup label="表示期間外のタスク" tasks={outOfRange} onOpen={onOpen} />
  </section>;
}
