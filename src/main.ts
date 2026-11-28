import { DupinError, exec, files } from 'dupin';
import type { Action, ActionEffect, Actions, CatalogueItem, ItemsContext, ItemsResult, Json, Metadata } from 'dupin';

// The `bib` scope is the .bib file Better BibTeX keeps exported, such as references.bib.
const SCOPE = 'bib';
const READ_LIMIT = 2 * 1024 * 1024;
// One answer may carry 500 items and 1 MiB of text; stop a part short of both.
const PART_ITEMS = 500;
const PART_BYTES = 900 * 1024;
const MAX_ENTRY_BYTES = 16 * 1024;
const CONSENT_CODES = new Set(['needs-consent', 'denied', 'revoked', 'os-denied', 'disabled']);

interface Entry {
	type: string;
	key: string;
	fields: Record<string, string>;
	source: string;
}

interface Attachment {
	open?: string;
	path?: string;
}

/**
 * The library, a part at a time: the cursor is the offset of the next entry. Each part reads
 * the file again, so a part never mixes two exports.
 */
export async function items(ctx: ItemsContext): Promise<ItemsResult> {
	const found = await library();
	// Until the file can be read, one row says how to choose it, and Dupin asks again soon.
	if (typeof found === 'string') return { items: [setup(found)], ttl: 5 };
	const entries = sorted(found, String(ctx.preferences.order));
	const first = ctx.reason !== 'more';
	let offset = first ? 0 : Number(ctx.cursor) || 0;

	const part: CatalogueItem[] = [];
	let bytes = 0;
	for (; offset < entries.length; offset++) {
		const item = row(entries[offset], ctx);
		const size = utf8Length(JSON.stringify(item));
		if (part.length === PART_ITEMS || bytes + size > PART_BYTES) {
			return answer(part, first, { more: true, cursor: String(offset) });
		}
		part.push(item);
		bytes += size;
	}
	return answer(part, first, { ttl: 120 });
}

/** The first part replaces the catalogue; each later part adds to the ones before it. */
function answer(part: CatalogueItem[], first: boolean, rest: { more?: boolean; cursor?: string; ttl?: number }): ItemsResult {
	return first ? { items: part, ...rest } : { type: 'update', append: part, ...rest };
}

export const actions: Actions = {
	async openPdf(data: Json, ctx) {
		const { key } = data as { key: string };
		const found = await attachments(key);
		if (typeof found === 'string') return toast(found);
		const pdf = found.find((file) => /\.pdf$/i.test(file.path ?? '')) ?? found[0];
		if (!pdf) return toast(`${key} has no attachment in Zotero`);
		const inZotero = ctx.preferences.pdfIn === 'Zotero' && pdf.open?.startsWith('zotero://');
		const result = inZotero
			? await exec.run('open-zotero', { link: pdf.open!.slice('zotero://'.length) })
			: pdf.path
				? await exec.run('open-pdf', { path: pdf.path })
				: null;
		if (!result) return toast(`${key}'s attachment has no file`);
		return result.code === 0 ? { type: 'hide' } : toast(`Couldn't open the PDF (open exited ${result.code ?? 'by a signal'})`);
	},
	async showInZotero(data: Json) {
		const { key } = data as { key: string };
		const result = await exec.run('open-zotero', { link: `select/items/@${key}` });
		return result.code === 0 ? { type: 'hide' } : toast(`Couldn't open Zotero (open exited ${result.code ?? 'by a signal'})`);
	},
};

/** The entries of the chosen .bib file, or the error code that keeps it from being read. */
async function library(): Promise<Entry[] | string> {
	try {
		return parseBib((await files.read(SCOPE, '', { limit: READ_LIMIT })).text);
	} catch (error) {
		return error instanceof DupinError ? error.code : 'failed';
	}
}

function setup(code: string): CatalogueItem {
	const choose = code === 'needs-consent' || code === 'disabled';
	return {
		id: 'setup',
		title: choose ? 'Choose your Better BibTeX .bib file' : CONSENT_CODES.has(code) ? 'Zotero can’t read your .bib file' : 'Couldn’t read your .bib file',
		subtitle: CONSENT_CODES.has(code)
			? 'Settings → Extensions → Zotero → Allow next to “files:bib”, then pick the file'
			: 'Check that the file Better BibTeX exports is still there, or pick it again in Settings → Extensions → Zotero',
		icon: 'sf:gearshape',
	};
}

/** Better BibTeX's attachments for a citekey, or what went wrong. Zotero must be running. */
async function attachments(key: string): Promise<Attachment[] | string> {
	const request = JSON.stringify({ jsonrpc: '2.0', method: 'item.attachments', params: [key], id: 1 });
	const result = await exec.run('attachments', { request });
	if (result.code === 7 || result.code === 28) return 'Zotero isn’t running, or Better BibTeX doesn’t answer';
	if (result.code !== 0) return `Couldn't ask Zotero (curl exited ${result.code ?? 'by a signal'})`;
	try {
		const reply = JSON.parse(result.stdout ?? '');
		if (reply.error) return `Zotero: ${oneLine(String(reply.error.message ?? 'error'))}`;
		return Array.isArray(reply.result) ? reply.result : [];
	} catch {
		return 'Zotero answered something unexpected';
	}
}

function sorted(entries: Entry[], order: string): Entry[] {
	const year = (entry: Entry) => Number(/\d{4}/.exec(entry.fields.year ?? entry.fields.date ?? '')?.[0] ?? 0);
	const author = (entry: Entry) => (names(entry.fields.author ?? entry.fields.editor ?? '')[0]?.last ?? '').toLowerCase();
	const compare: Record<string, (a: Entry, b: Entry) => number> = {
		'Oldest first': (a, b) => year(a) - year(b) || a.key.localeCompare(b.key),
		Author: (a, b) => author(a).localeCompare(author(b)) || year(a) - year(b),
	};
	return [...entries].sort(compare[order] ?? ((a, b) => year(b) - year(a) || a.key.localeCompare(b.key)));
}

function row(entry: Entry, ctx: ItemsContext): CatalogueItem {
	const f = entry.fields;
	const title = latexToText(f.title ?? '') || entry.key;
	const people = names(f.author ?? f.editor ?? '');
	const year = /\d{4}/.exec(f.year ?? f.date ?? '')?.[0];
	const venue = latexToText(f.journal ?? f.booktitle ?? f.institution ?? f.series ?? f.publisher ?? f.eprinttype ?? f.archiveprefix ?? '');
	const citation = String(ctx.preferences.command ?? '\\cite{key}').replace('key', entry.key);

	const paste: Action[] = [
		{ title: `Paste ${clip(citation, 480)}`, paste: citation },
		{ title: 'Paste Citekey', paste: entry.key },
	];
	const pdfFirst = ctx.preferences.enter === 'Open PDF';
	// ⌘Enter opens the PDF unless Enter already does.
	const pdf: Action = { title: 'Open PDF', run: 'openPdf', data: { key: entry.key }, ...(pdfFirst ? {} : { alternate: true }) };
	const first = ctx.preferences.enter === 'Paste citekey' ? [paste[1], paste[0]] : pdfFirst ? [pdf, ...paste] : paste;
	const actions: Action[] = [
		...first,
		...(first.includes(pdf) ? [] : [pdf]),
		{ title: 'Show in Zotero', run: 'showInZotero', data: { key: entry.key } },
		{ title: `Copy ${clip(citation, 480)}`, copy: citation },
		...(utf8Length(entry.source) <= MAX_ENTRY_BYTES ? [{ title: 'Copy BibTeX Entry', copy: entry.source }] : []),
	];

	return {
		id: clip(entry.key, 128),
		title: clip(title, 512),
		subtitle: clip([byline(people), year, venue].filter(Boolean).join(' · '), 512),
		icon: entry.type === 'book' ? 'sf:book.closed' : 'sf:doc.text',
		aliases: [clip(entry.key, 64)],
		matchText: clip(
			withAscii(
				[
					entry.key,
					...people.map((person) => `${person.first} ${person.last}`),
					year,
					venue,
					latexToText(f.shorttitle ?? ''),
					latexToText(f.keywords ?? ''),
				]
					.filter(Boolean)
					.join(' '),
			),
			8 * 1024,
		),
		accessories: [{ text: clip(entry.key, 64) }],
		detail: { metadata: metadata(entry, people, year, venue) },
		actions,
	};
}

function metadata(entry: Entry, people: Name[], year: string | undefined, venue: string): Metadata[] {
	const f = entry.fields;
	const where = [
		f.volume && `vol. ${latexToText(f.volume)}`,
		f.number && `no. ${latexToText(f.number)}`,
		f.pages && `pp. ${latexToText(f.pages)}`,
	]
		.filter(Boolean)
		.join(', ');
	const rows: [string, string | undefined][] = [
		[f.author ? 'Authors' : 'Editors', people.map((person) => [person.first, person.last].filter(Boolean).join(' ')).join('; ')],
		['Year', year],
		['In', venue],
		['Volume', where],
		['Type', entry.type],
		['Citekey', entry.key],
		['Tags', latexToText(f.keywords ?? '')],
	];
	return rows
		.filter((pair): pair is [string, string] => Boolean(pair[1]))
		.map(([label, text]) => ({ label, text: clip(oneLine(text), 512) }));
}

interface Name {
	first: string;
	last: string;
}

/** BibTeX's `and`-separated names, each as `Last, First`, `First Last` or a braced `{Organization}`. */
function names(field: string): Name[] {
	return splitTopLevel(field, /\s+and\s+/i)
		.map((name) => name.trim())
		.filter(Boolean)
		.map((name) => {
			if (/^\{.*\}$/.test(name) && depthAt(name, name.length - 1) === 1) {
				return { first: '', last: latexToText(name) };
			}
			const parts = splitTopLevel(name, /\s*,\s*/);
			if (parts.length > 1) return { first: latexToText(parts.slice(1).join(' ')), last: latexToText(parts[0]) };
			const words = splitTopLevel(name, /\s+/);
			return { first: latexToText(words.slice(0, -1).join(' ')), last: latexToText(words.at(-1) ?? '') };
		});
}

function byline(people: Name[]): string {
	const last = people.map((person) => person.last).filter(Boolean);
	if (last.length <= 2) return last.join(' & ');
	if (last.length === 3) return `${last[0]}, ${last[1]} & ${last[2]}`;
	return `${last[0]} et al.`;
}

/** Splits at matches of `separator` outside braces. */
function splitTopLevel(text: string, separator: RegExp): string[] {
	const parts: string[] = [];
	const global = new RegExp(separator.source, separator.flags.includes('g') ? separator.flags : `${separator.flags}g`);
	let start = 0;
	for (const match of text.matchAll(global)) {
		if (match.index === undefined || depthAt(text, match.index) !== 0) continue;
		parts.push(text.slice(start, match.index));
		start = match.index + match[0].length;
	}
	parts.push(text.slice(start));
	return parts;
}

/** How many braces are open just before `index`. */
function depthAt(text: string, index: number): number {
	let depth = 0;
	for (let i = 0; i < index; i++) {
		if (text[i] === '\\') i++;
		else if (text[i] === '{') depth++;
		else if (text[i] === '}') depth = Math.max(0, depth - 1);
	}
	return depth;
}

/** The entries of a .bib file, with `@string` names filled in; `@preamble`, `@comment` and unfinished entries are skipped. */
function parseBib(text: string): Entry[] {
	const entries: Entry[] = [];
	const seen = new Set<string>();
	const macros: Record<string, string> = {};
	const start = /@([A-Za-z]+)\s*[{(]/g;
	let match: RegExpExecArray | null;
	while ((match = start.exec(text))) {
		const type = match[1].toLowerCase();
		const open = start.lastIndex - 1;
		const end = closing(text, open);
		if (end < 0) break;
		start.lastIndex = end + 1;
		const body = text.slice(open + 1, end);
		if (type === 'string') Object.assign(macros, parseFields(body, macros));
		if (type === 'string' || type === 'preamble' || type === 'comment') continue;
		const comma = body.indexOf(',');
		const key = (comma < 0 ? body : body.slice(0, comma)).trim();
		if (!key || /\s/.test(key) || seen.has(key)) continue;
		seen.add(key);
		entries.push({ type, key, fields: comma < 0 ? {} : parseFields(body.slice(comma + 1), macros), source: text.slice(match.index, end + 1) });
	}
	return entries;
}

/** The index of the brace that closes the one at `open`, or of the `)` that closes a `(`, or -1. */
function closing(text: string, open: number): number {
	const paren = text[open] === '(';
	let depth = 0;
	for (let i = paren ? open + 1 : open; i < text.length; i++) {
		const char = text[i];
		if (char === '\\') i++;
		else if (char === '{') depth++;
		else if (char === '}') {
			depth--;
			if (depth < 0) return -1;
			if (!paren && depth === 0) return i;
		} else if (paren && char === ')' && depth === 0) return i;
	}
	return -1;
}

function parseFields(body: string, macros: Record<string, string>): Record<string, string> {
	const fields: Record<string, string> = {};
	let i = 0;
	while (i < body.length) {
		const name = /\s*,?\s*([A-Za-z][\w:-]*)\s*=\s*/y;
		name.lastIndex = i;
		const found = name.exec(body);
		if (!found) break;
		i = name.lastIndex;
		let value = '';
		// A value is pieces joined by `#`: {braced}, "quoted", or a number or @string name.
		for (;;) {
			if (body[i] === '{') {
				const end = closing(body, i);
				if (end < 0) return fields;
				value += body.slice(i + 1, end);
				i = end + 1;
			} else if (body[i] === '"') {
				let j = i + 1;
				for (let depth = 0; j < body.length; j++) {
					if (body[j] === '\\') j++;
					else if (body[j] === '{') depth++;
					else if (body[j] === '}') depth--;
					else if (body[j] === '"' && depth === 0) break;
				}
				value += body.slice(i + 1, j);
				i = j + 1;
			} else {
				const bare = /[^\s,#}]+/y;
				bare.lastIndex = i;
				const word = bare.exec(body)?.[0] ?? '';
				value += macros[word.toLowerCase()] ?? word;
				i += word.length;
			}
			const more = /\s*#\s*/y;
			more.lastIndex = i;
			if (!more.exec(body)) break;
			i = more.lastIndex;
		}
		fields[found[1].toLowerCase()] = value;
	}
	return fields;
}

const ACCENTS: Record<string, string> = {
	"'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
	c: '̧', v: '̌', u: '̆', H: '̋', k: '̨', r: '̊', d: '̣', b: '̱',
};

const SYMBOLS: Record<string, string> = {
	i: 'ı', j: 'ȷ', o: 'ø', O: 'Ø', l: 'ł', L: 'Ł', oe: 'œ', OE: 'Œ', ae: 'æ', AE: 'Æ', aa: 'å', AA: 'Å', ss: 'ß',
	copyright: '©', textregistered: '®', texttrademark: '™', textbar: '|', dots: '…', ldots: '…', textendash: '–',
	textemdash: '—', textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”',
	textless: '<', textgreater: '>', textasciitilde: '~', textbackslash: '\\', S: '§', P: '¶', relax: '',
};

/** Plain text from a BibTeX value: accents and symbols decoded, commands and braces dropped. */
function latexToText(value: string): string {
	let text = value
		.replace(/\\([cvuHkrdb])\s*\{\s*(\\[ij]|[A-Za-z])\s*\}/g, (_, mark, base) => accent(mark, base))
		.replace(/\\([cvuHkrdb])\s+([A-Za-z])/g, (_, mark, base) => accent(mark, base))
		.replace(/\\(['`^"~=.])\s*\{\s*(\\[ij]|[A-Za-z])\s*\}/g, (_, mark, base) => accent(mark, base))
		.replace(/\\(['`^"~=.])\s*(\\[ij](?![A-Za-z])|[A-Za-z])/g, (_, mark, base) => accent(mark, base))
		.replace(/\\([A-Za-z]+)(?![A-Za-z])\s*(\{\})?/g, (whole, name: string) =>
			name in SYMBOLS ? SYMBOLS[name] : whole,
		)
		.replace(/\\([&%_#$,;!{} ])/g, (_, char: string) => (char === ',' || char === ';' || char === '!' ? ' ' : char))
		// A dingbat's argument is a glyph number, not text.
		.replace(/\\ding\s*\{[^}]*\}/g, '')
		// Formatting commands such as \emph{…} keep their argument.
		.replace(/\\[A-Za-z]+\*?\s*/g, '')
		.replace(/---/g, '—')
		.replace(/--/g, '–')
		.replace(/``|''/g, '"')
		.replace(/~/g, ' ')
		.replace(/\$([^$]*)\$/g, '$1')
		.replace(/[{}]/g, '');
	try {
		text = text.normalize('NFC');
	} catch {
		// Without normalization the combining marks still read correctly.
	}
	return oneLine(text);
}

const LETTERS: Record<string, string> = { ı: 'i', ȷ: 'j', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', ß: 'ss', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', đ: 'd', Đ: 'D' };

/** The text, followed by its letters without accents when they differ, so `cakir` finds Çakır. */
function withAscii(text: string): string {
	let plain = text.replace(/[ıȷøØłŁßæÆœŒđĐ]/g, (char) => LETTERS[char]);
	try {
		plain = plain.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
	} catch {
		// Without normalization only the letters above are spelled out.
	}
	return plain === text ? text : `${text} ${plain}`;
}

function accent(mark: string, base: string): string {
	const letter = base === '\\i' ? 'i' : base === '\\j' ? 'j' : base;
	return letter + (ACCENTS[mark] ?? '');
}

function toast(text: string): ActionEffect {
	return { type: 'toast', text: clip(oneLine(text), 512) };
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, ' ').trim();
}

function utf8Length(text: string): number {
	let bytes = 0;
	for (const char of text) bytes += utf8Size(char);
	return bytes;
}

function utf8Size(char: string): number {
	const code = char.codePointAt(0) ?? 0;
	return code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
}

/** The text cut to at most `max` UTF-8 bytes, ending in an ellipsis when it was cut. */
function clip(text: string, max: number): string {
	if (utf8Length(text) <= max) return text;
	let out = '';
	let bytes = 0;
	for (const char of text) {
		const size = utf8Size(char);
		if (bytes + size > max - 3) break;
		out += char;
		bytes += size;
	}
	return `${out}…`;
}
