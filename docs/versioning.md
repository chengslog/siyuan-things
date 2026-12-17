# Versioning policy

SiYuan Things uses semantic versions in the form `MAJOR.MINOR.PATCH`. Git tags add a `v` prefix, such as `v0.3.1`.

The versions in `package.json`, `plugin.json`, the Git tag, and the GitHub Release must match exactly.

## Stable releases from 1.0.0

- `PATCH`: backward-compatible bug fixes.
- `MINOR`: backward-compatible features.
- `MAJOR`: incompatible data, configuration, API, or core interaction changes.

## Prereleases

Use `-beta.N` or `-rc.N` for public testing, for example `1.1.0-beta.1` or `1.1.0-rc.1`.

Only use prerelease tags after the release workflow can mark them as GitHub Prereleases and prevent them from becoming Latest or being indexed by the SiYuan Marketplace. Remove the suffix for the final release, such as `1.1.0-rc.2 → 1.1.0`.

## Changelog rules

- Group entries by calendar day, with only one heading per date even if several patch versions ship that day.
- Include the version or version range in the date heading.
- Separate user-facing entries into “Features” and “Bug fixes”, omitting empty categories.
- Record each change once and describe the user-visible outcome instead of implementation details.
- Clearly document the impact and migration path of incompatible changes.

## Release checklist

1. Select the version using this policy.
2. Update both `package.json` and `plugin.json`.
3. Update both READMEs, `CHANGELOG.md`, and relevant release documentation.
4. Run `npm test` and `npm run build`, then inspect `package.zip`.
5. Commit the changes and create the matching `v<version>` tag.
6. Push `main` and the tag, and confirm that GitHub Actions succeeds.
7. Confirm that the GitHub Release is the official Latest release and contains `package.zip`; the SiYuan Marketplace will index it asynchronously.
