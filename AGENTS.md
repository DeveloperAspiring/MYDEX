# Mydex contributor instructions

Read README.md and CONTRIBUTING.md before editing. This is an independent local-model Windows desktop client; preserve the local-provider policy, execution approvals, file protections and absence of a cloud fallback.

Keep application code in src/, interface code in ui/, automated checks in tests/ and build tools in scripts/. Generated inputs and application/source staging belong in .build/ and must not be tracked. Never commit credentials, conversations, browser profiles, installed desktop assets, executable binaries or model weights. runtime-recipe/ contains only pinned public download metadata, dependency lockfiles and license texts.

Use the npm commands documented in README.md. Tests requiring a native CLI use MYDEX_ENGINE_EXE; do not silently use an installed personal Codex. Use owned temporary fixtures for deletion tests, never the contributor's real project or application profile. Preserve actual project folders when deleting registrations.

Keep changes small, run checks appropriate to the change and distinguish simulated API coverage from actual model/Windows checks. Native integration checks require Windows. Record behavioral changes in CHANGELOG.md; do not invent successful tests or add a public open-source license without the owner's instruction.
