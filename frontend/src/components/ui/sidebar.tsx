"use client";

import { cn } from "@/lib/utils";
import Link, { type LinkProps } from "next/link";
import React, { createContext, useContext, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Menu, X } from "lucide-react";

export interface SidebarLinkItem {
  label: string;
  href: string;
  icon: React.JSX.Element | React.ReactNode;
}

interface SidebarContextProps {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  animate: boolean;
  collapsedWidth: string;
  expandedWidth: string;
}

const SidebarContext = createContext<SidebarContextProps | undefined>(
  undefined
);

export const useSidebar = () => {
  const context = useContext(SidebarContext);
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider");
  }
  return context;
};

export const SidebarProvider = ({
  children,
  open: openProp,
  setOpen: setOpenProp,
  animate = true,
  collapsedWidth = "68px",
  expandedWidth = "248px",
}: {
  children: React.ReactNode;
  open?: boolean;
  setOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  animate?: boolean;
  collapsedWidth?: string;
  expandedWidth?: string;
}) => {
  const [openState, setOpenState] = useState(false);

  const open = openProp !== undefined ? openProp : openState;
  const setOpen = setOpenProp !== undefined ? setOpenProp : setOpenState;

  return (
    <SidebarContext.Provider
      value={{ open, setOpen, animate, collapsedWidth, expandedWidth }}
    >
      {children}
    </SidebarContext.Provider>
  );
};

export const Sidebar = ({
  children,
  open,
  setOpen,
  animate,
  collapsedWidth,
  expandedWidth,
}: {
  children: React.ReactNode;
  open?: boolean;
  setOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  animate?: boolean;
  collapsedWidth?: string;
  expandedWidth?: string;
}) => {
  return (
    <SidebarProvider
      open={open}
      setOpen={setOpen}
      animate={animate}
      collapsedWidth={collapsedWidth}
      expandedWidth={expandedWidth}
    >
      {children}
    </SidebarProvider>
  );
};

export const SidebarBody = ({
  mobileHeader,
  ...props
}: React.ComponentProps<typeof motion.div> & {
  mobileHeader?: React.ReactNode;
}) => {
  return (
    <>
      <DesktopSidebar {...props} />
      <MobileSidebar
        mobileHeader={mobileHeader}
        {...(props as React.ComponentProps<"div">)}
      />
    </>
  );
};

export const DesktopSidebar = ({
  className,
  children,
  onMouseEnter,
  onMouseLeave,
  ...props
}: React.ComponentProps<typeof motion.div>) => {
  const { open, setOpen, animate, collapsedWidth, expandedWidth } =
    useSidebar();
  return (
    <motion.div
      role="complementary"
      className={cn(
        "sticky top-0 hidden h-screen flex-shrink-0 flex-col border-r border-[var(--line)] bg-[var(--sidebar,var(--bg-2))] px-3 py-5 md:flex",
        className
      )}
      initial={false}
      animate={{
        width: animate
          ? open
            ? expandedWidth
            : collapsedWidth
          : expandedWidth,
      }}
      transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={(e) => {
        setOpen(true);
        onMouseEnter?.(e);
      }}
      onMouseLeave={(e) => {
        onMouseLeave?.(e);
        if (!e.defaultPrevented) {
          setOpen(false);
        }
      }}
      {...props}
    >
      {children}
    </motion.div>
  );
};

export const MobileSidebar = ({
  className,
  children,
  mobileHeader,
  ...props
}: React.ComponentProps<"div"> & { mobileHeader?: React.ReactNode }) => {
  const { open, setOpen } = useSidebar();
  return (
    <div
      className="sticky top-0 z-30 flex h-14 w-full flex-row items-center justify-between border-b border-[var(--line)] bg-[var(--sidebar,var(--bg-2))] px-4 backdrop-blur-md md:hidden"
      {...props}
    >
      <div className="flex items-center">{mobileHeader}</div>
      <button
        type="button"
        aria-label={open ? "Close menu" : "Open menu"}
        aria-expanded={open}
        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-transparent text-[var(--paper)] transition-colors hover:bg-white/10"
        onClick={() => setOpen(!open)}
      >
        <Menu className="h-5 w-5" aria-hidden="true" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ x: "-100%", opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: "-100%", opacity: 0 }}
            transition={{
              duration: 0.26,
              ease: [0.22, 1, 0.36, 1],
            }}
            className={cn(
              "fixed inset-0 z-[100] flex h-dvh w-full flex-col justify-between bg-[var(--bg,#0a0a0a)] p-6",
              className
            )}
          >
            <button
              type="button"
              aria-label="Close menu"
              className="absolute right-5 top-5 z-50 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--bg-2)] text-[var(--paper)] transition-colors hover:bg-white/10"
              onClick={() => setOpen(false)}
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export const SidebarLink = ({
  link,
  className,
  children,
  ...props
}: {
  link: SidebarLinkItem;
  className?: string;
  children?: React.ReactNode;
} & Omit<LinkProps, "href"> &
  Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, keyof LinkProps | "href">) => {
  const { open, animate } = useSidebar();
  return (
    <Link
      href={link.href}
      title={!open ? link.label : undefined}
      className={cn(
        "group/sidebar relative flex items-center justify-start gap-3 overflow-hidden py-2.5",
        className
      )}
      {...props}
    >
      {children}
      {link.icon}
      <motion.span
        initial={false}
        animate={{
          display: animate ? (open ? "inline-block" : "none") : "inline-block",
          opacity: animate ? (open ? 1 : 0) : 1,
        }}
        transition={{ duration: 0.16, ease: "easeOut" }}
        className="!m-0 relative z-[1] inline-block whitespace-pre !p-0 text-sm transition duration-150 group-hover/sidebar:translate-x-0.5"
      >
        {link.label}
      </motion.span>
    </Link>
  );
};
