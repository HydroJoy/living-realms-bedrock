import { world } from "@minecraft/server";
import type { KeyValueBackend } from "@living-realms/core";

export function createWorldPropertyBackend(): KeyValueBackend {
  return {
    get(key: string): string | undefined {
      const val = world.getDynamicProperty(key);
      return typeof val === "string" ? val : undefined;
    },
    set(key: string, value: string | undefined): void {
      world.setDynamicProperty(key, value);
    }
  };
}
