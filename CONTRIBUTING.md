# Contributing

Thanks for helping improve byt-harness.

## Setup

```bash
git clone https://github.com/alexbigdic/byt-harness.git
cd byt-harness
pnpm install
pnpm typecheck
pnpm test
```

Node.js 22.6+ and pnpm 11 are required.

## Ground rules

- Keep the public surface small: new behaviour belongs in an existing module unless
  it genuinely needs a new one.
- Every behaviour change needs a test. Documentation drift is also tested
  (`src/docs.test.ts`), so update the README when commands or links change.
- Never add a dependency for something the standard library can do.
- TypeScript is strict; avoid `any` and non-null assertions where a narrower type works.

## Evaluations

`evals/tasks` contains end-to-end tasks; each has `task.md`, a fixture workspace,
optional `setup.sh` and a `verify.sh`. Add one when you change agent behaviour:

```bash
byt eval --list
byt eval --task my-task --model <model>
```

The default regression model is documented in `evals/README.md`.

## Commit and PR

- Small, focused commits with an imperative subject (`fix(grep): ...`, `feat(office): ...`).
- Describe what changed and how you verified it in the PR body.
- CI runs typecheck, tests, build and package smoke on Node 22 and 24.

## Security

Please follow [SECURITY.md](./SECURITY.md) for vulnerabilities instead of opening a public issue.
