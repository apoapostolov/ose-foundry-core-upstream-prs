import { beforeAll, describe, expect, it } from "vitest";

type ActionHandler = (event: Event, target: HTMLElement) => unknown;
type ItemSheetClass = {
  DEFAULT_OPTIONS: { actions: Record<string, unknown> };
  _onAddClassModifier?: ActionHandler;
  _onRemoveClassModifier?: ActionHandler;
  _onAddAbility?: ActionHandler;
};

let OseItemSheet: ItemSheetClass;

beforeAll(async () => {
  const foundry = (globalThis as unknown as { foundry: Record<string, unknown> }).foundry;
  Object.assign(foundry, {
    applications: {
      api: {
        HandlebarsApplicationMixin: (Base: new (...args: unknown[]) => object) => class extends Base {},
      },
      sheets: { ItemSheetV2: class {} },
      ux: { TextEditor: { implementation: {} } },
    },
  });
  OseItemSheet = (await import("../item-sheet")).default as ItemSheetClass;
});

describe("class modifier sheet actions", () => {
  it("registers add and remove handlers as static action functions", () => {
    const actions = OseItemSheet.DEFAULT_OPTIONS.actions;
    expect(typeof actions.addClassModifier).toBe("function");
    expect(typeof actions.removeClassModifier).toBe("function");
    expect(actions.addClassModifier).toBe(OseItemSheet._onAddClassModifier);
    expect(actions.removeClassModifier).toBe(OseItemSheet._onRemoveClassModifier);
    expect(actions.addAbility).toBe(OseItemSheet._onAddAbility);
  });
});
