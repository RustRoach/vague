import { fromBase64 } from './bytes.js';

const LISTS = ['profilePropertyKeys', 'playerCertificateKeys'];
const MOST_KEYS = 10;

/**
 * Reads Mojang's lists of public keys, and throws when anything about them looks wrong: a list that is missing or empty,
 * something that isn't an RSA key, or a key that is too short.
 *
 * @returns only the two lists that the service needs, and only the keys in them
 */
export async function readKeys(value) {
	const out = {};

	for (const name of LISTS) {
		const list = value?.[name];

		if (!Array.isArray(list) || !list.length || list.length > MOST_KEYS) {
			throw new Error(name + ' has no keys or too many');
		}

		out[name] = [];

		for (const entry of list) {
			const bytes = fromBase64(entry?.publicKey, 2000);
			const key = bytes && await crypto.subtle.importKey('spki', bytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' }, false, ['verify']).catch(() => null);

			if (!key || key.algorithm.modulusLength < 2048) {
				throw new Error(name + ' has something in it that is not a key');
			}

			if (!out[name].some(k => k.publicKey === entry.publicKey)) {
				out[name].push({ publicKey: entry.publicKey });
			}
		}
	}

	return out;
}

/**
 * Whether new keys may take the place of the old ones by themselves. Mojang adds a key before it drops another, so each
 * list has to share one with the old list. If none is left, a person has to look.
 */
export const follows = (keys, old) => LISTS.every(name => keys[name].some(k => old[name].some(o => o.publicKey === k.publicKey)));

export const same = (a, b) => LISTS.every(name => a[name].length === b[name].length) && LISTS.every(name => a[name].every((k, i) => k.publicKey === b[name][i].publicKey));
