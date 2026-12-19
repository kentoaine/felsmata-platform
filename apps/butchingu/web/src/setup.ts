export type SetupStep = "invite" | "share" | "record" | "meeting" | "connect";

export interface SetupFacts {
  owner?: boolean;
  activeMembers?: number;
  selfHidden?: boolean;
  recordedToday?: boolean;
  upcomingMeetings?: number;
  connectors?: { configured: number; connected: number };
}

export interface SetupItem { id: SetupStep; done: boolean }

// 会議（今日以降）と今日の記録は日によって未了に戻るため、一度きりの準備が残っている間だけ並べる。
const recurring: ReadonlySet<SetupStep> = new Set(["record", "meeting"]);

export function setupItems(facts: SetupFacts): SetupItem[] {
  const items: SetupItem[] = [];
  if (facts.owner && facts.activeMembers !== undefined) items.push({ id: "invite", done: facts.activeMembers > 1 });
  if (facts.selfHidden !== undefined) items.push({ id: "share", done: !facts.selfHidden });
  if (facts.recordedToday !== undefined) items.push({ id: "record", done: facts.recordedToday });
  if (facts.upcomingMeetings !== undefined) items.push({ id: "meeting", done: facts.upcomingMeetings > 0 });
  if (facts.owner && facts.connectors && facts.connectors.configured > 0) {
    items.push({ id: "connect", done: facts.connectors.connected > 0 });
  }
  return items.some(item => !item.done && !recurring.has(item.id)) ? items : [];
}
