import Link from "next/link";

const points = [
  {
    title: "Every answer shows its source",
    body: "Answers cite the exact passage, document and page they come from. If your documents don't say, it tells you instead of guessing.",
  },
  {
    title: "Private by design",
    body: "Your documents are only ever searched for you. Delete a document and its text, index and any answers built on it are gone.",
  },
  {
    title: "Always the latest version",
    body: "Upload a newer version and the old one stops answering immediately.",
  },
  {
    title: "Built for real files",
    body: "Long PDFs with tables, Word documents, Markdown, text and CSV. Each document gets a briefing so you know what's in it.",
  },
];

export default function Home() {
  return (
    <main className="mx-auto flex min-h-full max-w-5xl flex-col px-6 py-10">
      <header className="flex items-center justify-between">
        <Logo />
        <nav className="flex items-center gap-3 text-sm">
          <Link href="/login" className="rounded-md px-3 py-2 font-medium text-slate-700 hover:bg-slate-100">
            Sign in
          </Link>
          <Link href="/signup" className="rounded-md bg-indigo-600 px-3 py-2 font-medium text-white hover:bg-indigo-700">
            Create account
          </Link>
        </nav>
      </header>

      <section className="mt-20 max-w-2xl">
        <h1 className="text-4xl font-semibold tracking-tight text-slate-900 sm:text-5xl">
          Ask your documents. See exactly where each answer came from.
        </h1>
        <p className="mt-5 text-lg text-slate-600">
          Upload contracts, policies, manuals and reports, then ask questions in plain language.
        </p>
        <Link
          href="/signup"
          className="mt-8 inline-flex rounded-md bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700"
        >
          Get started
        </Link>
      </section>

      <section className="mt-20 grid gap-6 sm:grid-cols-2">
        {points.map((p) => (
          <div key={p.title} className="rounded-xl border border-slate-200 bg-white p-6">
            <h2 className="font-semibold text-slate-900">{p.title}</h2>
            <p className="mt-2 text-sm leading-6 text-slate-600">{p.body}</p>
          </div>
        ))}
      </section>
    </main>
  );
}

function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 font-semibold text-slate-900">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-indigo-600 text-sm font-bold text-white">D</span>
      DocChat
    </Link>
  );
}
