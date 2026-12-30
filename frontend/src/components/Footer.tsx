import Link from "next/link";
import { EncoreMark, EncoreWordmark } from "@/components/EncoreLogo";

type FooterProps = {
  signedIn?: boolean;
};

export default function Footer({ signedIn = false }: FooterProps) {
  return (
    <footer className="footer">
      <Link className="footer__brand" href={signedIn ? "/home" : "/"} aria-label="Encore">
        <EncoreMark size={18} />
        <EncoreWordmark height={14} />
      </Link>
      {signedIn ? (
        <nav className="footer__links">
          <Link href="/home">Home</Link>
          <Link href="/editor">Editor</Link>
          <Link href="/analytics">Analytics</Link>
          <Link href="/settings">Settings</Link>
          <Link href="/profile">Profile</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      ) : (
        <nav className="footer__links">
          <Link href="/signin">Sign in</Link>
          <Link href="/signup">Sign up</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
        </nav>
      )}
      <p className="footer__note">The second take is the one that lands.</p>
    </footer>
  );
}
