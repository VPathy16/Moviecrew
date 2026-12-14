# MovieCrew as an MCP server

MovieCrew can be driven by an AI agent. It speaks the Model Context Protocol,
so Claude (or any MCP client) can plan a film, make its images and videos,
cut them together and export the result, using the same studio you use.

The studio must be running (`python -m moviecrew.portal`). The MCP server is
a careful client of it and adds nothing the studio's own screens cannot do.

## Connecting

**Over stdio** (Claude Desktop, Claude Code, most clients). No extra packages:

```json
{
  "mcpServers": {
    "moviecrew": {
      "command": "python",
      "args": ["-m", "moviecrew.mcp_server"],
      "env": {
        "MOVIECREW_URL": "http://127.0.0.1:8000",
        "MOVIECREW_MCP_BUDGET_USD": "5"
      }
    }
  }
}
```

In Claude Code: `claude mcp add moviecrew -- python -m moviecrew.mcp_server`.

**Over HTTP**: the running studio serves the same tools at `POST /mcp`
(for example `http://127.0.0.1:8000/mcp`). Each request is answered with
plain JSON; there are no sessions or event streams. The studio has no
sign-in, so only expose this address to people you would give the studio to.

## Tools

| Tool | What it does |
| --- | --- |
| `studio_status` | What is connected, and how much may still be spent |
| `list_films`, `create_film`, `get_film` | Start a film from an idea; read its scenes and shots |
| `list_models` | Image and video models the film can use |
| `render_animatic` | A free grey-box camera preview of every shot (needs Blender) |
| `estimate_image`, `generate_image` | A shot's storyboard picture |
| `estimate_video`, `generate_video`, `list_videos` | A shot's video, started and then checked |
| `get_timeline`, `add_to_timeline`, `edit_timeline` | The edit |
| `export_film` | Render the edit to one file |

Planning, video and export run in the background. The tools that read them
take `wait_s` (at most 30) to wait briefly for work to finish.

`estimate_video` and `generate_video` take `follow_animatic: true` to send the
shot's animatic as a camera reference. It needs a rendered animatic and a
model that `list_models` marks `can_follow_animatic`.

## Spending

Generation through a connected provider costs real money. The server is
built so an agent cannot spend it freely:

- **No budget, no spending.** Without `MOVIECREW_MCP_BUDGET_USD`, only free
  work runs: the offline previews and anything the studio prices at $0.
- **A total budget.** `MOVIECREW_MCP_BUDGET_USD` is the most the server may
  ever spend. The running total is kept in `~/.moviecrew/mcp-spend.json`
  (`MOVIECREW_MCP_LEDGER` moves it) and survives restarts. Delete that file
  to start the count again.
- **Estimate, then approve.** Every paid call is priced first and refused
  unless the caller passes `max_cost_usd` at or above the price. The agent
  only learns the price by asking, which is its cue to check with you.
- **Unknown prices.** If the studio cannot price something, it runs only
  with a `max_cost_usd`, and that whole amount is counted against the budget.

Video is charged to the budget when it starts, at its estimate; the server
does not learn what the provider finally billed. Treat the budget as a
safety limit, not an invoice.

The limit lives in the MCP server, not in the studio's API. Someone who can
reach the studio directly is not bound by it.
