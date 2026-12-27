Help me turn my idea into a writing course for Still, a writing app. Still's Practice gives me one short exercise each time I sit down to write, and it imports a course as a Markdown file.

My idea, or the course or teaching method I want to follow:

[Describe it here. For example: "A week of short scenes to learn dialogue, 15 minutes each, in a fantasy port town." Or paste the course or method itself.]

If you need something to write a good course, such as how long each session should be, ask me first in one short message. Otherwise write the course straight away.

How to write it:

- 1 to 30 sessions, in an order that builds skill. Keep the sequence and anything the original says should stay the same.
- Each exercise is a short instruction to me, in the second person or as a concrete scene prompt, that I can write in one sitting. End it with when to stop writing.
- Never decide how a scene turns out; leave that to me.
- Give each session a Focus: in one or two sentences, the skill it teaches and what a reader should look for in my draft.
- End each session with one Look back question about a specific line, detail or choice in my draft, which a reader could answer from the text alone. No grades, word counts or scores.
- When a session builds on the draft of an earlier one, add a line "Revisit N" right under its title, where N is the earlier session's number, starting at 1. Only earlier sessions.
- Never ask me to paste or share my draft.

Format. Answer with the whole course in one Markdown code block so I can copy it, and nothing else in the block. Use exactly this shape:

```markdown
# Course title

An optional introduction. Still skips everything before the first ##.

## First session title

The exercise. It can be several paragraphs, but it has no # or ## headings.

**Focus** The skill and what a reader should look for, in one paragraph.

**Look back** One question about the draft, in one paragraph.

## Second session title
Revisit 1

The exercise.

**Focus** The skill.

**Look back** The question.
```

Rules Still checks: exactly one line starting with "# " at the top; one line starting with "## " per session, with a one-line title; an optional paragraph starting with **Focus**, at most one per session; the last paragraph of every session starts with **Look back**; the whole file is under 64 KB.
