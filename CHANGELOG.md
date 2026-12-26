# Changelog

All notable changes to OwnPass web core are listed here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2026-12-26

### Added

- Folders: `Folders` keeps them in one encrypted document per account. Export carries them, and import makes them.

### Changed

- `buildExport` takes the folders as its second argument.
- LastPass folders and Proton Pass vaults are imported as folders.
- No website icons are asked for when the account turned them off.

## [0.5.1] - 2026-12-24

### Fixed

- A very long item name no longer widens the list of items. It is cut off with an ellipsis.

## [0.5.0] - 2026-12-23

### Added

- A `compact` mode of the generator for narrow and low spaces.

## [0.4.0] - 2026-12-23

### Changed

- A login starts with the website, then the username and the password.
- Imports make a separate Authenticator item for a one-time code.

### Removed

- The one-time code field of a login.

## [0.3.1] - 2026-12-22

### Changed

- Page titles have space above them.

## [0.3.0] - 2026-12-22

### Added

- Website icons.
- Emergency access.

### Changed

- Uses design system 0.2.3.

## [0.2.0] - 2026-12-21

### Added

- The screens shared by the web app and the extensions.

## [0.1.0] - 2026-12-21

### Added

- The client code of the web app as a package of its own.

[Unreleased]: https://github.com/ownpass/web-core/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/ownpass/web-core/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/ownpass/web-core/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/ownpass/web-core/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/ownpass/web-core/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/ownpass/web-core/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/ownpass/web-core/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/ownpass/web-core/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/ownpass/web-core/releases/tag/v0.1.0
