<p align="center"><a href="https://github.com/crazy-max/ghaction-virustotal" target="_blank"><img height="160" src="https://raw.githubusercontent.com/crazy-max/ghaction-virustotal/master/.github/virustotal-github-actions.png"></a></p>

<p align="center">
  <a href="https://github.com/crazy-max/ghaction-virustotal/releases/latest"><img src="https://img.shields.io/github/release/crazy-max/ghaction-virustotal.svg?style=flat-square" alt="GitHub release"></a>
  <a href="https://github.com/marketplace/actions/virustotal-github-action"><img src="https://img.shields.io/badge/marketplace-virustotal--github--action-blue?logo=github&style=flat-square" alt="GitHub marketplace"></a>
  <a href="https://github.com/crazy-max/ghaction-virustotal/actions?workflow=ci"><img src="https://img.shields.io/github/actions/workflow/status/crazy-max/ghaction-virustotal/ci.yml?branch=master&label=ci&logo=github&style=flat-square" alt="CI workflow"></a>
  <a href="https://github.com/crazy-max/ghaction-virustotal/actions?workflow=test"><img src="https://img.shields.io/github/actions/workflow/status/crazy-max/ghaction-virustotal/test.yml?branch=master&label=test&logo=github&style=flat-square" alt="Test workflow"></a>
  <a href="https://codecov.io/gh/crazy-max/ghaction-virustotal"><img src="https://img.shields.io/codecov/c/github/crazy-max/ghaction-virustotal?logo=codecov&style=flat-square" alt="Codecov"></a>
  <br /><a href="https://github.com/sponsors/crazy-max"><img src="https://img.shields.io/badge/sponsor-crazy--max-181717.svg?logo=github&style=flat-square" alt="Become a sponsor"></a>
  <a href="https://www.paypal.me/crazyws"><img src="https://img.shields.io/badge/donate-paypal-00457c.svg?logo=paypal&style=flat-square" alt="Donate Paypal"></a>
</p>

## About

GitHub Action to upload and scan files with [VirusTotal](https://www.virustotal.com).

___

* [Usage](#usage)
  * [Scan local files](#scan-local-files)
  * [Scan through VirusTotal Monitor](#scan-through-virustotal-monitor)
  * [Scan assets of a published release](#scan-assets-of-a-published-release)
  * [Create and scan a release in one job](#create-and-scan-a-release-in-one-job)
* [Customizing](#customizing)
  * [inputs](#inputs)
  * [outputs](#outputs)
* [Notes](#notes)
  * [Job summary](#job-summary)
  * [File patterns](#file-patterns)
  * [Reusing file reports](#reusing-file-reports)
  * [Duplicate uploads](#duplicate-uploads)
* [Contributing](#contributing)
* [License](#license)

## Usage

### Scan local files

This action can be used to scan local files with VirusTotal:

![VirusTotal GitHub Action](.github/ghaction-virustotal-files.png)

```yaml
- name: VirusTotal Scan
  uses: crazy-max/ghaction-virustotal@v5
  with:
    vt_api_key: ${{ secrets.VT_API_KEY }}
    files: |
      ./foo-win32.exe
      ./foo-win64.exe
```

### Scan through VirusTotal Monitor

To scan your assets through [VirusTotal Monitor](https://docs.virustotal.com/reference/software-publishers)
you can use the following workflow:

```yaml
- name: VirusTotal Scan
  uses: crazy-max/ghaction-virustotal@v5
  with:
    vt_api_key: ${{ secrets.VT_API_KEY }}
    vt_monitor: true
    monitor_path: /ghaction-virustotal
    files: |
      ./foo-win32.exe
      ./foo-win64.exe
```

### Scan assets of a published release

You can also use this action to scan assets of a published release on GitHub
when a [release event](https://help.github.com/en/actions/reference/events-that-trigger-workflows#release-event-release)
is triggered:

```yaml
name: released

permissions:
  contents: read

on:
  release:
    types:
      - published

jobs:
  virustotal:
    runs-on: ubuntu-latest
    steps:
      -
        name: VirusTotal Scan
        uses: crazy-max/ghaction-virustotal@v5
        with:
          vt_api_key: ${{ secrets.VT_API_KEY }}
          files: |
            \.exe$
```

Set `update_release_body: true` to include report links in the release notes.

```yaml
name: released

permissions:
  contents: read

on:
  release:
    types:
      - published

jobs:
  virustotal:
    runs-on: ubuntu-latest
    permissions:
      contents: write # required to write GitHub Release body
    steps:
      -
        name: VirusTotal Scan
        uses: crazy-max/ghaction-virustotal@v5
        with:
          vt_api_key: ${{ secrets.VT_API_KEY }}
          update_release_body: true
          files: |
            \.exe$
```

And will look like this:

![VirusTotal GitHub Action update release body](.github/ghaction-virustotal-release-body.png)

### Create and scan a release in one job

To scan assets in the same job that creates a release, pass the release ID
from the upload step to the scan step. For example, in a tag-push job with
`contents: write`, add these steps after building `dist/app.zip`:

```yaml
- name: Create release and upload app.zip
  id: release
  uses: softprops/action-gh-release@v3
  with:
    files: dist/app.zip
    fail_on_unmatched_files: true

- name: Scan the uploaded release asset
  uses: crazy-max/ghaction-virustotal@627e23664d960df90a922ecf79053222e7788616
  with:
    vt_api_key: ${{ secrets.VT_API_KEY }}
    release_id: ${{ steps.release.outputs.id }}
    files: |
      ^app\.zip$
    update_release_body: true
```

An explicit ID selects a release in the current repository on any event and
takes precedence over the event's release tag. An empty input uses the workflow
event to select the scan mode.

## Customizing

### inputs

Following inputs can be used as `step.with` keys

| Name                       | Type   | Default | Description                                                                                                                                                                                               |
|----------------------------|--------|---------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `vt_api_key`               | String |         | [VirusTotal API key](https://docs.virustotal.com/reference/authentication) used to upload files for analysis (**required**)                                                                               |
| `files`                    | String |         | Filesystem globs for local files or regular expressions for release asset. See [File patterns](#file-patterns) (**required**)                                                                             |
| `release_id`               | Number |         | Numeric ID of the release to scan in the current repository                                                                                                                                               |
| `reuse_existing_report`    | Bool   | `false` | Reuse an existing file report for regular scans. See [Reusing file reports](#reusing-file-reports).                                                                                                       |
| `vt_monitor`               | Bool   | `false` | If enabled, files will be uploaded to [VirusTotal Monitor](https://docs.virustotal.com/reference/software-publishers) endpoint                                                                            |
| `monitor_path`**¹**        | String | `/`     | A path relative to current monitor user root folder to upload files                                                                                                                                       |
| `monitor_group_id`**¹**    | String |         | Group ID from VirusTotal Group Preferences. On Monitor quota errors, query this group and log any limits the upload would exceed.                                                                         |
| `request_rate`             | Number | `0`     | Maximum VirusTotal API requests per minute as a non-negative integer. Use `4` or lower for the standard free public API. Set to `0` to disable rate limiting.                                             |
| `summary`                  | Bool   | `true`  | Write VirusTotal report links to the [job summary](#job-summary).                                                                                                                                         |
| `update_release_body`**²** | Bool   | `false` | Write or refresh the report links in the release body                                                                                                                                                     |
| `github_token`**³**        | String |         | [GitHub Token](https://help.github.com/en/actions/configuring-and-managing-workflows/authenticating-with-the-github_token) used to create an authenticated client for GitHub API as provided by `secrets` |

> [!NOTE]
> * **¹** Only available if `vt_monitor` is enabled.
> * **²** Requires a release event or `release_id`, and `contents: write`.
> * **³** Grant `contents: read` to scan published release assets.

### outputs

The following outputs are available

| Name          | Type    | Description                                                                |
|---------------|---------|----------------------------------------------------------------------------|
| `analysis`    | String  | Comma-separated VirusTotal report links in `<filename>=<reportURL>` format |

## Notes

### Release notes

The action reads the latest release notes after scanning. The first run adds a
report section delimited by HTML comments. Later runs replace that section with
the current scan results. Regular scans and Monitor scans have separate
sections. Reports from older versions have no markers and can be removed
manually after the first update.

### Job summary

Open the workflow run's **Summary** page for links to the VirusTotal reports.
Each link is labeled with the local file path or release asset name. If a later
upload fails, the summary still includes the report links collected so far.

Set `summary: false` in the step's `with` block to skip the job summary.

### File patterns

On a `release` event or with `release_id`, each pattern is a regular expression
matched against the asset name. For example, `\.exe$` matches `app.exe` and
excludes `app.exe.zip`.

For local files, use filesystem globs.
`*.html` matches HTML files in the workspace root. Use `**/*.html` to include
subdirectories and add `**/*.ps1` on a second line to include PowerShell files.
On Windows, both `/` and `\` are path separators. To match a literal opening
bracket in a filename, use `[[]`.

List one pattern per line. Commas also separate patterns in both modes.

### Reusing file reports

Set `reuse_existing_report: true` to look up each file by SHA-256 before a
regular scan. If VirusTotal knows the hash, the action returns the existing
report link and skips the upload. The report may come from an earlier scan.
An unknown hash (HTTP 404) proceeds to upload. Other lookup errors fail the
step. Each lookup counts toward `request_rate`.

This applies to local files and release assets. VirusTotal Monitor continues
uploading to `monitor_path` regardless of this setting.

### Duplicate uploads

If VirusTotal returns HTTP 409 with `AlreadyExistsError` or
`AlreadySubmittedError`, the action warns and continues with the next file.
For regular uploads, the warning, `analysis` output, job summary, and optional
release notes link to the latest file report using the file's SHA-256. This
can show an earlier analysis or be unavailable while the first scan is pending.
Monitor skips the duplicate without adding a report link.

## Contributing

Want to contribute? Awesome! The most basic way to show your support is to star
the project, or to raise issues. You can also support this project by [**becoming a sponsor on GitHub**](https://github.com/sponsors/crazy-max)
or by making a [PayPal donation](https://www.paypal.me/crazyws) to ensure this
journey continues indefinitely!

Thanks again for your support, it is much appreciated! :pray:

## License

MIT. See `LICENSE` for more details.
