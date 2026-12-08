import { join } from "node:path";
import { setImmediate as nextTick } from "node:timers/promises";
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defaults, fileSettings, modelLabel, type ModelRef, type Settings, type SettingsStore } from "./config.ts";
import { completedUserTurns, conversationExcerpt } from "./excerpt.ts";
import { failures, generateTitle, type Failure, type RejectedTitle } from "./generate.ts";
import { entryType, inspectHistory, type AutomaticStage, type HistoryEntry } from "./history.ts";
import { showSettings } from "./settings-ui.ts";
import { installTitleEditor } from "./title-editor.ts";
import { keepFooterTitleHidden } from "./title-footer.ts";

interface Job {
  controller: AbortController;
  configured: ModelRef;
}

interface Session {
  id: string;
  file: string | undefined;
  settings?: Settings;
  settingsError?: boolean;
  rejection?: RejectedTitle;
  pending?: Job;
  recheckAutomatic?: boolean;
}

const configPath = () => join(getAgentDir(), "pi-convo-title.json");
const interactive = (ctx: ExtensionContext) => ctx.mode === "tui" && ctx.hasUI;

function nextAutomatic(history: ReturnType<typeof inspectHistory>, threshold: number, turns: number)
  : { stage: AutomaticStage; after: number } | undefined {
  if (threshold === 0 || history.refinementAttempted || history.nameSource === "protected") return;
  // When catching up at or past the threshold, one request is enough.
  const refinementDue = threshold > 1 && turns >= threshold;
  if (!refinementDue && !history.initialAttempted && history.nameSource === "unset") {
    return { stage: "initial", after: 1 };
  }
  if (threshold > 1) return { stage: "refinement", after: threshold };
}

export function registerConvoTitle(pi: ExtensionAPI, store: SettingsStore): void {
  let active: Session | undefined;

  const current = (ctx: ExtensionContext, session: Session) => active === session
    && session.id === ctx.sessionManager.getSessionId()
    && session.file === ctx.sessionManager.getSessionFile();

  function record(data: HistoryEntry) {
    pi.appendEntry(entryType, data);
  }

  function stopPending(session: Session) {
    const job = session.pending;
    session.pending = undefined;
    session.recheckAutomatic = false;
    job?.controller.abort();
  }

  pi.on("session_start", async (_event, ctx) => {
    if (active) stopPending(active);
    active = undefined;
    if (!interactive(ctx)) return;
    const session: Session = {
      id: ctx.sessionManager.getSessionId(),
      file: ctx.sessionManager.getSessionFile(),
    };
    active = session;
    keepFooterTitleHidden(ctx);
    installTitleEditor(ctx);
    try {
      session.settings = await store.load();
    } catch {
      session.settingsError = true;
      if (current(ctx, session)) ctx.ui.notify("pi-convo-title: Settings could not be read. Open /convo-title settings to repair them.", "error");
    }
  });

  pi.on("session_shutdown", () => {
    const session = active;
    active = undefined;
    if (session) stopPending(session);
  });

  pi.on("session_tree", (_event, ctx) => {
    if (!active || !current(ctx, active) || (!active.pending && !active.recheckAutomatic)) return;
    stopPending(active);
    ctx.ui.notify("pi-convo-title: Discarded the title request because the active branch changed.", "info");
  });

  function start(ctx: ExtensionContext, session: Session, manual: boolean) {
    if (!manual) session.recheckAutomatic = false;
    const tell = (message: string) => {
      if (manual) ctx.ui.notify("pi-convo-title: " + message, "info");
    };
    const settings = session.settings;
    if (!settings) {
      tell("Settings are unavailable. Open /convo-title settings to repair them.");
      return;
    }
    const manager = ctx.sessionManager;
    const history = inspectHistory(manager.getEntries(), session.id);
    if (history.nameSource === "protected") {
      tell("The session name was set outside this extension; it won't be replaced.");
      return;
    }
    let stage: AutomaticStage | undefined;
    if (!manual) {
      const turns = completedUserTurns(manager.getBranch());
      const next = nextAutomatic(history, settings.autoAfterTurns, turns);
      if (!next || turns < next.after) return;
      stage = next.stage;
    }
    if (session.pending) {
      if (stage) session.recheckAutomatic = true;
      tell("A title request is already in progress.");
      return;
    }

    const job: Job = {
      controller: new AbortController(),
      configured: { provider: settings.provider, modelId: settings.modelId },
    };
    session.pending = job;
    const nameId = history.nameEntry?.id;
    const initialName = manager.getSessionName();
    const anchor = manager.getLeafId();
    const isCurrent = () => current(ctx, session) && session.pending === job;
    function unchanged() {
      if (!isCurrent()) return false;
      const latest = inspectHistory(manager.getEntries(), session.id).nameEntry;
      if (latest?.id !== nameId || manager.getSessionName() !== initialName) {
        ctx.ui.notify("pi-convo-title: Discarded the title because the session was renamed.", "info");
        return false;
      }
      return !anchor || manager.getBranch().some((entry) => entry.id === anchor);
    }

    const report = (failure: Failure, rejection?: RejectedTitle) => {
      record({ kind: "failure", configured: job.configured, failure });
      session.rejection = rejection;
      ctx.ui.notify("pi-convo-title (" + modelLabel(job.configured) + "): " + failures[failure], "warning");
    };

    // Neither the event nor the command waits for the request, including
    // registry lookup, credential resolution, and response generation.
    void (async () => {
      try {
        await nextTick();
        if (!unchanged()) return;
        const excerpt = conversationExcerpt(manager.buildSessionProjection());
        if (!excerpt) {
          tell("No eligible conversation text on the active branch.");
          return;
        }
        if (stage) record({ kind: "attempt", sessionId: session.id, stage });
        tell("Requesting a title from " + modelLabel(job.configured) + "…");
        const result = await generateTitle(ctx.modelRegistry, job.configured, excerpt, job.controller.signal);
        if (!unchanged()) return;
        if ("failure" in result) {
          report(result.failure, result.rejection);
          return;
        }

        // There is no await between validation and naming. A new name entry
        // with identical text is still a user rename and must not become ours.
        const count = manager.getEntries().length;
        pi.setSessionName(result.title);
        const entries = manager.getEntries();
        const written = entries.slice(count).find((entry) => entry.type === "session_info");
        const latest = inspectHistory(entries, session.id).nameEntry;
        if (written && latest?.id === written.id && latest.name === result.title) {
          record({ kind: "title", nameId: latest.id, actual: result.actual });
          session.rejection = undefined;
          ctx.ui.notify("pi-convo-title: " + result.title, "info");
        }
      } catch {
        if (isCurrent()) {
          ctx.ui.notify("pi-convo-title: " + failures.session, "error");
          // Report the safe failure code if session storage still works.
          try {
            if (unchanged()) record({ kind: "failure", configured: job.configured, failure: "session" });
          } catch {
            // A storage error may also prevent recording its diagnostic.
          }
        }
      } finally {
        if (session.pending === job) {
          session.pending = undefined;
          // A reply can reach the refinement threshold while the first title is in flight.
          if (session.recheckAutomatic && current(ctx, session) && ctx.isIdle()) start(ctx, session, false);
        }
      }
    })();
  }

  pi.on("agent_settled", (event, ctx) => {
    if (!interactive(ctx) || !active || !current(ctx, active)) return;
    // An aborted run can release an already-due pass, but cannot schedule a new one.
    if (!event.aborted || (active.recheckAutomatic && !active.pending && ctx.isIdle())) start(ctx, active, false);
  });

  pi.registerCommand("convo-title", {
    description: "Manage the conversation title: status, refresh, settings",
    getArgumentCompletions: (prefix) => ["status", "refresh", "settings"]
      .filter((arg) => arg.startsWith(prefix)).map((arg) => ({ value: arg, label: arg })),
    async handler(args, ctx) {
      const session = active;
      if (!interactive(ctx) || !session || !current(ctx, session)) return;
      switch (args.trim() || "status") {
        case "status": {
          const manager = ctx.sessionManager;
          const history = inspectHistory(manager.getEntries(), session.id);
          const turns = completedUserTurns(manager.getBranch());
          const settings = session.settings;
          const next = settings && nextAutomatic(history, settings.autoAfterTurns, turns);
          const automatic = !settings || settings.autoAfterTurns === 0 ? "disabled"
            : history.nameSource === "protected" ? "skipped (session name is protected)"
            : next ? (next.stage === "initial" ? "initial title" : "refinement")
              + ` (${turns}/${next.after} completed user turns)`
            : "no further requests scheduled";
          const failed = history.lastFailure;
          const rejection = failed?.failure === "response" ? session.rejection : undefined;
          ctx.ui.notify([
            "pi-convo-title",
            "Configured model: " + (settings ? modelLabel(settings) : "unavailable (settings could not be read)"),
            "Last title generated by: " + (history.lastTitle ? modelLabel(history.lastTitle.actual) : "none"),
            "Session name: " + history.nameSource,
            "Automatic: " + automatic,
            "Request: " + (session.pending ? "in progress (" + modelLabel(session.pending.configured) + ")" : "idle"),
            "Last failure: " + (failed ? modelLabel(failed.configured) + " — " + failures[failed.failure] : "none"),
            ...(rejection ? ["Rejection reason: " + rejection.reason, "Returned text: " + rejection.quotedText] : []),
          ].join("\n"), "info");
          break;
        }
        case "refresh":
          start(ctx, session, true);
          break;
        case "settings": {
          const previous = session.settings ?? { ...defaults };
          const next = await showSettings(ctx, previous);
          if (!current(ctx, session) || !next) return;
          if (!session.settingsError && previous.provider === next.provider && previous.modelId === next.modelId
            && previous.autoAfterTurns === next.autoAfterTurns) return;
          try {
            await store.save(next);
            if (!current(ctx, session)) return;
            session.settings = next;
            session.settingsError = false;
            ctx.ui.notify("pi-convo-title: Settings saved.", "info");
          } catch {
            if (current(ctx, session)) ctx.ui.notify("pi-convo-title: Could not save the settings file.", "error");
          }
          break;
        }
        default:
          ctx.ui.notify("Usage: /convo-title status | refresh | settings", "info");
      }
    },
  });
}

export default function convoTitle(pi: ExtensionAPI): void {
  registerConvoTitle(pi, fileSettings(configPath()));
}
