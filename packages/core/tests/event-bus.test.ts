import { describe, expect, it } from "vitest";
import { EventBus } from "../src/events/event-bus.js";

describe("EventBus", () => {
  it("emits typed events and supports unsubscribe", () => {
    const bus = new EventBus();
    const received: string[] = [];

    const unsub = bus.on("BIOME_DISCOVERED", (payload) => {
      received.push(`${payload.playerId}:${payload.biomeId}`);
    });

    bus.emit("BIOME_DISCOVERED", {
      playerId: "p1",
      biomeId: "livingrealms:autumn_maple_grove"
    });
    unsub();
    bus.emit("BIOME_DISCOVERED", {
      playerId: "p1",
      biomeId: "livingrealms:blossom_sanctuary"
    });

    expect(received).toEqual(["p1:livingrealms:autumn_maple_grove"]);
  });
});
