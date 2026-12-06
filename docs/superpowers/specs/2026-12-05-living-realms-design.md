# Living Realms (`livingrealms:`) — Finalized Design Document

- **Project Name & Repo:** Living Realms (`/home/hydrojoy/.gemini/antigravity/scratch/living-realms-bedrock`)
- **Permanent Bedrock Namespace:** `livingrealms`
- **Target Host & Clients:** Self-hosted Linux Bedrock Dedicated Server (BDS) on fresh world (`brad@100.75.28.74` or local test BDS), serving **PC, Mobile, and Console** friends (Xbox, PlayStation, Nintendo Switch)
- **Script API & Toggles:** **Zero experimental toggles**, stable retail BDS (`26.50+`, `@minecraft/server` `2.10.0`, `@minecraft/server-ui` `2.0.0`), zero external runtime daemons (no Showdown HTTP sidecar, no AI/LLM backend)
- **Guardrails:** Console-safe Resource Pack (<80 MB budget; target 25-50 MB), well below Bedrock's 65,536 custom block permutation cap, `ChunkedPropertyStore` under Bedrock's 32,767-byte `DynamicProperties` key cap, controller-first Ore-UI-safe forms, strictly zero emojis

---

## 1. Intent, Goals, Non-Goals & Anti-Goals

- **Intent:** Build one cohesive, self-owned Minecraft Bedrock survival suite where all 6 pillars natively feed one another — zero conflicting `player.json` overrides, zero external mod loaders for console/mobile friends, and zero mod-soup disconnects.
- **Goals:**
  1. Single Behavior Pack (`living_realms_bp`) + single Resource Pack (`living_realms_rp`) packaged cleanly as `living-realms.mcaddon`.
  2. Reproducible build compilers (`cobblemon-importer`, `villager-skin-baker`, `palette-compiler`, `pack-validator`) so adding species, biomes, skins, or block themes is a 1-command rebuild.
  3. Pure TypeScript domain core (`packages/core/`, zero Minecraft imports) 100% unit-tested with Vitest before touching BDS.
- **Non-Goals:** No 1,000+ species dump in V1; no Java tech/pipe mods (Create/Mekanism/AE2); no AI/LLM dialogue or Desk Hub RGB bridge; no high-poly Meshy meshes dropped into Bedrock voxel `.geo.json`.
- **Anti-Goals:** Console OOM or Pocket UI clipping; silent NBT loss or `DynamicProperties` overflow; pillars that ignore each other's rules (e.g., Ultimine breaking claimed chunks); fragile legacy `ui/server_form.json` hacks that shatter on Ore UI updates.

---

## 2. Selected Architecture (Approach 1 — Unified Single-Pack Monorepo, Vertical-Slice First)

- Single Behavior Pack + single Resource Pack compiled from one monorepo.
- `packages/core/` contains pure TypeScript game engines + `EventBus` + `ChunkedPropertyStore`.
- `packages/bedrock-runtime/` contains thin `@minecraft/server` + `@minecraft/server-ui` adapters bundled with `esbuild`.
- `tools/pipeline/` contains `cobblemon-importer`, `villager-skin-baker`, `palette-compiler`, `pack-validator`, and `mcaddon-bundler`.

---

## 3. Detailed Design of All 6 Pillars

1. **Curated Pokemon Core (`livingrealms:mon_*`):** Automated Cobblemon importer using `roster.json` and local `Cobblemon-neoforge-1.8.4+1.21.1.jar`, parsing `showdown.zip/data/moves.js`, supporting JSON posers + Kotlin-poser naming fallback, Molang sanitization, throwable Poke Ball projectiles, 1 following companion, and pure TS turn-based PvE battles (PvP added in M2).
2. **Vanilla+ Biome Expansion (`livingrealms:biome_*`):** 6 surface biomes (`replace_biomes`, `surface_builder`, Client Biomes, single-piece `structure_template_feature`) starting with `livingrealms:autumn_maple_grove` in M1, plus underground Amethyst Grotto geode feature rules in M4.
3. **Sophisticated-Style Backpacks (`livingrealms:backpack_*`):** Place-to-open native 27-slot grid (Leather 18 slots in M1; higher tiers multi-page `<= 27` slots in M3), hotbar Quick Menu (`ActionFormData`), pure JSON `ChunkedPropertyStore` + explicit NBT-item blocklist, and craftable upgrade chips (Magnet in M1; Auto-Feed, Portable Crafting, Filter/Void, Field Poke-Care/PC Link in M3).
4. **FTB-Style Co-op Layer (`livingrealms:coop_guidebook`):** Teams (shared quests & blueprints), Claimed Chunks across Overworld/Nether/End with Ore-UI-safe 7x7 glyph map + max 1 force-loaded area per team (8 world cap), Ultimine vein-mining (guidebook-armed + Sneak+Break, durability stop-at-1, claim-safe), 5-chapter Quest Book, and Homes/TPA/Back.
5. **Building Variations & Architectural Styles (`livingrealms:arch_*`):** 5 curated themes + Cozy 3D Trainer Furniture unlocked via team biome discovery & quests, crafted cleanly at an Architect's Workbench & Handheld Chisel.
6. **Living Villagers & 5 Traveling Merchants (`livingrealms:npc_*`, Zero AI):** Custom humanoid entities alongside vanilla villages using pre-baked 64x64 skins from `VillagerSkinGenerator.java` (including Nurse Joy + 5 Travelers), deterministic friendship/rumors/gifts/favors, and UUID-tagged concealed Mystery Pokemon Eggs.

---

## 4. Six-Milestone Rollout

- **M1:** Monorepo, `EventBus` + `ChunkedPropertyStore`, all 4 compilers, 6 mons (`bulbasaur`, `charmander`, `squirtle`, `pikachu`, `eevee`, `wooloo`) + throwable Poke Ball + companion + PvE turn battle, `autumn_maple_grove`, Leather Backpack + Magnet chip, FTB Teams/Claims/Ultimine/Quest skeleton + Home/TPA, Architect's Workbench + Tudor starter kit, Nurse Joy + Safari Scout Traveler.
- **M2:** Full 50-56 mon roster, full battle matrix, Friendly PvP duels, PC Terminal, Healing Machine.
- **M3:** Full 5-tier Backpacks + all 5 chips.
- **M4:** Remaining 5 surface biomes + `structure_template_feature` structures + Amethyst Grotto.
- **M5:** Full 5 architectural themes + 3D furniture + Handheld Chisel.
- **M6:** Full Living Villager pool, all 5 Travelers, Mystery Egg hatches, final RP <80 MB audit & BDS deploy.
