# OwnPass web core

The OwnPass client code that has no user interface: the API client, the cryptography, the login and recovery flows,
and the vault logic (records, item types, sharing, groups, import and export). The web app and the Chrome extension
are built on it. It implements the [specification](https://github.com/ownpass/spec) and is held to its test vectors.

TypeScript, ES modules, no framework. It runs in a browser, in a service worker and in Node.

## Use it

Install a tagged version straight from GitHub (the package is built when it is installed):

    npm install "git+https://github.com/ownpass/web-core.git#v0.1.0"

Every file is a subpath of the package:

    import { ApiClient } from '@ownpass/web-core/api/client';
    import { LoginFlow } from '@ownpass/web-core/auth/login';
    import { Vault } from '@ownpass/web-core/vault/vault';

| Folder | What is in it |
|---|---|
| `api/` | The HTTP client with token refresh, and the types of the API. |
| `crypto/` | Key derivation, the key hierarchy, encrypted strings and payloads, on libsodium. |
| `auth/` | Registration, login with device approval, unlock, recovery and key rotation. |
| `vault/` | Records, item types, sharing, groups, emergency access, pins, TOTP, barcodes, password generators, import and export. |
| `testing/` | Fake servers for tests of code that uses the client. Not for production. |

Tokens live in memory only. Where the package needs storage (the device id, pins, seen revisions) it takes a
`Storage`-like object, so a service worker can supply its own.

## Develop

Everything runs in Docker. The tests read the test vectors of the specification, which must be mounted at `/docs`:

    git clone https://github.com/ownpass/spec ../docs
    docker build -t web-core .
    docker run --rm -v "$PWD/../docs:/docs:ro" web-core

That typechecks, runs the tests and builds `dist/`. A change to the cryptography starts in the specification, with new
vectors.

### Releasing

Change the version in `package.json`, commit, and tag it: `git tag v0.1.1 && git push origin v0.1.1`. The web app and the
extension then update their dependency to the new tag.

Relative imports in the source end in `.ts`. The build rewrites them to `.js`, so the package also loads in plain Node.

## Licence

Not open source. For now all rights are reserved, except that you may use the package as part of the official OwnPass
apps, read the code and send pull requests. See [LICENSE.md](LICENSE.md). A final licence will follow.
