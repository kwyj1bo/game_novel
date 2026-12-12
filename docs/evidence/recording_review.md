# Frame-by-frame review of the two demo recordings

Both demos were recorded at normal speed in headed Chromium (1280×720), with a
log of every actor's position, yaw and state every 100 ms. The recorder is
`web/tests/record/record.spec.ts` (`npx playwright test -c
playwright.record.config.ts`). The videos are not committed (size).

- Demo A (*The Sea-Chest*): 143 s, one wrong choice and Try again, then the right path to the ending.
- Demo B (*The Gift of the Magi*): 335 s, the same.

Frames were read one per second as contact sheets. Each suspect frame was then
checked against the actor log, and some faults were measured live in the
browser. One measurement is a single run on one laptop.

## What was wrong, and the fix

| # | Seen in the recording | Cause | Fix |
|---|---|---|---|
| 1 | Demo A: the mother sits on the stool with her legs through the bed end. | The walk to `seat_stool` went straight to the seat point, round the back of the bed and nightstand. | `sit` walks to the seat's front mark (`at_<seat>`) first, then onto the seat, and faces out from the seat. |
| 2 | Demo B (`s4_waiting`): Della sits in mid-air in front of the table. | `{"sit": "della"}` with no seat sat her where she stood. | With no seat named, she sits on the nearest free seat. If the room has none, she stays standing. |
| 3 | Demo A road: Jim and the mother walk in wide loops round the road. | The flat stepping stones (`RockPath_*`) counted as obstacles. | Floor and path pieces (`Floor_*`, `RockPath_*`) are walkable, not obstacles. |
| 4 | Demo A: Pew is visible inside the room before his entrance. | Offstage marks were clamped into the room. | Offstage points and points outside the room are left where they are. |
| 5 | Demo A: the fainted mother turns to face the path and glides while Jim stands 3 m away. | A move turned the body to face the way it went, at walking speed. Jim's move came only after hers. | A body in a held pose (lying, kneeling) keeps its orientation and moves at 0.55 m/s. In the story, Jim moves with her (`together`). |
| 6 | Demo B hair shop: a brown sheet about 2 m long sweeps across the frame during give and receive. | The arm bones grew. The arm-aiming code stacks a turn on each bone every frame without normalizing it. The quaternion drifted off unit length and became a scale that compounded. Measured live: Sofronie's arm mesh reached 39.6 m and Della's 4,180 m. | Every bone turn goes through one function that drops non-finite turns and normalizes the result. After the fix, the largest clothing mesh over the whole scene was 1.56 m (198 samples). |
| 7 | Demo B hair shop: Della and Sofronie talk side by side, both facing the camera, for about 12 s. | Listeners turned only their heads to the speaker. Codex found the same cause independently. | Speakers and listeners within 3 m turn their bodies to each other when they are standing still and not seated or posed. |
| 8 | Demo A: a near-overhead "high" shot holds on the fainted mother for about 23 s. She reads as a shape, not a person. | The high shot looked down at about 55°. | The high shot looks down at about 40°. |
| 9 | Demo A: Jim holds a large white packet against his chest. | The packet was 0.24 m. | 0.18 m. |
| 10 | Code review (Codex): two walkers meeting head-on stall. | The push between walkers was only along the line between them. | Each walker also steps to their own right, so they pass. |
| 11 | Code review (Codex): "find a free spot" could return an occupied point. | On failure it returned the wanted point. | It returns the clear spot with the most room. A unit test covers this. |
| 12 | Code review of these fixes (Codex): two people told to sit at once could pick the same seat, and one would never arrive (the story hangs). | While a sitter walked to the seat's front, the seat was not yet their destination. | The front is a waypoint; the seat is the destination from the start. |
| 13 | Code review of these fixes (Codex): after Try again, a body in a held pose could face a different way than in live play. | The instant (replay) path still turned the body. | The instant path keeps a posed body's orientation too. |
| 14 | Server log during the test runs: every access-log line failed with `ValueError: not enough values to unpack`. | The API-key log filter emptied each record's arguments, and uvicorn's access formatter unpacks five. | The filter scrubs each argument and keeps the tuple. If a key is put together from the message and an argument, it still collapses the record to the redacted text. Two tests cover this. |
| 15 | Second recording, Demo A (37–43 s): the bed's end hides the seated mother in a close shot. | The camera's check for things in the way ignored anything within 0.45 m of the subject, and only checked the line to the head. | It ignores only hits within 0.2 m (people are not obstacles) and also checks the line to the chest. |
| 16 | Second recording, Demo B (`s4_waiting`): Jim stands in the room for the whole scene. The narration says Della hears him on the stair, and only later does he open the door. | The assembler cast him at a spot in the room. | Someone whose first act in a scene is opening the door starts offstage. Demo B was re-assembled from its checkpoint with no model calls. The only change was Jim's starting mark in `s4_waiting`. |
| 17 | Demo A was stored twice: `web/src/content/v4` (played by `?v4demo` and the tests) and `web/public/demos` (served by the API's public demo list). The public copy was out of date (no character ages, older object sizes). | Two copies edited separately. | The public copy is synced from the main one. |

## The second recording

After the fixes, both demos were recorded again and read the same way. Demo A
now runs 120 s instead of 143 s, mostly because walks no longer loop round the
road.

- The mother walks to the stool from the front: (0.6, −1.29), then (0.22, −1.78), then the seat. She sits facing into the room.
- Pew waits outside the room at (5.5, 0) until his entrance.
- The high shot of the fainted mother reads as a person lying on the road.
- The hair shop give and receive (Demo B, 134–139 s) show normal arms, and the two women face each other while they talk.
- In `s4_waiting`, Della sits on the bench, not in mid-air.

Rows 15 to 17 above came from this second recording.

## Checked and not an app fault

- **The 3D view looks shrunk in the recordings** (about 1070×495 at the top left, black elsewhere, with a scrollbar). The same page in a headed Playwright window at 1280×720 measured a full 1280×720 canvas, with no overflow, at 2, 6 and 10 s after Begin. The fault is in the video capture, not the page.
- **Empty frames when someone walks out** (Demo B, about 5 s after Della leaves for the entrance): the wide shot holds on the room while the narration finishes. Not changed.

## Test runs are silent

The test browsers used to play the music and speak the lines aloud through the
system speech service. Every Playwright config now passes `--mute-audio`, and
every spec uses `web/tests/silent.ts`, which hides the speech engine. The player
then stays silent and advances each line on reading time.

## Checks after the fixes

One run of each on the same laptop:

- Unit tests (vitest): 109 passed. Python tests (pytest): 175 passed.
- V4 browser suite (`playwright.v4.config.ts`): 5 passed. Older browser suite: 16 passed.
- Spacing check, every branch of both demos:

  | Demo | Frames | Too close (< 1.0 m standing) | Touching | Inside furniture | Closest standing |
  |---|---|---|---|---|---|
  | A | 3,951 | 0 | 0 | 0 | 1.0 m |
  | B | 12,163 | 0 | 0 | 0 | 1.0 m |

## Sitting: legs through the seat

Reported after the review: in Demo B, Della sat with her thighs and shins
through the bench. The causes, measured in the browser:

- Every seat put the actor's origin on the seat's centre. The sit clip puts the
  hips 0.27 m behind the origin and 0.50 m up, so on this bench (top 0.53 m,
  0.53 m deep) the hips, thighs and knees were inside the plank.
- A seated actor who then did a standing action (`interact` in `s4_waiting`)
  played the full standing clip. The body stood up through the bench.
- At the start of a sit, the walk and idle stances put one leg behind the body,
  into the seat's front edge.

The fix applies to every seat in every location, with nothing set per scene
(`web/src/engine/world/seating.ts`):

1. The engine measures the actor's own body: it poses a copy of the body with the
   sit clips and reads the hip and leg skin, seated and while sitting down.
2. It measures the furniture round the seat: rays down and up in 13 lanes
   across the body's width give the solid layers of each column (seat, its
   underside, a chair back, a table top above, a wall).
3. It puts the actor at the deepest spot where the thighs rest on the seat
   top and no leg or hip skin is inside anything once seated. If a seat cannot
   take the body facing its own way, it tries a quarter turn and a half turn.
   If no way is clean, the actor stays standing (with a console warning).
4. The actor walks to the seat's front, turns, and steps back onto the seat in
   the sit clip's first stance.
5. While seated, a standing action moves only the upper body. The hips and
   legs keep the sitting pose.

An independent check reads the live skin of every seated actor. It counts a
point as inside furniture when the first face above it and the first face
below it are both seen from behind:

Final run, after every fix below:

| Scene | Seated: points inside (of about 1,300) | While sitting down |
|---|---|---|
| B `s4_waiting`, Della on the bench | 0 (was 95, from the standing action) | 38, up to 5 cm: the calf against the front edge |
| B `s5_gifts`, Jim on the bench | 0 | 0 |
| B `wrong_0_1`, Della on the bench | 0 | not sampled |
| A `chest`, the mother on the stool | 0 | 37, up to 12 cm: at the start of the sit, for about 0.1 s, the right foot passes a stool leg |

The sampled moments while sitting down change from run to run. In an earlier
run the same sits gave 14, 2 and 4 points.

A test room with every seat-like model in the kit (not committed):

| Seat | Result |
|---|---|
| Chair, bench, stool, barrel, bench side-on | seated; at most 4 points, up to 1.1 cm deep |
| Stool and chair pulled up to a table | seated; at most 8 points, up to 1.5 cm deep |
| Twin bed | stays standing: the mattress overhangs its base, and the sit clip starts with the calves under that overhang |
| Crate (1.06 m tall) | stays standing: too tall to sit on |

Points less than 2 cm deep are clothing resting on the seat; they do not show.

Codex reviewed the change twice. It found these faults, and all of them are fixed:

- Fits with skin still inside were accepted.
- Three sample lanes missed the outer leg.
- A table top could hide a stool under it.
- Walls taller than the ray start were invisible.
- Only the final pose was checked.
- A stand could be overtaken by a sit still on its way.
- An action during the step back could leave the sit waiting forever.
- Removing an actor did not cancel its sit.
- Overlapping meshes left a false gap between them.

The unit tests (`web/tests/unit/seating.test.ts`) cover:

- the bench;
- a stool under a table's edge;
- a chair back;
- a seat that is too tall;
- a wall behind a seat;
- overlapping meshes;
- a seat where the legs cannot hang clear.

One more fault came out of the spacing check. In `flee`, two people sent off
in the same beat plan their walks in turn. The mother's walk was planned before
Jim's stop was known, and it passed 0.49 m from him (the limit is 0.5 m). Now,
when someone is sent to a spot, anyone already walking near that spot is
re-routed round it. Their walk does not end early.

The older browser suite then found a story that stopped (an uploaded book,
"Diagon Alley"). The re-route sent Hagrid round a corner inside another
person's passing distance. Each frame, stepping aside pushed him back from
that corner as far as he walked towards it, so the walk never ended. Now every
walk has a safety net: a walker that gets no closer to its next point for
1.5 s goes on to the next point, or stops where it is at the end. A story beat
can no longer wait for ever on a walk.


Checks after the seating work, one run each:

- Unit tests (vitest): 116 passed (7 new in `seating.test.ts`).
- V4 browser suite: 5 passed. This includes the spacing check over every
  branch of both demos, which found 0 frames touching, too close or inside
  furniture.
- Older browser suite: 16 passed.
- No Python code changed, so pytest was not run again.
