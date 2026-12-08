# Contributing to Orbit Kit for Antigravity

Thank you for your interest in contributing.

## Contributor License Agreement (CLA)

Contributions to this project must be accompanied by a Contributor License Agreement (CLA). You (or your employer) retain the copyright to your contribution; this simply gives Google permission to use and redistribute your contributions as part of the project. Head over to <https://cla.developers.google.com/> to see your current agreements on file or to sign a new one.

You generally only need to submit a CLA once, so if you've already submitted one (even if it was for a different project), you probably don't need to do it again.

## Code Reviews & Release Gates

All submissions, including submissions by project members, require review via pull request and must pass the automated release gates:

```bash
node --test tier-b-agency-hub/test/hub.test.mjs
node scripts/build-release.mjs
node scripts/verify-gates.mjs
```

## Community Guidelines

This project follows [Google's Open Source Community Guidelines](https://opensource.google/conduct/).

## License

All source files in this repository are licensed under the Apache License, Version 2.0. See [LICENSE](./LICENSE).
