# Friends coordinator (experimental)

Introduces a host launcher and its friends' launchers so they can connect directly over WebRTC. It never carries game
traffic. Free Cloudflare features only: one Worker on `workers.dev` and one SQLite-backed Durable Object per room with
hibernatable WebSockets.

```sh
cd coordinator
npx wrangler deploy        # deploys mcwl-coordinator to <account>.workers.dev
```

Protocol: `src/shared/p2pProtocol.ts`. Room logic: `src/room.ts` (unit tests in `tests/unit/coordinator-room.test.ts`).

| Request | Who | What |
|---|---|---|
| `POST /v1/rooms` | host | Creates a room: `{ code, hostToken }` |
| `GET /v1/rooms/:code` | anyone with the code | Name, version, type, host nickname, `online` |
| `DELETE /v1/rooms/:code` | host (`Authorization: Bearer <hostToken>`) | Deletes the room |
| `POST /v1/rooms/:code/tickets` | guest | One-time ticket (60 s) bound to a nickname; with an MC World token the site decides the nickname |
| `GET /v1/rooms/:code/host?token=` (WebSocket) | host | Signalling; `ping` keeps the room online |
| `GET /v1/rooms/:code/guest?ticket=` (WebSocket) | guest | Redeems the ticket; signalling to the host |
| `GET /j/:code` | browser | Share page with an "open in the launcher" button |
