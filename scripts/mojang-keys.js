import { readFileSync, writeFileSync } from 'node:fs';
import { follows, readKeys, same } from '../src/keys-check.js';

/**
 * Gets Mojang's public keys and puts them in src/mojang-keys.json. Stops with an error, and changes nothing, when Mojang
 * doesn't answer or when the keys look wrong. GitHub runs this every day, see .github/workflows/mojang-keys.yml.
 */
const FILE = new URL('../src/mojang-keys.json', import.meta.url);
const answer = await fetch('https://api.minecraftservices.com/publickeys', { redirect: 'error', signal: AbortSignal.timeout(30_000), headers: { 'user-agent': 'kubejs-templates-sharing' } });

if (!answer.ok) {
	throw new Error('Mojang answered ' + answer.status);
}

const old = await readKeys(JSON.parse(readFileSync(FILE, 'utf8'))), keys = await readKeys(await answer.json());

if (same(keys, old)) {
	console.log('The keys are the same');
} else if (!follows(keys, old)) {
	throw new Error('None of the old keys is left. Compare them yourself, and change src/mojang-keys.json by hand if they are right');
} else {
	writeFileSync(FILE, JSON.stringify(keys, null, '\t') + '\n');
	console.log('There are new keys');
}
