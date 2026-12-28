export function fakeScheduler() {
  const agreed: number[][] = [];
  const focusStarts: number[] = [];
  const focusEnds: { at: number; actionId?: string; endedAt: number }[] = [];
  const stub = {
    answered: () => Promise.resolve(),
    setQuestion: () => Promise.resolve(),
    setTaskContact: () => Promise.resolve(),
    readInbox: () => Promise.resolve(),
    cancelIntakeSync: () => Promise.resolve(),
    setAgreed: (starts: number[]) => {
      agreed.push(starts);
      return Promise.resolve();
    },
    focusStarted: (at: number) => {
      focusStarts.push(at);
      return Promise.resolve();
    },
    focusEnded: (at: number, actionId: string | undefined, endedAt: number) => {
      focusEnds.push({ at, actionId, endedAt });
      return Promise.resolve();
    },
  };
  const CALL_SCHEDULER = { idFromName: (name: string) => name, get: () => stub };
  // Hono の request が受け取るバインディング。Durable Object の型には合わせず、中身だけを渡す。
  const bindings: object = { CALL_SCHEDULER };
  return { agreed, focusStarts, focusEnds, CALL_SCHEDULER, bindings };
}
