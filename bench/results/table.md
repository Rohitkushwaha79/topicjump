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
