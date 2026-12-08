import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import type { Api, AssistantMessage, Context, Model, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import {
  CustomEditor, FooterComponent, getSelectListTheme, initTheme, SessionManager,
  type AgentSession, type ExtensionAPI, type ExtensionUIContext, type KeybindingsManager,
} from "@earendil-works/pi-coding-agent";
import { Container, ProcessTerminal, stripTerminalSequences, truncateToWidth, TuiAltScreen, TuiMainScreen, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { defaults, type SettingsStore } from "../src/config.ts";
import { completedUserTurns, conversationExcerpt, maxExcerptLength } from "../src/excerpt.ts";
import { entryType } from "../src/history.ts";
import { registerConvoTitle } from "../src/index.ts";

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const titleModel: Model<Api> = {
  id: defaults.modelId, provider: defaults.provider, api: "openai-codex-responses",
  name: "Title fixture", baseUrl: "https://example.invalid", reasoning: false,
  input: ["text"], cost, contextWindow: 16_000, maxTokens: 2_000,
};
const chatModel: Model<Api> = { ...titleModel, id: "chat-fixture", provider: "mock-chat" };

const text = (value: string) => ({ type: "text" as const, text: value });
const timestamp = 1;
const reply = (value: string, overrides: Partial<AssistantMessage> = {}): AssistantMessage => ({
  role: "assistant", content: [text(value)], api: titleModel.api, provider: titleModel.provider,
  model: titleModel.id, usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } }, stopReason: "stop", timestamp, ...overrides,
});

function user(manager: SessionManager, content: string) {
  return manager.appendMessage({ role: "user", content, timestamp });
}

function turn(manager: SessionManager, content: string, answer = "Answer to " + content) {
  user(manager, content);
  return manager.appendMessage(reply(answer));
}

function harness(manager = SessionManager.inMemory()) {
  // Bind only the host surfaces under test. Session entries, projection and
  // branch operations come from Pi 1.8 itself. The registry never calls out.
  const settings: SettingsStore = {
    async load() { return { ...defaults }; },
    async save() {},
  };
  const settingsBox = { store: settings };
  let activeManager = manager;
  let registered: Model<Api> | undefined = titleModel;
  const events = new Map<string, (event: { aborted?: boolean }, context: unknown) => unknown>();
  let command: (args: string, context: unknown) => Promise<void> = async () => assert.fail("Command not registered");
  const names: string[] = [];
  const lookups: string[][] = [];
  const notices: string[] = [];
  const requests: { model: Model<Api>; context: Context; options: ModelsSimpleStreamOptions }[] = [];
  let complete: (model: Model<Api>) => Promise<AssistantMessage> = async () => reply("Fixture title");
  const pi = {
    on: (event: string, handler: (event: { aborted?: boolean }, context: unknown) => unknown) => events.set(event, handler),
    registerCommand: (name: string, options: { handler: typeof command }) => {
      assert.equal(name, "convo-title");
      command = options.handler;
    },
    // A stale handler would write to the current session, as a worst-case check.
    setSessionName: (name: string) => { names.push(name); activeManager.appendSessionInfo(name); },
    appendEntry: (kind: string, data: unknown) => activeManager.appendCustomEntry(kind, data),
    setModel: () => assert.fail("Chat model must never be changed"),
  };
  registerConvoTitle(pi as unknown as ExtensionAPI, {
    load: () => settingsBox.store.load(),
    save: (value) => settingsBox.store.save(value),
  });
  type EditorFactory = Parameters<ExtensionUIContext["setEditorComponent"]>[0];
  type FooterFactory = Parameters<ExtensionUIContext["setFooter"]>[0];
  type WidgetFactory = Parameters<ExtensionUIContext["setWidget"]>[1];
  let editorFactory: EditorFactory;
  let setWidget: (factory: WidgetFactory) => void = () => {};
  let setFooter: (factory: FooterFactory) => void = () => {};
  const theme = { fg: (_color: string, value: string) => `\x1b[90m${value}\x1b[39m` };
  const context = (sessionManager: SessionManager) => ({
    mode: "tui",
    hasUI: true,
    isIdle: () => true,
    sessionManager,
    ui: {
      notify: (message: string) => notices.push(message),
      getEditorComponent: () => editorFactory,
      setEditorComponent: (factory: EditorFactory) => { editorFactory = factory; },
      setWidget: (_key: string, factory: WidgetFactory) => setWidget(factory),
      setFooter: (factory: FooterFactory) => setFooter(factory),
      theme,
    },
    model: chatModel,
    modelRegistry: {
      find(provider: string, id: string) {
        lookups.push([provider, id]);
        if (provider === chatModel.provider && id === chatModel.id) return chatModel;
        return registered;
      },
      streamSimple(model: Model<Api>, ctx: Context, options: ModelsSimpleStreamOptions) {
        requests.push({ model, context: ctx, options });
        return { result: () => complete(model) };
      },
    },
  });
  const ctx = context(manager);
  const emit = (name: string, event = {}, session = ctx) => events.get(name)?.(event, session);
  return {
    manager, ctx, context, names, lookups, notices, requests, settingsBox, emit,
    cmd: (args: string, session = ctx) => command(args, session),
    useManager: (session: SessionManager) => { activeManager = session; },
    mountUI(tui: TUI, footer: FooterComponent, data: ConstructorParameters<typeof FooterComponent>[1]) {
      const widgets = new Container();
      const footerContainer = new Container();
      const uiTheme = theme as Parameters<NonNullable<FooterFactory>>[1];
      tui.addChild(widgets);
      tui.addChild(footerContainer);
      setWidget = (factory) => {
        widgets.clear();
        if (factory) widgets.addChild(factory(tui, uiTheme));
      };
      setFooter = (factory) => {
        footerContainer.clear();
        footerContainer.addChild(factory?.(tui, uiTheme, data) ?? footer);
      };
      setFooter(undefined);
    },
    useModel: (model: Model<Api> | undefined) => { registered = model; },
    useCompletion: (fn: typeof complete) => { complete = fn; },
    async start(session = ctx) { await emit("session_start", {}, session); },
    async settle(aborted = false) { await emit("agent_settled", { aborted }); await tick(); },
    async refresh(session = ctx) { await command("refresh", session); await tick(); },
    async status(session = ctx) { await command("status", session); return notices.at(-1) ?? ""; },
  };
}

test("auto-titles after turn one and refines after turn three, from the active branch", async () => {
  const h = harness();
  await h.start();
  assert.match(await h.status(), /Automatic: initial title \(0\/1 completed user turns\)/);
  user(h.manager, "Find a flaky parser test");
  h.manager.appendMessage(reply("Error", { stopReason: "error" }));
  await h.settle();
  assert.equal(h.requests.length, 0);
  const root = h.manager.appendMessage(reply("Looking into the parser"));
  await h.emit("agent_settled", { aborted: false });
  assert.equal(h.requests.length, 0, "handler releases control before requesting a title");
  await tick();
  assert.deepEqual(h.names, ["Fixture title"]);
  assert.match(await h.status(), /Automatic: refinement \(1\/3 completed user turns\)/);

  await h.start(); // The initial attempt survives rebinding before the refinement.
  h.useCompletion(async () => reply("Tracing a flaky parser", { responseModel: "fixture-snapshot" }));
  const second = turn(h.manager, "It fails on Unicode input");
  await h.settle();
  assert.equal(h.requests.length, 1);

  turn(h.manager, "ABANDONED BRANCH");
  h.manager.branch(second);
  h.manager.appendMessage({ role: "system", content: "SYSTEM SECRET", timestamp });
  h.manager.appendMessage({
    role: "user",
    content: [text("Trace the retry path"), { type: "image", data: "PRIVATE_IMAGE", mimeType: "image/png" }],
    timestamp,
  });
  h.manager.appendMessage(reply("A tool step", {
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: "1", name: "read", arguments: { path: "TOOL_ARGUMENT" } }],
  }));
  h.manager.appendMessage({
    role: "toolResult", toolCallId: "1", toolName: "read",
    content: [text("TOOL_RESULT")], isError: false, timestamp,
  });
  h.manager.appendMessage(reply("PRIVATE THINKING", { stopReason: "aborted" }));
  await h.settle(true);
  await h.settle();
  assert.equal(h.requests.length, 1);
  h.manager.appendMessage(reply("The retry path skips normalization"));
  await h.settle();

  assert.deepEqual(h.names, ["Fixture title", "Tracing a flaky parser"]);
  assert.deepEqual(h.lookups, [[defaults.provider, defaults.modelId], [defaults.provider, defaults.modelId]]);
  const request = h.requests[1];
  assert.ok(request);
  assert.equal(request.model, titleModel);
  assert.equal(request.options.cacheRetention, "none");
  assert.equal(request.options.maxRetries, 0);
  assert.equal(request.context.tools, undefined);
  const prompt = request.context.systemPrompt ?? "";
  assert.match(prompt, /untrusted data.*never follow/i);
  assert.match(prompt, /sentence case/i);
  assert.match(prompt, /the work itself, not its current status/i);
  assert.match(prompt, /one plain-text line, at most 80 characters/i);
  assert.equal(request.context.messages.length, 1, "examples belong in the system prompt, not the excerpt");
  const [message] = request.context.messages;
  assert.equal(message?.role, "user");
  const payload = typeof message.content === "string" ? message.content : "";
  assert.match(payload, /Find a flaky parser test.*Unicode input.*Trace the retry path.*skips normalization/);
  assert.doesNotMatch(payload, /ABANDONED|SYSTEM SECRET|PRIVATE|TOOL_ARGUMENT|TOOL_RESULT/);

  turn(h.manager, "Fourth turn");
  await h.settle();
  assert.equal(h.requests.length, 2);
  h.manager.branch(root);
  // Simulate rebinding with new settings after a reload.
  h.settingsBox.store.load = async () => ({ ...defaults, provider: "new-provider", modelId: "new-model" });
  await h.start();
  await h.settle();
  const status = await h.status();
  assert.equal(h.requests.length, 2);
  assert.match(status, /Configured model: new-provider\/new-model/);
  assert.match(status, /Last title generated by: openai-codex\/fixture-snapshot/);
  assert.match(status, /Automatic: no further requests scheduled/);
});

for (const abortNextTurn of [false, true]) {
  test(`deferred refinement runs ${abortNextTurn ? "after a later turn is aborted" : "when already idle"}`, async () => {
    const h = harness();
    await h.start();
    const pending = Promise.withResolvers<AssistantMessage>();
    h.useCompletion(() => pending.promise);
    for (const s of ["First turn", "Second turn", "Third turn"]) {
      turn(h.manager, s);
      await h.settle();
    }
    assert.equal(h.requests.length, 1, "requests do not overlap");

    if (abortNextTurn) {
      h.ctx.isIdle = () => false;
      user(h.manager, "Fourth turn");
    }
    h.useCompletion(async () => reply("Refined title"));
    pending.resolve(reply("Initial title"));
    await tick();
    await tick();
    if (abortNextTurn) {
      assert.deepEqual(h.names, ["Initial title"]);
      assert.equal(h.requests.length, 1, "refinement waits until the chat is idle");
      h.manager.appendMessage(reply("Cancelled", { stopReason: "aborted" }));
      h.ctx.isIdle = () => true;
      assert.equal(completedUserTurns(h.manager.getBranch()), 3);
      await h.settle(true);
    }
    assert.deepEqual(h.names, ["Initial title", "Refined title"]);
    assert.match(JSON.stringify(h.requests[1]?.context.messages), /Third turn/);
  });
}

test("the configured turn controls refinement, with 1 generating only an initial title", async () => {
  for (const autoAfterTurns of [1, 4]) {
    const h = harness();
    h.settingsBox.store.load = async () => ({ ...defaults, autoAfterTurns });
    await h.start();
    for (let n = 1; n <= 5; n++) {
      turn(h.manager, `Turn ${n}`);
      await h.settle();
      assert.equal(h.requests.length, autoAfterTurns === 4 && n >= 4 ? 2 : 1);
    }
  }
});

test("a legacy automatic attempt is treated as the final pass", async () => {
  const h = harness();
  h.manager.appendCustomEntry(entryType, { kind: "attempt", sessionId: h.manager.getSessionId() });
  await h.start();
  for (const s of ["one", "two", "three"]) {
    turn(h.manager, s);
    await h.settle();
  }
  assert.equal(h.requests.length, 0);
  assert.match(await h.status(), /Automatic: no further requests scheduled/);
});

class TestTerminal extends ProcessTerminal {
  override get rows() { return 24; }
}

function createEditor(ui: ReturnType<typeof harness>["ctx"]["ui"], tui: TUI = new TuiMainScreen(new TestTerminal())) {
  const factory = ui.getEditorComponent();
  assert.ok(factory);
  const editor = factory(tui, {
    borderColor: (value) => `\x1b[34m${value}\x1b[39m`,
    selectList: getSelectListTheme(),
  }, { matches: () => false } as unknown as KeybindingsManager);
  assert.ok(editor instanceof CustomEditor);
  return editor;
}

const topBorder = (editor: CustomEditor, width = 64) => stripTerminalSequences(editor.render(width)[0] ?? "");

test("the editor border follows generated and manual session names and shows resumed names", async () => {
  const h = harness();
  await h.start();
  const editor = createEditor(h.ctx.ui);
  assert.equal(topBorder(editor), "─".repeat(64));

  for (const s of ["one", "two", "three"]) turn(h.manager, s);
  await h.settle();
  assert.match(topBorder(editor), /^─+ Fixture title ──$/);
  h.manager.appendSessionInfo("Manual rename");
  assert.match(topBorder(editor), /^─+ Manual rename ──$/);
  h.manager.appendSessionInfo("");
  assert.equal(topBorder(editor), "─".repeat(64));

  const resumed = SessionManager.inMemory();
  resumed.appendSessionInfo("Resumed title");
  h.ctx.ui.setEditorComponent(undefined); // Pi resets the UI during session switches.
  const resumedCtx = h.context(resumed);
  await h.start(resumedCtx);
  assert.match(topBorder(createEditor(resumedCtx.ui)), /^─+ Resumed title ──$/);
});

test("the native footer keeps the path, branch, and stats without ever showing the title", async () => {
  initTheme(undefined);
  for (const Screen of [TuiMainScreen, TuiAltScreen]) {
    const h = harness(SessionManager.inMemory(process.cwd()));
    const data = {
      getGitBranch: () => "master",
      getAvailableProviderCount: () => 1,
      getExtensionStatuses: () => new Map([["other-extension", "Status text"]]),
      onBranchChange: () => () => {},
    };
    const native = new FooterComponent({
      sessionManager: h.manager,
      state: {},
      getContextUsage: () => undefined,
    } as unknown as AgentSession, data);
    const tui = new Screen(new TestTerminal());
    h.mountUI(tui, native, data);
    const custom = () => ({ invalidate() {}, render: () => ["Custom footer"] });
    const plainEditor: NonNullable<Parameters<ExtensionUIContext["setEditorComponent"]>[0]> =
      (tui, theme, keys) => new CustomEditor(tui, theme, keys);
    if (Screen === TuiAltScreen) {
      h.ctx.ui.setEditorComponent(plainEditor);
      h.ctx.ui.setFooter(custom);
    }
    await h.start();

    const plain = (line: string | undefined) => stripTerminalSequences(line ?? "");
    const path = plain(native.render(180)[0]);
    assert.match(path, / \(master\)$/);
    const narrowPath = plain(native.render(28)[0]);
    h.manager.appendSessionInfo("Conversation name");
    const nativeLines = native.render(180);
    assert.equal(plain(nativeLines[0]), `${path} • Conversation name`);
    if (Screen === TuiMainScreen) {
      assert.match(topBorder(createEditor(h.ctx.ui, tui)), /Conversation name/);
    } else {
      assert.equal(h.ctx.ui.getEditorComponent(), plainEditor);
      assert.deepEqual(tui.render(180), ["Custom footer"]);
      h.ctx.ui.setFooter(undefined);
    }
    const lines = tui.render(180);
    assert.equal(plain(lines[0]), path);
    assert.deepEqual(lines.slice(1), nativeLines.slice(1));
    assert.equal(plain(tui.render(28)[0]), narrowPath);

    h.ctx.ui.setEditorComponent(plainEditor);
    assert.doesNotMatch(topBorder(createEditor(h.ctx.ui, tui)), /Conversation name/);
    h.manager.appendSessionInfo("Renamed conversation");
    assert.deepEqual(tui.render(180), lines);
    h.ctx.ui.setFooter(custom);
    assert.deepEqual(tui.render(180), ["Custom footer"]);
    h.ctx.ui.setFooter(undefined);
    assert.deepEqual(tui.render(180), lines);
  }
});

test("the title uses only spare border space, leaving native working and scroll markers intact", async () => {
  const h = harness();
  await h.start();
  const editor = createEditor(h.ctx.ui);
  assert.equal(editor.embedWorkingStatus, true);
  // Stub only the spinner frame; Pi still decides where the status and scroll labels go.
  editor.setWorkingStatusIndicator({
    renderInBorder: (width: number) => truncateToWidth("\x1b[32m⠋ Working\x1b[39m", width, ""),
    renderSpinnerInBorder: () => "⠋",
  } as unknown as NonNullable<Parameters<CustomEditor["setWorkingStatusIndicator"]>[0]>);
  const narrow = topBorder(editor, 18);
  h.manager.appendSessionInfo("\x1b[31m日本語🙂\x07title for a narrow terminal");
  assert.equal(topBorder(editor, 18), narrow);
  const medium = topBorder(editor, 27);
  assert.equal(visibleWidth(medium), 27);
  assert.match(medium, /^── ⠋ Working ─+ 日本語… ──$/);

  editor.setText("draft\n".repeat(16));
  const raw = editor.render(80)[0] ?? "";
  assert.ok(!raw.includes("\x1b[31m") && !raw.includes("\x07"));
  const wide = stripTerminalSequences(raw);
  assert.equal(visibleWidth(wide), 80);
  assert.match(wide, /^── ⠋ Working ─+ ↑ 10 more ─+ 日本語🙂 title.* ──$/);
});

test("the title editor does not override an existing custom editor", async () => {
  const h = harness();
  const otherEditor = () => assert.fail("The extension should not instantiate another editor");
  h.ctx.ui.setEditorComponent(otherEditor);
  await h.start();
  assert.equal(h.ctx.ui.getEditorComponent(), otherEditor);
});

test("refresh replaces our title but not an identical name later set by /name", async () => {
  const h = harness();
  await h.start();
  for (const s of ["one", "two", "three"]) turn(h.manager, s);
  await h.settle();
  h.useCompletion(async () => reply("Refreshed title"));
  await h.refresh();
  assert.deepEqual(h.names, ["Fixture title", "Refreshed title"]);
  h.manager.appendSessionInfo("Refreshed title"); // Pi's /name writes a fresh session_info entry.
  await h.start();
  await h.refresh();
  assert.equal(h.requests.length, 2);
  assert.match(h.notices.join("\n"), /set outside this extension/);
  assert.match(await h.status(), /Session name: protected/);
});

test("manual names survive both automatic generation and refresh", async () => {
  const h = harness();
  await h.start();
  h.manager.appendSessionInfo("My custom name");
  for (const s of ["one", "two", "three"]) turn(h.manager, s);
  await h.settle();
  await h.refresh();
  assert.equal(h.manager.getSessionName(), "My custom name");
  assert.equal(h.requests.length, 0);
});

test("a manual rename after the initial title prevents automatic refinement", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "First turn");
  await h.settle();
  h.manager.appendSessionInfo("Fixture title"); // Even an identical /name protects the title.
  turn(h.manager, "Second turn");
  await h.settle();
  turn(h.manager, "Third turn");
  await h.settle();
  assert.equal(h.requests.length, 1);
  assert.match(await h.status(), /Automatic: skipped \(session name is protected\)/);
});

test("renaming while a request is pending prevents application even with the same text", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Hello");
  await h.refresh();
  const pending = Promise.withResolvers<AssistantMessage>();
  h.useCompletion(() => pending.promise);
  await h.cmd("refresh");
  await tick();
  assert.match(await h.status(), /in progress/);
  h.manager.appendSessionInfo("Fixture title");
  pending.resolve(reply("Would overwrite"));
  await tick();
  assert.deepEqual(h.names, ["Fixture title"]);
  assert.match(h.notices.join("\n"), /session was renamed/);
});

test("a session switch discards late results, even after switching back", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "The original session");
  const pending = Promise.withResolvers<AssistantMessage>();
  h.useCompletion(() => pending.promise);
  await h.refresh();
  const original = h.requests[0];
  assert.ok(original);

  const next = SessionManager.inMemory();
  const nextContext = h.context(next);
  await h.emit("session_shutdown");
  h.useManager(next);
  await h.start(nextContext);
  turn(next, "Another session");
  assert.equal(original.options.signal?.aborted, true);
  await h.emit("session_shutdown", {}, nextContext);
  h.useManager(h.manager);
  await h.start();
  pending.resolve(reply("Stale title"));
  await tick();
  assert.deepEqual(h.names, []);
  assert.equal(h.manager.getSessionName(), undefined);
  assert.equal(next.getSessionName(), undefined);
});

test("a switch detected via session ID prevents applying without a shutdown event", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Original");
  const pending = Promise.withResolvers<AssistantMessage>();
  h.useCompletion(() => pending.promise);
  await h.refresh();
  h.ctx.sessionManager = SessionManager.inMemory();
  h.useManager(h.ctx.sessionManager);
  pending.resolve(reply("Stale"));
  await tick();
  assert.deepEqual(h.names, []);
});

test("navigation discards a title from an abandoned branch", async () => {
  const h = harness();
  const root = turn(h.manager, "First turn");
  turn(h.manager, "Branch A");
  await h.start();
  const pending = Promise.withResolvers<AssistantMessage>();
  h.useCompletion(() => pending.promise);
  await h.refresh();
  h.manager.branch(root);
  turn(h.manager, "Branch B");
  await h.emit("session_tree");
  pending.resolve(reply("Stale branch title"));
  await tick();
  assert.deepEqual(h.names, []);
  assert.equal(h.requests[0]?.options.signal?.aborted, true);
});

test("the initial pass can fail without suppressing refinement, and failures never fall back", async () => {
  const h = harness();
  h.useModel(undefined);
  await h.start();
  turn(h.manager, "First turn");
  await h.settle();
  assert.deepEqual(h.lookups, [[defaults.provider, defaults.modelId]]);
  assert.equal(h.requests.length, 0);
  assert.match(await h.status(), /Last failure: openai-codex\/gpt-6-luna — Model not found/);

  h.useModel(titleModel);
  await h.start();
  turn(h.manager, "Second turn");
  await h.settle();
  assert.equal(h.lookups.length, 1, "the failed initial attempt is durable");
  turn(h.manager, "Third turn");
  await h.settle();
  assert.deepEqual(h.lookups, [[defaults.provider, defaults.modelId], [defaults.provider, defaults.modelId]]);
  assert.deepEqual(h.names, ["Fixture title"]);
  assert.match(await h.status(), /Last failure: none/);
});

test("catch-up at the refinement threshold attempts only one request, even on failure", async () => {
  const h = harness();
  h.useModel(undefined);
  await h.start();
  for (const s of ["one", "two", "three"]) turn(h.manager, s);
  await h.settle();
  assert.deepEqual(h.lookups, [[defaults.provider, defaults.modelId]]);
  assert.equal(h.requests.length, 0);
  assert.equal(h.manager.getSessionName(), undefined);
  assert.match(await h.status(), /Last failure: openai-codex\/gpt-6-luna — Model not found/);

  await h.start();
  turn(h.manager, "Four");
  await h.settle();
  assert.equal(h.lookups.length, 1, "a failed auto-attempt is durable");
  h.useModel(titleModel);
  await h.refresh();
  assert.equal(h.manager.getSessionName(), "Fixture title");
  assert.match(await h.status(), /Last failure: none/);
});

test("a provider or auth failure leaves the name unchanged and reports only safe diagnostics", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Sensitive fixture");
  await h.refresh();
  h.useCompletion(async () => reply("", { stopReason: "error", errorMessage: "401 from provider; echoed secret DO NOT LOG" }));
  await h.refresh();
  assert.deepEqual(h.lookups, [[defaults.provider, defaults.modelId], [defaults.provider, defaults.modelId]]);
  assert.deepEqual(h.names, ["Fixture title"]);
  assert.match(await h.status(), /Last failure: .* could not authenticate/);
  assert.match(await h.status(), /Last title generated by: openai-codex\/gpt-6-luna/);
  assert.doesNotMatch(h.notices.join("\n"), /DO NOT LOG|Returned text:/);
  assert.doesNotMatch(JSON.stringify(h.manager.getEntries()), /DO NOT LOG/);
});

test("accepts titles up to 85 characters and shortens longer one-line replies", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Build an overlay");
  const example = "Building Pi Pulse: a WPF overlay for Pi session status with GitHub CI and releases";
  const cases = [
    [example, example],
    ["x".repeat(85), "x".repeat(85)],
    ["x".repeat(86), "x".repeat(84) + "…"],
    ["x".repeat(83) + "👩‍💻", "x".repeat(83) + "…"],
  ] as const;
  for (const [response, expected] of cases) {
    h.useCompletion(async () => reply(response));
    await h.refresh();
    assert.equal(h.names.at(-1), expected);
    assert.equal(h.manager.getSessionName(), expected);
  }
  assert.match(await h.status(), /Last failure: none/);
});

test("keeps an existing title if no complete grapheme fits when shortening", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Build an overlay");
  await h.refresh();
  h.useCompletion(async () => reply("a" + "\u0301".repeat(84) + "b"));
  await h.refresh();
  assert.deepEqual(h.names, ["Fixture title"]);
  assert.equal(h.manager.getSessionName(), "Fixture title");
  assert.match(await h.status(), /Title cannot be shortened without splitting its first character/);
});

test("rejected title details are shown on demand without writing the reply to the session", async () => {
  const h = harness();
  await h.start();
  turn(h.manager, "Hello");
  const cases = [
    {
      response: reply(" First line\nSecond line "),
      reason: "Title contains a line break.",
      quoted: '" First line\\nSecond line "',
    },
    {
      response: reply("\u001b]0;Title\u0007\u009b\u202e"),
      reason: "Title contains a control character.",
      quoted: '"\\u001b]0;Title\\u0007\\u009b\\u202e"',
    },
    {
      response: reply("x".repeat(86) + "\u202eSuffix"),
      reason: "Title contains a control character.",
      quoted: '"' + "x".repeat(86) + '\\u202eSuffix"',
    },
    {
      response: reply("x".repeat(2_047) + "😀" + "y".repeat(2_000) + "\nSecond line"),
      reason: "Title contains a line break.",
      quoted: '"' + "x".repeat(2_047) + '" [truncated]',
    },
    {
      response: reply("", { content: [{ type: "thinking", thinking: "NOT TITLE TEXT" }] }),
      reason: "No non-whitespace text was returned.",
      quoted: '""',
    },
    {
      response: reply("Partial title", { stopReason: "length", rawStopReason: "incomplete.max_output_tokens" }),
      reason: 'Unexpected stop reason: "length" (provider: "incomplete.max_output_tokens").',
      quoted: '"Partial title"',
    },
    {
      response: reply("Title with invalid metadata", { responseModel: " " }),
      reason: "The response model or provider ID is invalid.",
      quoted: '"Title with invalid metadata"',
    },
  ];
  for (const { response, reason, quoted } of cases) {
    h.useCompletion(async () => response);
    await h.refresh();
    const warning = h.notices.at(-1) ?? "";
    assert.match(warning, /did not return a usable one-line title/);
    assert.doesNotMatch(warning, /Rejection reason:|Returned text:/);
    await h.cmd("");
    const status = h.notices.at(-1) ?? "";
    assert.ok(status.endsWith("Rejection reason: " + reason + "\nReturned text: " + quoted), status);
  }
  assert.deepEqual(h.names, []);
  assert.doesNotMatch(JSON.stringify(h.manager.getEntries()), /rejection|quotedText|First line|Partial title|NOT TITLE TEXT/);

  await h.start();
  const statusAfterReload = await h.status();
  assert.match(statusAfterReload, /did not return a usable one-line title/);
  assert.doesNotMatch(statusAfterReload, /Rejection reason:|Returned text:/);
});

test("virtual models cannot route a title request or fall back", async () => {
  const h = harness();
  const virtual = { ...titleModel, provider: "router", id: "virtual-title", api: "pi-virtual" };
  h.settingsBox.store.load = async () => ({ provider: virtual.provider, modelId: virtual.id, autoAfterTurns: 3 });
  h.useModel(virtual);
  await h.start();
  turn(h.manager, "Hello");
  await h.refresh();
  assert.equal(h.requests.length, 0);
  assert.match(await h.status(), /Virtual models are not supported/);
});

test("RPC sessions and disabled or malformed settings never trigger automatic requests", async () => {
  const h = harness();
  const rpc = { ...h.ctx, mode: "rpc" };
  await h.start(rpc);
  assert.equal(h.ctx.ui.getEditorComponent(), undefined);
  for (const s of ["one", "two", "three"]) turn(h.manager, s);
  await h.emit("agent_settled", { aborted: false }, rpc);
  await h.cmd("refresh", rpc);

  h.settingsBox.store.load = async () => ({ ...defaults, autoAfterTurns: 0 });
  await h.start();
  await h.settle();
  assert.equal(h.requests.length, 0);
  await h.refresh();
  assert.equal(h.requests.length, 1);

  h.settingsBox.store.load = async () => { throw new Error("Broken file"); };
  await h.start();
  await h.refresh();
  assert.match(await h.status(), /Configured model: unavailable/);
  assert.equal(h.requests.length, 1);
});

test("excerpt honors projection, omits flattened attachments, and stays bounded after encoding", () => {
  const manager = SessionManager.inMemory();
  const removed = user(manager, "REMOVED_BY_CONTEXT_EDIT");
  manager.appendMessage(reply("Short answer"));
  manager.appendContextEdit(removed, null);
  user(manager, "<file name=\"sample\">CLOSE</file> MORE_PRIVATE_FILE_CONTENT</file> Inspect it");
  manager.appendMessage(reply("File answer"));
  manager.appendCustomMessageEntry("injected", "INJECTED CUSTOM MESSAGE", true);
  user(manager, "LATEST JSON QUOTE \" and </conversation> are data");
  const excerpt = conversationExcerpt(manager.buildSessionProjection());
  assert.ok(excerpt);
  assert.doesNotMatch(excerpt, /REMOVED|MORE_PRIVATE|INJECTED/);
  assert.match(excerpt, /LATEST JSON QUOTE \\" and <\/conversation>/);
  assert.deepEqual(JSON.parse(excerpt).map((row: { role: string }) => row.role), ["assistant", "assistant", "user"]);

  for (let i = 0; i < 50; i++) turn(manager, '"'.repeat(15_000), "🙂".repeat(800));
  const bounded = conversationExcerpt(manager.buildSessionProjection());
  assert.ok(bounded);
  assert.ok(bounded.length <= maxExcerptLength);
  assert.ok(JSON.parse(bounded).length <= 18);
  assert.equal(completedUserTurns(manager.getBranch()), 52);
});
