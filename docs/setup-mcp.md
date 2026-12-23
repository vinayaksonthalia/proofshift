# Use FalseGreen on your own project

FalseGreen's MCP server lets your AI assistant ask one question about your npm project: **if this line broke, would the tests notice?**

It needs Node.js 22.18 or later, Git, and a project with a test script in `package.json`. It needs no extra API key, because your own assistant picks the changes and writes the tests.

## Install

**Claude Code** (adds the skill and the server together):

```text
/plugin marketplace add vinayaksonthalia/proofshift
/plugin install falsegreen@falsegreen
```

Or add only the server:

```sh
claude mcp add falsegreen -- npx -y github:vinayaksonthalia/proofshift mcp
```

**Codex**, in `~/.codex/config.toml`. The longer timeout gives the first start time to download:

```toml
[mcp_servers.falsegreen]
command = "npx"
args = ["-y", "github:vinayaksonthalia/proofshift", "mcp"]
startup_timeout_sec = 120
```

**Cursor**, in `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "falsegreen": {
      "command": "npx",
      "args": ["-y", "github:vinayaksonthalia/proofshift", "mcp"],
      "env": { "FALSEGREEN_PROJECT": "${workspaceFolder}" }
    }
  }
}
```

**OpenCode** 1.x, in `opencode.json`:

```json
{
  "mcp": {
    "falsegreen": {
      "type": "local",
      "command": ["npx", "-y", "github:vinayaksonthalia/proofshift", "mcp"],
      "enabled": true
    }
  }
}
```

**Any other host:** run `npx -y github:vinayaksonthalia/proofshift mcp` as a stdio server. Start it in your project folder, or set `FALSEGREEN_PROJECT` to that folder.

For hosts other than Claude Code, copy [`skills/falsegreen/SKILL.md`](../skills/falsegreen/SKILL.md) into the host's skills folder, or paste it into your prompt.

If the first start times out, run `npx -y github:vinayaksonthalia/proofshift verify` once. It downloads the package and checks our evidence files.

## Try it

Ask your assistant: *"Use FalseGreen to find a bug my tests would miss in `src/price.js`."*

## Tools

| Tool | What it does |
| --- | --- |
| `check_change` | Runs your tests on a temporary copy, makes one change there, and runs them again. Answers `missed`, `caught`, `tests_already_fail` or `timed_out`. |
| `verify_evidence` | Checks FalseGreen's own recorded evidence files offline. |
| `run_summary` | Returns the length, cases, results and limits of our two long runs. |

## Safety and limits

- `check_change` does not edit your files. The copy leaves out git-ignored files such as `.env`, and it is deleted afterwards.
- Projects with linked workspace packages (`node_modules` links back into the project) are refused, because the check would load the unedited source.
- It runs your project's own test script with your permissions and environment, so use it only on code you trust. It is not a sandbox. `node_modules` is linked, not copied.
- Tests that need git-ignored files or a `.git` folder will not pass in the copy. You get `tests_already_fail`.
- Each test run may take up to two minutes. Many hosts have a shorter limit for one tool call.
- It checks one change at a time and does **not** run the overnight Omega and Tirion campaign. For that, see [the README](../README.md#investigate-a-real-finding).
- There is no Slack or Discord bot.

## What we tested

The server has automated tests with the official MCP client. The setups for Codex, Cursor and OpenCode follow each host's documented format, but we have not run them inside those apps.
