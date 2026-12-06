# Living Realms — Milestone 1 (Foundation + 6-Pillar Vertical Slice) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the Living Realms unified monorepo, all four automated Bedrock asset/pack compilers, the pure Vitest-tested core engines, and a complete playable Milestone 1 vertical slice spanning all 6 pillars compiled into a validated `dist/living-realms.mcaddon`.

**Architecture:** Single Behavior Pack (`living_realms_bp`) + single Resource Pack (`living_realms_rp`) built from an npm-workspaces TypeScript monorepo. All game logic lives in zero-Minecraft `packages/core/` (tested via Vitest), wired into Bedrock via a thin esbuild-bundled adapter in `packages/bedrock-runtime/`, while `tools/pipeline/` deterministically compiles Cobblemon JAR assets, `VillagerSkinGenerator.java` 64x64 skins, Vanilla+ biomes/Tudor blocks, and runs strict validation before bundling `.mcaddon`.

**Tech Stack:** Node `v26.13.1`, TypeScript 5.x, Vitest, esbuild, `@minecraft/server` `2.10.0` (stable), `@minecraft/server-ui` `2.0.0` (stable), `jszip`, `pngjs`, local `Cobblemon-neoforge-1.8.4+1.21.1.jar`, local `VillagerSkinGenerator.java`.

**Spec:** `docs/superpowers/specs/2026-12-05-living-realms-design.md`

## Global Constraints
- Permanent Bedrock namespace: `livingrealms` (every entity, block, item, biome, sound, and geometry identifier).
- Zero experimental toggles; target retail Linux BDS `26.50+` with stable `@minecraft/server` `2.10.0` and `@minecraft/server-ui` `2.0.0`.
- Zero external runtime daemons (no Showdown server, no AI/LLM backend).
- Every persistent collection routes through `ChunkedPropertyStore` (chunk size `28000` bytes, strictly under Bedrock's `32767`-byte `DynamicProperties` limit).
- All UIs use Ore-UI-safe native `@minecraft/server-ui` forms (zero legacy `ui/server_form.json` overrides); every backpack inventory page is `<= 27` slots (Leather = 18).
- Compiled Resource Pack strictly `< 80 MB`; custom block permutations strictly `< 65536`; strictly zero Unicode emojis in all code, configs, JSON, UI copy, and logs.

## Review Focus
1. `ChunkedPropertyStore` shrink & corruption recovery: overwriting a multi-chunk payload with a smaller payload prunes orphaned trailing chunks and throws `ChunkedStorageCorruptionError` on missing chunks or checksum mismatch.
2. Cobblemon Kotlin-only posers & non-Bedrock Molang: species without poser JSONs (`0007_squirtle`, `0831_wooloo`) and animations with `q.r.yaw_change(...)` or `q.sound(...)` compile cleanly via fallback controllers and Molang sanitization.
3. Backpack NBT-item blocklist & duplicate UUID protection: complex-NBT items reject cleanly and duplicate-UUID concurrent edits are blocked.
4. Ultimine claim-border pruning & durability stop-at-1: Ultimine strips rival-claimed blocks and stops cleanly when tool durability reaches `1`.
5. Battle modal ESC/B cancel & wild encounter lock: dismissing a battle form re-opens the active turn and a wild Pokemon already in battle rejects a second trainer.
