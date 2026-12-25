// Words that no name or description may have. The mod has the same lists, so that players hear about it before they upload.

/** Anywhere in a word. */
const ROOTS = 'fuck shit cunt nigger nigga faggot bitch whore asshole arsehole motherf penis vagina hentai dildo blowjob handjob jizz cocksuck dickhead wanker wanking bollock '
	+ 'arschloch hurensohn scheiss fotze wichser kurwa klootzak pendejo vaffanculo stronzo caralho encule connard salope putain puttana kaffir пизд бляд ебан ебат мудак нахуй';
/** Only as a whole word, or with an s after it. */
const WHOLE = 'ass arse asses asshat slut slutty dumbass smartass cock dick cum cumming cumshot tits titties boob booby boobies pussy pussies twat wank piss pissed pissing crap crappy anal rape raped raping rapist porn porno pornhub pornography milf fap fuk fuking fukin fck fcking '
	+ 'fag fagot kike spic gook tranny retard retarded paki wetback nigg puta puto mierda cabron joder merde cazzo cazzi chuj porra buceta kut poes kak fok fokken kaffer сука бля хуй хуи';
/** Harmless words that have one of the roots in them. */
const FINE = 'shitake ashitaba yoshit matsushit kushit mishit scunthorpe niggard snigger';

const list = words => words.split(' ');
const roots = list(ROOTS), whole = new Set(list(WHOLE)), fine = list(FINE);
/** Letters of other alphabets that look like one of ours. They only count as ours in a word that also has one of ours. */
const TWINS = new Map(['аa', 'вb', 'сc', 'еe', 'нh', 'іi', 'јj', 'кk', 'мm', 'оo', 'рp', 'ѕs', 'тt', 'уy', 'хx', 'αa', 'βb', 'εe', 'ιi', 'κk', 'νv', 'οo', 'ρp', 'τt', 'υu', 'χx', 'ıi', 'øo', 'łl'].map(s => [s[0], s[1]]));
const DIGITS = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };
/** "f*ck" and the like. */
const STARS = /(?<!\p{L})(?:f[*#]+c?k|sh[*#]+t|b[*#]+tch|c[*#]+nt)/u;

function isBad(word) {
	// "fuuuck", and words with only their doubles left.
	const forms = [word, word.replace(/(.)\1{2,}/gu, '$1$1'), word.replace(/(.)\1+/gu, '$1')];
	return forms.some(form => {
		const rest = fine.reduce((s, w) => s.replaceAll(w, ' '), form);
		return whole.has(form) || form.endsWith('s') && whole.has(form.slice(0, -1)) || roots.some(root => rest.includes(root));
	});
}

/** The first word that isn't allowed, or null. A letter at a time counts as a word too: "s h i t". */
function find(words) {
	let single = '';

	for (const word of [...words, '']) {
		if ([...word].length === 1) {
			single += word;
			continue;
		}

		if (single.length > 2 && isBad(single)) {
			return single;
		} else if (word && isBad(word)) {
			return word;
		}

		single = '';
	}

	return null;
}

/** Looks through a name or description. Returns the word that isn't allowed, as it was read, or null. */
export function badWord(text) {
	const plain = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ß', 'ss');
	const twins = w => /[a-z]/.test(w) ? [...w].map(c => TWINS.get(c) ?? c).join('') : w;
	const letters = plain.split(/[^\p{L}]+/u), words = plain.split(/[^\p{L}\p{N}@$]+/u).map(twins);
	// Not in a number with a unit, like "45s".
	const swap = one => words.map(w => /[a-z]/.test(w) && !/^[\d$]+.?$/.test(w) ? w.replace(/[013457@$]/g, d => d === '1' ? one : DIGITS[d]) : w);
	return STARS.exec(plain)?.[0] ?? find(letters) ?? find(letters.map(twins)) ?? find(swap('i')) ?? find(swap('l'));
}
