# Coordinator

Introduces a host launcher and its friends' launchers so they can connect directly over WebRTC. It never carries game
traffic. Free Cloudflare features only: one Worker on `workers.dev` and a custom domain, and one SQLite-backed Durable Object per room with
hibernatable WebSockets.

```sh
cd coordinator
npx wrangler deploy        # deploys mcwl-coordinator to <account>.workers.dev and join.mcworld.egorka.fun
```

One Worker answers on two hosts. `join.mcworld.egorka.fun` (a Workers Custom Domain) is the origin of the links people copy
(`SHARE_ORIGIN`). `workers.dev` stays on: the launcher's API uses it (`COORDINATOR_URL`), and so do old links and installed launchers.

Deploy it before the launcher release that copies new links: the pages come from this Worker.

The same Worker links the MC World site with the launcher of the servers' owner: one more Durable Object (`Account`) per account
keeps the list of servers and short-lived typed actions. An account is an opaque hash given by the site.

The link in short:
- A launcher proves its account with a one-time ticket and a new socket every 15 minutes; a socket older than 25 minutes is closed.
- `401 account_invalid` is answered only when the site itself said `401 invalid_token`. Every other trouble with the site is a 503, and the launcher keeps its sign-in.
- Close code 4000 means that another launcher with the same device id took the link. It is not a reason to reconnect at once.
- Repeating an action with the same id returns the action already left. An alarm deletes finished and expired actions and tickets.

Protocol: `src/shared/p2pProtocol.ts`, `src/shared/linkProtocol.ts`. Account logic: `src/account.ts` (`tests/unit/coordinator-account.test.ts`). Room logic: `src/room.ts` (unit tests in `tests/unit/coordinator-room.test.ts`).

| Request | Who | What |
|---|---|---|
| `POST /v1/rooms` | host | Creates a room: `{ code, hostToken }` |
| `GET /v1/rooms/:code` | anyone with the code | Name, version, type, host nickname, `online` |
| `DELETE /v1/rooms/:code` | host (`Authorization: Bearer <hostToken>`) | Deletes the room |
| `POST /v1/rooms/:code/tickets` | guest | One-time ticket (60 s) bound to a nickname; with an MC World token the site decides the nickname |
| `GET /v1/rooms/:code/host?token=` (WebSocket) | host | Signalling; `ping` keeps the room online |
| `GET /v1/rooms/:code/guest?ticket=` (WebSocket) | guest | Redeems the ticket; signalling to the host |
| `GET /j/:code` | browser | Share page with an "open in the launcher" button; the launcher adds the server |
| `GET /j/:code?play=1` | browser | Join page: opens the launcher by itself, which adds the server and joins it |
| `GET /play/world/:id` | browser | The same for a server of MC World (its public id) |
| `GET /play/server/:address` | browser | The same for any other Java server (`host` or `host:port`, no loopback) |
| `POST /v1/link/tickets` | launcher (its MC World token) | One-time ticket (60 s); the site says whose token it is |
| `GET /v1/link/socket?ticket=` (WebSocket) | launcher | List of servers, actions and their results |
| `GET /v1/accounts/:account/servers` | site (`LAUNCHER_LINK_SECRET`) | Servers of the account and whether the launcher is connected |
| `POST /v1/accounts/:account/actions` | site | Leaves an action with an id and a time to live |
| `GET /v1/accounts/:account/actions/:id?wait=` | site | State or result of the action |

## Secret

`LAUNCHER_LINK_SECRET` is one random string for this Worker and for the site. Without it the site routes answer 401 and everything
else works. To turn the link off, delete the secret from the site.

```sh
npx wrangler secret put LAUNCHER_LINK_SECRET
```

The configuration needs a Wrangler that knows its `compatibility_date` (4.177 or newer).
