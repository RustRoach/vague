import { fromBase64, utf8 } from './bytes.js';

const DAY = 24 * 60 * 60 * 1000;
const RETRY = 10 * 60 * 1000;
const RSA = hash => ({ name: 'RSASSA-PKCS1-v1_5', hash });

/** Kept while this copy of the Worker runs, so that most requests read nothing. */
let kept = null;

async function download(env) {
	const answer = await fetch(env.MOJANG_KEYS_URL ?? 'https://api.minecraftservices.com/publickeys', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });

	if (!answer.ok) {
		throw new Error('Mojang answered ' + answer.status);
	}

	const body = await answer.json();
	const list = keys => keys.map(k => k.publicKey).filter(k => fromBase64(k, 2000));
	const keys = { profile: list(body.profilePropertyKeys), certificate: list(body.playerCertificateKeys) };

	if (!keys.profile.length || !keys.certificate.length) {
		throw new Error('Mojang sent no keys');
	}

	return keys;
}

/** Mojang's public keys, at most a day old. When Mojang can't be reached, the last ones stay in use. */
async function keys(env, notOlderThan) {
	const fresh = k => k && Date.now() - k.fetched < notOlderThan;

	if (fresh(kept)) {
		return kept;
	}

	const row = await env.DB.prepare("SELECT value FROM settings WHERE name = 'mojang_keys'").first();
	const stored = row ? JSON.parse(row.value) : null;

	if (fresh(stored)) {
		return kept = stored;
	}

	try {
		kept = { ...await download(env), fetched: Date.now() };
		await env.DB.prepare("INSERT INTO settings (name, value) VALUES ('mojang_keys', ?1) ON CONFLICT (name) DO UPDATE SET value = ?1").bind(JSON.stringify(kept)).run();
	} catch (error) {
		if (!stored) {
			throw error;
		}

		// Try again in a while, not at every request.
		kept = { ...stored, fetched: Date.now() - notOlderThan + RETRY };
	}

	return kept;
}

/** Gets the keys ahead of time, so that no player has to wait for Mojang. */
export const refreshKeys = env => keys(env, DAY / 2);

async function signedByAny(list, data, signature) {
	for (const key of list) {
		const k = await crypto.subtle.importKey('spki', fromBase64(key, 2000), RSA('SHA-1'), false, ['verify']);

		if (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k, signature, data)) {
			return true;
		}
	}

	return false;
}

/** Whether Mojang signed this. Mojang signs with SHA-1, so there is no choice here. */
async function signedByMojang(env, which, data, signature) {
	const now = await keys(env, DAY);

	if (await signedByAny(now[which], data, signature)) {
		return true;
	}

	// Mojang may have changed its keys since.
	const newer = await keys(env, RETRY);
	return newer.fetched !== now.fetched && signedByAny(newer[which], data, signature);
}

/**
 * Checks the certificate that Mojang gives each account for signed chat: it says that this public key belongs to this
 * account until this time.
 *
 * @param account the account ID, 32 hex digits
 * @returns the player's public key, or null
 */
export async function playerKey(env, account, expires, key, certificate) {
	const id = Uint8Array.from(account.match(/../g), h => parseInt(h, 16));
	const signed = new Uint8Array(24 + key.length);
	signed.set(id);
	new DataView(signed.buffer).setBigInt64(16, BigInt(expires));
	signed.set(key, 24);

	if (!await signedByMojang(env, 'certificate', signed, certificate)) {
		return null;
	}

	return crypto.subtle.importKey('spki', key, RSA('SHA-256'), false, ['verify']);
}

export const signedByPlayer = (key, text, signature) => crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, utf8(text));

/**
 * Reads the username from a profile that Mojang signed. The player sends the profile, but can't change what is in it.
 *
 * @returns the username, or null when the profile isn't this account's, isn't signed or is more than a day old
 */
export async function usernameOf(env, account, value, signature) {
	const bytes = fromBase64(value, 8000), sign = fromBase64(signature, 2000);

	if (!bytes || !sign || !await signedByMojang(env, 'profile', utf8(value), sign)) {
		return null;
	}

	const profile = JSON.parse(new TextDecoder().decode(bytes));
	const age = Date.now() - profile.timestamp;
	const right = String(profile.profileId).replaceAll('-', '').toLowerCase() === account && age < DAY && age > -DAY;
	return right && /^[\x20-\x7e]{1,25}$/.test(profile.profileName) ? profile.profileName : null;
}
