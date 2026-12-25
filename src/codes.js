import { fromBase64 } from './bytes.js';

/** Letters in all of an upload's templates together, unpacked. */
const MOST = 4_000_000;

/** Unpacks a share code: "KJST1.checksum.data", where the data is deflated JSON. Stops when more than this many bytes come out. */
async function unpack(code, most) {
	const data = code.slice(code.lastIndexOf('.') + 1).replaceAll('-', '+').replaceAll('_', '/');
	const bytes = fromBase64(data + '='.repeat(-data.length & 3), data.length + 3);

	if (!bytes) {
		return null;
	}

	const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader(), chunks = [];
	let size = 0;

	for (;;) {
		const { done, value } = await reader.read();

		if (done) {
			return { text: await new Blob(chunks).text(), size };
		}

		chunks.push(value);
		size += value.length;

		if (size > most) {
			await reader.cancel();
			return { size };
		}
	}
}

/**
 * The names and descriptions of the templates in share codes, for the word check. Nothing else in them is looked at: the
 * mod does that, on the computer of whoever downloads. Returns null when a code can't be read, or "too_big".
 */
export async function namesIn(codes) {
	const names = [];
	let left = MOST;

	for (const code of codes) {
		try {
			const { text, size } = await unpack(code, left);
			left -= size;

			if (left < 0) {
				return 'too_big';
			}

			const { name, description = '' } = JSON.parse(text);

			if (typeof name !== 'string' || typeof description !== 'string') {
				return null;
			}

			names.push(name, description);
		} catch {
			return null;
		}
	}

	return names;
}
