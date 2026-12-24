import { fromBase64, random, sha256, toBase64Url, utf8 } from './bytes.js';
import { Refused, readObject } from './http.js';
import { playerKey, signedByPlayer } from './mojang.js';

const CHALLENGE_LASTS = 2 * 60 * 1000;
const SESSION_LASTS = 60 * 60 * 1000;

let challengeKey = null;

/** The key that marks the service's own challenges. Made once, by the service itself. */
async function ownKey(env) {
	if (!challengeKey) {
		await env.DB.prepare("INSERT OR IGNORE INTO settings (name, value) VALUES ('challenge_key', ?1)").bind(random(32)).run();
		const { value } = await env.DB.prepare("SELECT value FROM settings WHERE name = 'challenge_key'").first();
		challengeKey = await crypto.subtle.importKey('raw', utf8(value), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
	}

	return challengeKey;
}

/** A question to sign: "expiry.random.mark". Nothing is stored, so asking for a lot of them costs nothing. */
export async function makeChallenge(env) {
	const text = (Date.now() + CHALLENGE_LASTS) + '.' + random(16);
	return text + '.' + toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', await ownKey(env), utf8(text))));
}

async function readChallenge(env, challenge) {
	const m = typeof challenge === 'string' ? /^(\d{13})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(challenge) : null;
	const mark = m && fromBase64(m[3].replaceAll('-', '+').replaceAll('_', '/') + '=', 44);

	if (!mark || !await crypto.subtle.verify('HMAC', await ownKey(env), mark, utf8(m[1] + '.' + m[2])) || Date.now() > Number(m[1])) {
		throw new Refused(401, 'challenge', 'That sign-in took too long. Try again');
	}

	return { id: m[2], expires: Number(m[1]) };
}

/**
 * What a player signs. The address is in it, so an answer meant for one service is no use at another. Minecraft's own
 * signed messages start with a zero byte, so neither can be taken for the other.
 */
export const signInText = (host, challenge) => 'KubeJS Templates sign-in\n' + host + '\n' + challenge;

export async function signIn(request, env) {
	const body = await readObject(request, 8000);
	const account = typeof body.account === 'string' ? body.account.replaceAll('-', '').toLowerCase() : '';
	const key = fromBase64(body.key, 2000), certificate = fromBase64(body.certificate, 2000), signature = fromBase64(body.signature, 2000);

	if (!/^[0-9a-f]{32}$/.test(account) || !key || !certificate || !signature || !Number.isSafeInteger(body.expires)) {
		throw new Refused(400, 'bad_request', 'That is not a sign-in');
	}

	const challenge = await readChallenge(env, body.challenge);

	if (body.expires < Date.now()) {
		throw new Refused(401, 'certificate_old', 'The certificate is too old');
	}

	const player = await playerKey(env, account, body.expires, key, certificate);

	if (!player || !await signedByPlayer(player, signInText(new URL(request.url).host, body.challenge), signature)) {
		throw new Refused(401, 'not_proven', "This account couldn't be proven");
	}

	const token = random(32), now = Date.now();
	const used = await env.DB.prepare('INSERT OR IGNORE INTO used_challenges (id, expires) VALUES (?1, ?2)').bind(challenge.id, challenge.expires).run();

	if (used.meta.changes !== 1) {
		throw new Refused(401, 'challenge', 'That sign-in was used already. Try again');
	}

	await env.DB.batch([
		env.DB.prepare('DELETE FROM used_challenges WHERE expires < ?1').bind(now),
		env.DB.prepare('DELETE FROM sessions WHERE expires < ?1 OR account = ?2').bind(now, account),
		env.DB.prepare('INSERT INTO sessions (token_hash, account, expires) VALUES (?1, ?2, ?3)').bind(await sha256(token), account, now + SESSION_LASTS)
	]);
	return { token, expires: now + SESSION_LASTS };
}

/** Deletes everything that is only kept for a while, also when nobody comes by. */
export async function cleanUp(env) {
	const now = Date.now();
	await env.DB.batch([
		env.DB.prepare('DELETE FROM used_challenges WHERE expires < ?1').bind(now),
		env.DB.prepare('DELETE FROM sessions WHERE expires < ?1').bind(now),
		env.DB.prepare('DELETE FROM upload_counts WHERE day < ?1').bind(Math.floor(now / (24 * 60 * 60 * 1000))),
		env.DB.prepare('DELETE FROM action_counts WHERE day < ?1').bind(Math.floor(now / (24 * 60 * 60 * 1000)))
	]);
}

/** The account that a request comes from. */
export async function signedIn(request, env) {
	const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') ?? '');
	const row = m && await env.DB.prepare('SELECT account FROM sessions WHERE token_hash = ?1 AND expires > ?2').bind(await sha256(m[1]), Date.now()).first();

	if (!row) {
		throw new Refused(401, 'signed_out', 'Sign in first');
	}

	return row.account;
}
