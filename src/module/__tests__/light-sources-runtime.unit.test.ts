import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceLightSources, reconcileActorLight, reconcileItemLightForUser } from "../light-sources-runtime";

const light = (overrides: Record<string, unknown> = {}) => ({
  enabled: true,
  active: true,
  turns: 6,
  remaining: 4,
  radius: 30,
  usedUpWhenBurntOut: false,
  ...overrides,
});

type TokenDocumentLike = {
  light: { dim: number; bright: number };
  flags: Record<string, Record<string, unknown>>;
  parent: { grid: { units: string } };
  getFlag: (scope: string, key: string) => unknown;
  update: ReturnType<typeof vi.fn>;
};

const makeToken = (
  options: {
    dim?: number;
    bright?: number;
    saved?: { dim: number; bright: number } | null;
    isOwner?: boolean;
    units?: string;
  } = {},
) => {
  const document: TokenDocumentLike = {
    light: { dim: options.dim ?? 0, bright: options.bright ?? 0 },
    flags: options.saved ? { ose: { lightSourcePrevious: { ...options.saved } } } : {},
    parent: { grid: { units: options.units ?? "ft" } },
    getFlag(scope, key) {
      return this.flags[scope]?.[key];
    },
    update: vi.fn(async (data: unknown) => {
      const change = data as {
        light?: { dim?: number; bright?: number };
        flags?: Record<string, Record<string, unknown>>;
      };
      if (change.light) {
        if (typeof change.light.dim === "number") document.light.dim = change.light.dim;
        if (typeof change.light.bright === "number") document.light.bright = change.light.bright;
      }
      if (change.flags) {
        for (const [scope, values] of Object.entries(change.flags)) {
          document.flags[scope] = { ...(document.flags[scope] ?? {}), ...values };
        }
      }
    }),
  };
  return { isOwner: options.isOwner ?? true, document };
};

const actorWith = (items: unknown[], tokens: unknown[]) => ({
  items: items as never,
  getActiveTokens: () => tokens as never,
});

const torch = (radius = 30, extra: Record<string, unknown> = {}) => ({
  id: `torch-${radius}`,
  system: { light: light({ radius, ...extra }) },
});
const lantern = (radius = 60, extra: Record<string, unknown> = {}) => ({
  id: `lantern-${radius}`,
  system: { light: light({ radius, remaining: 8, turns: 8, ...extra }) },
});

afterEach(() => {
  const game = (globalThis as { game?: { user?: unknown } }).game;
  if (game) delete game.user;
});

describe("reconcileActorLight", () => {
  it("applies the largest lit radius when two items are lit", async () => {
    const token = makeToken();
    const updates = await reconcileActorLight(actorWith([torch(30), lantern(60)], [token]));

    expect(token.document.update).toHaveBeenCalledTimes(1);
    expect(updates).toEqual([
      {
        light: { dim: 60, bright: 0 },
        flags: { ose: { lightSourcePrevious: { dim: 0, bright: 0 } } },
      },
    ]);
    expect(token.document.light).toEqual({ dim: 60, bright: 0 });
  });

  it("falls back to the next lit item and restores token light after deleting the last one", async () => {
    const token = makeToken({ dim: 15, bright: 10 });
    const torchItem = torch(30);
    const lanternItem = lantern(60);

    await reconcileActorLight(actorWith([lanternItem, torchItem], [token]));
    expect(token.document.light).toEqual({ dim: 60, bright: 0 });
    expect(token.document.flags.ose?.lightSourcePrevious).toEqual({ dim: 15, bright: 10 });

    await reconcileActorLight(actorWith([torchItem], [token]));
    expect(token.document.light).toEqual({ dim: 30, bright: 0 });
    expect(token.document.update).toHaveBeenLastCalledWith({ light: { dim: 30, bright: 0 } });

    await reconcileActorLight(actorWith([], [token]));
    expect(token.document.update).toHaveBeenLastCalledWith({
      light: { dim: 15, bright: 10 },
      flags: { ose: { lightSourcePrevious: null } },
    });
    expect(token.document.light).toEqual({ dim: 15, bright: 10 });
    expect(token.document.flags.ose?.lightSourcePrevious).toBeNull();
  });

  it("excludes a deleted item still listed on the actor when reconciling", async () => {
    const token = makeToken({ dim: 15, bright: 10 });
    const torchItem = torch(30);
    const deleted = lantern(60);

    await reconcileActorLight(actorWith([deleted, torchItem], [token]), { excludeItemId: deleted.id });

    expect(token.document.light).toEqual({ dim: 30, bright: 0 });
  });

  it("restores saved hand-set light when the last light burns out", async () => {
    const token = makeToken({ dim: 45, bright: 12 });
    await reconcileActorLight(actorWith([torch(30)], [token]));
    expect(token.document.light).toEqual({ dim: 30, bright: 0 });

    const burntOut = torch(30, { active: false, remaining: 0 });
    await reconcileActorLight(actorWith([burntOut], [token]));

    expect(token.document.light).toEqual({ dim: 45, bright: 12 });
    expect(token.document.flags.ose?.lightSourcePrevious).toBeNull();
  });

  it("leaves hand-set token light alone when nothing is lit and nothing was saved", async () => {
    const token = makeToken({ dim: 40, bright: 20 });
    const actor = actorWith(
      [
        { id: "rope", system: {} },
        { id: "unlit-torch", system: { light: light({ active: false, remaining: 0 }) } },
      ],
      [token],
    );

    await reconcileActorLight(actor);

    expect(token.document.update).not.toHaveBeenCalled();
    expect(token.document.light).toEqual({ dim: 40, bright: 20 });
  });

  it("skips tokens the user does not own and converts feet to scene units", async () => {
    const foreign = makeToken({ isOwner: false });
    const owned = makeToken({ units: "m" });

    const updates = await reconcileActorLight(actorWith([torch(30)], [foreign, owned]));

    expect(foreign.document.update).not.toHaveBeenCalled();
    expect(owned.document.update).toHaveBeenCalledTimes(1);
    expect(updates).toHaveLength(1);
    expect(owned.document.light.dim).toBeCloseTo(30 / 3.280839895, 5);
  });
});

describe("reconcileItemLightForUser", () => {
  it("runs only on the client that made the item change", async () => {
    const game = (globalThis as unknown as { game: { user?: { id?: string } } }).game;
    game.user = { id: "player-1" };
    const token = makeToken();
    const actor = actorWith([torch(30)], [token]);
    const item = { parent: actor };

    expect(await reconcileItemLightForUser(item, "player-2")).toEqual([]);
    expect(token.document.update).not.toHaveBeenCalled();

    await reconcileItemLightForUser(item, "player-1");
    expect(token.document.update).toHaveBeenCalledTimes(1);
    expect(token.document.light).toEqual({ dim: 30, bright: 0 });
  });
});

describe("advanceLightSources", () => {
  it("burns through a stack of torches marked used up when burnt out", async () => {
    const torchItem = {
      id: "torch",
      system: {
        light: light({ remaining: 1, usedUpWhenBurntOut: true }),
        quantity: { value: 2 },
      },
      update: vi.fn(async (data: unknown) => {
        const change = data as { "system.light"?: unknown; "system.quantity.value"?: number };
        if (change["system.light"]) torchItem.system.light = change["system.light"] as never;
        if (typeof change["system.quantity.value"] === "number") {
          torchItem.system.quantity.value = change["system.quantity.value"];
        }
      }),
    };
    const actor = { items: [torchItem] };

    await advanceLightSources(actor);
    expect(torchItem.update).toHaveBeenLastCalledWith({
      _id: "torch",
      "system.light": light({ active: false, remaining: 6, usedUpWhenBurntOut: true }),
      "system.quantity.value": 1,
    });
    expect(torchItem.system.quantity.value).toBe(1);

    torchItem.system.light = light({ active: true, remaining: 6, usedUpWhenBurntOut: true }) as never;
    for (let turn = 0; turn < 6; turn += 1) await advanceLightSources(actor);

    expect(torchItem.system.quantity.value).toBe(0);
    expect(torchItem.system.light).toMatchObject({ active: false, remaining: 0 });
  });
});

describe("light source wiring", () => {
  it("reconciles item create, update, and delete on the originating client only", () => {
    const source = readFileSync(new URL("../../ose.js", import.meta.url), "utf8");
    expect(source).toContain('Hooks.on("createItem"');
    expect(source).toContain('Hooks.on("updateItem"');
    expect(source).toContain('Hooks.on("deleteItem"');
    expect(source).toContain("reconcileItemLightForUser(item, userId)");
    expect(source).toContain("excludeItemId: item.id");
    expect(source).toContain("reconcileActorLight");
    expect(source).not.toContain("syncItemLight");
    expect(source).not.toContain("osr-helper");
    expect(source).not.toContain("light-sources-turns");
    expect(source).not.toContain("updateSetting");
  });
});
