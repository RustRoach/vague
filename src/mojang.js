import { fromBase64, utf8 } from './bytes.js';
import { Refused } from './http.js';
import { mojangKeys } from './keys.js';

const DAY = 24 * 60 * 60 * 1000;
const RSA = hash => ({ name: 'RSASSA-PKCS1-v1_5', hash });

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
	const list = (await mojangKeys(env))[which].map(k => k.publicKey);

	if (!list.length) {
		throw new Refused(503, 'not_ready', 'Signing in is not switched on yet');
	}

	return signedByAny(list, data, signature);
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

	if (!await signedByMojang(env, 'playerCertificateKeys', signed, certificate)) {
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

	if (!bytes || !sign || !await signedByMojang(env, 'profilePropertyKeys', utf8(value), sign)) {
		return null;
	}

	const profile = JSON.parse(new TextDecoder().decode(bytes));
	const age = Date.now() - profile.timestamp;
	const right = String(profile.profileId).replaceAll('-', '').toLowerCase() === account && age < DAY && age > -DAY;
	return right && /^[\x20-\x7e]{1,25}$/.test(profile.profileName) ? profile.profileName : null;
}
