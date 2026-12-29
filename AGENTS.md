# Radiance Monitor

Monitor Radiance from DSH Web. Dashboard reads must never load a model, create a chat turn or change model settings.

## Source and behavior

- Edit `src/` and run `npm run build` to regenerate `dist/`. See `src/contract.js` for the shared endpoint, `src/catalog.js` for mapping and `src/sync.js` for scheduling and writes.
- Require owner access and keep the API key on the host. Preserve private IPv4 validation. Warn that HTTP exposes the key on the network.
- Model sync is opt-in and runs independently of the panel. Only replace the native `radiance` provider owned by this plugin. Preserve unrelated settings and inherited or independently registered routes.
- An authoritative empty catalog removes the route; failed or incomplete reads must not. Disabling sync stops later writes, including pending ones, without rolling back saved settings.
- Keep table headers outside scrolling bodies and align columns. Keep all rows accessible, including speculative decoding positions beyond the first six.

## Changes and documentation

- Target only the latest DSH Web release (currently 0.4). Use its public APIs. Remove old host shims, not saved settings, permission checks or recovery from service failures.
- Reproduce bugs first. For performance changes, compare the published and packed builds on the same workload. Prefer clear, maintainable code over smaller diffs or faster benchmarks. Skip optimizations that require new cache invalidation, private host APIs or extra lifecycle state.
- Use DSH controls and theme tokens. Keep the settings page and dashboard in sync with the DSH interface language. Update Simplified Chinese and English copy together, including chart labels, accessible names and status messages. Verify changed controls in a browser in light and dark themes, not just in DOM mocks.
- Keep [Chinese](README.md) and [English](docs/README.en.md) aligned and linked. Write for first use; keep license, attribution and data-sharing notices. Keep the English file under `docs/` to avoid npm auto-packing a second root README. Refresh `docs/images/overview.png` from the real UI with sample data after material visual changes.
- Use synthetic credentials and local fixtures. No real accounts, billed calls or telemetry by default. Only log sanitized failure categories, never content, IDs, raw errors or credentials.

## Verification

- Install with `npm ci --ignore-scripts`. Run `npm test` and `python3 .github/scripts/test_pack_gate.py`. Validate the real archive with `python3 .github/scripts/pack_gate.py --root . --tarball <archive.tgz>`.
- Test the packed `.tgz` on the latest running DSH Web in disposable profiles. Check fresh install, hot update from npm’s previous release, saved settings and a cold restart. Exercise the changed action, not just activation.
- Check Save and cold restart, a Fleet-only outage and recovery, a valid empty list, and disabling sync during a delayed read. Read back saved settings and check the live picker.

## Releases

- Preparing a runtime change for `main`? Bump `package.json` and `package-lock.json` together with `npm version patch --no-git-tag-version` for fixes, compatibility, tuning and small features. Do not follow DSH version numbers.
- Discuss larger features, major refactors or breaking changes before choosing a larger version bump. No separate release for documentation, tests alone or compatibility checks that change no runtime behavior.
- Never push, tag, publish or change a live installation without explicit approval. A stable `vX.Y.Z` tag on an approved `main` commit triggers npm Trusted Publishing.
- Use the validation-only run of `.github/workflows/publish.yml` on `main` before tagging. Verify `dsh-radiance-monitor` at the exact version and `latest` against the approved tarball. Retry registry reads, not publication.
