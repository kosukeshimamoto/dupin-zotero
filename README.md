# Zotero for Dupin

A [Dupin](https://github.com/x-ryoppippi/dupin) extension that searches the `.bib` file [Better BibTeX](https://retorque.re/zotero-better-bibtex/) keeps exported from your Zotero library. Type `zt`, a space and words from a reference's title, authors, year, journal, citekey or tags, such as `zt berry levinsohn 1995`.

- **Enter** opens its PDF.
- **⌘K** also offers **Paste `\cite{key}`** into the app in front, **Paste Citekey**, **Show in Zotero**, **Copy `\cite{key}`** and **Copy BibTeX Entry**.
- Each row shows the authors, year and journal, with the citekey at its end; the detail pane shows the authors and where and when it appeared.

Accents don't matter: `hortacsu` finds Hortaçsu and `cakir` finds Çakır.

## Install

```sh
dupin ext install github:kosukeshimamoto/dupin-zotero
```

1. In Zotero, export your library (or a collection) as **Better BibTeX** with **Keep updated** checked.
2. In Dupin Settings → Extensions, turn on **Zotero**, click **Allow** next to `files:bib` and pick that `.bib` file. Until you do, `zt` shows a row saying so.
3. Allow the rest when Dupin asks, the first time you open a PDF or paste:

| Scope                 | What it is                                                                                  | Why                                                    |
| --------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `files:bib`           | The `.bib` file you pick                                                                     | The references; it is only read                        |
| `clipboard:paste`     | Pasting into the app in front                                                                | Paste actions; without it they copy                    |
| `exec:attachments`    | `/usr/bin/curl` asking Better BibTeX on `127.0.0.1:23119` for `item.attachments`               | Finds a reference's PDF; Zotero must be running         |
| `exec:open-pdf`       | `/usr/bin/open` with the PDF's path                                                          | Opens the PDF in your default PDF app                  |
| `exec:open-zotero`    | `/usr/bin/open` with a `zotero://` link                                                       | Show in Zotero, and Open PDF in Zotero's reader         |

Pasting also needs Accessibility for Dupin, which Dupin asks for the first time.

## Preferences

Dupin doesn't yet show an extension's preferences in Settings, so the defaults below apply until it does.

| Preference   | Options                                                                         | Default            |
| ------------ | ------------------------------------------------------------------------------- | ------------------ |
| Citation     | `\cite{key}`, `\citep{key}`, `\citet{key}`, `\parencite{key}`, `\autocite{key}`, `[@key]`, `@key` | `\cite{key}`       |
| Enter        | Open PDF, Paste citation, Paste citekey                                         | Open PDF           |
| Open PDFs in | Default PDF app, Zotero                                                         | Default PDF app    |
| Order        | Newest first, Oldest first, Author                                              | Newest first       |

## Develop

```sh
dupin ext dev .     # keep a live copy in Dupin's extensions folder
dupin ext check .
dupin ext test .    # replay fixtures/ with a synthetic library
```

## Limits

- The `.bib` file is read up to 2 MiB, about 5,000 references as Better BibTeX writes them.
- Open PDF and Show in Zotero need Zotero running with Better BibTeX; searching and pasting don't.
- Show in Zotero opens `zotero://select/items/@key`, which Better BibTeX handles.

## License

[MIT](./LICENSE)
