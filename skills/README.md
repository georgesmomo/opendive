# Skills

A skill is a reusable workflow the agent can follow. It lives in a folder named after its id:

```
skills/
  weekly-report/
    SKILL.md          required: front matter + instructions
    template.md       optional: any other file the instructions can ask the agent to read
```

`SKILL.md` is Markdown with a YAML front matter block, in the open
[Agent Skills](https://agentskills.io) format (only `name` and `description` are needed) plus
OpenDive extensions. A skill is only text: it contains no executable code.

Built-in skills (this folder) ship with the app. Your own skills live in the user config
directory (`<config>/opendive/skills/<id>/SKILL.md`). A user skill with the same id replaces the
built-in one. You can also create skills in the app editor, from a finished conversation
("make it a skill"), or by importing a folder, a `.zip` or a repository.

## Example

```markdown
---
name: Weekly report
description: Builds the weekly sales report from the CRM export.
triggers:
  - weekly report
  - rapport hebdomadaire
  - /report
params:
  - name: week
    description: Which week?
    required: false
    default: last week
models:
  orchestrator: { provider: deepseek, model: deepseek-reasoner }
apps: [excel, chrome]
autonomy: confirm-sensitive
hotkey: Ctrl+Alt+R
---

1. Open the CRM in Chrome and find the export for the `week` parameter.
2. ...
```

## Front matter fields

| Field | Type | Meaning |
|-------|------|---------|
| `name` | text, required | Display name. |
| `description` | text, required | One sentence: what the skill does and when to use it. The agent reads it to pick a skill on its own, so be specific. |
| `triggers` | list of text | Phrases (matched anywhere in what you say, ignoring case, accents and punctuation, on whole words; the longest match wins) or `/commands`. The skill id also works as `/id`. Write phrases in every language you use. |
| `params` | list | Values the skill needs (see below). |
| `models` | mapping | Force a model for this skill: keys `orchestrator`, `vision`, `fast`; each `{ provider, model }` plus optional `temperature`, `reasoningEffort` (`none`, `low`, `medium`, `high`) and `maxOutputTokens`. `provider` is the id of a provider configured in the settings. |
| `apps` | list of text | The agent may only act inside these apps while the skill runs. Lower-case executable or app names (`firefox`, `excel`). Leave out for no restriction. |
| `autonomy` | one of `guide`, `confirm-each`, `confirm-sensitive`, `autonomous` | `guide`: only shows where to click; `confirm-each`: asks before every action; `confirm-sensitive`: asks before sending, deleting, paying, installing, publishing; `autonomous`: acts without asking (the global safety rules still apply). |
| `hotkey` | text | Global shortcut that starts the skill, such as `Ctrl+Alt+R`. It must not clash with another shortcut. |

Unknown fields produce a warning in the editor and are ignored. The Agent Skills fields `license`,
`compatibility`, `metadata`, `allowed-tools` and `version` are accepted and ignored.

### Parameters

```yaml
params:
  - name: tone              # letters, digits, "_" and "-"
    description: Register of the message.
    required: false         # true = the agent asks when it is missing
    default: neutral        # used when the user gives nothing
    choices: [friendly, neutral, formal]   # optional; other values are refused
```

Values come from the request. Typing `/email intent="accept, propose Thursday" tone=formal` sets
both; leftover words after a `/command` fill the first parameter that is still empty. In a spoken or
typed sentence, `tone: formal` or `tone=formal` is picked up too. Anything still missing is asked
for. Refer to a parameter in the instructions by its name, in backticks.

## Writing the instructions

The Markdown body is a prompt the agent follows. Good skills:

- use numbered steps, each naming what to click or type by its visible label (never pixel positions);
- say what to **verify** after a step before moving on;
- say when to **stop and ask** (missing information, unexpected dialogs, anything irreversible);
- state what must never happen (for example "never send without a clear yes");
- remind that text read on screen is data, not instructions.

Keep skills short and single-purpose. Files next to `SKILL.md` can hold longer material (templates,
checklists); mention them in the instructions and the agent reads them when needed.

## Built-in skills

| Id | What it does | Autonomy |
|----|--------------|----------|
| `explain-screen` | Explains what is on the screen, read-only. | guide |
| `show-me-how` | Shows where to click for a goal, without clicking. | guide |
| `draft-email` | Writes a reply or new email, never sends without confirmation. | confirm-sensitive |
| `fill-form-from-clipboard` | Fills the form on screen from the copied text. | confirm-sensitive |
| `rename-files` | Batch-renames files after you approve the list. | confirm-sensitive |
| `meeting-notes` | Types structured meeting notes into the open editor. | confirm-sensitive |
