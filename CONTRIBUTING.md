# Contributing to qqqide

**External pull requests are open.** Code, docs, tests, translations, build scripts
and bug reports are all welcome. You do not need to be on the team, and you do not
need anyone's permission to send a PR.

## The short version

1. Fork → branch → commit → open a PR against `qq`.
2. `npm ci && npm run check` locally — CI runs the same gates on your PR.
3. CI must be green. A maintainer responds within **3 working days** (usually much faster).
4. PRs are merged by squash. Your authorship is preserved.

## What is most useful

| Kind | Where | Notes |
| --- | --- | --- |
| Reproducible bug report | Issue → *Bug report* | Version (bottom-left of the app window), OS, steps, expected vs. actual |
| Fix for an open issue | PR | Link the issue. Small and focused beats large and clever |
| Docs, typos, broken links, screenshots | PR | No issue needed |
| A test for a case we missed | PR | `ci/tests/*.test.js` (`node:test`) |
| Translation fix | PR to `server-app/locales/<lang>.json` | Source of truth is `zh.json`. **New** languages: open an issue first |
| Build / packaging fix | PR | The build scripts run on Windows, Linux and macOS |
| Windows 7 / macOS compatibility report | Issue | This is the hardest part of the matrix to cover — see `docs/WINDOWS7.md` |

## Before you write a large change

For anything bigger than a bug fix — a new subsystem, a refactor, a protocol or
data-format change — please open an issue or a discussion first. Not to gatekeep:
this codebase has a handful of hard invariants (one entry point per concern, atomic
writes, a single text-encoding machine, no second implementation of anything), and
agreeing on the shape before writing 800 lines is cheaper for everyone.

Small fixes never need this step.

## Conventions that get a PR merged faster

- **One concern per PR.** A fix plus a rename plus a reformat is three PRs.
- **Commit messages**: `type(scope): summary` — e.g. `fix(editor): keep undo stack across a tab switch`.
  Types in use: `feat`, `fix`, `docs`, `test`, `build`, `chore`, `refactor`, `perf`.
- **Match the surrounding style.** Indentation, quotes, comment density — read the
  neighbouring file rather than a style guide.
- **Comment the *why*, not the *what*.**
- **Do not reformat untouched code.** It turns a 5-line diff into a review nobody can finish.
- **New dependencies need a reason in the PR description.** Every dependency is a
  permanent liability for a product that still has to run on Windows 7 SP1.

## What will get pushback

- A second implementation of something that already has one entry point (theme,
  icons, search, export, download, media engine, context compaction, …). If you
  cannot find the existing one, say so in the PR — that is a documentation bug and
  we want to know about it.
- Anything that drops Windows 7 SP1 x64, or that pulls in a dependency requiring a
  newer OS.
- Vendored third-party code, minified blobs, or binaries that cannot be rebuilt
  from this repository.
- Changes that make a failure silent. The rule here is: a failure must be visible
  to the user.

## Review

- First response within **3 working days**; most PRs get one the same day.
- We may ask for changes, or decline a PR we cannot take — always with a reason. A
  declined PR is not a judgement of the work.
- If a PR sits idle for 30 days we may close it to keep the queue readable. Reopen
  any time, or just say the word in the thread.

## Licensing of contributions

This project is **source-available, not open source** — see `LICENSE`. By opening a
pull request you confirm that:

1. you wrote the code, or otherwise have the right to submit it;
2. you grant Sichuan Dream Technology Co., Ltd. a perpetual, worldwide,
   non-exclusive, royalty-free, irrevocable licence to use, reproduce, modify,
   distribute and sublicense your contribution as part of qqqide, under the
   project's licence;
3. if you contribute as part of your job, your employer has agreed to the above.

**You keep the copyright on your contribution.** This is a licence grant, not an
assignment. `git commit -s` (sign-off) is welcome but not required.

## Code of conduct

See `CODE_OF_CONDUCT.md`. The short version: be decent, argue about code, not people.

## Who is who

`TEAM.md` lists the maintainers, what each of us works on, and which language each
of us answers in. Everyone on that list is on the team — an issue or a PR from one
of those handles is staff dogfooding, not an outside user. We would rather be
boring than ambiguous about that.

**Security issues do not go in a public issue** — see `SECURITY.md` for the private
channel.
