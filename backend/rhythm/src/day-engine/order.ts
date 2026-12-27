export function comparePlanIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}
