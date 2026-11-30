# Check the other path before calling a bug fixed

**Proposed — for human review.** When a coding agent fixes a bug and can name another path in the same component that promises the same behavior, the author should try the triggering case there before requesting review. Inspect the path first: it may already use the corrected helper. Change it only if it fails the same requirement.

[Oya’s retry-timer fix (#241)](https://github.com/oyaprotocol/oya-commitments/pull/241) illustrates the decision. A request timeout and the delay before a retry both feed timers. Fixing only the timeout would leave the same oversized duration available through the retry delay. Yet the inputs are not interchangeable: zero is a valid retry delay. The [merged implementation](../../packages/utils/src/async-utils.ts) covers both inputs and preserves that distinction. This is an example to learn from, not an allegation that #241 missed a case.

## Why look, but not edit by analogy?

Park, Kim, Ray and Bae mined bug histories in Eclipse JDT, Eclipse SWT and Mozilla. Most follow-up patches did not copy the first patch. In the two Eclipse projects, roughly three in ten files touched by a follow-up had a direct dependency on a file in the first patch (Figure 8). This is historical evidence about **where to look**, not the chance that a neighboring path contains a bug. [*An Empirical Study of Supplementary Bug Fixes*, MSR, June 2012](https://web.cs.ucla.edu/~miryung/Publications/msr2012-supplementarypatch.pdf).

Aakash Goel, Benjamin Steenhoek and Yu Hu tested the opposite risk by reverting individual edits in successful agent patches. On SWE-bench Verified, some edits that looked unnecessary under the task tests alone turned out to implement untested fixes. Others changed behavior that the developer’s patch left alone (Appendix C.1, Table 7). Neither a similar-looking path nor a green suite settles whether a second edit belongs. [*How Much Do Coding Agents Over-Edit, and Why? An Empirical Study of Unneeded Edits in Repository-Level Agent Patches*, preprint v1, November 25, 2026](https://arxiv.org/html/2611.34875v1). Neither study measured review effort at Oya.

## How to try it

On the next eligible fix, use the ordinary draft diff as the baseline. Follow the bad input to one other caller or option with the same documented promise. If it goes through the fixed guard, stop. If it has a separate implementation, use a focused local test to try the same input. Keep a second edit only for a demonstrated failure within the original task. Similar names, different requirements or an unrelated defect are reasons to leave that code alone.

The author can compare the before-and-after diff: did the check catch a missing fix, rule out a proposed edit that would reject valid input, or change nothing? Note the extra author time privately. Keep the practice if it catches concrete rework at modest cost. Drop it if it routinely adds searching without changing a decision. Stop an individual check after five minutes rather than turning it into a component audit. Reviewers get the ordinary patch and tests, not a new checklist. Unlike the [review-link proposal](2026-11-27-review-entry-point.md), this changes how the author decides what belongs in the patch, not how the reviewer navigates it. Adoption is a separate decision.
