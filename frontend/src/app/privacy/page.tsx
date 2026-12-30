import type { Metadata } from "next";
import LegalDocument from "@/components/LegalDocument";

export const metadata: Metadata = {
  title: "Privacy Policy | Encore",
  description:
    "How Encore collects, uses, protects, and deletes your account data, uploaded videos, and Google/YouTube API data under Limited Use rules.",
};

export default function PrivacyPolicyPage() {
  return (
    <LegalDocument
      eyebrow="Legal"
      title="Privacy Policy"
      lastUpdated="December 31, 2026"
      summary="Encore helps creators turn long-form videos into YouTube Shorts, review performance, and improve future cuts. This policy explains what information we collect, how we use it, and the controls you have over your data."
    >
      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          1. Scope and Operator
        </h2>
        <p>
          This Privacy Policy applies to the Encore web application available at{" "}
          <a
            href="https://useencore.vercel.app"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            https://useencore.vercel.app
          </a>{" "}
          and its supporting API services. If you have questions about this policy or your
          personal data, contact us at{" "}
          <a
            href="mailto:hello@encore.studio"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            hello@encore.studio
          </a>
          .
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          2. Information We Collect
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-white/75">
          <li>
            <strong className="text-white">Account and sign-in data:</strong> Your email
            address, display name, profile photo, and authentication identifier when you sign in
            with Google, GitHub, Email OTP, magic links, or WebAuthn passkeys.
          </li>
          <li>
            <strong className="text-white">Creator profile and preferences:</strong> Optional
            handle, niche, bio, experience level, review window (24h, 48h, or 72h), and AI
            workflow preferences.
          </li>
          <li>
            <strong className="text-white">Uploaded media and workspace data:</strong> Videos
            you upload (up to 50 MB per file), generated transcripts, proposed moments, clips,
            captions, project timelines, editor chats, and playbook notes synced across your
            devices.
          </li>
          <li>
            <strong className="text-white">YouTube and Google API data:</strong> When you
            explicitly connect your YouTube channel, we access your channel ID, title, URL,
            subscriber count, OAuth access and refresh tokens, IDs/URLs of Shorts you publish
            through Encore, and video statistics (views, likes, and comments) for those posts.
          </li>
          <li>
            <strong className="text-white">Security and session logs:</strong> Device type,
            browser label, approximate location derived from IP address, and session timestamps
            so you can inspect active devices and sign out remotely.
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          3. How We Use Information
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-white/75">
          <li>Authenticate your account, protect active sessions, and sync projects across devices.</li>
          <li>Transcribe audio, detect standout moments, cut clips, and generate captions and post copy.</li>
          <li>Upload YouTube Shorts only when you explicitly instruct Encore to publish a clip.</li>
          <li>
            Check performance of published Shorts after your selected review window and provide
            plain-English diagnoses (what went wrong and possible solutions) for mid and flop
            videos.
          </li>
          <li>
            Send essential transactional emails such as sign-in OTP codes, security notices,
            admin invitations, and scheduled post performance reviews.
          </li>
        </ul>
      </section>

      <section className="space-y-3 rounded-lg border border-white/15 bg-white/[0.03] p-5">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          4. Google API Services User Data Policy &amp; Limited Use
        </h2>
        <p>
          Encore&apos;s use and transfer to any other app of information received from Google APIs
          will adhere to the{" "}
          <a
            href="https://developers.google.com/terms/api-services-user-data-policy"
            target="_blank"
            rel="noreferrer"
            className="text-white underline underline-offset-4 hover:text-white/80"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
        <ul className="list-disc space-y-2 pl-5 text-white/75">
          <li>
            We request only the minimum Google and YouTube scopes needed to sign you in, display
            your channel connection, publish Shorts you approve, and read stats for your posts.
          </li>
          <li>We do not sell Google or YouTube user data to third parties.</li>
          <li>We do not use Google or YouTube user data for targeted advertising.</li>
          <li>
            We do not use Google Workspace or YouTube API user data to train generalized AI or
            machine learning models.
          </li>
          <li>
            For more information about how Google handles your data, review the{" "}
            <a
              href="https://policies.google.com/privacy"
              target="_blank"
              rel="noreferrer"
              className="text-white underline underline-offset-4 hover:text-white/80"
            >
              Google Privacy Policy
            </a>
            .
          </li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          5. Service Providers
        </h2>
        <p>
          We rely on trusted infrastructure providers to operate Encore, including hosting,
          PostgreSQL database storage, transactional email delivery over HTTPS, and AI analysis
          APIs configured for video and text processing. These providers only receive the data
          necessary to perform their specific service for you.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          6. Data Storage, Security, Retention, and Deletion
        </h2>
        <p>
          Data is transmitted over encrypted HTTPS connections and stored in managed PostgreSQL
          databases with scoped per-user access controls. OAuth tokens are stored server-side and
          are never exposed to other users.
        </p>
        <p>
          When you deactivate your account in Settings, your session is immediately ended and a
          7-day grace period begins. Signing back in before the 7th day reactivates your account.
          After 7 days, your account and associated Encore data are permanently deleted.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          7. Your Controls and Revoking Google Access
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-white/75">
          <li>Update your profile, review window, or disconnect YouTube anytime in Settings.</li>
          <li>
            Revoke Encore&apos;s access to your Google/YouTube account directly at{" "}
            <a
              href="https://myaccount.google.com/permissions"
              target="_blank"
              rel="noreferrer"
              className="text-white underline underline-offset-4 hover:text-white/80"
            >
              Google Account Permissions
            </a>
            .
          </li>
          <li>View active devices and sign out of all sessions from Security settings.</li>
          <li>Delete individual projects from History or deactivate your entire account in Settings.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-semibold tracking-[-0.02em] text-white">
          8. Changes and Contact
        </h2>
        <p>
          We may update this Privacy Policy as Encore evolves. The &quot;Last updated&quot; date
          at the top reflects the latest revision. For privacy requests or data questions, email{" "}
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
