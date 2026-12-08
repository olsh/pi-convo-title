import { isAbsolute, relative, sep } from "node:path";
import { FooterComponent, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Container, truncateToWidth, type TUI } from "@earendil-works/pi-tui";

function displayCwd(cwd: string, home: string | undefined): string {
  if (!home) return cwd;
  const fromHome = relative(home, cwd);
  if (!fromHome) return "~";
  if (fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) return cwd;
  return `~${sep}${fromHome}`;
}

export function keepFooterTitleHidden(ctx: ExtensionContext): void {
  // Pi renders below-editor widgets before the footer in both TUI modes.
  // Use a zero-row widget to reapply the filter if a custom footer is cleared.
  ctx.ui.setWidget("pi-convo-title:footer-probe", (tui) => ({
    invalidate() {},
    render() {
      filterNativeFooter(tui, ctx);
      return [];
    },
  }), { placement: "belowEditor" });
}

function filterNativeFooter(tui: TUI, ctx: ExtensionContext): void {
  // Only replace a mounted native footer. Leave any custom footer alone.
  for (const child of tui.children) {
    if (!(child instanceof Container)) continue;
    const footer = child.children.find((component): component is FooterComponent =>
      component.constructor === FooterComponent);
    if (!footer) continue;

    ctx.ui.setFooter((_tui, theme, data) => ({
      invalidate: () => footer.invalidate(),
      render(width) {
        // Keep Pi's model, usage, and extension status lines exactly as rendered.
        const lines = footer.render(width);
        const cwd = displayCwd(ctx.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);
        const branch = data.getGitBranch();
        const path = branch ? `${cwd} (${branch})` : cwd;
        return [truncateToWidth(theme.fg("dim", path), width, theme.fg("dim", "...")), ...lines.slice(1)];
      },
    }));
    return;
  }
}
