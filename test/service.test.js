import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { Miniflare, Response, convertV4MiniflareOptions } from 'miniflare';

/** The service in Cloudflare's own runtime, with a pretend Mojang that has its own keys. */
const HOST = 'sharing.example', DAY = 24 * 60 * 60 * 1000;
const rsa = hash => ({ name: 'RSASSA-PKCS1-v1_5', hash, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) });
const make = hash => crypto.subtle.generateKey(rsa(hash), true, ['sign', 'verify']);
const b64 = bytes => Buffer.from(bytes).toString('base64');
const spki = async pair => new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
const sign = async (pair, data) => b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, typeof data === 'string' ? new TextEncoder().encode(data) : data));
const CODE = 'KJST1.0a1b2c3d.abc_DEF-123';
let mf, db, mojang, mojangDown = false, mojangAsked = 0, ip = 0;

async function start() {
	return new Miniflare(convertV4MiniflareOptions({
		modulesRoot: 'src',
		modules: ['index.js', ...readdirSync('src').filter(f => f !== 'index.js')].map(f => ({ type: 'ESModule', path: 'src/' + f, contents: readFileSync('src/' + f, 'utf8') })),
		compatibilityDate: '2026-12-01',
		d1Databases: { DB: 'test' },
		ratelimits: { READ_LIMIT: { namespace_id: '1', simple: { limit: 120, period: 60 } }, SIGN_IN_LIMIT: { namespace_id: '2', simple: { limit: 10, period: 60 } }, WRITE_LIMIT: { namespace_id: '3', simple: { limit: 10, period: 60 } } },
		async outboundService(request) {
			mojangAsked++;

			if (mojangDown || request.url !== 'https://api.minecraftservices.com/publickeys') {
				return new Response('no', { status: 403 });
			}

			const list = async pair => [{ publicKey: b64(await spki(pair)) }];
			return Response.json({ profilePropertyKeys: await list(mojang.profile), playerCertificateKeys: await list(mojang.certificate) });
		}
	}));
}

async function setUp() {
	mf = await start();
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
	await setUp();
});
after(() => mf.dispose());
// Other accounts in every test, because the limits for each account go on from one to the next.
let ANN, BEN;
beforeEach(async () => {
	ANN = randomBytes(16).toString('hex');
	BEN = randomBytes(16).toString('hex');
	mojangDown = false;
	ip++;
	await db.batch(['contents', 'uploads', 'upload_counts', 'sessions', 'used_challenges'].map(t => db.prepare('DELETE FROM ' + t)));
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
	const made = await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann, { templates: [CODE, CODE + 'x'] }) });
	assert.equal(made.status, 201);
	assert.equal(made.username, 'Ann_1');
	const { uploads, next } = await call('GET', '/v1/uploads');
	assert.equal(next, null);
	assert.equal(uploads.length, 1);
	const { created, ...rest } = uploads[0];
	assert.ok(Math.abs(created - Date.now()) < 10_000);
	assert.deepEqual(rest, { id: made.id, name: 'Brass things', description: 'Three recipes', username: 'Ann_1', mods: [{ id: 'create', name: 'Create' }, { id: 'kubejs_create', name: 'KubeJS Create' }], minecraft: '1.21.1', kubejs: '2101.7.2-build.382', mod: '0.5.0', templates: 2 });
	assert.ok(!JSON.stringify(uploads).includes(ANN), 'the account ID stays inside');
	assert.deepEqual((await call('GET', '/v1/uploads/' + made.id)).codes, [CODE, CODE + 'x']);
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
		{ mods: Array.from({ length: 41 }, (_, i) => ({ id: 'mod' + i, name: 'x' })) }, { templates: [] }, { templates: ['hello'] }, { templates: [CODE + ' <b>'] }, { templates: Array(31).fill(CODE) },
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

test('when Mojang changes its keys or is away', async () => {
	const usual = [mf, db, mojang];
	const stored = async (age, keys) => db.prepare("INSERT INTO settings (name, value) VALUES ('mojang_keys', ?1)")
		.bind(JSON.stringify({ profile: [b64(await spki(keys.profile))], certificate: [b64(await spki(keys.certificate))], fetched: Date.now() - age })).run();

	const with_ = async what => {
		await setUp();

		try {
			await what();
		} finally {
			await mf.dispose();
		}
	};

	try {
		mojang = { profile: await make('SHA-1'), certificate: await make('SHA-1') };
		await with_(async () => {
			await stored(20 * 60 * 1000, usual[2]);
			await signedInPlayer('Ann', ANN);
			assert.equal((await db.prepare("SELECT value FROM settings WHERE name = 'mojang_keys'").first()).value.includes(b64(await spki(mojang.certificate))), true, 'the new keys are kept');
		});
		mojangDown = true;
		await with_(async () => {
			await stored(3 * DAY, mojang);
			await signedInPlayer('Ann', ANN);
			mojangAsked = 0;
			await signedInPlayer('Ben', BEN);
			assert.equal(mojangAsked, 0, "doesn't ask again at once");
		});
		await with_(async () => {
			const answer = await call('POST', '/v1/sign-in', { body: await proof(await player('Ann', ANN)) });
			assert.deepEqual([answer.status, answer.code], [500, 'broken'], 'without any keys nobody gets in');
		});
	} finally {
		[mf, db, mojang] = usual;
	}
});

test('the daily clean-up', async () => {
	const ann = await signedInPlayer('Ann', ANN);
	await call('POST', '/v1/uploads', { token: ann.token, body: await upload(ann) });
	await db.batch([
		db.prepare("INSERT INTO sessions VALUES ('old', 'x', 1)"), db.prepare("INSERT INTO used_challenges VALUES ('old', 1)"), db.prepare("INSERT INTO upload_counts VALUES ('x', 1, 5)")
	]);
	await (await mf.getWorker()).scheduled({ cron: '17 3 * * *' });
	const count = async table => (await db.prepare('SELECT count(*) AS n FROM ' + table).first()).n;
	assert.deepEqual([await count('sessions'), await count('used_challenges'), await count('upload_counts'), await count('uploads')], [1, 1, 1, 1]);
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
