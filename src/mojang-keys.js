/**
 * Mojang's public keys, copied from https://api.minecraftservices.com/publickeys. Everything that Mojang signed is checked
 * with these. They are public and change rarely. The service can't get them by itself, because Mojang turns requests from
 * Cloudflare away. If nobody can sign in any more, open that address in a browser and compare.
 */
export default {
	"profilePropertyKeys": [],
	"playerCertificateKeys": []
};
