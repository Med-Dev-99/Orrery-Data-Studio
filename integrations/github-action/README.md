# Preflight architecture check (GitHub Action)

"terraform plan for behaviour": every pull request that changes an architecture spec gets a comment showing what
the change does to monthly cost, peak utilisation, SLO pass probabilities and design findings — before anyone
builds it.

```yaml
# .github/workflows/architecture.yml
name: architecture
on:
  pull_request:
    paths: ["architecture/**/*.preflight.yaml"]
permissions:
  contents: read
  pull-requests: write
jobs:
  preflight:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: <owner>/preflight/integrations/github-action@main
        with:
          specs: "architecture/**/*.preflight.yaml"
          runs: 20
          max-cost-increase: 20%
```

| Input | Default | Meaning |
|---|---|---|
| `specs` | `**/*.preflight.yaml` | Specs to check (git pathspec) |
| `base-ref` | PR base branch | What to compare against |
| `runs` | `20` | Monte Carlo runs per scenario (`0` = instant analytic diff) |
| `max-cost-increase` | none | Fail when monthly cost grows more than this |
| `fail-on-regression` | `true` | Fail when an SLO regresses, something saturates, or a critical finding appears |
| `comment` | `true` | Post/update the PR comment |

The same report is available locally: `preflight diff base.yaml head.yaml --runs 20`.
