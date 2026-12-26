"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import {
  Archive,
  Bell,
  ChartLine,
  ChevronRight,
  Clapperboard,
  House,
  LogOut,
  Settings,
  ShieldAlert,
  TrendingUp,
  User,
  Video,
  X,
} from "lucide-react";
import {
  Sidebar,
  SidebarBody,
  SidebarLink,
  useSidebar,
} from "@/components/ui/sidebar";
import { useReducedMotionSafe } from "@/components/motion/useReducedMotionSafe";
import { DUR, EASE, springSoft } from "@/lib/motion";
import { useAuth } from "@/context/AuthContext";
import * as api from "@/api/client";
import type { NotificationItem, NotificationKind } from "@/types";

type NavKey =
  | "home"
  | "editor"
  | "history"
  | "analytics"
  | "profile"
  | "notifications"
  | "settings";

const links: {
  key: NavKey;
  href: string;
  label: string;
  Icon: typeof House;
}[] = [
  { key: "home", href: "/home", label: "Home", Icon: House },
  { key: "editor", href: "/editor", label: "Editor", Icon: Clapperboard },
  { key: "history", href: "/history", label: "History", Icon: Archive },
  { key: "analytics", href: "/analytics", label: "Analytics", Icon: ChartLine },
  { key: "profile", href: "/profile", label: "Profile", Icon: User },
];

const tail: {
  key: NavKey;
  href: string;
  label: string;
  Icon: typeof Settings;
}[] = [{ key: "settings", href: "/settings", label: "Settings", Icon: Settings }];

function iconAnimationFor(key: NavKey, active: boolean) {
  if (!active) {
    return { scale: 1, y: 0, rotate: 0 };
  }
  switch (key) {
    case "home":
      return { y: [0, -3, 0], scale: [1, 1.1, 1] };
    case "editor":
      return { rotate: [0, -14, 6, 0], scale: [1, 1.08, 1] };
    case "history":
      return { y: [0, 2, -2, 0], scale: [1, 1.08, 1] };
    case "analytics":
      return { y: [0, -2.5, 0], scale: [1, 1.12, 1], rotate: [0, -5, 4, 0] };
    case "profile":
      return { scale: [1, 1.12, 1], y: [0, -2, 0] };
    case "notifications":
      return { rotate: [0, 16, -14, 10, -6, 0] };
    case "settings":
      return { rotate: 90 };
  }
}

function AnimatedNavIcon({
  navKey,
  Icon,
  active,
  reduced,
}: {
  navKey: NavKey;
  Icon: typeof House;
  active: boolean;
  reduced: boolean;
}) {
  return (
    <motion.span
      className="side__icon-wrap"
      animate={reduced ? undefined : iconAnimationFor(navKey, active)}
      transition={
        navKey === "settings"
          ? { duration: 0.35, ease: EASE }
          : { duration: 0.45, ease: "easeInOut" }
      }
      style={
        navKey === "notifications"
          ? { transformOrigin: "50% 15%" }
          : undefined
      }
    >
      <Icon className="side__icon" aria-hidden="true" />
    </motion.span>
  );
}

function notificationKindIcon(kind: NotificationKind) {
  switch (kind) {
    case "engagement":
      return <TrendingUp className="size-4" aria-hidden="true" />;
    case "video_review":
      return <Video className="size-4" aria-hidden="true" />;
    case "security_login":
      return <ShieldAlert className="size-4" aria-hidden="true" />;
    default:
      return <Bell className="size-4" aria-hidden="true" />;
  }
}

function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function NavbarContent() {
  const pathname = usePathname();
  const router = useRouter();
  const reduced = useReducedMotionSafe();
  const { user, signOut } = useAuth();
  const { open, setOpen } = useSidebar();
  const [menuOpen, setMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [hoveredNav, setHoveredNav] = useState<NavKey | null>(null);
  const [signOutConfirmOpen, setSignOutConfirmOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [notifAnchor, setNotifAnchor] = useState<{
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
  }>({ left: 80, bottom: 20 });

  const accountRef = useRef<HTMLDivElement>(null);
  const notifPanelRef = useRef<HTMLDivElement>(null);
  const desktopBellRef = useRef<HTMLButtonElement>(null);
  const mobileBellRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const refreshNotifications = useCallback(() => {
    if (!user?.id) return;
    api
      .getNotifications()
      .then((res) => {
        if (!res || !Array.isArray(res.items)) return;
        setNotifications(res.items);
        setUnreadCount(Number(res.unreadCount || 0));
      })
      .catch(() => {});
  }, [user?.id]);

  // Fetch notifications on mount, poll every 20s while visible, and refetch on focus/visibility.
  useEffect(() => {
    if (!user?.id) return;
    refreshNotifications();

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshNotifications();
      }
    }, 20_000);

    const onFocus = () => refreshNotifications();
    const onVisibility = () => {
      if (document.visibilityState === "visible") refreshNotifications();
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [user?.id, refreshNotifications]);

  useEffect(() => {
    if (!signOutConfirmOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSignOutConfirmOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [signOutConfirmOpen]);

  const initial = (user?.name ?? "?").slice(0, 1).toUpperCase();

  // Close the account menu on outside click or Escape.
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

  // Close the notifications panel on outside click or Escape.
  useEffect(() => {
    if (!notifOpen) return;
    function onPointer(e: MouseEvent) {
      const target = e.target as Node;
      if (
        notifPanelRef.current?.contains(target) ||
        desktopBellRef.current?.contains(target) ||
        mobileBellRef.current?.contains(target)
      ) {
        return;
      }
      setNotifOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setNotifOpen(false);
    }
    document.addEventListener("click", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [notifOpen]);

  // Collapse menus whenever the route changes under them.
  useEffect(() => {
    setMenuOpen(false);
    setNotifOpen(false);
    setOpen(false);
  }, [pathname, setOpen]);

  function openNotifPopover(trigger: "desktop" | "mobile") {
    setMenuOpen(false);
    if (notifOpen) {
      setNotifOpen(false);
      return;
    }
    refreshNotifications();
    if (trigger === "mobile") {
      setNotifAnchor({ right: 12, top: 62 });
    } else if (desktopBellRef.current) {
      const r = desktopBellRef.current.getBoundingClientRect();
      const left = Math.min(window.innerWidth - 380, Math.max(12, r.right + 12));
      const bottom = Math.max(16, window.innerHeight - r.bottom - 12);
      setNotifAnchor({ left, bottom });
    } else {
      setNotifAnchor({ left: 260, bottom: 20 });
    }
    setNotifOpen(true);
  }

  function handleClickNotification(item: NotificationItem) {
    if (!item.read) {
      setNotifications((prev) =>
        prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)),
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      api
        .markNotificationRead(item.id)
        .then((res) => {
          if (typeof res?.unreadCount === "number") setUnreadCount(res.unreadCount);
        })
        .catch(() => {});
    }
    if (item.href) {
      setNotifOpen(false);
      setOpen(false);
      router.push(item.href);
    }
  }

  function handleMarkAllRead() {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
    api.markAllNotificationsRead().catch(() => {});
  }

  function handleDeleteNotification(id: string) {
    const target = notifications.find((n) => n.id === id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    if (target && !target.read) {
      setUnreadCount((c) => Math.max(0, c - 1));
    }
    api
      .deleteNotification(id)
      .then((res) => {
        if (typeof res?.unreadCount === "number") setUnreadCount(res.unreadCount);
      })
      .catch(() => {});
  }

  function requestSignOut() {
    setMenuOpen(false);
    setNotifOpen(false);
    setOpen(false);
    setSignOutConfirmOpen(true);
  }

  function handleConfirmSignOut() {
    setSignOutConfirmOpen(false);
    signOut();
    router.push("/");
  }

  function renderItem({ key, href, label, Icon }: (typeof links)[number]) {
    const active = pathname === href;
    const isHovered = hoveredNav === key;
    return (
      <SidebarLink
        key={href}
        link={{
          href,
          label,
          icon: (
            <AnimatedNavIcon
              navKey={key}
              Icon={Icon}
              active={isHovered}
              reduced={reduced}
            />
          ),
        }}
        className={`side__link${active ? " is-active" : ""}${!open ? " is-collapsed" : ""}`}
        aria-current={active ? "page" : undefined}
        onMouseEnter={() => setHoveredNav(key)}
        onMouseLeave={() =>
          setHoveredNav((prev) => (prev === key ? null : prev))
        }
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
    <div className="side__mobile-bar">
      <Link
        className="nav__mark"
        href="/home"
        onClick={() => setOpen(false)}
      >
        <span className="nav__glyph" aria-hidden="true" />
        <span>Encore</span>
      </Link>
      <button
        ref={mobileBellRef}
        type="button"
        className="side__mobile-bell"
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : "Notifications"
        }
        aria-expanded={notifOpen}
        onClick={(e) => {
          e.stopPropagation();
          openNotifPopover("mobile");
        }}
      >
        <AnimatedNavIcon
          navKey="notifications"
          Icon={Bell}
          active={notifOpen || unreadCount > 0}
          reduced={reduced}
        />
        {unreadCount > 0 ? (
          <span className="side__notif-dot" aria-hidden="true" />
        ) : null}
      </button>
    </div>
  );

  return (
    <SidebarBody
      className="justify-between gap-6"
      mobileHeader={brand}
      onMouseLeave={(e) => {
        // Keep the sidebar open while the account popover or notifications panel is open.
        if (menuOpen || notifOpen) {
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

          <button
            ref={desktopBellRef}
            type="button"
            className={`group/sidebar relative flex items-center justify-start gap-3 overflow-hidden py-2.5 side__link side__notif-btn${notifOpen ? " is-active" : ""}${!open ? " is-collapsed" : ""}`}
            aria-label={
              unreadCount > 0
                ? `Notifications (${unreadCount} unread)`
                : "Notifications"
            }
            aria-expanded={notifOpen}
            title={!open ? "Notifications" : undefined}
            onMouseEnter={() => setHoveredNav("notifications")}
            onMouseLeave={() =>
              setHoveredNav((prev) => (prev === "notifications" ? null : prev))
            }
            onClick={(e) => {
              e.stopPropagation();
              openNotifPopover("desktop");
            }}
          >
            <span className="side__icon-wrap">
              <AnimatedNavIcon
                navKey="notifications"
                Icon={Bell}
                active={hoveredNav === "notifications" || notifOpen}
                reduced={reduced}
              />
              {unreadCount > 0 ? (
                <span className="side__notif-dot" aria-hidden="true" />
              ) : null}
            </span>
            <motion.span
              initial={false}
              animate={{
                display: open ? "inline-block" : "none",
                opacity: open ? 1 : 0,
              }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className="!m-0 relative z-[1] inline-block whitespace-pre !p-0 text-sm transition duration-150 group-hover/sidebar:translate-x-0.5"
            >
              Notifications
            </motion.span>
          </button>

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
          onClick={() => {
            setNotifOpen(false);
            setMenuOpen((prev) => !prev);
          }}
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
              {notifOpen ? (
                <motion.div
                  ref={notifPanelRef}
                  key="nav-notif-panel"
                  role="dialog"
                  aria-label="Notifications"
                  className="notif-panel"
                  style={notifAnchor}
                  initial={
                    reduced
                      ? { opacity: 1 }
                      : { opacity: 0, y: 8, scale: 0.97 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={
                    reduced
                      ? { opacity: 0 }
                      : { opacity: 0, y: 8, scale: 0.97 }
                  }
                  transition={{ duration: DUR.fast, ease: EASE }}
                >
                  <div className="notif-panel__head">
                    <span className="notif-panel__title">
                      <span>Notifications</span>
                      {unreadCount > 0 ? (
                        <span className="notif-panel__count">{unreadCount}</span>
                      ) : null}
                    </span>
                    <div className="notif-panel__head-actions">
                      {unreadCount > 0 ? (
                        <button
                          type="button"
                          className="notif-panel__mark"
                          onClick={handleMarkAllRead}
                        >
                          Mark all read
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="notif-panel__close"
                        aria-label="Close notifications"
                        onClick={() => setNotifOpen(false)}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {notifications.length === 0 ? (
                    <div className="notif-panel__empty">
                      <Bell className="size-5" aria-hidden="true" />
                      <span>You&apos;re all caught up.</span>
                    </div>
                  ) : (
                    <div className="notif-panel__list">
                      {notifications.map((item) => (
                        <div
                          key={item.id}
                          className={`notif-panel__row${!item.read ? " is-unread" : ""}`}
                        >
                          <span
                            className={`notif-panel__icon is-${item.kind}`}
                            aria-hidden="true"
                          >
                            {notificationKindIcon(item.kind)}
                          </span>
                          <button
                            type="button"
                            className="notif-panel__copy"
                            onClick={() => handleClickNotification(item)}
                          >
                            <span className="notif-panel__item-title">
                              {!item.read ? (
                                <span
                                  className="notif-panel__dot"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span>{item.title}</span>
                            </span>
                            {item.body ? (
                              <span className="notif-panel__body">
                                {item.body}
                              </span>
                            ) : null}
                            <span className="notif-panel__time">
                              {formatRelativeTime(item.createdAt)}
                            </span>
                          </button>
                          <button
                            type="button"
                            className="notif-panel__clear"
                            aria-label="Dismiss notification"
                            onClick={() => handleDeleteNotification(item.id)}
                          >
                            <X className="size-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}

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
