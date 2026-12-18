## Summary

<!-- What does this change do, and why? -->

## Related issue

<!-- Closes #  or  Refs # -->

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] Refactoring (no behaviour change)
- [ ] Documentation
- [ ] Translation
- [ ] Skill
- [ ] Other (describe)

## Affected areas

- [ ] `packages/core` (agent loop, providers, skills, voice logic)
- [ ] `apps/desktop` (UI)
- [ ] `apps/desktop/src-tauri` (Tauri shell)
- [ ] `crates/*` (capture, input, accessibility, audio)
- [ ] Contracts in `packages/core/src/contracts/` (discussed beforehand: link below)

## Testing

<!-- How was this tested? Which platform and session type (Linux X11, GNOME Wayland, other Wayland, macOS, Windows)?
     Which model (scripted mock, real provider and model id)? For UI or native changes, which e2e scenarios ran? -->

## Checklist

- [ ] `npm run typecheck`, `npm run lint` and `npm test` pass
- [ ] `cargo fmt --all --check` and `cargo test --workspace` pass (when Rust changed)
- [ ] The relevant end-to-end scenarios pass (`scripts/e2e.sh <n>`, `scripts/wayland-e2e.sh <name>`) for UI, agent or native changes
- [ ] New behaviour is covered by tests, or the reason is explained above
- [ ] User-facing strings go through the locale files, in English and French
- [ ] `CHANGELOG.md` and `CHANGELOG.fr.md` have an entry under `[Unreleased]` for user-visible changes
- [ ] Documentation is updated if needed
- [ ] No secrets, API keys or personal screen content in code, tests, fixtures or logs
- [ ] Commits follow Conventional Commits
