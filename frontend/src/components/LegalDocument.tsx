import Link from "next/link";
import type { ReactNode } from "react";
import { EncoreMark, EncoreWordmark } from "@/components/EncoreLogo";

export interface LegalDocumentProps {
  eyebrow: string;
  title: string;
  lastUpdated: string;
  summary: string;
  children: ReactNode;
}

export default function LegalDocument({
  eyebrow,
  title,
  lastUpdated,
  summary,
  children,
}: LegalDocumentProps) {
  return (
    <div className="min-h-screen bg-black text-white antialiased">
      <header className="sticky top-0 z-40 border-b border-white/10 bg-black/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-4xl items-center justify-between gap-4 px-6">
          <Link
            href="/"
            aria-label="Encore"
            className="inline-flex items-center gap-2 text-white transition-opacity hover:opacity-90"
          >
            <EncoreMark size={22} />
            <EncoreWordmark height={17} />
          </Link>

          <nav className="flex items-center gap-5 text-sm text-white/65" aria-label="Legal navigation">
            <Link href="/privacy" className="transition-colors hover:text-white">
              Privacy
            </Link>
            <Link href="/terms" className="transition-colors hover:text-white">
              Terms
            </Link>
            <Link
              href="/signin"
              className="rounded-md border border-white/15 px-3 py-1.5 text-white transition-colors hover:border-white/30 hover:bg-white/5"
            >
              Sign in
            </Link>
          </nav>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-6 py-14 sm:py-16">
        <div className="border-b border-white/10 pb-8">
          <p className="text-xs font-medium uppercase tracking-[0.16em] text-white/50">
            {eyebrow}
          </p>
          <h1 className="mt-3 text-3xl font-semibold tracking-[-0.03em] text-white sm:text-4xl">
            {title}
          </h1>
          <p className="mt-3 text-sm text-white/50">Last updated: {lastUpdated}</p>
          <p className="mt-5 text-base leading-relaxed text-white/75">{summary}</p>
        </div>

        <article className="mt-10 space-y-10 text-[15px] leading-relaxed text-white/80">
          {children}
        </article>
      </main>

      <footer className="border-t border-white/10">
        <div className="mx-auto flex max-w-3xl flex-col gap-3 px-6 py-8 text-sm text-white/50 sm:flex-row sm:items-center sm:justify-between">
          <p>
            Questions? Email{" "}
            <a
              href="mailto:hello@encore.studio"
              className="text-white/80 underline underline-offset-4 hover:text-white"
            >
              hello@encore.studio
            </a>
          </p>
          <div className="flex items-center gap-5">
            <Link href="/privacy" className="hover:text-white">
              Privacy Policy
            </Link>
            <Link href="/terms" className="hover:text-white">
              Terms of Service
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
