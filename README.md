# DocChat: chat with your documents

Sign up, upload your documents (PDF, Word, Markdown, text, CSV) and ask questions about them. Every answer
is built only from passages in your own documents, and every claim links to the exact passage, page and
version it came from. If the answer isn't in your documents, DocChat says so instead of guessing.

Built for the ViralLens take-home. TypeScript throughout: Next.js 16 + Tailwind 4 frontend, Express 5
backend, Postgres with pgvector, local embeddings, Claude for answers.

## Run it

You need Docker and an Anthropic API key.

```powershell
Copy-Item .env.example .env   # then put your key in ANTHROPIC_API_KEY (the file is gitignored)
```

```powershell
docker compose up --build
```

Open http://localhost:3000. The first build downloads the embedding model (~35 MB) into the backend image,
so it takes a few minutes; later starts take seconds.

Without a key the app still runs: you can sign up, upload and index documents, but answers and document
briefings are switched off and the UI says why.

Sample documents for trying it out are in [samples/](samples): a 3-page SLA PDF with tables, a revised
v2 with different numbers (upload it to see versioning), and a travel policy that contains a planted
instruction aimed at AI.

### Development

```powershell
docker compose up -d db
```

```powershell
cd backend; npm install; npm run dev      # API on :4000
```

```powershell
cd frontend; npm install; npm run dev     # UI on :3000, proxies /api to :4000
```

```powershell
cd backend; npm test                       # 54 tests: parsing, chunking, auth, privacy, versions, deletion, answers
```

The backend tests use a separate `docchat_test` database in the same Postgres container and need no API key.
The answer flow is tested end to end with a scripted stand-in for Claude that speaks the real streaming and
citation protocol ([backend/test/answers.test.ts](backend/test/answers.test.ts)): grounded answers cite the
exact table row and page, `NOT_FOUND` and uncited replies are labelled, refusals are errors, follow-ups are
rewritten, new versions are cited instead of old ones, and deleting a document redacts answers that cited it.

## How it works

```
upload ─► store file ─► job queue (Postgres) ─► parse ─► chunk ─► embed (bge-small, local) ─► chunks + vectors
                                                                       └─► Claude: document briefing

question ─► rewrite as standalone query (uses chat history)
         ─► hybrid search over *your current versions only*: vector + full-text, merged with RRF
         ─► no passage above the similarity floor? ─► "not found", no LLM call
         ─► Claude with passages as search_result blocks (citations on) ─► streamed answer + citations (SSE)
```

**Ingestion.** Uploads are checked by magic bytes, not just extension, and stored per user on disk. A worker
inside the backend claims jobs from the `document_versions` table with `FOR UPDATE SKIP LOCKED`, so jobs
survive restarts, retry up to 3 times, and stuck jobs are swept after 10 minutes. Progress is shown live.

**PDFs with tables.** PDFs are parsed with pdfjs from text positions, not a flat text dump: lines are rebuilt
from coordinates, cells are split on horizontal gaps, and runs of aligned multi-cell lines become tables.
Tables are stored as Markdown and chunked by rows, with the header row repeated in every chunk so a row from
page 40 of a long table still says what its columns mean. Running headers and footers ("Page 3 of 90") are
removed, headings are detected by font size and become each chunk's section, and broken hyphenation is
repaired. Scanned pages are flagged; a PDF with no text layer at all fails with a clear "needs OCR" message
rather than being indexed as empty. Word files go through mammoth → Markdown, so their tables survive too.

**Answers you can check.** Retrieved passages are sent to Claude as `search_result` content blocks with
citations enabled, so citations come from the API, not from the model writing `[1]` in text. Each passage is
split into sentence- or row-level blocks first, so a citation points at the sentence or table row that
supports the claim rather than the whole passage. In the UI every claim has a numbered chip; clicking it opens
the passage with the cited text highlighted, the document, version and page, and a link to the original file
at that page.

**Wrong answers are worse than none.** Three layers:
1. Retrieval has a similarity floor. If nothing relevant is found, the app answers "not found" without
   calling the model at all.
2. The model is told to answer only from the passages and to start with `NOT_FOUND:` when they don't contain
   the answer; the server detects that prefix while streaming and shows a distinct "Not found" reply.
3. An answer that came back with no citations is saved and shown with a warning ("isn't linked to any passage
   in your documents"), never as a normal answer.

**Private.** Every query on chunks, documents, files and chats is filtered by the signed-in user's id in SQL;
vector search runs inside that filter (exact search, no shared ANN index across users). Another user's
document id returns 404, not 403, so ids can't be probed. Sessions are random tokens stored hashed (SHA-256)
in the database and sent as an httpOnly SameSite cookie; passwords use scrypt; state-changing requests are
checked against the app's Origin; auth and chat are rate limited. Files are served with `nosniff` and, for
non-PDFs, a sandbox CSP, so an uploaded HTML-ish file can't run script on the app's origin.

**Newer versions replace old ones.** Uploading a file whose name matches an existing document (ignoring
suffixes like "v2", "(1)", "final") asks whether it's a new version or a separate document. A new version
becomes current immediately: the old version's chunks and file are deleted in the same transaction and only
its metadata stays in the version history. Search joins on `documents.current_version_id`, so an old version
can never be retrieved, even while the new one is still processing (questions in that window simply don't see
that document; the UI shows it as processing). Old chats that cited a replaced version keep their citation
text and are marked "outdated version". Uploading the identical file again is rejected.

**Know what's in a document before trusting it.** After indexing, Claude writes a briefing for each document:
summary, document type, key points, topics, suggested questions, and "watch outs" (deadlines, obligations,
missing pages, and text that appears to be aimed at AI systems). Document text is treated as untrusted data in
both prompts; the sample travel policy shows the planted instruction being reported rather than obeyed.

**Delete means gone.** Deleting a document removes the document, all its versions, chunks, vectors and files
from disk, and its citations. Chat answers that cited it are replaced with "This answer cited a document that
has been deleted", because the answer text itself would still contain the deleted content. If a document is
deleted while an answer citing it is streaming, the answer is redacted when it's saved. Deleting your account
(password required) cascades to everything you own and deletes your upload folder.

## Decisions and trade-offs

| Decision | Why | Cost |
| --- | --- | --- |
| Postgres + pgvector for everything (data, vectors, full-text, job queue) | One service to run; transactions cover "replace version" and "delete" atomically, which is what makes those guarantees real | Not the fastest vector search at very large scale |
| Exact vector search filtered by user, no HNSW index | Per-user corpora are small; exact search can't leak across users or miss results because of filtered-ANN recall issues | Slows down past ~100k chunks per user; add a partial index or partitioning then |
| Local embeddings (bge-small-en-v1.5, 384 dims, in the backend) | No second API key, document text doesn't go to a second vendor, deterministic tests | English-focused, weaker than large hosted models; CPU embedding of a 500-page PDF takes minutes |
| Hybrid search (vector + full-text, RRF) | Embeddings miss exact terms like "SLA-7", invoice numbers and table values; full-text catches them | Two queries per question |
| Query rewrite with chat history | "What about the second one?" needs context to retrieve anything | One small extra LLM call per question (falls back to the raw question on any error) |
| Claude search_result blocks + API citations | Citations are produced and validated by the API, not parsed from model text | Tied to Anthropic's API |
| Replace-on-upload versioning (old content deleted, metadata kept) | "Newer versions must replace old ones" and "delete means gone" together mean old content shouldn't linger | Can't ask questions of an old version or diff versions |
| Background worker in the API process with a DB-backed queue | No Redis or second service; survives restarts | Ingestion and API share CPU; split into its own process to scale |
| Server-side sessions over JWT | Logout and account deletion revoke access immediately | One DB lookup per request |
| Next.js rewrites as the API proxy | The browser talks to one origin, so cookies are first-party and there's no CORS surface | API URL is fixed at build time |

## What I left out, and why

- **OCR for scanned PDFs.** Detected and reported instead. Doing OCR well (Tesseract or a vision model, layout,
  tables) is a project of its own, and doing it badly would produce confident wrong answers.
- **Sharing documents between users and teams.** Everything is private to the uploader; sharing changes the
  privacy model and wasn't asked for.
- **Email verification, password reset, OAuth.** Standard but not what this exercise is testing. Passwords
  are hashed properly and sessions are revocable.
- **Querying old versions, version diffs.** Contradicts "newer replaces old"; the version list keeps metadata.
- **Spreadsheets (.xlsx), slides, images, HTML.** CSV is supported; the others need their own parsers.
- **Reranking with a cross-encoder.** Would improve ordering further; hybrid search plus the citation model
  were the better use of 48 hours.
- **Horizontal scaling.** The worker queue already supports several workers (`SKIP LOCKED`), but files are on
  local disk; moving to object storage is the step before running more than one backend.
- **An evaluation set.** Behaviour is covered by tests of parsing, isolation, versioning, deletion and the full
  answer flow (with a scripted Claude). The quality of Claude's real answers hasn't been measured.

## Biggest risks

1. **Grounding is enforced, not guaranteed.** The model can still paraphrase a passage wrongly while citing
   it. Citations make that checkable (one click shows the source), and uncited answers are flagged, but a
   misread table cell would be wrong *and* cited. An eval set of questions with known answers is the next step.
2. **Complex PDF layouts.** Tables are detected from text positions. Tables without consistent column gaps,
   merged cells, rotated pages and multi-column layouts can come out as prose or mixed-up rows. The parser
   prefers falling back to prose over inventing table structure, and there are tests for the common cases.
3. **Prompt injection through documents.** Documents are written by other people. Both prompts treat document
   text as untrusted, the model has no tools to misuse, and the briefing flags text aimed at AI, but no prompt
   is a hard boundary.
4. **Large uploads on a small machine.** A 1,500-page PDF is accepted (configurable caps) but parsing and CPU
   embedding are slow, and the briefing only covers the first ~200k characters (the briefing says so).
5. **Data at rest is not encrypted by the app.** It relies on disk/volume encryption of whatever hosts it.
   "Delete" removes rows and files, but Postgres may keep dead tuples until vacuum and backups keep copies.

## AI setup

See [CLAUDE.md](CLAUDE.md) for the project instructions used with Claude Code and
[docs/AI_NOTES.md](docs/AI_NOTES.md) for how the AI was used, the prompts the app sends, and the places where
the AI was wrong and how it was caught.

## Layout

```
backend/   Express API, ingestion worker, RAG (src/), tests (test/), sample generator (scripts/)
frontend/  Next.js app: landing, auth, workspace (src/app), components (src/components), API client (src/lib)
samples/   Demo documents
docs/      AI notes
```
