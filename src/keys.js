import BUILT_IN from './mojang-keys.json' with { type: 'json' };
import { sha256 } from './bytes.js';
import { follows, readKeys, same } from './keys-check.js';
import { address, setting } from './settings.js';

const LOOK_AGAIN = 60 * 60 * 1000;
let known = null;

/** The keys that came later than the code, as long as the code still has the same ones it had then. */
async function stored(env) {
	const saved = JSON.parse(await setting(env, 'mojang_keys') ?? 'null');
	return saved?.instead === await sha256(JSON.stringify(BUILT_IN)) ? saved.keys : null;
}

/** Mojang's public keys: the newest that the service has. */
export async function mojangKeys(env) {
	if (env.MOJANG_KEYS) {
		return env.MOJANG_KEYS;
	}

	if (!known || Date.now() > known.until) {
		known = { keys: await stored(env) ?? BUILT_IN, until: Date.now() + LOOK_AGAIN };
	}

	return known.keys;
}

/**
 * Looks for newer keys at the address in the setting "keys_url", which has the same file as src/mojang-keys.json. Without
 * that setting nothing happens. Whatever goes wrong, the keys that worked until now stay.
 */
export async function refreshKeys(env) {
	const from = await address(env, 'keys_url');

	if (!from) {
		return;
	}

	const answer = await fetch(from, { signal: AbortSignal.timeout(10_000) });

	if (!answer.ok || Number(answer.headers.get('content-length')) > 50_000) {
		throw new Error('No keys at keys_url: ' + answer.status);
	}

	const keys = await readKeys(JSON.parse((await answer.text()).slice(0, 50_000))), old = await stored(env) ?? BUILT_IN;

	if (same(keys, old)) {
		return;
	} else if (!follows(keys, old)) {
		throw new Error('None of the old keys is left at keys_url');
	}

	const value = JSON.stringify({ instead: await sha256(JSON.stringify(BUILT_IN)), keys });
	await env.DB.prepare("INSERT INTO settings (name, value) VALUES ('mojang_keys', ?1) ON CONFLICT (name) DO UPDATE SET value = excluded.value").bind(value).run();
	known = null;
}
