/** Values that belong to one running service and not to its code. They are in the database, see the README. */
export async function setting(env, name) {
	return (await env.DB.prepare('SELECT value FROM settings WHERE name = ?1').bind(name).first())?.value ?? null;
}

/** An address from the settings, or null when there is none that can be used. */
export async function address(env, name) {
	const value = await setting(env, name);
	return value && URL.canParse(value) && new URL(value).protocol === 'https:' ? value : null;
}
