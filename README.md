# Sharing service for KubeJS Templates

The small service behind the Browse tab of the Minecraft mod KubeJS Templates. It keeps the templates that players share, lets only the
uploader remove them, and counts votes and reports. It runs on Cloudflare Workers with a D1 database, and fits in their free plan.

The mod itself is closed source and isn't in here.

## What it does

| Request | What it does | Signed in |
| --- | --- | --- |
| `GET /v1` | Says which service this is | |
| `GET /v1/uploads?q=&before=&sort=` | 24 uploads, newest first, or the best rated with `sort=best`. `@create` in the search finds what needs the mod Create. | |
| `GET /v1/uploads?ids=` | Up to 24 uploads by their IDs, with commas between them | |
| `GET /v1/uploads/{id}` | One upload with its templates | |
| `GET /v1/challenge` | Something to sign for signing in | |
| `POST /v1/sign-in` | Signs in for an hour | |
| `GET /v1/mine` | Your own uploads | Yes |
| `POST /v1/uploads` | Uploads one or more templates | Yes |
| `DELETE /v1/uploads/{id}` | Deletes your own upload | Yes |
| `POST /v1/uploads/{id}/vote` | `{"vote": "heart"}`, `"coal"` or `null` | Yes |
| `POST /v1/uploads/{id}/report` | `{"about": "upload", "reason": "harmful"}`. About `upload` or `uploader`, for a reason that is `harmful`, `stolen`, `offensive` or `misleading`. An upload can also be `broken`. | Yes |
| `GET /source` | Leads to this code | |

An answer that went wrong looks like `{"code": "too_big", "error": "That is too big"}`.

## How a player is known

There are no passwords, and the service never sees anything that would let it use a player's account.

1. **The account.** Mojang gives every account a key pair and a certificate for signed chat. The player signs a challenge with that key. The
   service checks Mojang's signature on the certificate and the player's signature on the challenge.
2. **The username.** With an upload comes the player's public profile, which Mojang signs too. The service reads the name from it, so
   nobody can send another one. It has to belong to the same account and be less than a day old.

A challenge works once and for two minutes. The service's own address is part of what is signed, so another service can't pass a sign-in on.

Accounts that Mojang doesn't know have no certificate. They can browse and download.

## Votes and reports

Each account has one vote for an upload, a heart or coal, and can change it or take it back. Nobody votes for their own uploads.

When three different accounts report an upload, it is marked. It stays, and everybody can still download it, but it comes last in every list and the mod
warns before a download. The same goes for everything from an uploader that three accounts reported, later uploads too. Nobody gets a message about a report,
and nobody can see who reported or how often.

An upload that three different accounts call broken gets a sign of its own. It moves down too, but stands above what was reported for another reason.

Some accounts can't be reported, for anything. Add your own, so that nobody can mark the uploads of the person who runs the service. Upload something first, and
then run this with your username:

```
npx wrangler d1 execute DB --remote --command "INSERT INTO exempt_accounts SELECT DISTINCT account FROM uploads WHERE username = 'YourName'"
```

It goes by the account and not by the name, so it still counts when the name changes, and nobody else can use it.

## Hiding an uploader

Every upload comes with `uploader`, a random ID that stands for the account that made it. It stays the same when the player changes their name, and the
account can't be worked out from it. The mod uses it to hide everything from an uploader that a player blocked. Whom a player blocked is only kept on the
player's own computer. The service never hears about it.

## Words that aren't allowed

An upload is refused with `words` when its name or description, or the name or description of a template in it, has a word that isn't allowed. The lists are in
`src/words.js`: swear words and slurs in a few languages. Mild ones like "damn" are fine. It also finds common tricks, like numbers in place of letters. No list finds
everything, so somebody still has to look when players report an upload as offensive.

## Mojang's public keys

The keys that all of this is checked with are in `src/mojang-keys.json`. They are public. The service can't fetch them itself, because Mojang turns
requests from Cloudflare away. Mojang changes them rarely. When it does, sign-ins are refused with `not_proven`, for everybody at once or for more and
more players.

They are kept up to date in two steps, with no password or token anywhere:

1. **GitHub asks Mojang.** Once a day, `.github/workflows/mojang-keys.yml` compares Mojang's keys with the file and saves new ones here.
2. **The service asks GitHub.** Once a day, the service reads the file from the address in its setting `keys_url`. Without that setting it only uses the
   keys that it was deployed with.

Both check first that the lists hold real keys and that each list still has one of the old ones. If not, nothing changes and the old keys stay. GitHub then
mails the owner of this repository, because a person has to look. GitHub also switches the job off, with a mail, when nothing happens in this
repository for 60 days. Under Actions it can be switched on again.

To let your service follow this file, give it the file's raw address, for example:

```
npx wrangler d1 execute DB --remote --command "INSERT OR REPLACE INTO settings VALUES ('keys_url', 'https://raw.githubusercontent.com/OWNER/REPOSITORY/main/src/mojang-keys.json')"
```

Whoever can change that file decides who counts as proven at your service. Only use an address that you trust.

To update the keys by hand, run `node scripts/mojang-keys.js` or copy the lists `profilePropertyKeys` and `playerCertificateKeys` from
`https://api.minecraftservices.com/publickeys` into the file. Then run `npm test` and `npm run update`.

## What it keeps

| What | How long |
| --- | --- |
| Uploads: the templates, name, description, needed mods, the versions of Minecraft, KubeJS and the mod, the username and the account ID | Until the uploader removes them |
| Who is signed in: account ID and a hash of the token | An hour, deleted within a day |
| Used challenges, without who used them | Two minutes, deleted within a day |
| How often an account uploaded, voted and reported today | Deleted within a day |
| Votes, with the account ID | Until the vote is taken back or the upload is removed |
| Reports of an upload, with the account ID and the reason | Until the upload is removed |
| Who called an upload broken, with the account ID | Until the upload is removed |
| The random ID of an uploader, with the account ID | Until the owner of the database deletes it |
| Reports of an uploader, with both account IDs and the reason | Until the owner of the database deletes them |

Nothing is logged. The account ID is never sent to anyone, and neither is who voted or reported. Cloudflare sees the IP address of every visitor, as with any website, and uses it here to
count requests for each minute. D1 can restore a database to any minute of the last 7 days (30 on the paid plan), so something that was removed can be
brought back by the owner of the database for that long.

**What the service doesn't check:** what a template does. It only looks at the outside and at its name and description. The mod reads and checks every template on the computer of
the player who downloads it.

## Limits

20 uploads a day and 100 in all for each account, 30 templates and 200,000 letters of code in one upload. They are in `src/uploads.js`.
200 votes and 20 reports a day for each account, in `src/opinions.js`. The limits for each visitor are in `wrangler.jsonc`.

## Run your own

You need a free Cloudflare account and Node.js 22 or newer.

```
npm install
npx wrangler login
npm run deploy
```

The first time, Wrangler makes the database by itself. It prints the address of your service at the end. Players add that address in the mod, under Settings,
Repos. Then set up two more things: the account that can't be reported (see Votes and reports) and the address of Mojang's keys (see above).

If you change the code, tell people where to find it. `GET /source` leads to the address in the setting `source_url`:

```
npx wrangler d1 execute DB --remote --command "INSERT OR REPLACE INTO settings VALUES ('source_url', 'https://github.com/OWNER/REPOSITORY')"
```

`npm run update` puts a newer version online. It changes the database first, and nothing in it gets lost.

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

To take the mark off an upload or an uploader, delete the reports too, or the next one brings it back:

```sql
DELETE FROM upload_reports WHERE n = (SELECT n FROM uploads WHERE id = 'the ID');
UPDATE uploads SET reported = 0 WHERE id = 'the ID';
```

The same for the yellow sign of something broken:

```sql
DELETE FROM broken_reports WHERE n = (SELECT n FROM uploads WHERE id = 'the ID');
UPDATE uploads SET broken = 0 WHERE id = 'the ID';
```

And for an uploader:

```sql
DELETE FROM uploader_reports WHERE uploader = (SELECT account FROM uploads WHERE id = 'the ID');
UPDATE uploads SET uploader_reported = 0 WHERE account = (SELECT account FROM uploads WHERE id = 'the ID');
```
