# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Scaffolded `sprite-motion-mcp`: an MCP server productizing the rigged-character
  pipeline (decimate → UniRig → propose-roles → pose → rigidify → attach-weapon →
  export → render → cross-family vision jury, with batch_roster).

### Changed

- Synced the placement bridge so weapons ride the posed hand (`place_on_hand`).

### Fixed

- Updated `cross-spawn` to 7.1.2 to address GHSA-ghv9-86vm-4v8m.
- Applied lockfile-only dependency updates to clear Dependabot security alerts
  (including a batch of 24 alerts).
