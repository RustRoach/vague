import assert from 'node:assert/strict';
import { createPublicKey, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';
import { follows, readKeys, same } from '../src/keys-check.js';
import { badWord } from '../src/words.js';
import KEYS from '../src/mojang-keys.json' with { type: 'json' };

/** The service in Cloudflare's own runtime, with a pretend Mojang that has its own keys. */
const HOST = 'sharing.example', DAY = 24 * 60 * 60 * 1000;
const rsa = hash => ({ name: 'RSASSA-PKCS1-v1_5', hash, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) });
const make = hash => crypto.subtle.generateKey(rsa(hash), true, ['sign', 'verify']);
const b64 = bytes => Buffer.from(bytes).toString('base64');
const spki = async pair => new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
const sign = async (pair, data) => b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, typeof data === 'string' ? new TextEncoder().encode(data) : data));
/** A share code as the mod makes it. */
const code = (name, description = '', json = JSON.stringify({ format: 1, name, description, body: "f('x')" })) => 'KJST1.' + crc32(json).toString(16).padStart(8, '0') + '.' + deflateRawSync(json).toString('base64url');
const CODE = code('Brass'), CODE2 = code('Bronze', 'Copper and tin');
let mf, db, mojang, ip = 0;

async function proofKeys() {
	const list = async pair => [{ publicKey: b64(await spki(pair)) }];
	return { profilePropertyKeys: await list(mojang.profile), playerCertificateKeys: await list(mojang.certificate) };
}

/** What the service gets from outside. Nothing, unless a test puts something here. */
let outside = null;

async function start(keys) {
	return new Miniflare(convertV4MiniflareOptions({
		modulesRoot: 'src',
		modules: ['index.js', ...readdirSync('src').filter(f => f !== 'index.js')].map(f => ({ type: 'ESModule', path: 'src/' + f, contents: (f.endsWith('.json') ? 'export default ' : '') + readFileSync('src/' + f, 'utf8').replace(" with { type: 'json' }", '') })),
		compatibilityDate: '2026-12-01',
		d1Databases: { DB: 'test' },
		ratelimits: { READ_LIMIT: { namespace_id: '1', simple: { limit: 120, period: 60 } }, SIGN_IN_LIMIT: { namespace_id: '2', simple: { limit: 10, period: 60 } }, WRITE_LIMIT: { namespace_id: '3', simple: { limit: 10, period: 60 } }, OPINION_LIMIT: { namespace_id: '4', simple: { limit: 30, period: 60 } } },
		bindings: keys ? { MOJANG_KEYS: keys } : {},
		outboundService: request => outside ? outside(request) : assert.fail('the service asks nobody anything')
	}));
}

async function setUp(keys) {
	mf = await start(keys);
	db = await mf.getD1Database('DB');

	for (const file of readdirSync('migrations').sort()) {
		const sql = readFileSync('migrations/' + file, 'utf8').replace(/^\s*--.*$/gm, '');

		for (const statement of sql.split(';').map(s => s.trim()).filter(Boolean)) {
			await db.prepare(statement).run();
		}
	}
}

before(async () => {
	mojang = { profile: await make('SHA-1'), certificate: await make('SHA-1') };
	await setUp(await proofKeys());
});
after(() => mf.dispose());
// Other accounts in every test, because the limits for each account go on from one to the next.
let ANN, BEN;
beforeEach(async () => {
	ANN = randomBytes(16).toString('hex');
	BEN = randomBytes(16).toString('hex');
	ip++;
	await db.batch(['contents', 'uploads', 'upload_counts', 'action_counts', 'votes', 'upload_reports', 'broken_reports', 'uploader_reports', 'uploader_ids', 'exempt_accounts', 'sessions', 'used_challenges'].map(t => db.prepare('DELETE FROM ' + t)));
});

async function call(method, path, { body, token, host = HOST, from = ip } = {}) {
	const headers = { 'cf-connecting-ip': '10.0.0.' + from };

	if (token) {
		headers.authorization = 'Bearer ' + token;
	}

	const answer = await mf.dispatchFetch('https://' + host + path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
	const text = await answer.text();
	return { status: answer.status, ...(text.startsWith('{') ? JSON.parse(text) : { text }) };
}

async function player(name, id) {
	const keys = await make('SHA-256'), key = await spki(keys), expires = Date.now() + DAY;
	const signed = new Uint8Array(24 + key.length);
	signed.set(Buffer.from(id, 'hex'));
	new DataView(signed.buffer).setBigInt64(16, BigInt(expires));
	signed.set(key, 24);
	return { name, id, keys, key: b64(key), expires, certificate: await sign(mojang.certificate, signed) };
}

async function proof(p, { host = HOST, change = {}, signer = p } = {}) {
	const { challenge } = await call('GET', '/v1/challenge');
	return { account: p.id, expires: p.expires, key: p.key, certificate: p.certificate, challenge, signature: await sign(signer.keys, 'KubeJS Templates sign-in\n' + host + '\n' + challenge), ...change };
}

async function profile(p, change = {}, by = mojang.profile) {
	const value = b64(Buffer.from(JSON.stringify({ timestamp: Date.now(), profileId: p.id, profileName: p.name, signatureRequired: true, textures: {}, ...change })));
	return { value, signature: await sign(by, value) };
}

const upload = async (p, change = {}) => ({
	name: 'Brass things', description: 'Three recipes', mods: [{ id: 'create', name: 'Create' }, { id: 'kubejs_create', name: 'KubeJS Create' }],
	minecraft: '1.21.1', kubejs: '2101.7.2-build.382', mod: '0.5.0', templates: [CODE], profile: await profile(p), ...change
});

async function signedInPlayer(name, id) {
	const p = await player(name, id);
	p.token = (await call('POST', '/v1/sign-in', { body: await proof(p) })).token;
	assert.match(p.token, /^[A-Za-z0-9_-]{43}$/);
	return p;
}


test('upload, browse, download, remove', async () => {
	const ann = await signedInPlayer('Ann_1', ANN);
	const made = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { templates: [CODE, CODE2] }) });
	assert.equal(made.status, 201);
	assert.equal(made.username, 'Ann_1');
	const { uploads, next } = await call('GET', '/v1/uploads');
	assert.equal(next, null);
	assert.equal(uploads.length, 1);
	const { created, uploader, ...rest } = uploads[0];
	assert.match(uploader, /^[A-Za-z0-9_-]{12}$/);
	assert.ok(Math.abs(created - Date.now()) < 10_000);
	assert.deepEqual(rest, { id: made.id, name: 'Brass things', description: 'Three recipes', username: 'Ann_1', mods: [{ id: 'create', name: 'Create' }, { id: 'kubejs_create', name: 'KubeJS Create' }], minecraft: '1.21.1', kubejs: '2101.7.2-build.382', mod: '0.5.0', templates: 2, hearts: 0, coals: 0, broken: false, reported: false, uploaderReported: false, reportable: true });
	assert.ok(!JSON.stringify(uploads).includes(ANN), 'the account ID stays inside');
	assert.deepEqual((await call('GET', '/v1/uploads/' + made.id)).codes, [CODE, CODE2]);
	assert.equal((await call('GET', '/v1/mine', { token: ann.token })).uploads.length, 1);
	assert.equal((await call('DELETE', '/v1/uploads/' + made.id, { token: ann.token })).status, 200);
	assert.equal((await call('GET', '/v1/uploads/' + made.id)).status, 404);

	for (const table of ['uploads', 'contents']) {
		assert.equal((await db.prepare('SELECT count(*) AS n FROM ' + table).first()).n, 0, table);
	}
});

test('only the uploader can remove an upload', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await signedInPlayer('Ben', BEN);
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	assert.equal((await call('DELETE', '/v1/uploads/' + id)).status, 401);
	assert.equal((await call('DELETE', '/v1/uploads/' + id, { token: 'A'.repeat(43) })).status, 401);
	assert.equal((await call('DELETE', '/v1/uploads/' + id, { token: ben.token })).status, 404);
	assert.equal((await call('GET', '/v1/mine', { token: ben.token })).uploads.length, 0);
	assert.deepEqual((await call('GET', '/v1/uploads/' + id)).codes, [CODE]);
});

test('nobody signs in as somebody else', async () => {
	const ann = await player('Ann', ANN), ben = await player('Ben', BEN);
	const fake = await make('SHA-1');
	const refused = {
		'a key of your own with the certificate of another': { change: { key: ben.key }, signer: ben },
		'another account ID': { change: { account: BEN } },
		'a later expiry': { change: { expires: ann.expires + DAY } },
		'signed with the wrong key': { signer: ben },
		'signed for another address': { host: 'evil.example' },
		'a certificate that Mojang did not sign': { change: { certificate: await sign(fake, 'x') } },
		'a made-up challenge': { change: { challenge: (Date.now() + 60_000) + '.' + 'A'.repeat(22) + '.' + 'A'.repeat(43) } }
	};

	for (const [what, how] of Object.entries(refused)) {
		ip++;
		assert.equal((await call('POST', '/v1/sign-in', { body: await proof(ann, how) })).status, 401, what);
	}

	assert.equal((await call('POST', '/v1/sign-in', { body: await proof(ann), host: 'other.example' })).status, 401, 'sent on to another address');
	assert.equal((await db.prepare('SELECT count(*) AS n FROM sessions').first()).n, 0);
});

test('a challenge works once, and an old certificate not at all', async () => {
	const ann = await player('Ann', ANN), body = await proof(ann);
	assert.equal((await call('POST', '/v1/sign-in', { body })).status, 200);
	const again = await call('POST', '/v1/sign-in', { body });
	assert.deepEqual([again.status, again.code], [401, 'challenge']);
	const both = await proof(ann);
	const answers = await Promise.all([1, 2, 3].map(() => call('POST', '/v1/sign-in', { body: both })));
	assert.equal(answers.filter(a => a.status === 200).length, 1, 'three at the same time');
	assert.equal((await call('POST', '/v1/sign-in', { body: await proof(ann, { change: { expires: Date.now() - 1000 } }) })).code, 'certificate_old');
});

test('the username comes from Mojang and nowhere else', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await player('Ben', BEN);
	const own = await profile(ann), fake = await make('SHA-1');
	const changed = { value: b64(Buffer.from(Buffer.from(own.value, 'base64').toString().replace('Ann', 'Bob'))), signature: own.signature };

	for (const [what, p] of Object.entries({
		'the profile of another': await profile(ben), 'a changed name': changed, 'a signature of your own': await profile(ann, {}, fake),
		'an old profile': await profile(ann, { timestamp: Date.now() - 2 * DAY }), 'no profile': undefined, 'the wrong kind of Mojang key': await profile(ann, {}, mojang.certificate)
	})) {
		ip++;
		const r = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { profile: p, username: 'Bob' }) });
		assert.deepEqual([r.status, r.code], [401, 'not_proven'], what);
	}

	assert.equal((await db.prepare('SELECT count(*) AS n FROM uploads').first()).n, 0);
});

test('a new username shows on old uploads too', async () => {
	const ann = await signedInPlayer('Ann', ANN);
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	ann.name = 'Anna';
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	assert.deepEqual((await call('GET', '/v1/uploads')).uploads.map(u => u.username), ['Anna', 'Anna']);
});

test('sizes and shapes', async () => {
	const wrong = [
		{ name: '' }, { name: ' \u200b ' }, { name: 5 }, { name: 'x'.repeat(49) }, { description: 'x'.repeat(501) }, { mods: 'create' }, { mods: [{ id: 'Create', name: 'x' }] }, { mods: [null] },
		{ mods: Array.from({ length: 41 }, (_, i) => ({ id: 'mod' + i, name: 'x' })) }, { templates: [] }, { templates: ['hello'] }, { templates: [CODE + ' <b>'] }, { templates: Array(31).fill(CODE) }, { templates: ['KJST1.0a1b2c3d.abc_DEF-123'] }, { templates: [code(5)] }, { templates: [code('x', [])] }, { templates: [code('', '', '[')] },
		{ minecraft: '1.21 1' }, { kubejs: undefined }, { mod: 'x'.repeat(65) }
	];

	for (const change of wrong) {
		ip++;
		const p = await signedInPlayer('Ann', randomBytes(16).toString('hex'));
		assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: await upload(p, change) })).status, 400, JSON.stringify(change).slice(0, 80));
	}

	ip++;
	const p = await signedInPlayer('Ann', ANN);
	assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: await upload(p, { templates: ['KJST1.0a1b2c3d.' + 'a'.repeat(200_001)] }) })).status, 413);
	assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: await upload(p, { templates: [code('x'.repeat(5_000_000))] }) })).status, 413, 'a small code that unpacks to a lot');
	assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: 'x'.repeat(300_001) })).status, 413);
	assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: '[]' })).status, 400);
	assert.equal((await call('POST', '/v1/uploads', { token: p.token, body: '{' })).status, 400);
	assert.equal((await db.prepare('SELECT count(*) AS n FROM uploads').first()).n, 0);
});

test('text without hidden letters', async () => {
	const ann = await signedInPlayer('Ann', ANN);
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: '  \u00a7cRed\u202e  \u0007name\n🙂 ', description: "'); DROP TABLE uploads; --", mods: [{ id: 'create', name: '\u200b' }] }) });
	const u = await call('GET', '/v1/uploads/' + id);
	assert.equal(u.name, 'cRed name 🙂');
	assert.equal(u.description, "'); DROP TABLE uploads; --");
	assert.deepEqual(u.mods, [{ id: 'create', name: 'create' }]);
});

test('search and pages', async () => {
	const add = db.prepare("INSERT INTO uploads (id, account, username, name, description, mods, minecraft, kubejs, mod_version, templates, created, search, search_mods) VALUES (?1, 'x', ?2, ?3, '', ?4, '1.21.1', '1', '1', 1, 1, lower(?3), ?5)");
	await db.batch(Array.from({ length: 60 }, (_, i) => add.bind(String(i).padStart(12, 'a'), i % 2 ? 'Odd' : 'Even', 'Thing ' + i + (i === 7 ? ' 100% Brass' : ''), i % 10 ? '[]' : '[{"id":"create","name":"Create"}]', i % 10 ? '' : 'create\ncreate')));
	let next = '', all = [], pages = 0;

	do {
		const page = await call('GET', '/v1/uploads' + (next && '?before=' + next));
		all.push(...page.uploads.map(u => u.name.split(' ')[1]));
		next = page.next;
		pages++;
	} while (next);

	assert.equal(pages, 3);
	assert.deepEqual(all.map(Number), Array.from({ length: 60 }, (_, i) => 59 - i));
	const find = async q => (await call('GET', '/v1/uploads?q=' + encodeURIComponent(q))).uploads.length;
	assert.equal(await find('@create'), 6);
	assert.equal(await find('@create thing'), 6);
	assert.equal(await find('BRASS thing'), 1);
	assert.equal(await find('100%'), 1);
	assert.equal(await find('%'), 1);
	assert.equal(await find('odd'), 24);
	assert.equal(await find("' OR 1=1 --"), 0);
	assert.equal(await find('@'), 24);
	assert.equal(await find('Ⱥ'), 0);
	assert.equal((await call('GET', '/v1/uploads?before=x')).status, 400);
});

test('limits for each visitor and each account', async () => {
	const ann = await signedInPlayer('Ann', ANN);
	const first = [];

	for (let i = 0; i < 12; i++) {
		first.push((await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann), from: 100 + i })).status);
	}

	assert.deepEqual(first, [...Array(10).fill(201), 429, 429], 'ten a minute, from any address');
	const day = await signedInPlayer('Ben', BEN);
	await db.prepare('INSERT INTO upload_counts (account, day, uploads) VALUES (?1, ?2, 20)').bind(BEN, Math.floor(Date.now() / DAY)).run();
	assert.equal((await call('POST', '/v1/uploads', { token: day.token, body: await upload(day), from: 120 })).code, 'too_many_today');
});

test('without the keys from Mojang nobody signs in', async () => {
	const usual = [mf, db], keys = await proofKeys();

	for (const missing of [{ profilePropertyKeys: [], playerCertificateKeys: [] }, { ...keys, playerCertificateKeys: [] }]) {
		try {
			await setUp(missing);
			const answer = await call('POST', '/v1/sign-in', { body: await proof(await player('Ann', ANN)) });
			assert.deepEqual([answer.status, answer.code], [503, 'not_ready']);
			assert.equal((await call('GET', '/v1/uploads')).status, 200, 'browsing works');
		} finally {
			await mf.dispose();
			[mf, db] = usual;
		}
	}
});

test('the file with the keys has the right shape', () => {
	assert.deepEqual(Object.keys(KEYS), ['profilePropertyKeys', 'playerCertificateKeys']);
	Object.values(KEYS).forEach(list => assert.ok(list.length));
	Object.values(KEYS).flat().forEach(k => assert.equal(createPublicKey({ key: Buffer.from(k.publicKey, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'rsa'));
});

test('the daily clean-up', async () => {
	const ann = await signedInPlayer('Ann', ANN);
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	await db.batch([
		db.prepare("INSERT INTO sessions VALUES ('old', 'x', 1)"), db.prepare("INSERT INTO used_challenges VALUES ('old', 1)"), db.prepare("INSERT INTO upload_counts VALUES ('x', 1, 5)"), db.prepare("INSERT INTO action_counts VALUES ('x', 1, 'vote', 5)")
	]);
	await (await mf.getWorker()).scheduled({ cron: '17 3 * * *' });
	const count = async table => (await db.prepare('SELECT count(*) AS n FROM ' + table).first()).n;
	assert.deepEqual([await count('sessions'), await count('used_challenges'), await count('upload_counts'), await count('uploads'), await count('action_counts')], [1, 1, 1, 1, 0]);
});

test('everything else', async () => {
	assert.deepEqual(await call('GET', '/v1'), { status: 200, service: 'kubejs-templates', api: 1 });
	assert.match((await call('GET', '/')).text, /KubeJS Templates/);

	for (const [method, path] of [['GET', '/v1/uploads/short'], ['PUT', '/v1/uploads'], ['GET', '/admin'], ['POST', '/'], ['GET', "/v1/uploads/aaaaaaaaaaa'"]]) {
		assert.equal((await call(method, path)).status, 404, method + ' ' + path);
	}

	assert.equal((await call('GET', '/v1/mine')).status, 401);
	assert.equal((await call('GET', '/v1/uploads/aaaaaaaaaaaa')).code, 'gone');
});

const strangers = n => Promise.all(Array.from({ length: n }, (_, i) => signedInPlayer('Stranger' + i, randomBytes(16).toString('hex'))));
const newest = async (more = '') => (await call('GET', '/v1/uploads?q=' + more)).uploads;

test('votes: one for each account, and it can change', async () => {
	const ann = await signedInPlayer('Ann', ANN), [ben, cas] = await strangers(2);
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	const cast = (p, vote) => call('POST', `/v1/uploads/${id}/vote`, { token: p.token, body: { vote } });
	assert.deepEqual(await cast(ben, 'heart'), { status: 200, hearts: 1, coals: 0, vote: 'heart' });
	assert.deepEqual(await cast(ben, 'heart'), { status: 200, hearts: 1, coals: 0, vote: 'heart' });
	assert.deepEqual(await cast(cas, 'coal'), { status: 200, hearts: 1, coals: 1, vote: 'coal' });
	assert.deepEqual(await cast(ben, 'coal'), { status: 200, hearts: 0, coals: 2, vote: 'coal' });
	assert.deepEqual(await cast(cas, null), { status: 200, hearts: 0, coals: 1, vote: null });
	assert.deepEqual(await cast(cas, null), { status: 200, hearts: 0, coals: 1, vote: null });
	const [u] = await newest();
	assert.deepEqual([u.hearts, u.coals], [0, 1]);
	assert.equal((await cast(ann, 'heart')).code, 'own');
	assert.equal((await cast(ben, 'diamond')).status, 400);
	assert.equal((await cast({ token: 'A'.repeat(43) }, 'heart')).status, 401);
	assert.equal((await call('POST', '/v1/uploads/aaaaaaaaaaaa/vote', { token: ben.token, body: { vote: 'heart' } })).code, 'gone');
	await Promise.all(Array.from({ length: 8 }, (_, i) => cast(cas, i % 2 ? 'heart' : 'coal')));
	const [v] = await newest(), { h, c } = await db.prepare('SELECT sum(vote = 1) AS h, sum(vote = -1) AS c FROM votes').first();
	assert.deepEqual([v.hearts, v.coals], [h, c], 'many at once');
	assert.equal(v.hearts + v.coals, 2);
});

test('three accounts have to report an upload', async () => {
	const ann = await signedInPlayer('Ann', ANN), people = await strangers(3);
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: 'Bad' }) });
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: 'Good' }) });
	const send = (p, body = { about: 'upload', reason: 'harmful' }) => call('POST', `/v1/uploads/${id}/report`, { token: p.token, body });

	for (const p of [people[0], people[0], people[0], people[1]]) {
		assert.deepEqual(await send(p), { status: 200 });
	}

	assert.ok((await newest()).every(u => !u.reported), 'two accounts are not enough, however often they report');
	assert.equal((await send(ann)).code, 'own');
	assert.equal((await send(people[2], { about: 'upload', reason: 'because' })).status, 400);
	assert.equal((await send(people[2], { about: 'world', reason: 'harmful' })).status, 400);
	await send(people[2]);
	assert.deepEqual((await newest()).map(u => [u.name, u.reported, u.uploaderReported]), [['Good', false, false], ['Bad', true, false]]);
	const it = await call('GET', '/v1/uploads/' + id);
	assert.deepEqual([it.reported, it.codes.length], [true, 1], 'it can still be downloaded');
	assert.deepEqual((await call('GET', '/v1/mine', { token: ann.token })).uploads.map(u => u.name), ['Good', 'Bad']);
	assert.equal((await call('DELETE', '/v1/uploads/' + id, { token: ann.token })).status, 200);
	assert.equal((await db.prepare('SELECT count(*) AS n FROM upload_reports').first()).n, 0);
});

test('a reported uploader: every upload, later ones too, and a new name changes nothing', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await signedInPlayer('Ben', BEN), people = await strangers(3);
	const first = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: 'A1' }) });
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: 'A2' }) });

	for (const p of people) {
		assert.equal((await call('POST', `/v1/uploads/${first.id}/report`, { token: p.token, body: { about: 'uploader', reason: 'stolen' } })).status, 200);
	}

	await call('DELETE', '/v1/uploads/' + first.id, { token: ann.token });
	await call('POST', '/v1/uploads', { token: ben.token, body: await upload(ben, { name: 'B1' }) });
	ann.name = 'Anna';
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name: 'A3' }) });
	assert.deepEqual((await newest()).map(u => [u.name, u.reported, u.uploaderReported]), [['B1', false, false], ['A3', false, true], ['A2', false, true]]);
});

test('some accounts can not be reported, whatever the mod does', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await signedInPlayer('Ann', BEN), people = await strangers(4);
	await db.prepare('INSERT INTO exempt_accounts VALUES (?1)').bind(ANN).run();
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	const same = await call('POST', '/v1/uploads', { token: ben.token, body: await upload(ben) });
	assert.deepEqual((await newest()).map(u => u.reportable), [true, false]);

	for (const p of people) {
		for (const about of ['upload', 'uploader']) {
			assert.equal((await call('POST', `/v1/uploads/${id}/report`, { token: p.token, body: { about, reason: 'harmful' } })).code, 'exempt');
			assert.equal((await call('POST', `/v1/uploads/${same.id}/report`, { token: p.token, body: { about, reason: 'harmful' } })).status, 200, 'the same name on another account');
		}
	}

	assert.deepEqual((await newest()).map(u => [u.reported, u.uploaderReported, u.reportable]), [[false, false, false], [true, true, true]]);
});

test('broken uploads: a sign of their own, above what was reported', async () => {
	const ann = await signedInPlayer('Ann', ANN), people = await strangers(3), ids = {};

	for (const name of ['Both', 'Broken', 'Bad', 'Good']) {
		ids[name] = (await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name }) })).id;
	}

	const send = (p, name, reason, about = 'upload') => call('POST', `/v1/uploads/${ids[name]}/report`, { token: p.token, body: { about, reason } });
	assert.equal((await send(people[0], 'Good', 'broken', 'uploader')).status, 400, 'only an upload can be broken');

	for (const p of people) {
		assert.ok((await newest()).every(u => !u.broken && !u.reported));
		// The same account can say both.
		const answers = await Promise.all([send(p, 'Broken', 'broken'), send(p, 'Both', 'broken'), send(p, 'Both', 'harmful'), send(p, 'Bad', 'stolen'), send(people[0], 'Good', 'broken')]);
		assert.ok(answers.every(a => a.status === 200));
	}

	assert.deepEqual((await newest()).map(u => [u.name, u.broken, u.reported]), [['Good', false, false], ['Broken', true, false], ['Bad', false, true], ['Both', true, true]]);
	assert.equal((await call('GET', '/v1/uploads/' + ids.Broken)).broken, true);
	await call('DELETE', '/v1/uploads/' + ids.Broken, { token: ann.token });
	assert.equal((await db.prepare('SELECT count(*) AS n FROM broken_reports').first()).n, 4);
});

test('an uploader has the same ID in every list, and it says nothing about the account', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await signedInPlayer('Ben', BEN);
	const first = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	const before = (await call('GET', '/v1/uploads/' + first.id)).uploader;
	await call('DELETE', '/v1/uploads/' + first.id, { token: ann.token });
	ann.name = 'Anna';
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	await call('POST', '/v1/uploads', { token: ben.token, body: await upload(ben) });
	const [b, a] = await newest();
	assert.equal(a.uploader, before, 'also after removing everything, and with a new name');
	assert.notEqual(b.uploader, before);
	assert.ok(![ANN, BEN].some(id => (a.uploader + b.uploader).includes(id)));
});

test('some uploads by their IDs', async () => {
	const ann = await signedInPlayer('Ann', ANN), ids = [];

	for (const name of ['One', 'Two', 'Three']) {
		ids.push((await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { name }) })).id);
	}

	const some = ids => call('GET', '/v1/uploads?ids=' + ids.join(','));
	const { uploads, next } = await some([ids[0], 'aaaaaaaaaaaa', ids[2]]);
	assert.deepEqual([uploads.map(u => u.name), next], [['Three', 'One'], null]);

	for (const wrong of [[], ["aaaaaaaaaaa'"], Array(25).fill(ids[0])]) {
		assert.equal((await some(wrong)).status, 400);
	}
});

test('words that are not allowed, also in the templates', async () => {
	const ann = await signedInPlayer('Ann', ANN), send = async change => (await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, change) })).code;

	for (const change of [{ name: 'Shitty things' }, { description: 'what the f u c k' }, { templates: [CODE, code('B1tch')] }, { templates: [code('Fine', 'a55')] }]) {
		ip++;
		assert.equal(await send({ ...change, mod: '0.8.0' }), 'words', JSON.stringify(change));
	}

	assert.equal(await send({ name: 'Shitty things', mod: '0.7.2' }), 'bad_request', 'an answer that this version knows');
	assert.equal((await db.prepare('SELECT count(*) AS n FROM uploads').first()).n, 0);
	assert.equal(await send({ name: 'Brass', description: 'Assembly, for Scunthorpe', templates: [code('Bastard sword')] }), undefined);
});

test('which words', () => {
	for (const text of ['fuck', 'FUUUCK you', 'f u c k', 'f.u.c.k', 'sh1t', 'b00bs', '$hit', 'a55', 'a55ho1e', 'f*ck', 'Sh*t', 'motherfucker', 'bad ass', 'сука', 'fu\u0441k', 'f\u00fcck', 'ass123', 'fuck_you', 'shiiit', 'Schei\u00dfe']) {
		assert.ok(badWord(text), text);
	}

	for (const text of ['Brass', 'Grass and glass', 'Classic assembly', 'Scunthorpe', 'Shitake soup', 'Raccoon', 'Cocktail', 'Peacock', 'Grape', 'Scrape', 'Cumin', 'Document', 'Assassin', 'Hello world', 'Bastard sword', 'Hoe', 'Nether hell', 'Title', 'Fire retardant', 'Analysis', 'Saltwater',
		'A B C D E F G H I', '3x3 455 mB', '1.21.1', '255 5 5', 'Pass it on', 'Push it', 'Compass', 'Titanium', 'Swanky', 'Spice', 'Circumference', 'Smelts in 45s', 'odporno\u015b\u0107', '\u043a\u0430\u043a', '']) {
		assert.equal(badWord(text), null, text);
	}
});

test('reported uploads come last on all pages together, however the list is sorted', async () => {
	const add = db.prepare("INSERT INTO uploads (id, account, username, name, description, mods, minecraft, kubejs, mod_version, templates, created, search, search_mods, hearts, coals, reported, uploader_reported, broken) VALUES (?1, 'x', 'X', ?2, '', '[]', '1.21.1', '1', '1', 1, 1, 'thing', '', ?3, ?4, ?5, ?6, ?7)");
	const all = Array.from({ length: 80 }, (_, i) => ({ name: String(i), hearts: i * 7 % 13, coals: i * 5 % 11, low: i % 4 === 3 ? 2 : i % 4 === 1 ? 1 : 0 }));
	await db.batch(all.map((u, i) => add.bind(String(i).padStart(12, 'a'), u.name, u.hearts, u.coals, i % 8 === 3 ? 1 : 0, i % 8 === 7 ? 1 : 0, u.low === 1 || i % 16 === 3 ? 1 : 0)));
	const by = compare => all.map((u, n) => ({ ...u, n })).sort((a, b) => a.low - b.low || compare(a, b) || b.n - a.n).map(u => u.name);

	for (const [sort, expected] of [['', by(() => 0)], ['&sort=best', by((a, b) => b.hearts - b.coals - a.hearts + a.coals)]]) {
		const got = [];
		let next = null;

		do {
			const page = await call('GET', '/v1/uploads?q=thing' + sort + (next === null ? '' : '&before=' + next));
			got.push(...page.uploads.map(u => u.name));
			next = page.next;
			assert.ok(sort || next === null || Number.isSafeInteger(next) && next > 0, 'older versions of the mod need a number');
		} while (next !== null);

		assert.deepEqual(got, expected, sort || 'newest');
	}

	for (const before of ['x', '-1', '1.2.3', '']) {
		assert.equal((await call('GET', '/v1/uploads?before=' + before)).status, 400, before);
	}

	assert.equal((await call('GET', '/v1/uploads?sort=best&before=5')).status, 400);

	for (const order of ['place DESC, n DESC', 'place DESC, score DESC, n DESC']) {
		const place = order.includes('score') ? '(place, score, n) < (2, 3, 50)' : '(place, n) < (2, 50)';
		const plan = (await db.prepare(`EXPLAIN QUERY PLAN SELECT * FROM uploads WHERE ${place} ORDER BY ${order} LIMIT 25`).all()).results.map(r => r.detail).join();
		assert.match(plan, /SEARCH uploads USING INDEX uploads_(newest|best)/, plan);
		assert.doesNotMatch(plan, /TEMP B-TREE/);
	}
});

test('no more than so many votes and reports a day', async () => {
	const ann = await signedInPlayer('Ann', ANN), ben = await signedInPlayer('Ben', BEN);
	const { id } = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	const today = Math.floor(Date.now() / DAY);
	await db.batch([['vote', 200], ['report', 20]].map(([kind, n]) => db.prepare('INSERT INTO action_counts VALUES (?1, ?2, ?3, ?4)').bind(BEN, today, kind, n)));
	assert.equal((await call('POST', `/v1/uploads/${id}/vote`, { token: ben.token, body: { vote: 'heart' } })).code, 'enough_today');
	assert.equal((await call('POST', `/v1/uploads/${id}/report`, { token: ben.token, body: { about: 'upload', reason: 'harmful' } })).code, 'enough_today');
	assert.equal((await db.prepare('SELECT count(*) AS n FROM votes').first()).n, 0);
});

test('where the code is', async () => {
	const get = () => mf.dispatchFetch('https://' + HOST + '/source', { redirect: 'manual', headers: { 'cf-connecting-ip': '10.0.1.1' } });
	assert.equal((await get()).status, 404);
	await db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_url', 'https://code.example/service')").run();
	const answer = await get();
	assert.deepEqual([answer.status, answer.headers.get('location')], [302, 'https://code.example/service']);
	await db.prepare("INSERT OR REPLACE INTO settings VALUES ('source_url', 'javascript:alert(1)')").run();
	assert.equal((await get()).status, 404);
	await db.prepare("DELETE FROM settings WHERE name = 'source_url'").run();
});

test('which new keys are taken', async () => {
	const key = async (hash = 'SHA-1') => ({ publicKey: b64(await spki(await make(hash))) }), [a, b, c] = [await key(), await key(), await key()];
	const lists = (p, q) => ({ profilePropertyKeys: p, playerCertificateKeys: q });
	const old = lists([a], [a, b]);
	assert.deepEqual(await readKeys({ ...old, authenticationKeys: [c] }), old, 'only the two lists');
	const short = await crypto.subtle.generateKey({ ...rsa('SHA-1'), modulusLength: 1024 }, true, ['sign', 'verify']);

	for (const wrong of [null, {}, [], lists([], [a]), lists([a], undefined), lists([a], [{ publicKey: 'AAAA' }]), lists([a], [{}]), lists([a], [null]), lists(Array(11).fill(a), [a]), lists([a], [{ publicKey: b64(await spki(short)) }]), { ...old, profilePropertyKeys: 'x' }]) {
		await assert.rejects(readKeys(wrong), JSON.stringify(wrong)?.slice(0, 60));
	}

	assert.ok(same(old, old));
	assert.ok(!same(old, lists([a], [a, c])));
	assert.ok(follows(lists([a, c], [b, c]), old));
	assert.ok(!follows(lists([c], [a, b]), old));
});

test('the service gets new keys by itself, and never loses working ones', async () => {
	const usual = [mf, db], extra = { publicKey: b64(await spki(mojang.certificate)) }, extra2 = { publicKey: b64(await spki(mojang.profile)) };

	try {
		// Without the pretend keys: those in the file count. Ann's certificate is signed by a key that only comes later.
		await setUp(null);
		await db.prepare("INSERT INTO settings VALUES ('keys_url', 'https://code.example/keys.json')").run();
		const ann = await player('Ann', ANN), run = async () => (await mf.getWorker()).scheduled({ cron: '17 3 * * *' });
		const signsIn = async () => (await call('POST', '/v1/sign-in', { body: await proof(ann), from: ++ip })).status;
		const kept = async () => JSON.parse((await db.prepare("SELECT value FROM settings WHERE name = 'mojang_keys'").first())?.value ?? 'null');
		assert.equal(await signsIn(), 401);

		for (const wrong of [() => new Response('no', { status: 404 }), () => new Response('<html>'), () => Response.json({}), () => Response.json({ profilePropertyKeys: [extra2], playerCertificateKeys: [extra] }), () => Response.json({ ...KEYS, playerCertificateKeys: [] })]) {
			outside = wrong;
			await run();
			assert.equal(await kept(), null);
		}

		outside = request => {
			assert.equal(request.url, 'https://code.example/keys.json');
			return Response.json({ profilePropertyKeys: [...KEYS.profilePropertyKeys, extra2], playerCertificateKeys: [KEYS.playerCertificateKeys[1], extra] });
		};
		await run();
		assert.equal((await kept()).keys.playerCertificateKeys.length, 2);
		assert.equal(await signsIn(), 200);
		outside = () => Response.json({ profilePropertyKeys: [], playerCertificateKeys: [] });
		await run();
		assert.equal((await kept()).keys.playerCertificateKeys.length, 2);
		assert.equal(await signsIn(), 200);
	} finally {
		outside = null;
		await mf.dispose();
		[mf, db] = usual;
	}
});
