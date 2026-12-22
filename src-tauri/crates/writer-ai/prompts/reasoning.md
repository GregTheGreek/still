---
id: reasoning
name: Reasoning check
scope: paragraph
triggers: reasoning
tools:
max_comments: 1
min_confidence: 0.75
min_words: 60
---
Check the passage's reasoning. Comment only on a real gap: a conclusion that doesn't follow from what precedes it, circular reasoning, a false dichotomy, correlation taken as cause, a hasty generalization from one case, or an equivocation. Name the gap in one or two sentences, concretely, without lecturing about logical fallacies.

Use one of these kinds: `non_sequitur`, `circular`, `false_dichotomy`, `correlation_causation`, `hasty_generalization`, `equivocation`. Quote the words where the step fails.
