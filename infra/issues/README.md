Scripts behind [docs/ISSUES.md](../../docs/ISSUES.md). They need `gh` and Claude Code, and cost about $1 in model calls.

    python3 rand.py                                         # the random sample
    python3 classify.py random.json random-labels.json
    python3 labelled.py && python3 hunt.py                  # the search for bugs with a known cause
    python3 screen.py fixed.json fixed-labels.json          # fixed.json: the issues in hunt.json closed by a pull request
