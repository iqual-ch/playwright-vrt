# Test-only report

This page describes the part of the summary that lists broken resources and JS errors that occur on the test host but not on the reference host.

A stylesheet that is missing on the test host, or a script that throws there, often does not change the screenshot, or changes it without showing the cause. The run therefore records these problems on both hosts and reports those that only the test host has.

It is a report only: it never changes the status of a test or the exit code, and it sends no additional request.

## What is recorded

Each capture records, on both hosts:

- **Broken resources:** responses with status 400 or above from the reference host, the test host or the host a page redirected to. The page itself does not count, and neither do other hosts.
- **JS errors:** uncaught errors, by their first line.

The record of the reference is stored in [`plan.json`](reports.md#pre-flight-notes-and-planjson), so a run with a cached baseline reports the same without loading the reference host.

## How the hosts are compared

The two captures of the same URL and viewport are compared:

- Resources match by type, status and exact path. The query string is ignored.
- JS errors match by their first line. Digits are written as `#`, and the reference and test host as `<host>`, because these always differ.

A file whose name differs between the hosts, such as a hashed file name or an id in the path, and which is broken on both, is reported as test only.

## In summary.md

The section "Only on the test host (report only)" has one sentence with the totals, by resource type and status. Each resource and each error counts once, however many URLs and viewports have it. A folded table lists the tests, with at most 3 paths and 3 messages each. The console prints the sentence too.

## Limits

- A capture keeps 100 broken resources and 20 JS errors, each cut at 200 characters. "list cut" marks a test whose list was cut.
- "reference list cut" marks a test whose reference list was cut. It is listed but not counted, because its entries may occur on the reference host too.
- A baseline without a record, for example one kept from an older version, has nothing to compare with. The section says how many tests were not checked. A new baseline adds the record; see [Forcing a new baseline](baseline-and-cache.md#forcing-a-new-baseline).

## In summary.json

`outcomes[].testOnly` is set when the test host had more than the reference host:

| Field | Meaning |
|---|---|
| `resources` | Number of broken resources per type and status, for example `"image 404": 3`. |
| `examples` | Up to 5 of them, as `"<type> <status> <path>"`. |
| `jsErrors` | The JS errors. |
| `truncated`, `referenceTruncated` | `true` when the list of the test host or of the reference host was cut. |

The top-level `testOnly` has the totals:

| Field | Meaning |
|---|---|
| `urls`, `checkedUrls` | URLs with something on the test host only, and URLs checked. |
| `resources`, `jsErrors` | Distinct broken resources per type and status, and the number of distinct JS errors. |
| `referenceCut` | Tests that are not counted because their reference list was cut. |
| `noReference` | Tests not checked because the baseline has no record. |
