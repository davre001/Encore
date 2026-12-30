import type { Metadata } from "next";
import Link from "next/link";
import LegalDocument from "@/components/LegalDocument";

export const metadata: Metadata = {
  title: "Terms of Service | Encore",
  description:
    "Terms governing use of Encore, creator content ownership, upload limits, AI editing tools, and YouTube API integration.",
};

export default function TermsOfServicePage() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Terms of Service"
      lastUpdated="December 31, 2026"
      summary="By accessing or using Encore at https://useencore.vercel.app, you agree to these Terms of Service. Please read them carefully before uploading videos or connecting your YouTube channel."
    >
      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          1. Acceptance of Terms
        </h2>
        <p>
          These Terms of Service form an agreement between you and Encore governing your use of
          the web application at{" "}
          <a
            href="https://useencore.vercel.app"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            https://useencore.vercel.app
          </a>
          , its APIs, and related services. If you do not agree to these terms, do not use Encore.
        </p>
      </section>

      <section className="space-y-3 rounded-lg border border-white/15 bg-white/[0.03] p-5">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          2. YouTube Terms of Service
        </h2>
        <p>
          Encore integrates with YouTube API Services to help you connect your channel, publish
          Shorts you approve, and review video performance. By using Encore&apos;s YouTube
          features, you agree to be bound by the{" "}
          <a
            href="https://www.youtube.com/t/terms"
            target="_blank"
            rel="noreferrer"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            YouTube Terms of Service
          </a>{" "}
          and acknowledge the{" "}
          <a
            href="https://policies.google.com/privacy"
            target="_blank"
            rel="noreferrer"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            Google Privacy Policy
          </a>
          . You can revoke Encore&apos;s access to your YouTube account at any time in Settings
          or through{" "}
          <a
            href="https://myaccount.google.com/permissions"
            target="_blank"
            rel="noreferrer"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            Google Account Permissions
          </a>
          .
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          3. Accounts, Security, and Deactivation
        </h2>
        <p>
          You are responsible for keeping your sign-in credentials, OTP codes, passkeys, and
          connected accounts secure, and for activity that occurs under your account. Notify us at{" "}
          <a
            href="mailto:hello@encore.studio"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            hello@encore.studio
          </a>{" "}
          if you suspect unauthorized access.
        </p>
        <p>
          You may deactivate your account at any time through Settings. Deactivation initiates a
          7-day grace period during which signing in reactivates your account. After 7 days, your
          account is permanently deleted.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          4. Creator Content and Limited License
        </h2>
        <p>
          You retain full ownership of all videos, audio, transcripts, clips, captions, and
          metadata you upload or create using Encore. By uploading content, you grant Encore a
          limited, non-exclusive, revocable license solely to store, transcribe, analyze, render,
          and publish that content to YouTube at your explicit direction.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          5. Upload Limits and Acceptable Use
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-white/75">
          <li>Uploaded source videos are currently limited to 50 MB per file.</li>
          <li>
            You represent that you own or hold the necessary rights, licenses, and permissions for
            all footage, audio, and music you upload and publish.
          </li>
          <li>
            You may not use Encore to upload unlawful or infringing material, attempt to bypass
            security or rate limits, probe undocumented services, or interfere with other users.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          6. AI Features and Creator Responsibility
        </h2>
        <p>
          Encore uses AI services to propose moments, generate captions and copy, and diagnose
          published video performance. AI outputs may contain errors or inaccuracies. You remain
          responsible for reviewing every cut, caption, title, description, and hashtag before
          publishing to YouTube or any other platform.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          7. Service Availability and Disclaimers
        </h2>
        <p>
          Encore is provided &quot;as is&quot; and &quot;as available&quot; without warranties of
          any kind, express or implied. Because Encore relies on third-party platforms including
          Google and YouTube APIs, features such as OAuth sign-in, Shorts publishing, or stats
          retrieval may be delayed, modified, or interrupted by third-party limits or outages.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          8. Limitation of Liability
        </h2>
        <p>
          To the maximum extent permitted by law, Encore and its operators will not be liable for
          indirect, incidental, special, consequential, or punitive damages, or for loss of views,
          revenue, data, or audience reach arising from your use of the service.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          9. Termination and Updates
        </h2>
        <p>
          We may suspend or terminate access to accounts that violate these Terms or pose a
          security risk to the platform. We may update these Terms periodically; continued use of
          Encore after changes are posted constitutes acceptance. See our{" "}
          <Link
            href="/privacy"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            Privacy Policy
          </Link>{" "}
          for details on how data is handled.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          10. Contact
        </h2>
        <p>
          For questions about these Terms, contact{" "}
          <a
            href="mailto:hello@encore.studio"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            hello@encore.studio
          </a>
          .
        </p>
      </section>
    </LegalDocument>
  );
}
