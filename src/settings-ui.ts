import { getSelectListTheme, getSettingsListTheme, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, SelectList, SettingsList, truncateToWidth, type SelectItem } from "@earendil-works/pi-tui";
import { defaults, isModelRef, isTurnThreshold, modelLabel, type ModelRef, type Settings } from "./config.ts";
import { isRoutedModel } from "./generate.ts";

export function showSettings(ctx: ExtensionCommandContext, settings: Settings): Promise<Settings> {
  const choices = new Map<string, ModelRef>();
  const key = (ref: ModelRef) => JSON.stringify([ref.provider, ref.modelId]);
  for (const model of ctx.modelRegistry.getAll()) {
    const ref = { provider: model.provider, modelId: model.id };
    if (!isRoutedModel(model) && isModelRef(ref)) choices.set(key(ref), ref);
  }
  const registered = new Set(choices.keys());
  const defaultRef = { provider: defaults.provider, modelId: defaults.modelId };
  const current = { provider: settings.provider, modelId: settings.modelId };
  choices.set(key(defaultRef), defaultRef);
  choices.set(key(current), current);
  const items: SelectItem[] = [...choices].map(([value, ref]) => ({
    value,
    label: modelLabel(ref),
    description: [value === key(defaultRef) ? "Default" : "", registered.has(value) ? "" : "Unavailable in registry"]
      .filter(Boolean).join(" · "),
  })).sort((a, b) => a.label.localeCompare(b.label));

  return ctx.ui.custom<Settings>((tui, theme, kb, done) => {
    const draft = { ...settings };
    const pickModel = (choose: (value?: string) => void) => {
      const filter = new Input({ prompt: "Search: ", placeholder: "provider or model ID" });
      filter.focused = true;
      const selectTheme = { ...getSelectListTheme(), noMatch: () => theme.fg("muted", "  No matching models") };
      const buildList = (query: string) => {
        const filtered = fuzzyFilter(items, query, (item) => item.label);
        const list = new SelectList(filtered, Math.max(1, Math.min(12, tui.terminal.rows - 8)), selectTheme);
        if (!query) list.setSelectedIndex(filtered.findIndex(({ value }) => value === key(draft)));
        list.onSelect = ({ value }) => {
          const ref = choices.get(value);
          if (!ref) return;
          draft.provider = ref.provider;
          draft.modelId = ref.modelId;
          choose(modelLabel(ref));
        };
        list.onCancel = () => choose();
        return list;
      };
      let list = buildList("");
      return {
        render: (width: number) => [
          ...filter.render(width),
          ...list.render(width),
          truncateToWidth(theme.fg("dim", "Type to filter · ↑/↓ to move · Enter to select · Esc to go back"), width),
        ],
        handleInput(data: string) {
          if (kb.matches(data, "tui.select.up") || kb.matches(data, "tui.select.down")
            || kb.matches(data, "tui.select.pageUp") || kb.matches(data, "tui.select.pageDown")
            || kb.matches(data, "tui.select.confirm") || kb.matches(data, "tui.select.cancel")) {
            list.handleInput(data);
          } else {
            const before = filter.getValue();
            filter.handleInput(data);
            if (before !== filter.getValue()) list = buildList(filter.getValue());
          }
          tui.requestRender();
        },
        invalidate: () => list.invalidate(),
      };
    };

    const threshold = (choose: (value?: string) => void) => {
      const input = new Input({ prompt: "Turns: " });
      input.focused = true;
      input.setValue(String(draft.autoAfterTurns));
      let invalid = false;
      return {
        render: (width: number) => [
          ...input.render(width),
          truncateToWidth(invalid
            ? theme.fg("error", "Enter a non-negative whole number.")
            : theme.fg("dim", "0 disables auto-titling. Enter to apply · Esc to go back"), width),
        ],
        handleInput(data: string) {
          if (kb.matches(data, "tui.select.cancel")) choose();
          else if (kb.matches(data, "tui.select.confirm")) {
            const raw = input.getValue().trim();
            const value = Number(raw);
            if (/^\d+$/.test(raw) && isTurnThreshold(value)) {
              draft.autoAfterTurns = value;
              choose(String(value));
            } else invalid = true;
          } else {
            input.handleInput(data);
            invalid = false;
          }
          tui.requestRender();
        },
        invalidate() {},
      };
    };

    const listTheme = {
      ...getSettingsListTheme(),
      hint: () => theme.fg("dim", "  Enter to edit · Esc to close and save"),
    };
    return new SettingsList([
      {
        id: "model", label: "Title model", currentValue: modelLabel(draft),
        description: "Uses Pi's existing provider configuration. Does not change the chat model.",
        submenu: (_value, choose) => pickModel(choose),
      },
      {
        id: "turns", label: "Refine title after (turns)", currentValue: String(draft.autoAfterTurns),
        description: "Titles start at turn 1. Set to 1 to skip refinement, or 0 to disable automation.",
        submenu: (_value, choose) => threshold(choose),
      },
    ], 2, listTheme, () => {}, () => done(draft));
  });
}
