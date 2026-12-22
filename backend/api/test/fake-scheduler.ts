/** 利用者ごとの着信の予定（Durable Object）の代わり。合意した開始時刻と集中の開始を記録する。 */
export function fakeScheduler() {
  const agreed: number[][] = [];
  const focusStarts: number[] = [];
  const stub = {
    answered: () => Promise.resolve(),
    setQuestion: () => Promise.resolve(),
    setAgreed: (starts: number[]) => {
      agreed.push(starts);
      return Promise.resolve();
    },
    focusStarted: (at: number) => {
      focusStarts.push(at);
      return Promise.resolve();
    },
  };
  const CALL_SCHEDULER = { idFromName: (name: string) => name, get: () => stub };
  // Hono の request が受け取るバインディング。Durable Object の型には合わせず、中身だけを渡す。
  const bindings: object = { CALL_SCHEDULER };
  return { agreed, focusStarts, CALL_SCHEDULER, bindings };
}
