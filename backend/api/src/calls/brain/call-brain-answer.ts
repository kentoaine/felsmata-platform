import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { CONFIRM_OFFER, type GeneratedTurn, type HeardHistory, type TurnRequest } from "./call-brain-history";
import type { CallCandidate } from "./call-brain-plan";
import type { SystemTool } from "./call-brain-provider";
import { contextSources, currentPlanTime, type TurnContext } from "./call-brain-session";
import { closeShort, shortRemaining } from "./call-brain-short";
import { ACKNOWLEDGE, CHECKING, checkSentence, GOODBYE, LATER, replacements, spokenTitle } from "./call-brain-speech";
import type { CallToolState } from "./call-brain-tools";
import type { Env } from "../../env";
import { withinDeadline } from "../../http";
import type { ToolResult } from "../../mcp/tool-run";

export type ToolResponse = { result: ToolResult } & Pick<CallToolState, "trial" | "selection">;
const waiting = [ACKNOWLEDGE, "うん、少し待ってね。", "うん、聞こえとるよ。"];

export interface TurnInput {
  call: TurnContext;
  use: (name: string, args: unknown, text: string) => Promise<ToolResponse>;
  request: TurnRequest;
  history: HeardHistory;
  env: Env;
  received: number;
  signal: AbortSignal;
  send: (text: string) => void;
}

export interface ClientTool {
  name: SystemTool | "note_item";
  args: Record<string, string>;
  id?: string;
}

function dateTime(iso: string, zone: string) {
  const at = Date.parse(iso);
  const minutes = localMinuteOfDay(at, zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${localDate(at, zone)} ${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export class Answer {
  readonly record: GeneratedTurn = {
    text: "", metrics: { cachedTokens: 0, tools: [], checkMs: 0, replaced: 0, codes: [] },
  };
  readonly clientTools: ClientTool[] = [];
  readonly sources: string[];
  readonly titles: string[];
  readonly results: string[] = [];
  readonly utterances: string[];
  readonly stop: AbortSignal;
  #replacementSpoken = false;

  constructor(readonly input: TurnInput) {
    this.stop = AbortSignal.any([input.signal, AbortSignal.timeout(this.remainingMs)]);
    this.utterances = input.history.lines.filter(line => line.role === "user").map(line => line.content);
    this.titles = [...input.call.tasks.map(t => t.title), ...input.call.actionTitles ?? []];
    this.sources = [...contextSources(input.call), ...input.history.lines.filter(line => line.role === "assistant").map(line => line.content)];
    if (input.history.unknown) this.record.metrics.codes.push("unverified_history");
  }

  get remainingMs() {
    return Math.max(0, this.input.received + 6000 - Date.now());
  }

  checkTime() {
    this.stop.throwIfAborted();
    if (!this.remainingMs) throw new Error("timeout");
  }

  say(text: string) {
    const { send, received, signal } = this.input;
    if (signal.aborted || !text) return;
    this.record.metrics.firstChunkMs ??= Date.now() - received;
    this.record.text += text;
    send(text);
  }

  acknowledge() {
    if (this.record.text || this.record.metrics.firstTokenMs !== undefined) return;
    const previous = waiting.indexOf(this.input.history.lastAcknowledgement);
    const message = waiting[(previous + 1) % waiting.length] ?? ACKNOWLEDGE;
    this.record.acknowledgement = message;
    this.say(message);
  }

  get hasSpeech() {
    return !!this.record.text && this.record.text !== this.record.acknowledgement;
  }

  get hasQuestion() {
    return /[?？]/u.test(this.record.text);
  }

  sentence(value: string) {
    const started = Date.now();
    const { text, code } = checkSentence(value, this.utterances, this.sources, this.results, this.titles);
    const { metrics } = this.record;
    metrics.checkMs += Date.now() - started;
    if (code) {
      metrics.replaced++;
      metrics.codes.push(code);
      return;
    }
    if (!this.record.text.endsWith(text)) this.say(text);
  }

  speakReplacement() {
    if (this.#replacementSpoken || this.hasQuestion) return;
    const { codes } = this.record.metrics;
    const code = (["health", "number", "unchecked"] as const).find(key => codes.includes(key));
    if (!code) return;
    const previous = this.input.history.delivered.at(-1)?.text;
    const message = replacements[code];
    this.say(previous?.endsWith(message) ? "それで、どうしたい？" : message);
    this.#replacementSpoken = true;
  }

  system(name: SystemTool, reason: string, id?: string, farewell = GOODBYE) {
    this.speakReplacement();
    if (this.hasQuestion) return;
    if (name === "end_call") this.say(farewell);
    if (this.input.request.systems.includes(name)) this.clientTools.push({ name, args: { reason }, id });
  }

  note(candidate: CallCandidate) {
    const { call, request } = this.input;
    const change = candidate.effect;
    if (change && "startAt" in change && Date.parse(change.startAt) < currentPlanTime(call)) {
      this.say("その開始時刻はもう過ぎたよ。" + LATER);
      return;
    }
    const task = call.tasks.find(t => t.id === change?.taskId);
    const zone = call.timeZone;
    if (!request.canNote || !change || !task || !zone) {
      this.say("うん、方向は分かったよ。変更はまだしてないよ。");
      return;
    }
    this.say("うん、通話のあとで確認できるように残すね。");
    this.clientTools.push({ name: "note_item", args: {
      group: "plan", title: Array.from(task.title).slice(0, 40).join(""), candidateId: candidate.id,
      ...("startAt" in change ? { start: dateTime(change.startAt, zone) } : { due: dateTime(change.dueAt, zone) }),
    } });
    this.record.confirmed = candidate.id;
  }

  offer(candidate: CallCandidate) {
    if (candidate.slot && candidate.slot.start < currentPlanTime(this.input.call)) {
      this.say(`今から${spokenTitle(candidate.slot.title)}を始めるのはどう？`);
      return;
    }
    this.say(candidate.speech);
    this.say(candidate.effect && this.input.request.canNote ? CONFIRM_OFFER : "この方向はどう？");
    this.record.proposal = candidate;
  }

  async use(name: string, args: unknown, text = this.input.history.latest) {
    const { use, call } = this.input;
    const { metrics } = this.record;
    const label = name === "recall" || name === "try_plan" || name === "propose" ? name : "unknown";
    const trying = label === "try_plan";
    this.checkTime();
    const budget = Math.min(trying ? 1500 : 400, shortRemaining(call), this.remainingMs);
    if (!budget) {
      closeShort(this);
      return;
    }
    if (trying && !this.record.text.includes(CHECKING)) this.say(CHECKING);
    const started = Date.now();
    const brain = await withinDeadline(budget, () => use(name, args, text));
    const result = brain?.result;
    const ms = Date.now() - started;
    metrics.tools.push({ name: label, ms });
    this.checkTime();
    if (!shortRemaining(call)) {
      closeShort(this);
      return;
    }
    if (!result || ms >= budget || result.kind === "blocked" || result.kind === "fatal") {
      metrics.codes.push(!result || ms >= budget ? "timeout" : "tool_error");
      this.say(trying ? LATER : "そこは今、確かめられんかったよ。");
      return;
    }
    if (result.kind === "respond_to_model") return { code: result.code, fix: result.fix };
    if (brain.selection) {
      this.offer(brain.selection);
      return;
    }
    if (brain.trial) {
      const trial = brain.trial;
      if (trial.outcome === "unknown") this.say(LATER);
      else {
        if (trial.outcome === "short") this.say(trial.reason);
        if (trial.candidate) this.offer(trial.candidate);
        else this.say(LATER);
      }
      return;
    }
    return result.forModel;
  }
}
