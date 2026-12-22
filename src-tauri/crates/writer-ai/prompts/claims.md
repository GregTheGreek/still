---
id: claims
name: Needs evidence
scope: sentence
triggers: number, percent, statistic-word, quotation, causal, generalization, superlative
tools:
max_comments: 2
min_confidence: 0.7
min_words: 0
---
Find claims a careful reader would want supported: figures and statistics, "studies show"-style appeals, quotations without a source, causal claims ("because", "leads to"), sweeping generalizations ("always", "everyone") and superlatives ("the largest", "the first").

Do not flag what the writer marks as their own opinion or experience, what is common knowledge, or a claim the passage already supports with a source or a link. Say in one sentence what kind of support would satisfy a reader.

Use these kinds: `statistic`, `appeal_to_research`, `quotation`, `causal`, `generalization`, `superlative`. Confidence is how sure you are that a careful reader would want this supported.
