import { Refused, readObject } from './http.js';

/** So many different accounts have to report an upload or an uploader before others see it. */
export const REPORTS_NEEDED = 3;
export const REASONS = ['harmful', 'stolen', 'offensive', 'misleading'];
/** About an upload only. It gets another sign, and stands above what was reported for the reasons above. */
const BROKEN = 'broken';
const PER_DAY = { vote: 200, report: 20 };
const DAY = 24 * 60 * 60 * 1000;

/** The upload that somebody has an opinion about. Nobody has one about their own. */
async function find(id, account, env) {
	const row = await env.DB.prepare('SELECT n, account AS uploader, account IN (SELECT account FROM exempt_accounts) AS exempt FROM uploads WHERE id = ?1').bind(id).first();

	if (!row) {
		throw new Refused(404, 'gone', 'This upload is gone');
	} else if (row.uploader === account) {
		throw new Refused(403, 'own', 'This is your own upload');
	}

	return row;
}

/** Counted before anything happens, and in one step, so that many at once can't slip past. */
async function count(kind, account, env) {
	const counted = await env.DB.prepare('INSERT INTO action_counts (account, day, kind, actions) VALUES (?1, ?2, ?3, 1) ON CONFLICT (account, day, kind) DO UPDATE SET actions = actions + 1 WHERE actions < ?4')
		.bind(account, Math.floor(Date.now() / DAY), kind, PER_DAY[kind]).run();

	if (counted.meta.changes !== 1) {
		throw new Refused(429, 'enough_today', 'That was the last one for today');
	}
}

/** A heart, coal, or null to take the vote back. A new vote takes the place of the old one. */
export async function vote(id, request, account, env) {
	const { vote } = await readObject(request, 200);

	if (vote !== 'heart' && vote !== 'coal' && vote !== null) {
		throw new Refused(400, 'bad_request', 'A vote is a heart or coal');
	}

	const { n } = await find(id, account, env);
	await count('vote', account, env);
	const value = vote === 'heart' ? 1 : vote === 'coal' ? -1 : 0;
	const had = v => `EXISTS (SELECT 1 FROM votes WHERE n = ?1 AND account = ?2 AND vote = ${v})`;
	// One transaction, so the counts always fit the votes.
	const [, , { results }] = await env.DB.batch([
		env.DB.prepare(`UPDATE uploads SET hearts = hearts + (?3 = 1) - ${had(1)}, coals = coals + (?3 = -1) - ${had(-1)} WHERE n = ?1`).bind(n, account, value),
		value
			? env.DB.prepare('INSERT INTO votes (n, account, vote) SELECT n, ?2, ?3 FROM uploads WHERE n = ?1 ON CONFLICT (n, account) DO UPDATE SET vote = excluded.vote').bind(n, account, value)
			: env.DB.prepare('DELETE FROM votes WHERE n = ?1 AND account = ?2').bind(n, account),
		env.DB.prepare('SELECT hearts, coals FROM uploads WHERE n = ?1').bind(n)
	]);

	if (!results.length) {
		throw new Refused(404, 'gone', 'This upload is gone');
	}

	return { ...results[0], vote };
}

/** Reports an upload or whoever uploaded it. The answer doesn't say how many others did. */
export async function report(id, request, account, env) {
	const { about, reason } = await readObject(request, 200);

	if (about !== 'upload' && about !== 'uploader' || !REASONS.includes(reason) && !(reason === BROKEN && about === 'upload')) {
		throw new Refused(400, 'bad_request', 'That is not a report');
	}

	const { n, uploader, exempt } = await find(id, account, env);

	if (exempt) {
		throw new Refused(403, 'exempt', "This uploader can't be reported");
	}

	await count('report', account, env);
	await env.DB.batch(reason === BROKEN ? [
		env.DB.prepare('INSERT OR IGNORE INTO broken_reports (n, account, created) SELECT n, ?2, ?3 FROM uploads WHERE n = ?1').bind(n, account, Date.now()),
		env.DB.prepare('UPDATE uploads SET broken = 1 WHERE n = ?1 AND broken = 0 AND (SELECT count(*) FROM broken_reports WHERE n = ?1) >= ?2').bind(n, REPORTS_NEEDED)
	] : about === 'upload' ? [
		env.DB.prepare('INSERT INTO upload_reports (n, account, reason, created) SELECT n, ?2, ?3, ?4 FROM uploads WHERE n = ?1 ON CONFLICT (n, account) DO UPDATE SET reason = excluded.reason').bind(n, account, reason, Date.now()),
		env.DB.prepare('UPDATE uploads SET reported = 1 WHERE n = ?1 AND reported = 0 AND (SELECT count(*) FROM upload_reports WHERE n = ?1) >= ?2').bind(n, REPORTS_NEEDED)
	] : [
		env.DB.prepare('INSERT INTO uploader_reports (uploader, account, reason, created) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (uploader, account) DO UPDATE SET reason = excluded.reason').bind(uploader, account, reason, Date.now()),
		env.DB.prepare('UPDATE uploads SET uploader_reported = 1 WHERE account = ?1 AND uploader_reported = 0 AND (SELECT count(*) FROM uploader_reports WHERE uploader = ?1) >= ?2').bind(uploader, REPORTS_NEEDED)
	]);
	return {};
}
