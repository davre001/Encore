"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  ChartLine,
  ChevronRight,
  Clapperboard,
  Compass,
  House,
  LogOut,
  Settings,
  User,
} from "lucide-react";
import {
  Sidebar,
  SidebarBody,
  SidebarLink,
  useSidebar,
} from "@/components/ui/sidebar";
import { DUR, EASE, springSoft } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";

const links = [
  { href: "/home", label: "Home", Icon: House },
  { href: "/editor", label: "Editor", Icon: Clapperboard },
  { href: "/history", label: "History", Icon: Archive },
  { href: "/analytics", label: "Analytics", Icon: ChartLine },
  { href: "/profile", label: "Profile", Icon: User },
];

const tail = [{ href: "/settings", label: "Settings", Icon: Settings }];

function NavbarContent() {
  const pathname = usePathname();
  const router = useRouter();
  const { user, signOut } = useAuth();
  const { open, setOpen } = useSidebar();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!signOutConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSignOutConfirmOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signOutConfirmOpen]);

  const initial = (user?.name ?? "?").slice(0, 1).toUpperCase();

  // Close the account menu on an outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    function onPointer(e: MouseEvent) {
      if (!accountRef.current?.contains(e.target as Node)) setMenuOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    document.addEventListener("click", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  // Collapse menus whenever the route changes under them.
  useEffect(() => {
    setMenuOpen(false);
    setOpen(false);
  }, [pathname, setOpen]);

  function requestSignOut() {
    setMenuOpen(false);
    setOpen(false);
    setSignOutConfirmOpen(true);
  }

  function handleConfirmSignOut() {
    setSignOutConfirmOpen(false);
    signOut();
    router.push("/");
  }

  function renderItem({ href, label, Icon }: (typeof links)[number]) {
    const active = pathname === href;
    return (
      <SidebarLink
        key={href}
        link={{
          href,
          label,
          icon: <Icon className="side__icon" aria-hidden="true" />,
        }}
        className={`side__link${active ? " is-active" : ""}${!open ? " is-collapsed" : ""}`}
        aria-current={active ? "page" : undefined}
        onClick={() => setOpen(false)}
      >
        {active ? (
          <motion.span
            layoutId="nav-active"
            className="side__pill"
            transition={springSoft}
          />
        ) : null}
      </SidebarLink>
    );
  }

  const brand = (
    <Link
      className="nav__mark"
      href="/home"
      onClick={() => setOpen(false)}
    >
      <span className="nav__glyph" aria-hidden="true" />
      <span>Encore</span>
    </Link>
  );

  return (
    <SidebarBody
      className="justify-between gap-6"
      mobileHeader={brand}
      onMouseLeave={(e) => {
        // Keep the sidebar open while the account popover is open so its items remain clickable.
        if (menuOpen) {
          e.preventDefault();
          setOpen(true);
        }
      }}
    >
      <div className="flex flex-1 flex-col gap-6 overflow-y-auto overflow-x-hidden">
        <Link
          className={`nav__mark side__brand${!open ? " is-collapsed" : ""}`}
          href="/home"
          onClick={() => setOpen(false)}
        >
          <span className="nav__glyph flex-shrink-0" aria-hidden="true" />
          <motion.span
            initial={false}
            animate={{
              display: open ? "inline-block" : "none",
              opacity: open ? 1 : 0,
            }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          >
            Encore
          </motion.span>
        </Link>

        <nav className="side__nav" aria-label="Primary navigation">
          {links.map(renderItem)}
          <span className="side__divider" aria-hidden="true" />
          {tail.map(renderItem)}
        </nav>
      </div>

      <div className="side__account" ref={accountRef}>
        <AnimatePresence>
          {menuOpen ? (
            <motion.div
              className="side__menu"
              role="menu"
              aria-label="Account"
              initial={{ opacity: 0, y: 8, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.97 }}
              transition={{ duration: DUR.fast, ease: EASE }}
            >
              <Link
                href="/profile"
                role="menuitem"
                className="side__menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setOpen(false);
                }}
              >
                <User aria-hidden="true" />
                View profile
              </Link>
              <button
                type="button"
                role="menuitem"
                className="side__menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  setOpen(false);
                  if (pathname === "/home") {
                    window.dispatchEvent(new CustomEvent("encore:open-tour"));
                  } else {
                    router.push("/home?tour=1");
                  }
                }}
              >
                <Compass aria-hidden="true" />
                Interactive tour
              </button>
              <button
                type="button"
                role="menuitem"
                className="side__menu-item is-danger"
                onClick={requestSignOut}
              >
                <LogOut aria-hidden="true" />
                Log out
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <button
          type="button"
          className={`side__user${menuOpen ? " is-open" : ""}${!open ? " is-collapsed" : ""}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={!open ? user?.name ?? "Creator" : undefined}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span className="side__avatar" aria-hidden="true">
            {user?.picture ? <img src={user.picture} alt="" /> : initial}
          </span>
          <motion.span
            className="side__who"
            initial={false}
            animate={{
              display: open ? "grid" : "none",
              opacity: open ? 1 : 0,
            }}
            transition={{ duration: 0.16, ease: "easeOut" }}
          >
            <strong>{user?.name ?? "Creator"}</strong>
            <span>{user?.niche ?? "Creator"}</span>
          </motion.span>
          {open ? (
            <ChevronRight className="side__chevron" aria-hidden="true" />
          ) : null}
        </button>
      </div>

      {mounted
        ? createPortal(
            <AnimatePresence>
              {signOutConfirmOpen ? (
                <motion.div
                  key="nav-signout-modal"
                  className="profile__modal-backdrop profile__modal-backdrop--solid"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.16, ease: EASE }}
                  onClick={() => setSignOutConfirmOpen(false)}
                >
                  <motion.div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="nav-signout-title"
                    className="profile__modal profile__modal--solid"
                    initial={{ opacity: 0, scale: 0.97, y: 8 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97, y: 6 }}
                    transition={{ duration: 0.18, ease: EASE }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 id="nav-signout-title">Sign out of Encore?</h3>
                    <p>You will need to sign in again to access your projects and analytics.</p>
                    <div className="profile__modal-actions">
                      <button
                        type="button"
                        className="btn btn--ghost profile__compact-btn"
                        onClick={() => setSignOutConfirmOpen(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="btn btn--primary profile__compact-btn"
                        onClick={handleConfirmSignOut}
                      >
                        Sign out
                      </button>
                    </div>
                  </motion.div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}
    </SidebarBody>
  );
}

export default function Navbar() {
  const [open, setOpen] = useState(false);

  return (
    <div className="side__host">
      <Sidebar open={open} setOpen={setOpen}>
        <NavbarContent />
      </Sidebar>
    </div>
  );
}
