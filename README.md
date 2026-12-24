# Sharing service for KubeJS Templates

The small service behind the Browse tab of the Minecraft mod KubeJS Templates. It keeps the templates that players share, and lets only the
uploader remove them. It runs on Cloudflare Workers with a D1 database, and fits in their free plan.

The mod itself is closed source and isn't in here.

## What it does

| Request | What it does | Signed in |
| --- | --- | --- |
| `GET /v1` | Says which service this is | |
| `GET /v1/uploads?q=&before=` | 24 uploads, newest first. `@create` in the search finds what needs the mod Create. | |
| `GET /v1/uploads/{id}` | One upload with its templates | |
| `GET /v1/challenge` | Something to sign for signing in | |
| `POST /v1/sign-in` | Signs in for an hour | |
| `GET /v1/mine` | Your own uploads | Yes |
| `POST /v1/uploads` | Uploads one or more templates | Yes |
| `DELETE /v1/uploads/{id}` | Deletes your own upload | Yes |

An answer that went wrong looks like `{"code": "too_big", "error": "That is too big"}`.

## How a player is known

There are no passwords, and the service never sees anything that would let it use a player's account.

1. **The account.** Mojang gives every account a key pair and a certificate for signed chat. The player signs a challenge with that key. The
   service checks Mojang's signature on the certificate and the player's signature on the challenge.
2. **The username.** With an upload comes the player's public profile, which Mojang signs too. The service reads the name from it, so
   nobody can send another one. It has to belong to the same account and be less than a day old.

A challenge works once and for two minutes. The service's own address is part of what is signed, so another service can't pass a sign-in on.

Accounts that Mojang doesn't know have no certificate. They can browse and download.

## Mojang's public keys

The keys that all of this is checked with are in `src/mojang-keys.js`. They are public. The service can't fetch them itself, because Mojang turns
requests from Cloudflare away. Mojang changes them rarely. When it does, sign-ins are refused with `not_proven`, for everybody at once or for more and
more players.

To update them:

1. Open `https://api.minecraftservices.com/publickeys` in a browser.
2. Copy the lists `profilePropertyKeys` and `playerCertificateKeys` into `src/mojang-keys.js`, in place of the old ones. Take every key in them, and
   leave out the other lists.
3. Run `npm test`, which checks that they are keys, and then `npm run deploy`.

## What it keeps

| What | How long |
| --- | --- |
| Uploads: the templates, name, description, needed mods, the versions of Minecraft, KubeJS and the mod, the username and the account ID | Until the uploader removes them |
| Who is signed in: account ID and a hash of the token | An hour, deleted within a day |
| Used challenges, without who used them | Two minutes, deleted within a day |
| How often an account uploaded today | Deleted within a day |

Nothing is logged. The account ID is never sent to anyone. Cloudflare sees the IP address of every visitor, as with any website, and uses it here to
count requests for each minute. D1 can restore a database to any minute of the last 7 days (30 on the paid plan), so something that was removed can be
brought back by the owner of the database for that long.

**What the service doesn't check:** what is in a template. It only looks at the outside. The mod reads and checks every template on the computer of
the player who downloads it.

## Limits

20 uploads a day and 100 in all for each account, 30 templates and 200,000 letters of code in one upload. They are in `src/uploads.js`. The limits for each
visitor are in `wrangler.jsonc`.

## Run your own

You need a free Cloudflare account and Node.js 22 or newer.

```
npm install
npx wrangler login
npm run deploy
```

The first time, Wrangler makes the database by itself. It prints the address of your service at the end.

`npm test` runs the tests in Cloudflare's own runtime, with a pretend Mojang. `npm run dev` starts the service on your own computer.

## Taking something down

For now this is done in the Cloudflare dashboard: open the D1 database, then Console. Find the upload with

```sql
SELECT id, username, name, description FROM uploads ORDER BY n DESC LIMIT 50;
```

and delete it, with its templates, with

```sql
DELETE FROM uploads WHERE id = 'the ID';
```
