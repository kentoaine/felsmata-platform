import { useEffect, useState } from "react";
import { msUntilNextDay } from "./conditions";

export function useDayRefresh(enabled = true, delay = msUntilNextDay, { onFocus = false } = {}) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let away = false;
    const onVisible = () => {
      away = false;
      if (document.visibilityState === "visible") setTick(value => value + 1);
    };
    const leave = () => { away = true; };
    const resume = () => { if (away) onVisible(); };
    document.addEventListener("visibilitychange", onVisible);
    if (onFocus) {
      window.addEventListener("blur", leave);
      window.addEventListener("focus", resume);
    }
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", resume);
    };
  }, [enabled, onFocus]);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setTick(value => value + 1), delay(new Date()));
    return () => clearTimeout(timer);
  }, [enabled, tick, delay]);
  return tick;
}
