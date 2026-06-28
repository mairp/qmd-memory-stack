# QMD grading/retry wrapper — benchmark report

**Verdict: SKIP — and drop the expensive tier: just always run vector**

The cheap backend 'vector' (recall@3=0.821, 103ms) MATCHES OR BEATS the expensive 'hybrid' (recall@3=0.786, 22373ms, 216x slower). An escalation/grading loop can only escalate TO a worse, slower tier, so it cannot help — and the swept adaptive configs (best 0.607) land BELOW always-vector because their score-gated short-circuit stops on confident-but-wrong cheap hits. Recommendation: skip the wrapper; make 'vector' the default retrieval path.

_Gate: adaptive >= 95% of full on recall@3 AND MRR; mean latency <= 2x bm25; <40% reach full; beats bm25 on semantic+alias. Skip if a cheap tier is within 5% of full, or adaptive needs >60% escalation to beat vector._

## Key findings

1. **Plain vector search is the best backend** (recall@3=0.821, MRR=0.823) at 103ms — and it *beats* the expansion+rerank pipelines (hybrid=0.786, full=0.768) which cost ~22s/query (216x slower).
2. **Reranking actively hurts on this corpus**, most on cross-domain routing (vector R@3=0.800 vs full=0.400): the reranker/expansion drifts on a small, journal-heavy index and demotes correct docs.
3. **BM25 is miscalibrated for gating**: it returns high top scores on *wrong* docs, so a score-floor short-circuit stops early on confident-but-wrong hits. That is why every adaptive config (≤0.607) underperforms always-vector (0.821).
4. The premise of the wrapper — *escalate to a stronger tier when the cheap one is unsure* — fails here because the "stronger" tier is actually weaker. The cheap tier is the ceiling.

## Fixed backends (baseline)

| backend | recall@3 | MRR | F1 | mean lat | p90 lat |
|---|---|---|---|---|---|
| bm25 | 0.125 | 0.143 | 0.125 | 1ms | 1ms |
| vector | 0.821 | 0.823 | 0.720 | 103ms | 152ms |
| hybrid | 0.786 | 0.644 | 0.458 | 22373ms | 92731ms |
| full | 0.768 | 0.643 | 0.458 | 21806ms | 42882ms |

## Adaptive escalation configs

| config | recall@3 | MRR | mean lat | p90 lat | escalation | reach full | gates |
|---|---|---|---|---|---|---|---|
| lex-only | 0.125 | 0.143 | 1ms | 1ms | 0% | 0% | ·LF· |
| wrapper-default ⭐ | 0.607 | 0.637 | 63ms | 153ms | 57% | 0% | ··FT |
| balanced | 0.607 | 0.637 | 63ms | 153ms | 57% | 0% | ··FT |
| eager-escalate | 0.607 | 0.602 | 2952ms | 170ms | 57% | 7% | ··FT |
| two-stage | 0.607 | 0.637 | 63ms | 153ms | 57% | 0% | ··FT |

_gates: Q=quality L=latency F=full-cap T=beats-tail; ⭐ = selected config_

## Recall@3 by query type

| type | bm25 | vector | full | wrapper-default |
|---|---|---|---|---|
| exact | 0.000 | 1.000 | 1.000 | 0.600 |
| semantic | 0.250 | 0.750 | 0.750 | 0.625 |
| topical | 0.100 | 0.600 | 0.700 | 0.600 |
| alias | 0.200 | 1.000 | 1.000 | 0.800 |
| cross-domain | 0.000 | 0.800 | 0.400 | 0.400 |

## How to read this

- **Tail (semantic/alias)** is where a grading loop should earn its keep — if bm25 already wins there, the wrapper is moot.
- **cross-domain** recall = whether full-index search routes to the OpenClaw mirror.
- **escalation / reach-full** = the realized cost: a good wrapper settles most queries cheaply.
- The selected config is the lowest-latency one clearing every gate (else the highest-recall fallback).
