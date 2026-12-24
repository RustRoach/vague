import { Refused, json, limit } from './http.js';
import { refreshKeys } from './mojang.js';
import { cleanUp, makeChallenge, signIn, signedIn } from './signin.js';
import { add, get, list, mine, remove } from './uploads.js';

/** For the mod to see whether an address is a sharing service, and which version of these requests it knows. */
const ABOUT = { service: 'kubejs-templates', api: 1 };

async function answer(request, env) {
	const url = new URL(request.url);
	const visitor = request.headers.get('cf-connecting-ip') ?? '';
	const what = request.method + ' ' + url.pathname;
	const one = /^\/v1\/uploads\/([A-Za-z0-9_-]{12})$/.exec(url.pathname);

	if (request.method === 'GET') {
		await limit(env.READ_LIMIT, visitor);
	}

	if (what === 'GET /') {
		return new Response('This is a sharing service for the Minecraft mod KubeJS Templates. Open the mod in the game to use it.\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } });
	} else if (what === 'GET /v1') {
		return json(ABOUT);
	} else if (what === 'GET /v1/uploads') {
		return json(await list(url, env));
	} else if (what === 'GET /v1/challenge') {
		return json({ challenge: await makeChallenge(env) });
	} else if (what === 'POST /v1/sign-in') {
		await limit(env.SIGN_IN_LIMIT, visitor);
		return json(await signIn(request, env));
	} else if (what === 'GET /v1/mine') {
		return json(await mine(await signedIn(request, env), env));
	} else if (what === 'POST /v1/uploads') {
		await limit(env.WRITE_LIMIT, visitor);
		const account = await signedIn(request, env);
		await limit(env.WRITE_LIMIT, account);
		return json(await add(request, account, env), 201);
	} else if (one && request.method === 'GET') {
		return json(await get(one[1], env));
	} else if (one && request.method === 'DELETE') {
		await limit(env.WRITE_LIMIT, visitor);
		return json(await remove(one[1], await signedIn(request, env), env));
	}

	throw new Refused(404, 'unknown', 'There is nothing here');
}

export default {
	async fetch(request, env) {
		try {
			return await answer(request, env);
		} catch (error) {
			if (error instanceof Refused) {
				return json({ code: error.code, error: error.message }, error.status);
			}

			// Goes to the live log only, which nobody sees unless they open it. Nothing about the visitor is in it.
			console.error(error.message);
			return json({ code: 'broken', error: 'Something went wrong. Try again later' }, 500);
		}
	},

	/** Once a day, see "triggers" in wrangler.jsonc. */
	async scheduled(controller, env) {
		await cleanUp(env);
		await refreshKeys(env);
	}
};
