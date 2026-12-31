# GoHTTPServer

A single-binary HTTP file server for sharing directories, previewing files, uploading builds and distributing Android and iOS packages. The UI and its dependencies are embedded and work offline.

一个自带网页界面的单文件 HTTP 服务器。支持文件预览、目录搜索、上传、打包下载和移动端扫码分发。默认关闭上传和删除，共享目录中的 `.ghs.yml` 可以覆盖这些设置。

[Download a release](https://github.com/weigod0122/gohttpserver/releases/) · [Mobile screenshot](docs/mobile.png) · [Example configuration](configs/gohttpserver.yml)

![GoHTTPServer desktop file list and README preview](docs/desktop.png)

## Run locally

Build this checkout with Go 1.26 or later. The release toolchain is pinned in [.go-version](.go-version).

```sh
make build
mkdir -p public
./bin/gohttpserver --root ./public --addr 127.0.0.1:8000
```

Open [the file browser](http://127.0.0.1:8000/). For LAN sharing, specify the desired interface or use `--addr :8000` to listen on all interfaces. Without flags the server shares the current working directory on port 8000. Choose a dedicated share directory and keep server configuration, credentials and TLS keys outside it.

For a published version built with the current module path, use `go install github.com/weigod0122/gohttpserver/cmd/gohttpserver@latest`. To install the code in this checkout use `go install ./cmd/gohttpserver`.

### Docker

```sh
docker build -t gohttpserver:local -f docker/Dockerfile .
docker run --rm -p 127.0.0.1:8000:8000 -v "$PWD/public:/app/public:ro" gohttpserver:local
```

For a writable share, mount a dedicated writable directory and append `--upload`. Docker builds accept VERSION, GITCOMMIT and BUILDTIME as build arguments. Use Buildx with `--platform linux/arm/v7`, `linux/arm64` or `linux/amd64` to select a target.

## File browser

- Use the breadcrumb bar to navigate, or Backspace for the parent folder. Small directories fold chains of single subdirectories up to five levels.
- Press / or Cmd/Ctrl+K to search. Use the arrow keys, Enter and Space to select, open or preview a file. Escape closes a preview. The browser previews text, code, Markdown, media, PDFs and APK details.
- Sort by name, modification date or size. On phones the More menu contains sorting, hidden files, new folder and the page QR code. Ordinary listings render 100 rows per page. Search sorts all matches before returning pages of 50.
- Copy links, show QR codes or download an entire folder as ZIP. The page follows the system appearance. Choose `--theme black`, `cyan` or `green` and set a custom `--title`.
- The directory README, standalone preview and Quick Look share one Markdown renderer. Previews show a truncation notice when they reach their size limit. Use Download for the original file.

## Configuration and identity

Use `--help` to see all flags. Values are applied in order from defaults, the YAML file specified with `--conf`, then explicit flags. Unknown YAML fields and inconsistent authentication or TLS settings cause startup to fail.

| Setting | Effect |
| --- | --- |
| `--upload` | Enable uploads and folder creation. An ordinary upload can replace a file with the same name. |
| `--delete` | Enable deletion. Alt/Option-click skips the confirmation. Recursive deletion checks permissions throughout the target tree. |
| `--cert` and `--key` | Serve HTTPS using both supplied files. |
| `--auth-type http --auth-http USER:PASSWORD` | Require HTTP Basic authentication. Use TLS. Prefer a protected configuration file for credentials. |
| `--auth-type openid --auth-openid https://login.example.org/openid/` | Use an OpenID provider supporting signed SREG email. Directory rules use the logged-in email. |
| `--auth-type oauth2-proxy` | Read identity from an authenticating reverse proxy. Restrict the listener to that proxy. |
| `--prefix /files` | Mount pages, assets, authentication and package endpoints under /files. |
| `--xheaders` | Honor forwarded headers from a trusted reverse proxy. |
| `--cors` | Enable cross-origin requests. |

The authenticating proxy must validate every request and overwrite the identity headers `X-Auth-Request-Email`, `X-Auth-Request-Fullname` (URL-encoded) and `X-Auth-Request-User` (nickname). OpenID and proxy identity supply user-specific capabilities. Configure the reverse proxy to enforce any required read access.

OpenID sessions last 12 hours. Without configuration each process generates a random key, so restarting expires sessions. For persistent sessions configure `GHS_SESSION_KEYS` or the YAML field `auth.session_keys`, with the environment taking priority. Use a comma-separated list of independent random keys of at least 32 bytes each. During rotation put the new key first, retain the previous key until outstanding sessions expire, then remove it.

### Directory rules

Place a `.ghs.yml` in a shared directory. Children inherit settings and can override them. This example leaves anonymous writes disabled and grants one user upload permission.

```yaml
upload: false
delete: false
users:
  - email: user@example.org
    upload: true
    delete: false
    token: "REPLACE_WITH_A_PRIVATE_RANDOM_TOKEN"
accessTables:
  - regex: '\.partial$'
    allow: false
```

The first matching file-name rule wins. Rules apply to browsing, file access, search and ZIP operations. Configuration files, internal staging files and symbolic links are excluded. A directory with invalid policy is denied. The Hidden Files toggle only changes display of ordinary dotfiles. Review inherited settings before enabling writes. Rotate upload tokens if earlier versions returned a configured token to another user.

## API examples

The examples assume a writable local service. Prepend the configured prefix to all paths when applicable.

```sh
curl -X POST http://127.0.0.1:8000/builds
curl -F file=@foo.txt http://127.0.0.1:8000/builds/
curl -F file=@foo.txt -F filename=bar.txt -F "token=$UPLOAD_TOKEN" http://127.0.0.1:8000/builds/
curl -F file=@pkg.zip -F unzip=true http://127.0.0.1:8000/builds/
```

Successful mutations return JSON with `success: true` and a root-relative destination. Creating an existing directory is idempotent. A same-name file conflicts with folder creation. ZIP uploads with automatic extraction use an isolated staging directory. They can merge into existing directories but reject file collisions with HTTP 409. The operation leaves an existing same-name ZIP untouched and rolls back new entries if publication fails.

| Request | Result |
| --- | --- |
| `GET /builds/?json=true` | Files and the current user's upload and delete flags |
| `GET /builds/?json=true&search=client%20-debug&hidden=false&offset=0&sort=size&order=desc` | Paths containing client and excluding debug. Follow nextOffset while hasMore is true. |
| `GET /builds/app.apk?op=info` | File metadata and APK details when available |
| `GET /builds/notes.md?raw=false` | Standalone preview |
| `GET /builds/index.html?download=true` | Original file bytes. HEAD and byte ranges are supported. |
| `GET /builds/?op=archive` | ZIP containing permitted entries |
| `DELETE /builds/old.txt` | Delete an allowed file or folder |
| `GET /-/sysinfo` | Binary version |

The service refreshes affected index entries after writes. External changes are picked up on the next full scan, scheduled ten minutes after the previous scan. Directory sizes are based on the latest index. Logs include request duration, status, bytes and index rebuild results. SIGINT or SIGTERM stops indexing and allows up to 30 seconds for HTTP shutdown.

### Transfer budgets

All limits are per server process and must be positive. YAML keys use underscores in place of hyphens. A request that exceeds a size or entry limit receives HTTP 413. Saturated transfer slots return HTTP 429 with Retry-After.

| Flag | Default | Budget |
| --- | ---: | --- |
| `--max-upload-bytes` | 8 GiB | One file, with an extra 1 MiB for multipart overhead |
| `--max-archive-bytes` | 32 GiB | Total input bytes per directory ZIP |
| `--max-extract-bytes` | 16 GiB | Expanded bytes per ZIP upload |
| `--max-archive-files` | 100000 | Entries in either direction |
| `--max-uploads` | 8 | Concurrent POST requests |
| `--max-archives` | 4 | Concurrent downloads of folder ZIPs |
| `--max-extracts` | 2 | Concurrent extractions within the upload budget |

Multipart data above the memory threshold spills to the system temporary directory. Allow disk space there and on the share volume for staging. A client reaching 100% transfer progress still needs the server's success response.

## Reverse proxy and iOS distribution

For HTTPS behind Nginx, run the service with `--addr 127.0.0.1:8200 --prefix /files --xheaders` and preserve the prefix. The following block belongs in the TLS virtual host.

```nginx
location /files/ {
    proxy_pass http://127.0.0.1:8200;
    proxy_set_header Host $http_host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Host $http_host;
    client_max_body_size 8193m;
}
```

The IPA install page at `/-/ipa/link/builds/app.ipa` links to the manifest at `/-/ipa/plist/builds/app.ipa`. A PNG icon is included when available. Device clients must be able to reach the manifest and package URLs. For HTTP-only deployments an operator-controlled HTTPS endpoint may be supplied via `--plistproxy=https://example.org/plist`. The proxy accepts a POST of the manifest XML, returns JSON such as `{"key":"example"}`, and serves that manifest at the endpoint followed by `/example`.

## Development

```sh
make check
make race
make build
mkdir -p public
./bin/gohttpserver --conf configs/gohttpserver.yml
```

For browser regression tests install Node.js 22 or later and Playwright Core. Specify the path to an installed Chrome or Chromium browser in CHROME_PATH.

```sh
npm install --no-save --no-package-lock playwright-core@1.66.1
CHROME_PATH=/path/to/chrome make test-ui
```

The UI tests create their own local fixtures, including a 3,000-file directory. The embedded UI has no runtime Node dependency. The code is organized under `cmd/gohttpserver`, `pkg/config`, `pkg/server` and `pkg/server/assets`. Rebuild the binary after editing embedded assets.

`make release` cross-compiles nine binaries into dist. Targets include Linux amd64, arm64, armv7 and 386, macOS amd64 and arm64, and Windows amd64, arm64 and 386. The GitHub workflow runs tests and a GoReleaser snapshot build on pull requests, main and version tags. Publishing is restricted to version tags after verification succeeds.

## License

[MIT](LICENSE)
