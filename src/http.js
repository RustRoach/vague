/** An answer that isn't what was asked for. The mod goes by the code and shows its own words. */
export class Refused extends Error {
	constructor(status, code, message) {
		super(message);
		this.status = status;
		this.code = code;
	}
}

export function json(body, status = 200) {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
	});
}

/** Reads a JSON object, and stops as soon as it is longer than allowed, whatever the headers say. */
export async function readObject(request, max) {
	const chunks = [];
	let size = 0;

	for await (const chunk of request.body ?? []) {
		size += chunk.length;

		if (size > max) {
			throw new Refused(413, 'too_big', 'That is too big');
		}

		chunks.push(chunk);
	}

	const all = new Uint8Array(size);
	let at = 0;

	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.length;
	}

	let value;

	try {
		value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all));
	} catch {
		throw new Refused(400, 'bad_request', 'That is not JSON');
	}

	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Refused(400, 'bad_request', 'Expected an object');
	}

	return value;
}

export async function limit(limiter, key) {
	if (!(await limiter.limit({ key })).success) {
		throw new Refused(429, 'too_fast', 'Too many requests. Wait a minute');
	}
}
