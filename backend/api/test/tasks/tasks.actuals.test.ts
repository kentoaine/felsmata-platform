import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeDb, request } from "../groups/group-request";

afterEach(() => { vi.unstubAllGlobals(); });

describe("実績は記録だけに使う", () => {
  it.each(["/v1/tasks/actuals", "/v1/tasks/actuals?limit=1", "/v1/tasks/time-actuals"])(
    "%s から旧集計も新集計も返さない", async path => {
      const db = fakeDb();
      expect((await request("GET", path)).status).toBe(404);
      expect(db).not.toHaveBeenCalled();
    },
  );
});
