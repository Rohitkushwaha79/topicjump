# TopicJump

**A clickable map of what matters on any web page.**

You have a long page open and need one part of it, but the headings don't say where it is. TopicJump reads the page and lists its topics by what they *say* ("Cancel within 14 days"), not just what they're about ("Cancellations"). Click a topic, and the page scrolls to the exact words and highlights them.

A topic is shown only after its quote has been found on the page, so a click never leads to something the model made up.

**Demo video (1 minute):** [Watch on YouTube](https://www.youtube.com/watch?v=x5nEpQyd-mI)

## Results

Two models, the same 10 frozen pages, the same prompt and schema.

<!-- results:start -->
| Metric | Gemini 3.5 Flash-Lite | Gemini 3.8 Flash |
| :--- | ---: | ---: |
| **Task success** | 90% (9/10) | 100% (10/10) |
| Reader questions answered | 93% (28/30) | 100% (30/30) |
| **Valid JSON, first reply** | 100% (10/10) | 100% (10/10) |
| Fully valid (JSON and quotes), first reply | 80% (8/10) | 100% (10/10) |
| Fully valid after one retry | 90% (9/10) | 100% (10/10) |
| Quotes found on the page, first reply | 97% (93/96) | 100% (120/120) |
| **Latency**, first text (median) | 2.3 s | 41.1 s |
| **Latency**, complete (median) | 5.4 s | 45.1 s |
| **Cost** per page (average) | $0.00486 | $0.00914 |
| Cost, all pages | $0.0486 | $0.0914 |

One run per page and model on 2026-12-18, 10 pages, 30 reader questions. For comparison, the pages' own headings answered 57% (17/30) of the same questions.
<!-- results:end -->

**What failed.** Flash-Lite failed the Wikipedia page: it found all three answers, but some quotes were not word for word, partly because it left out footnote numbers such as `[13]`. The retry did not fix all of them. On another page the retry did fix a wrong quote.

**How it is scored.** Each page has three questions a reader might have, such as "What is the deadline to cancel?". The passages that answer them were chosen by reading the pages before any model was run. A question counts as answered if a topic jumps to one of those passages, or to at most two blocks above it. A page is a **success** when the final reply passes validation and at least 2 of its 3 questions are answered. Latency and cost include the retry when there was one. Cost uses list prices checked on 2026-12-18, even where a free tier applied.

**Limits of this test.** It is small, and each page was run once. The questions and accepted passages were chosen with the help of Claude Opus 5.5; you can check them in [`bench/tasks.json`](bench/tasks.json). Claude Haiku 5.5 is supported in the extension but was not benchmarked, and has not been run against the live API yet. Latency was measured on the Gemini free tier while Google reported high demand, so it says more about that evening than about the models: complete replies took 3 to 26 seconds on Flash-Lite and 10 to 350 seconds on 3.8 Flash, almost all of it waiting for the first text. Requests that got no reply because of overload or rate limits were run again and are not counted. Treat small differences between the models as noise. Page sources and licenses are in [`bench/pages`](bench/pages).

## How it works

```
page ──> text blocks ──> model (streaming) ──> topics appear one by one
                              │
                      validate the whole reply
                        │              │
                       ok          failed ──> retry once, with the errors
                        │                                │
                        └──────> verified topics <───────┘
```

| Requirement | Where |
| :--- | :--- |
| Gemini Flash and Claude Haiku adapters | [`src/shared/providers`](src/shared/providers) |
| Streaming: each topic appears when its JSON object closes | [`src/shared/parser.ts`](src/shared/parser.ts) |
| JSON schema, and validation of every reply | [`src/shared/schema.ts`](src/shared/schema.ts) |
| One retry that includes the error messages | [`src/shared/outline.ts`](src/shared/outline.ts) |
| Two-model benchmark | [`bench/run.ts`](bench/run.ts) |

Validation has two layers. The first checks the JSON against the schema. The second checks that every `anchor_quote` appears word for word on the page. If the retry also fails, only the topics that were verified are kept. If there are none, the page's own headings are shown.

**PDFs.** Extensions can't read the browser's own PDF viewer, so TopicJump opens the file in its own reader, built on [PDF.js](https://mozilla.github.io/pdf.js/). [`src/reader/paragraphs.ts`](src/reader/paragraphs.ts) rebuilds paragraphs and headings from the positions of the text, including two-column pages. After that, a PDF goes through the same steps as a web page. PDFs were tried on a few papers but were not part of the benchmark.

An overloaded server is handled separately. Gemini sometimes cuts a reply off halfway when it is busy, so TopicJump keeps the topics it already has, asks again once, and then switches to Gemini 3.1 Flash-Lite. The panel shows which model answered. That backup model was not part of the benchmark.

## Try it

You need Node 22.18 or newer, and Chrome, Brave or another Chromium browser (version 123 or newer).

```
npm install
npm run build
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `dist` folder.
3. Open any article and click the TopicJump icon.
4. In **Settings**, add a [Gemini](https://aistudio.google.com/apikey) or [Anthropic](https://platform.claude.com/) API key, then click **Map this page**.

For a PDF, click the icon and then **Open in PDF reader**. For a PDF on your computer, use **Open a PDF file** in the reader.

To see the retry on purpose, tick **Demo: break the first reply** in Settings. It swaps a made-up quote and an invalid type into the first reply, after the model has answered.

To run the tests and the benchmark:

```
npm test
npm run bench
```

The benchmark reads keys from a `.env` file. Copy `.env.example` to create it. A Gemini key alone is enough; an Anthropic key adds Claude Haiku 5.5 to the table.

## Privacy

- Page text is sent to the model you picked, and only when you click **Map this page**.
- PDFs are opened inside your browser. Only their text is sent, and only when you map them.
- Keys are stored in the browser's extension storage, where web pages and content scripts can't read them. They are not encrypted on disk.
- The extension can only read a page after you click its icon there. It has no access to your other tabs.

## Not supported yet

Scanned or password-protected PDFs, text inside iframes, pages longer than about 240,000 characters (the rest is left out, and the panel says so), and use without an API key.
