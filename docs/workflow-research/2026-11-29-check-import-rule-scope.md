# Where should this import rule stop?

**Proposed — for human review.** When an author drafts a broader import or dependency rule for coding agents, try it on one neighboring file that the rule is not meant to govern. If obeying the draft there would break an accepted practice, narrow the sentence before requesting review.

Consider Oya’s [package guidance](../../packages/AGENTS.md): the shipped kernels must stay independent of Node.js, while Node.js is the CI baseline. The [utils package manifest](../../packages/utils/package.json) ships the built library, not its test suite. The [CID tests](../../packages/utils/test/cid.test.js) deliberately use Node’s test runner and filesystem. A hypothetical shorthand, “No `node:` imports under `packages/`,” would tell a contributor to rewrite a working test. “Keep Node-only imports out of shipped kernel code” preserves the distinction. This is an example of what a future edit could lose, not a defect report against the current guidance.

## Why try this before review?

Shanto and colleagues [1] manually compared 386 pairs of similarly categorized instruction sections across formats. Half governed different components or directories. They found divergent directions but no directly contradictory pairs: different wording need not be a mistake to reconcile. Their study did not test whether contributors follow a particular sentence correctly.

Gloaguen and colleagues [2] compared coding-agent runs with and without repository instructions. Tool use often tracked what the instructions named. On CTXbench, a benchmark built from Python projects, developer-written files outperformed generated files, but their improvement over no file was not statistically significant. That argues for preserving useful local knowledge, not generating more rules. Neither study tested this author check or measured Oya review time.

## Proposed trial

On the next three eligible instruction edits, the author finishes the ordinary self-review first. Then spend at most three minutes reading the draft literally against one nearby example and its governing docs or package manifest. Compare what the original wording asks a contributor to do with what the accepted boundary requires. Existing code alone cannot grant an exception: if the change deliberately bans an old practice, keep the new rule and explain the migration in the ordinary PR. If intent is unknown, do not invent a carve-out.

Keep a private tally of drafts where the extra read corrected a concrete wrong action, minutes spent, and any scope correction that nevertheless came back in normal review. No reviewer assignment, sign-off, or extra PR section. Unlike the [implementation-link proposal](2026-11-27-review-entry-point.md), this checks the reach of a sentence before anyone follows it. Stop after three edits. Drop the check if it changes no decision or encourages unsupported exceptions. Even a useful catch would justify another trial, not a claim that reviewer time was saved. The pilot has not run. Adoption is a separate decision.

## References

1. Mehedi Hasan Shanto, Md. Anaytul Islam, Muhammad Asaduzzaman and Alioune Ngom. [Toward an Evidence-Based Template for Agent Instruction Files: An Empirical Study of Adoption, Consistency, and Maintenance](https://arxiv.org/html/2611.02383v2). Preprint revised November 7, 2026, §4.2 and §9.
2. Thibaud Gloaguen, Niels Mündler-Sasahara, Mark Niklas Müller, Veselin Raychev and Martin Vechev. [Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?](https://arxiv.org/html/2602.11988v3). September 29, 2026 revision, §§4.2–4.3, Table 3 and Figure 5.
