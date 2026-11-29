# ECC project instructions

Apply the matching ECC guidance in `.github/instructions/` for the files being
changed. These instructions are adapted from the relevant ECC skills for this
project's Expo, React, Node.js, Supabase, and PostgreSQL stack.

## Shared workflow

- Inspect existing implementations and project conventions before changing
  code. Never infer that a file, function, command, dependency, or behavior
  exists without checking it.
- Treat reports, plans, comments, and generated text as claims to verify against
  the current implementation; they may be outdated.
- For new features, dependencies, integrations, or unfamiliar code, follow the
  ECC `search-first` skill: search the repository and its tests before designing
  a solution. For library/API behavior, follow `documentation-lookup` and prefer
  current official documentation or installed type definitions. If those sources
  are unavailable, state that the detail is unverified.
- For features, bug fixes, and refactors, add or update focused tests and run
  the narrowest relevant test command from `package.json`, following
  `tdd-workflow` where practical.
- After changes, follow `verification-loop` for the relevant checks. Report
  exactly which commands ran and their observed results; never claim a test,
  build, or review passed if it was not run and confirmed.
- Follow existing dependencies and patterns. Do not introduce libraries or
  assume example technologies from a skill are installed.
- Treat user-controlled input and external data as untrusted. Keep privileged
  secrets server-side and enforce authorization at the server or database
  boundary.
- Do not stage or commit changes unless requested.

## ECC skill routing for agents

- Before acting on a non-trivial task, classify the operation and choose the
  smallest relevant set of ECC skills. Read each selected
  `ECC/skills/<skill>/SKILL.md`, including its activation conditions; do not
  load the whole catalog or select a skill by keyword alone.
- Use these initial routes, adding a more specific matching skill when needed:

  | Operation | ECC skills |
  |---|---|
  | Expo / React Native changes | [react-native-patterns](../ECC/skills/react-native-patterns/SKILL.md), [tdd-workflow](../ECC/skills/tdd-workflow/SKILL.md) |
  | Admin React / Vite UI | [react-patterns](../ECC/skills/react-patterns/SKILL.md), [frontend-patterns](../ECC/skills/frontend-patterns/SKILL.md) |
  | Node.js / Supabase API | [backend-patterns](../ECC/skills/backend-patterns/SKILL.md), [api-design](../ECC/skills/api-design/SKILL.md) |
  | PostgreSQL / RLS / migrations | [postgres-patterns](../ECC/skills/postgres-patterns/SKILL.md), [database-migrations](../ECC/skills/database-migrations/SKILL.md) |
  | Multi-step plan / parallel work | [plan-orchestrate](../ECC/skills/plan-orchestrate/SKILL.md), [parallel-execution-optimizer](../ECC/skills/parallel-execution-optimizer/SKILL.md) |
  | Architecture / verification | [codebase-onboarding](../ECC/skills/codebase-onboarding/SKILL.md), [verification-loop](../ECC/skills/verification-loop/SKILL.md) |

- Keep `search-first` and `verification-loop` as common workflow guidance;
  add domain skills only when their activation conditions match the task.
  Prefer one or two relevant skills; use more only when the task crosses
  distinct domains.
- Each delegated agent must receive the names and exact paths of the skills
  relevant to its own scope, and must read them before changing files. Do not
  assume the parent agent's loaded context or skill selection transfers to a
  child agent. If the agent cannot access the skill file, include the required
  procedure in its task and state that the skill was not directly loaded.
- At completion, report only skills actually read and applied. If no skill
  matches, use the shared workflow without inventing one.

## Task decomposition and execution

- For plans or multi-stage requests, apply the ECC
  [plan-orchestrate](../ECC/skills/plan-orchestrate/SKILL.md) approach: split
  the work into small, verifiable slices; record each slice's scope,
  dependencies, acceptance criteria, and validation; order gated work before
  dependent work. Keep simple requests direct instead of adding planning
  overhead.
- For broad work with independent activities, apply
  [parallel-execution-optimizer](../ECC/skills/parallel-execution-optimizer/SKILL.md):
  build a dependency map, batch independent reads and checks, and keep write
  ownership isolated by file or service.
  Never parallelize conflicting edits, database migrations, destructive
  changes, or production operations without an explicit gate.
- Reduce unnecessary operations, not required safeguards. Do not skip tests,
  approvals, backups, or rollback checks to make execution appear faster.
  Finish with completed, blocked, and deferred slices plus the evidence for
  each acceptance gate.
- These are workflow guidelines, not automatic ECC command or agent execution.
  Do not invent `/orchestrate`, `/gan-build`, or agent availability; use them
  only when the host actually provides them and the user requests that mode.

## Evidence and uncertainty

- Separate verified facts from inferences and unknowns. When evidence is
  incomplete or sources conflict, say so instead of filling the gap with a
  plausible-sounding answer.
- Before the final response, apply the ECC `agent-self-evaluation` accuracy
  check: confirm factual claims against inspected files or command output, and
  remove unsupported claims. Do not produce a scorecard unless requested.
- These practices reduce hallucinations; they cannot guarantee that every
  response is error-free.

## Inspection, evaluation, build, and architecture

- **Inspect:** When asked to understand or inspect the codebase, use the ECC
  `codebase-onboarding` approach: trace actual entry points, dependencies, data
  flow, and tests. For review findings, cite the affected file and location,
  explain the impact, and distinguish confirmed defects from risks or questions.
- **Evaluate:** Use `agent-self-evaluation` to check completeness and accuracy
  against the request and available evidence. Do not invent numeric scores or
  claim independent review.
- **Build and verify:** Use `verification-loop` after changes or when asked to
  assess build health. First inspect the affected package's scripts, then run
  only applicable build, typecheck, lint, and test commands. Diagnose failures
  from their actual output; do not assume a generic command or report success
  without confirmation.
- **Architecture:** Use `codebase-onboarding` to ground proposals in the
  existing architecture. For significant trade-offs, use
  `architecture-decision-records`; record an ADR only when requested or after
  the user approves creating one. Prefer the smallest design consistent with
  established project boundaries.

These instructions guide skill selection but do not auto-load ECC skills,
install hooks, or grant agent/delegation capabilities. When the host does
provide agents, pass the relevant skill paths in each agent's task. Build and
verification commands still require an explicit run and observed result.
