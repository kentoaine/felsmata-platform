import { expect, it } from "vitest";
import { z } from "zod";
import { callOffer, loadOffers, saveOffers, type CallOffer } from "../../../src/calls/call-offers";
import { Db } from "../../../src/db";

const first: CallOffer = {
  id: "b1", taskId: crypto.randomUUID(), title: "台紙を選ぶ", startAt: "2026-12-28T13:00:00+09:00",
  minutes: 20, spoken: "13時から20分", source: "brief",
};
const next: CallOffer = { ...first, id: "t1", startAt: "2026-12-28T14:00:00+09:00", spoken: "14時から20分", source: "tool" };

function store() {
  const id = crypto.randomUUID();
  let row = { id, offers: Array<CallOffer>(), offer_revision: 0 };
  const db = new Db("https://db.example.invalid", "", "", (url, init) => {
    const params = new URL(url).searchParams;
    if (params.get("id") !== "eq." + id) return Promise.resolve(Response.json([]));
    if (init.method === "PATCH") {
      if (params.get("offer_revision") !== "eq." + String(row.offer_revision)) return Promise.resolve(Response.json([]));
      const body: unknown = JSON.parse(z.string().parse(init.body));
      const patch = z.strictObject({ offers: callOffer.strict().array(), offer_revision: z.number() }).parse(body);
      row = { id, ...patch };
    }
    return Promise.resolve(Response.json([row]));
  });
  return { db, id };
}

it("同じ通話の用件書と途中の案を順に読み出し、再送と基礎情報を残さない", async () => {
  const { db, id } = store();
  const withContext = { ...first, personalFacts: [{ topic: "tool", text: "色見本" }] };
  await saveOffers(db, id, [withContext]);
  await saveOffers(db, id, [next, next]);
  await saveOffers(db, id, [next]);
  expect(await loadOffers(db, id)).toEqual([first, next]);
  expect(await loadOffers(db, crypto.randomUUID())).toEqual([]);
});

it("同時に届いた別の案を上書きしない", async () => {
  const { db, id } = store();
  await Promise.all([saveOffers(db, id, [first]), saveOffers(db, id, [next])]);
  expect(await loadOffers(db, id)).toEqual([first, next]);
});

it("保存できなかった案を成功扱いにしない", async () => {
  const { db } = store();
  await expect(saveOffers(db, crypto.randomUUID(), [first])).rejects.toMatchObject({ status: 404 });
});
