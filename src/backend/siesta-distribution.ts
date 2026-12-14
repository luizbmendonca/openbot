import type { MemoryStrategyEngine } from "./memory-strategies";
import { withdrawSiestaSources } from "./siesta-retention";
import { SiestaStore } from "./siesta-store";

declare const __OPENBOT_SIESTA_CHECKOUT_MISSING__: boolean;

const reason =
  typeof __OPENBOT_SIESTA_CHECKOUT_MISSING__ !== "undefined" && __OPENBOT_SIESTA_CHECKOUT_MISSING__
    ? "The local Siesta engine is missing. Initialize the vendor/siesta submodule and rebuild the pilot."
    : "Siesta is available in the local pilot. This installer has no documented permission to redistribute the engine.";

export function createSiestaStrategy(profile: string): MemoryStrategyEngine {
  const store = new SiestaStore(profile);
  return {
    id: "siesta",
    label: "Siesta",
    version: "0.1.2",
    requirements: ["A build with the Siesta engine"],
    operations: [],
    reads: [],
    writes: [],
    unavailable: () => reason,
    async prepare() {
      throw Error(reason);
    },
    withdraw: (input) => withdrawSiestaSources(store, profile, input),
    close: () => store.close(),
  };
}
