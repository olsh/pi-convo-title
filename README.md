# pi-convo-title

Give interactive [Pi](https://pi.dev/) sessions a short, searchable name.
After the first completed user turn, pi-convo-title asks a separate model to
title the active conversation branch. By default, it refines the title after
the third completed turn. Both requests run in the background without changing
your chat model.

In interactive Pi, the session name appears on the right side of the input box’s
top border, alongside Pi’s native **Working** indicator. The label updates when
the session is named or renamed and gives way to Pi’s indicators in narrow
terminals. Pi's built-in footer keeps the working directory, Git branch,
stats, and extension statuses, but never shows the session name. If another
extension supplies its own editor, it stays in place and titles are still
saved, but pi-convo-title doesn't display them in that editor.

## Install

Requires Pi **1.8.x** and Node.js **22.19+**. Install directly from GitHub, or try
it for a single launch:

```sh
pi install git:github.com/olsh/pi-convo-title
pi -e git:github.com/olsh/pi-convo-title
```

Open a new Pi session or run `/reload` after installing. If another extension
names sessions, run `pi config`, find the competing extension, and disable it
(check both personal and project scopes). To remove a competing package entirely,
use `pi remove <source>` with the source from `pi list`. Keep only one extension
that manages session names.

## Commands and settings

```text
/convo-title status
/convo-title refresh
/convo-title settings
```

- **status** shows your configured model, the model that produced the last title
  (including the provider-reported model ID when available), the next automatic
  title pass, and the latest failure, if any. If the title reply was rejected,
  `/convo-title` (or `/convo-title status`) also shows the reason and returned
  text with control characters escaped. Very long replies are truncated in
  status. These details are kept in memory only for the active session and can
  include conversation text. Status does not call a provider.
- **refresh** starts a background request using the active branch. It can replace
  a title written by pi-convo-title. Names assigned with `/name`, `--name`, or by
  another extension are protected, even if the new name has the same text as the
  generated one.
- **settings** opens a Pi-style panel. Select **Title model**, start typing to
  filter by provider or model ID, and press Enter to select. **Refine title after
  (turns)** defaults to `3`. Set it to `1` for an initial title without refinement,
  or `0` to disable both automatic requests without disabling refresh. Escape
  returns from a submenu; Escape from the panel saves changes.

The default model is `openai-codex/gpt-6-luna`. A turn counts when a user
message is followed by a completed assistant reply; tool steps and failed or
aborted responses don't count as replies. Each automatic pass is attempted at
most once per session. If the first request fails, the refinement can still
supply a title. If the session is already at the refinement threshold when
first eligible, the extension makes just the refinement request. It can update
an extension-generated title, but never a name set outside the extension. Use
`/convo-title refresh` to retry a failed request. Print, JSON, and RPC modes don't
generate titles.

The extension uses the exact title model from Pi's registry and Pi's existing
provider authentication (for example, use Pi's `/login` for OpenAI Codex).
If lookup, authentication, or generation fails, the name is unchanged and
Pi shows a diagnostic. There is no fallback to your chat model. Virtual
routing models are not supported for titles.

Settings are personal, not per project, and contain no credentials. You can also
edit `pi-convo-title.json` in the Pi agent directory (normally
`~/.pi/agent`, or the directory set by `PI_CODING_AGENT_DIR`), then run
`/reload`:

```json
{
  "provider": "openai-codex",
  "modelId": "gpt-6-luna",
  "autoAfterTurns": 3
}
```

## What is sent to the provider?

Each title request sends dedicated title-writing instructions and a JSON excerpt
of recent **user and assistant text** on the active branch. It respects Pi's
context edits and compaction, and excludes the original system prompts,
thinking blocks, tool calls and results, images, custom messages, and branch
or compaction summaries. User messages containing Pi's inline `@file` wrapper
are omitted entirely to avoid sending attached file contents. Text pasted
directly into a prompt or quoted by the chat model is ordinary conversation
text and may be included; the extension does not redact secrets from that text.

The excerpt is capped at 18 messages, 1,400 UTF-16 code units per message, and
8,000 UTF-16 code units total after JSON encoding. The request asks for one
plain-language title in sentence case and in the conversation's language. The
title names the task or question, not its current status, and keeps useful
search terms such as a ticket ID. The model is asked to stay within 80
characters. Valid one-line replies up to 85 characters are saved as-is; longer
ones are shortened with an ellipsis. The model is told to treat the excerpt
as data, not instructions. The configured provider receives that excerpt,
so its data policies apply. Pi stores the resulting name and minimal
attempt/model metadata in the session, not a second copy of the excerpt.

## Development

```sh
npm ci
npm run check
```

Tests mock model responses and require no provider credentials. CI runs lint,
type checks, tests, and compilation on Linux and Windows, then verifies and
uploads a single npm tarball. The tarball ships the TypeScript sources so Pi can
load the same entry point from npm or Git; CI does not publish to npm.

[MIT](LICENSE)
