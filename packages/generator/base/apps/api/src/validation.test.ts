// What a route answers to an input its schema refuses: the field, and why in French, as the
// refusals of the database are (gardening test of 2026-12-15, K20).
import { Body, Controller, type INestApplication, Param, Post } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { startApp } from "#src/testing";

const booking = z.object({
  quantite: z.number().min(1),
  note: z.string().max(3, "Trois lettres au plus"),
});

@Controller("validation-probe")
class ValidationProbeController {
  @Post(":id")
  probeValidation(
    @Param({ schema: z.object({ id: z.uuid() }) }) { id }: { id: string },
    @Body({ schema: booking }) body: z.output<typeof booking>,
  ) {
    return { id, ...body };
  }
}

describe("an input its schema refuses", () => {
  let app: INestApplication;
  const post = (id: string, body: object) =>
    request(app.getHttpServer()).post(`/validation-probe/${id}`).send(body).expect(400);

  beforeAll(async () => {
    app = await startApp({ controllers: [ValidationProbeController] });
  });
  afterAll(() => app?.close());

  it("says the field and why in French, and a message of the schema as written (K20)", async () => {
    const ID = "01900000-0000-7000-8000-0000000000a1";
    const { body } = await post(ID, { quantite: 0, note: "Parc" });
    expect(body.message).toEqual([
      "quantite: Trop petit : nombre doit être >=1",
      "note: Trois lettres au plus",
    ]);
    const wrongId = await post("12", { quantite: 1, note: "" });
    expect(wrongId.body.message).toEqual(["id: UUID invalide"]);
  });

  // A field left out said "Entrée invalide : nombre attendu, undefined reçu" (#458).
  it("says a field left out is required, and still the type of one given wrong", async () => {
    const ID = "01900000-0000-7000-8000-0000000000a1";
    const { body } = await post(ID, { note: "Pré" });
    expect(body.message).toEqual(["quantite: Obligatoire"]);
    const wrongType = await post(ID, { quantite: "deux", note: "" });
    expect(wrongType.body.message).toEqual([
      "quantite: Entrée invalide : nombre attendu, chaîne de caractères reçu",
    ]);
  });
});
