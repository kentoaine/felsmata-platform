import { useEffect, useState } from "react";
import { msUntilNextDay } from "./conditions";

export function useDayRefresh(enabled = true, delay = msUntilNextDay) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const onVisible = () => { if (document.visibilityState === "visible") setTick(value => value + 1); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setTick(value => value + 1), delay(new Date()));
    return () => clearTimeout(timer);
  }, [enabled, tick, delay]);
  return tick;
}
