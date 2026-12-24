export function fromBase64(text, max) {
	if (typeof text !== 'string' || text.length > max || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
		return null;
	}

	try {
		return Uint8Array.from(atob(text), c => c.charCodeAt(0));
	} catch {
		return null;
	}
}

export function toBase64Url(bytes) {
	return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export const utf8 = text => new TextEncoder().encode(text);

export async function sha256(text) {
	return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text))));
}

export const random = bytes => toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
