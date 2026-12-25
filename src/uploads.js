import { random } from './bytes.js';
import { namesIn } from './codes.js';
import { Refused, readObject } from './http.js';
import { usernameOf } from './mojang.js';
import { REPORTS_NEEDED } from './opinions.js';
import { badWord } from './words.js';

export const LIMITS = {
	name: 48,
	description: 500,
	mods: 40,
	/** Templates in one upload */
	templates: 30,
	/** Letters in all of an upload's templates together */
	codes: 200_000,
	/** For each account */
	perDay: 20,
	perAccount: 100
};
const PAGE = 24;
const DAY = 24 * 60 * 60 * 1000;
const CODE = /^KJST[0-9]{1,3}\.[0-9a-f]{8}\.[A-Za-z0-9_-]+$/;
const FIELDS = 'n, id, username, name, description, mods, minecraft, kubejs, mod_version, templates, created, hearts, coals, broken, reported, uploader_reported, place, score, '
	+ 'account NOT IN (SELECT account FROM exempt_accounts) AS reportable, (SELECT i.id FROM uploader_ids i WHERE i.account = uploads.account) AS uploader';
// Versions of the mod before 0.7.0 only take a number for the next page. The later the place, the higher the number.
const STEP = 2 ** 40, FIRST = 2;
// Control characters, Minecraft's color sign, and invisible ones that can hide or turn text around.
const HIDDEN = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\u00a7\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;

const bad = message => new Refused(400, 'bad_request', message);

/** Text from a player, without anything that can't be seen. */
export function clean(value, max, what) {
	if (typeof value !== 'string') {
		throw bad(what + ' is missing');
	}

	const text = value.replace(/\s+/g, ' ').replace(HIDDEN, '').normalize('NFC').trim();

	if ([...text].length > max) {
		throw bad(what + ' is too long');
	}

	return text;
}

function version(value, what) {
	if (typeof value !== 'string' || !/^[0-9A-Za-z.+_-]{1,64}$/.test(value)) {
		throw bad(what + ' is missing');
	}

	return value;
}

function readMods(list) {
	if (!Array.isArray(list) || list.length > LIMITS.mods) {
		throw bad('Too many mods');
	}

	const seen = new Map();

	for (const mod of list) {
		if (typeof mod?.id !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(mod.id)) {
			throw bad('That is not a mod ID');
		}

		seen.set(mod.id, { id: mod.id, name: clean(mod.name, 64, 'The name of a mod') || mod.id });
	}

	return [...seen.values()];
}

function readCodes(list) {
	if (!Array.isArray(list) || !list.length || list.length > LIMITS.templates) {
		throw bad('An upload holds 1 to ' + LIMITS.templates + ' templates');
	}

	// Only the outside is checked here, and the names later. The mod checks the rest, on the computer of whoever downloads.
	if (!list.every(code => typeof code === 'string' && CODE.test(code))) {
		throw bad('That is not a template code');
	}

	if (list.reduce((sum, code) => sum + code.length, 0) > LIMITS.codes) {
		throw new Refused(413, 'too_big', 'Those templates are too big');
	}

	return list;
}

const shown = row => ({
	id: row.id,
	name: row.name,
	description: row.description,
	username: row.username,
	uploader: row.uploader,
	mods: JSON.parse(row.mods),
	minecraft: row.minecraft,
	kubejs: row.kubejs,
	mod: row.mod_version,
	templates: row.templates,
	created: row.created,
	hearts: row.hearts,
	coals: row.coals,
	broken: row.broken === 1,
	reported: row.reported === 1,
	uploaderReported: row.uploader_reported === 1,
	reportable: row.reportable === 1
});

/** Where a page starts: right after this place in the order of the list. */
function readPlace(url, best) {
	const before = url.searchParams.get('before');

	if (before === null) {
		return best ? [FIRST + 1, 0, 0] : [FIRST + 1, 0];
	}

	const m = (best ? /^([012])\.(-?\d{1,9})\.(\d{1,12})$/ : /^()()(\d{1,16})$/).exec(before);

	if (!m || !Number.isSafeInteger(Number(m[3]))) {
		throw bad('That is not a page');
	}

	const n = Number(m[3]);
	return best ? [Number(m[1]), Number(m[2]), n] : [Math.max(0, FIRST - Math.floor(n / STEP)), n % STEP];
}

/**
 * The newest first, or with sort=best those with the most hearts, less the coal. What doesn't work comes after those, and what
 * was reported comes last, on all pages together. "@create" finds what needs Create, other words are looked for in the name, description and username.
 */
export async function list(url, env) {
	if (url.searchParams.has('ids')) {
		return some(url.searchParams.get('ids').split(','), env);
	}

	const words = (url.searchParams.get('q') ?? '').slice(0, 100).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
	const best = url.searchParams.get('sort') === 'best', order = best ? ['place', 'score', 'n'] : ['place', 'n'];
	const values = readPlace(url, best);
	const where = [`(${order.join(', ')}) < (${values.map((_, i) => '?' + (i + 1)).join(', ')})`];

	for (const word of words) {
		const mod = word.startsWith('@');

		if (word === '@') {
			continue;
		}

		values.push(mod ? word.slice(1) : word);
		const at = '?' + values.length;
		where.push(mod ? `instr(search_mods, ${at}) > 0` : `(instr(search, ${at}) > 0 OR instr(lower(username), ${at}) > 0)`);
	}

	const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM uploads WHERE ${where.join(' AND ')} ORDER BY ${order.map(o => o + ' DESC').join(', ')} LIMIT ${PAGE + 1}`).bind(...values).all();
	const last = results.length > PAGE ? results[PAGE - 1] : null;
	return { uploads: results.slice(0, PAGE).map(shown), next: last && (best ? [last.place, last.score, last.n].join('.') : last.n + (FIRST - last.place) * STEP) };
}

/** The uploads with these IDs, for a player's starred ones. Those that are gone are left out. */
async function some(ids, env) {
	if (ids.length > PAGE || !ids.every(id => /^[A-Za-z0-9_-]{12}$/.test(id))) {
		throw bad('That is not a list of uploads');
	}

	const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM uploads WHERE id IN (${ids.map((_, i) => '?' + (i + 1)).join(', ')}) ORDER BY place DESC, n DESC`).bind(...ids).all();
	return { uploads: results.map(shown), next: null };
}

export async function mine(account, env) {
	const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM uploads WHERE account = ?1 ORDER BY place DESC, n DESC LIMIT ${LIMITS.perAccount}`).bind(account).all();
	return { uploads: results.map(shown), next: null };
}

export async function get(id, env) {
	const row = await env.DB.prepare('SELECT u.*, c.codes, u.account NOT IN (SELECT account FROM exempt_accounts) AS reportable, (SELECT i.id FROM uploader_ids i WHERE i.account = u.account) AS uploader FROM uploads u JOIN contents c ON c.n = u.n WHERE u.id = ?1').bind(id).first();

	if (!row) {
		throw new Refused(404, 'gone', 'This upload is gone');
	}

	return { ...shown(row), codes: JSON.parse(row.codes) };
}

export async function add(request, account, env) {
	const body = await readObject(request, 300_000);
	const name = clean(body.name, LIMITS.name, 'The name');

	if (!name) {
		throw bad('The name is missing');
	}

	const description = clean(body.description ?? '', LIMITS.description, 'The description');
	const mods = readMods(body.mods), codes = readCodes(body.templates);
	const minecraft = version(body.minecraft, 'The Minecraft version'), kubejs = version(body.kubejs, 'The KubeJS version'), mod = version(body.mod, "The mod's version");
	const names = await namesIn(codes);

	if (names === 'too_big') {
		throw new Refused(413, 'too_big', 'Those templates are too big');
	} else if (!names) {
		throw bad('That is not a template code');
	} else if ([name, description, ...names].some(badWord)) {
		// Older versions of the mod don't know this answer, and would tell the player to try again later.
		throw new Refused(400, /^0\.[0-7]\./.test(mod) ? 'bad_request' : 'words', "A name or description has a word that isn't allowed");
	}

	const username = await usernameOf(env, account, body.profile?.value, body.profile?.signature);

	if (!username) {
		throw new Refused(401, 'not_proven', "The username couldn't be proven");
	}

	const day = Math.floor(Date.now() / DAY);
	const { total } = await env.DB.prepare('SELECT count(*) AS total FROM uploads WHERE account = ?1').bind(account).first();

	if (total >= LIMITS.perAccount) {
		throw new Refused(429, 'too_many', 'You have ' + LIMITS.perAccount + ' uploads. Remove one first');
	}

	// Counted before the upload, and in one step, so that many at once can't slip past.
	const count = await env.DB.prepare('INSERT INTO upload_counts (account, day, uploads) VALUES (?1, ?2, 1) ON CONFLICT (account, day) DO UPDATE SET uploads = uploads + 1 WHERE uploads < ?3')
		.bind(account, day, LIMITS.perDay).run();

	if (count.meta.changes !== 1) {
		throw new Refused(429, 'too_many_today', 'That was your last upload for today');
	}

	const id = random(9);
	await env.DB.batch([
		env.DB.prepare('INSERT OR IGNORE INTO uploader_ids (account, id) VALUES (?1, ?2)').bind(account, random(9)),
		env.DB.prepare('INSERT INTO uploads (id, account, username, name, description, mods, minecraft, kubejs, mod_version, templates, created, search, search_mods, uploader_reported) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, (SELECT count(*) >= ?14 FROM uploader_reports WHERE uploader = ?2) AND ?2 NOT IN (SELECT account FROM exempt_accounts))')
			.bind(id, account, username, name, description, JSON.stringify(mods), minecraft, kubejs, mod, codes.length, Date.now(), (name + '\n' + description).toLowerCase(), mods.map(m => m.id + '\n' + m.name).join('\n').toLowerCase(), REPORTS_NEEDED),
		env.DB.prepare('INSERT INTO contents (n, codes) SELECT n, ?2 FROM uploads WHERE id = ?1').bind(id, JSON.stringify(codes)),
		// Somebody who changed their name goes by the new one everywhere.
		env.DB.prepare('UPDATE uploads SET username = ?2 WHERE account = ?1 AND username <> ?2').bind(account, username),
		env.DB.prepare('DELETE FROM upload_counts WHERE day < ?1').bind(day)
	]);
	return { id, username };
}

/** Deletes an upload with everything in it. Only for the account that made it: for anybody else it doesn't exist. */
export async function remove(id, account, env) {
	const own = '(SELECT n FROM uploads WHERE id = ?1 AND account = ?2)';
	const answers = await env.DB.batch([
		...['contents', 'votes', 'upload_reports', 'broken_reports'].map(table => env.DB.prepare(`DELETE FROM ${table} WHERE n = ${own}`).bind(id, account)),
		env.DB.prepare('DELETE FROM uploads WHERE id = ?1 AND account = ?2').bind(id, account)
	]);

	if (answers.at(-1).meta.changes !== 1) {
		throw new Refused(404, 'gone', 'This upload is gone');
	}

	return {};
}
