# Demos

There are two V4 demos, both from public-domain books. Each story file says how it was made in `meta.provenance`.

| | Demo A: "The Sea-Chest" | Demo B: "The Gift of the Magi" |
| --- | --- | --- |
| Book | Robert Louis Stevenson, *Treasure Island* (1883), chapters 4–5 | O. Henry, "The Gift of the Magi" (1905) |
| Kind | Adventure | Grounded, no fantasy |
| How it was made | **Hand-made**: written as a reference fixture for the engine (`"provenance": "hand-made"`) | **AI**: built by the V4 studio from the book text, one live run (`"provenance": "ai"`) |
| File | `web/src/content/v4/sea-chest.story.json` (also `web/public/demos/sea-chest.story.json`) | `web/public/demos/gift-of-the-magi.story.json` |
| Open | `/?v4demo`, or the product UI's demo list | `/?story=/demos/gift-of-the-magi.story.json`, or the product UI's demo list |

## Demo A: The Sea-Chest

Jim and his mother open the dead captain's chest while the blind man's gang comes up the road. It shows:

- world objects: coins counted out and carried, an oilskin packet found and hidden, a candle;
- world state across branches: after a wrong choice, **Try again** puts the coins and the packet back as they were at the decision;
- two decisions: the first has two wrong options ("Counted Out", "No Way Out"), the second has one ("Left in the Road"). The right path ends in "Under the Bank".

## Demo B: The Gift of the Magi

Della has $1.87 the day before Christmas. She sells her hair to buy Jim a watch chain; Jim has sold his watch to buy her combs. It shows:

- a grounded story: the genre is "historical", so fantasy actions and props are not allowed;
- a change in a character's look during the story: Della's haircut (`restyle`);
- two decisions, one Della's and one Jim's, each with two wrong options;
- objects passing between people: Della gives her hair to Madame Sofronie, and Sofronie pays her the twenty dollars.

How it was built, what it cost, and what the reviewer scored it: [evidence/README.md](evidence/README.md). The build report is `evidence/demo_b_build_report.json`.

### Rebuild it

The cache and checkpoint make a rebuild free when nothing changed. To build it from scratch:

```bash
./venv/bin/python -m studio.v4 demos/books/gift-of-the-magi --provider claude_code --preset standard --out web/public/demos/gift-of-the-magi.story.json --report docs/evidence/demo_b_build_report.json --work /tmp/fresh-work
```

With an API key, use `--provider anthropic` and set `ANTHROPIC_API_KEY`. The `standard` preset stops at $3, 120 calls or 15 minutes, whichever comes first.

## Copyright

Both books are in the public domain. The 3D models, animations and textures are CC0 (Quaternius); see `web/public/assets/v4/LICENSES.md`. The older Harry Potter reference chapters in `web/src/content/hp/` are not part of V4 and are not used by these demos.
