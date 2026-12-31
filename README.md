# B01 Superwork

B01 Superwork is a local workbench for people and AI agents to manage project plans and verification results. Its product documentation and project records live in `.Superwork/`.

## Run locally

Requirements: Node.js 20.9 or newer.

```bash
npm ci --prefix Backend
npm ci --prefix Frontend
npm --prefix Frontend run dev
```

Open <http://127.0.0.1:9664>. The Frontend coordinator starts or reuses the Backend on `127.0.0.1:9666` and serves the web UI on `127.0.0.1:9664`.

## Install the project Skills

Flow Skills live in `Agent/src/AgentSkills/WorkflowRouter/<skill-id>/SKILL.md`. The source of truth for this repository's Skills is `Agent/src/AgentSkills/SkillCatalog/<skill-id>/SKILL.md`. Codex discovers user Skills from `~/.agents/skills/` and project Skills from `.agents/skills/`. To install all B01 Skills for the current user:

```bash
mkdir -p "$HOME/.agents/skills"
cp -R Agent/src/AgentSkills/WorkflowRouter/. Agent/src/AgentSkills/SkillCatalog/. "$HOME/.agents/skills/"
```

To install them only for this checkout, use `mkdir -p .agents/skills` and copy the same source contents there instead. Start a new Codex session after installing Skills so it can discover them.

## Connect Codex to the local MCP

Keep the Backend and Frontend running with the local command above, then add the Streamable HTTP MCP endpoint to Codex:

```bash
codex mcp add B01-Superwork --url http://127.0.0.1:9664/api/mcp
codex mcp list
```

The Agent connects to the Frontend on port `9664`; the Frontend proxies `/api/mcp` to the Backend on port `9666`. Start a new Codex session and ask it to inspect the B01 project with `read_project_map`. Use `query_tasks` to find or read tasks, `read_roadmap` for milestone and task status, `read_versions` for release plans, and `query_test_results` for current status, run history, or run evidence. Project documents and writes use the relevant MCP tools.

## GitHub project discovery

Sign in to GitHub CLI on each Backend host or supply `SUPERWORK_GITHUB_TOKEN` with read access to your repositories. Every five minutes B01 checks the signed-in account’s owned repositories for `.Superwork/project.json` on their default branches. The workbench and `list_projects` group GitHub repositories by uppercase initial A–Z and place other names at the root. A local checkout with a matching GitHub origin takes precedence, even under a different directory name. Local projects without GitHub keep their workspace grouping.

Opening a remote project caches its Superwork documents at the selected commit without cloning source. Clone it locally to edit. On discovery failure the Backend keeps its last successful list in memory and retries after 30 seconds. No separate catalog repository or GitHub write access is required.

## Build and start a release

Run these commands from the repository root after checking out a published release Tag:

```bash
npm ci --prefix Backend
npm ci --prefix Frontend
SUPERWORK_VERSION="$(git describe --tags --abbrev=0)" npm --prefix Frontend run build
npm --prefix Frontend start
```

The UI is served at <http://127.0.0.1:9664>; the coordinator starts or reuses the Backend at `127.0.0.1:9666`.

## Project discovery and graph dependencies

The default workspace is two directories above this repository. The catalog reads top-level projects and projects inside first-level folders such as A/ and B/, stopping at the second directory level. A01-DevConsole, A02-FileKit, A03-WorkspaceUI, and A04-Algorithm are under A/; B01-Superwork is under B/. Use each project directory name as its project key. SUPERWORK_PROJECTS_ROOT overrides the workspace root.

Frontend/vendor/a04 contains the extracted @a04/algorithm source package. The frontend imports the graph components through the package entry point. The backend uses its vendored algorithms and worker code. To refresh it, run npm run pack:algorithm in A/A04-Algorithm/Frontend Engine, verify SHA256SUMS, replace the extracted package under Frontend/vendor/a04, then run npm install in Frontend. Check both environments with npm run typecheck and verify the project graph in the workbench.
