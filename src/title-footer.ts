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

export function hideFooterTitle(ctx: ExtensionContext): void {
  // Get Pi's mounted TUI without depending on (or replacing) the active editor.
  // Pi calls the widget factory synchronously; clear it before the next render.
  const key = "pi-convo-title:footer-probe";
  let tui: TUI | undefined;
  ctx.ui.setWidget(key, (mountedTui) => {
    tui = mountedTui;
    return { invalidate() {}, render: () => [] };
  });
  ctx.ui.setWidget(key, undefined);

  // Pi 1.8 mounts the native footer in a top-level container in both TUI modes.
  // If it's not mounted (e.g. another extension owns the footer), leave it alone.
  for (const child of tui?.children ?? []) {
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
