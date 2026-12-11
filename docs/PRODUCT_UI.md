# Game Novel product UI

Open the web app with the V4 API on the same origin. For local development, use the server and Vite proxy in [SERVICE.md](SERVICE.md). The public Sea-Chest demo uses the hand-written chapter based on *Treasure Island*.

| Route | Screen and API calls |
| --- | --- |
| `#/` | Lists public demos with `GET /demos`. Sign in and register use `POST /auth/login` and `POST /auth/register`. |
| `#/library` | Lists books with `GET /books`. Sends PDF or text files with multipart `POST /books`. Deletes a book with `DELETE /books/{id}`. |
| `#/book/:id` | Reads `GET /books/{id}`, `GET /books/{id}/chapters`, and `GET /credentials`. Sends the mode, preset, and optional credential to `POST /books/{id}/chapters/{n}/generate`. Cinematic mode needs a ready index. |
| `#/studio/:jobId` | Reads `GET /jobs/{id}` and `GET /jobs/{id}/events?after=` every 1.5 seconds until the job ends. `POST /jobs/{id}/cancel` requests cancellation. Ready chapter jobs link to the player. |
| `#/play/demo/:id` | Reads `GET /demos/{id}/story`. Anyone can play. |
| `#/play/:bookId/:chapter` | Reads `GET /books/{id}/chapters/{n}/story`. The player uses the existing engine. |
| `#/settings` | Lists and adds credentials with `GET /credentials` and `POST /credentials`. Validates with `POST /credentials/{id}/validate` and removes with `DELETE /credentials/{id}`. |
| `#/dev` | Reads `GET /usage` and `GET /dashboard/jobs/{id}` for usage, timing, cache, validation, and repair reports. |

All API paths start with `/api/v4`. The shell checks the cookie session with `GET /auth/me` and signs out with `POST /auth/logout`. Add a credential in Settings before uploading a book. The server selects a credential when the picker uses the account default.

Signed-in players use `GET /progress/{story_id}` and `PUT /progress/{story_id}` for choice checkpoints. Anonymous demos use local checkpoints. Press Space to advance, 1–3 to choose, or Esc to pause.

The existing `?story=`, `?demos`, `?scene=`, `?fast`, `?mute`, `?showcase=`, and `?v4demo` flags open the original player.

## Limits

Volume and text speed apply to the current player session. Speech volume changes apply to the next spoken line. Scripted story waits can finish while the game is paused.

The dashboard shows the metrics the API returns. Workflow graphs and traces are outside this UI. Use the fake pipeline to test job flow offline. Real cinematic generation needs the cinematic studio and a working provider credential.
