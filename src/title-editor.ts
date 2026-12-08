import { CustomEditor, type ExtensionContext, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import {
  replaceControlCharacters, sliceByColumn, stripTerminalSequences, truncateToWidth, visibleWidth,
  type EditorTheme, type TUI,
} from "@earendil-works/pi-tui";
import { hideFooterTitle } from "./title-footer.ts";

class TitleEditor extends CustomEditor {
  private readonly ctx: ExtensionContext;

  constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, ctx: ExtensionContext) {
    super(tui, theme, keybindings, { embedWorkingStatus: true });
    this.ctx = ctx;
  }

  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    const border = super.renderTopBorder(width, hiddenLineCount);
    // Pi requests a render on session_info_changed, including /name and setSessionName().
    const name = this.ctx.sessionManager.getSessionName();
    if (!name) return border;

    // Only replace trailing rule characters, never the native status or scroll indicator.
    const fill = stripTerminalSequences(border).match(/─+$/)?.[0].length ?? 0;
    const titleWidth = fill - 6; // two rule characters and one space on each side
    if (titleWidth < 2) return border;
    const title = replaceControlCharacters(stripTerminalSequences(name)).trim();
    const shortened = truncateToWidth(title, titleWidth, "…");
    if (!shortened || (shortened === "…" && shortened !== title)) return border;

    const label = ` ${shortened} `;
    return sliceByColumn(border, 0, width - visibleWidth(label) - 2, true)
      + this.ctx.ui.theme.fg("muted", label) + this.borderColor("──");
  }
}

export function installTitleEditor(ctx: ExtensionContext): void {
  // Never replace an editor another extension has already installed.
  if (ctx.ui.getEditorComponent()) return;
  const factory: NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>> = (tui, theme, keybindings) => {
    const editor = new TitleEditor(tui, theme, keybindings, ctx);
    hideFooterTitle(tui, ctx, () => ctx.ui.getEditorComponent() === factory);
    return editor;
  };
  ctx.ui.setEditorComponent(factory);
}
