"use client";

import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { useAuth } from "../auth-provider";
import { useBalanceVisibility } from "../balance-visibility-provider";
import { cn } from "@/lib/utils";
import {
  LayoutDashboard,
  ArrowDownUp,
  Wallet,
  Target,
  Settings,
  LogOut,
  Eye,
  EyeOff,
  TrendingUp,
  BarChart3,
  CreditCard,
  Receipt,
  Sun,
  Moon,
  MoreHorizontal,
  X,
  Scale,
  MessageSquare,
  Menu,
} from "lucide-react";

// A flat list of pill tabs, not grouped sections — Money Dashboard's actual
// nav was a single row of tabs, not a categorised sidebar. This app covers
// more ground than theirs did (debt tracking, reconciliation), so the row
// scrolls horizontally on narrower desktop widths rather than hiding items.
const navItems = [
  { href: "/", label: "Overview", icon: LayoutDashboard },
  { href: "/income", label: "Income", icon: Wallet },
  { href: "/expenses", label: "Expenses", icon: ArrowDownUp },
  { href: "/accounts", label: "Accounts", icon: Wallet },
  { href: "/credit-cards", label: "Credit Cards", icon: CreditCard },
  { href: "/debts", label: "All Debts", icon: Scale },
  { href: "/subscriptions", label: "Subscriptions", icon: Receipt },
  { href: "/stocks", label: "Investments", icon: TrendingUp },
  { href: "/goals", label: "Goals", icon: Target },
  { href: "/reports", label: "Reports", icon: BarChart3 },
  { href: "/reconcile", label: "Reconcile", icon: Scale },
  { href: "/chat", label: "AI Assistant", icon: MessageSquare },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function MoneySidebar({
  demoMode = false,
  routeBase = "",
}: {
  demoMode?: boolean;
  routeBase?: string;
}) {
  const pathname = usePathname();
  const { signOut } = useAuth();
  const { showBalances, toggleBalances } = useBalanceVisibility();
  const { theme, setTheme, systemTheme } = useTheme();
  const resolvedTheme = theme === "system" ? systemTheme : theme;
  const isDark = (resolvedTheme ?? "dark") === "dark";
  const remapHref = (href: string) =>
    routeBase ? `${routeBase}${href === "/" ? "" : href}` : href;
  const mappedNavItems = navItems.map((item) => ({ ...item, href: remapHref(item.href) }));
  const mobileNavItems = [
    { href: remapHref("/"), label: "Home", icon: LayoutDashboard },
    { href: remapHref("/expenses"), label: "Expenses", icon: ArrowDownUp },
    { href: remapHref("/accounts"), label: "Accounts", icon: Wallet },
    { href: remapHref("/stocks"), label: "Invest", icon: TrendingUp },
  ];

  const mobileOverflowItems = [
    { href: remapHref("/income"), label: "Income", icon: Wallet },
    { href: remapHref("/credit-cards"), label: "Credit Cards", icon: CreditCard },
    { href: remapHref("/debts"), label: "All Debts", icon: Scale },
    { href: remapHref("/goals"), label: "Goals", icon: Target },
    { href: remapHref("/subscriptions"), label: "Subscriptions", icon: Receipt },
    { href: remapHref("/reports"), label: "Reports", icon: BarChart3 },
    { href: remapHref("/reconcile"), label: "Reconcile", icon: Scale },
    { href: remapHref("/chat"), label: "AI Chat", icon: MessageSquare },
    { href: remapHref("/settings"), label: "Settings", icon: Settings },
  ];

  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  useEffect(() => {
    setMoreMenuOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!moreMenuOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMoreMenuOpen(false);
    };

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [moreMenuOpen]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const closeOnDesktop = () => {
      if (desktop.matches) setMoreMenuOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  // If active page is in overflow, check for active state
  const isOverflowActive = mobileOverflowItems.some((item) => pathname.startsWith(item.href));

  return (
    <Dialog open={moreMenuOpen} onOpenChange={setMoreMenuOpen}>
      {/* Mobile bottom nav */}
      <nav
        className="fixed inset-x-3 z-50 overflow-hidden rounded-2xl border border-border-subtle bg-[var(--sidebar-bg)] shadow-card backdrop-blur-xl md:hidden"
        style={{ bottom: "max(0.75rem, env(safe-area-inset-bottom, 0px))" }}
      >
        <div className="grid grid-cols-5 items-center p-1.5">
          {mobileNavItems.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.href === "/" || item.href === routeBase
                ? pathname === item.href
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href as any}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center gap-0.5 rounded-xl px-1 py-2 text-[10px] font-medium transition",
                  isActive
                    ? "bg-text-primary text-bg-main"
                    : "text-text-secondary hover:text-text-primary"
                )}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </Link>
            );
          })}
          <DialogTrigger asChild>
            <button
              type="button"
              aria-expanded={moreMenuOpen}
              aria-label="More navigation"
              aria-haspopup="dialog"
              className={cn(
                "flex flex-col items-center gap-0.5 rounded-xl px-1 py-2 text-[10px] font-medium transition",
                isOverflowActive || moreMenuOpen
                  ? "bg-text-primary text-bg-main"
                  : "text-text-secondary hover:text-text-primary"
              )}
            >
              <MoreHorizontal className="h-5 w-5" />
              <span>More</span>
            </button>
          </DialogTrigger>
        </div>
      </nav>

      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="money-more-sheet"
      >
        <div className="mb-2 flex items-center justify-between px-1">
          <DialogTitle className="text-lg">Explore Money</DialogTitle>
          <button
            type="button"
            onClick={() => setMoreMenuOpen(false)}
            aria-label="Close more navigation menu"
            className="rounded-lg p-2 text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {mobileOverflowItems.map((item) => {
            const Icon = item.icon;
            const isActive = pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href as any}
                onClick={() => setMoreMenuOpen(false)}
                className={cn(
                  "flex items-center gap-3 rounded-xl px-3 py-3 text-sm font-medium transition",
                  isActive
                    ? "bg-text-primary text-bg-main"
                    : "text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
                )}
              >
                <Icon className="h-5 w-5 flex-shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 border-t border-border-subtle pt-2">
          <button
            type="button"
            onClick={() => {
              setTheme(isDark ? "light" : "dark");
              setMoreMenuOpen(false);
            }}
            className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
          >
            {isDark ? (
              <Sun className="h-5 w-5 flex-shrink-0" />
            ) : (
              <Moon className="h-5 w-5 flex-shrink-0" />
            )}
            <span>{isDark ? "Light Mode" : "Dark Mode"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              toggleBalances();
              setMoreMenuOpen(false);
            }}
            className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
          >
            {showBalances ? (
              <EyeOff className="h-5 w-5 flex-shrink-0" />
            ) : (
              <Eye className="h-5 w-5 flex-shrink-0" />
            )}
            <span>{showBalances ? "Hide Balances" : "Show Balances"}</span>
          </button>
          {demoMode ? (
            <Link
              href="/"
              onClick={() => setMoreMenuOpen(false)}
              className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
            >
              <LogOut className="h-5 w-5 flex-shrink-0" />
              <span>Exit Demo</span>
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => {
                setMoreMenuOpen(false);
                signOut();
              }}
              className="flex items-center gap-3 rounded-xl px-3 py-3 text-sm text-red-400 transition hover:bg-red-500/10"
            >
              <LogOut className="h-5 w-5 flex-shrink-0" />
              <span>Sign Out</span>
            </button>
          )}
        </div>
      </DialogContent>

      {/* Desktop top nav — a slim bar + a row of pill tabs, replacing the old
          sidebar. Money Dashboard's own chrome is edge-to-edge with no
          persistent side rail; this is the same idea, sized for this app's
          larger feature set. */}
      <header
        data-tour="sidebar"
        className="sticky top-0 z-40 hidden border-b border-border-subtle bg-[var(--sidebar-bg)] backdrop-blur-xl md:block"
      >
        <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-4 px-4 py-3 sm:px-8 lg:px-10 xl:px-12">
          <Link href={remapHref("/") as any} className="flex min-w-0 shrink-0 items-center gap-2.5">
            <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl bg-text-primary text-bg-main shadow-sm">
              <Menu className="h-4.5 w-4.5" />
            </span>
            <span className="text-base font-semibold tracking-[-0.03em] text-text-primary">
              Money
            </span>
          </Link>
          {/* Theme/balance toggles and search live in MoneyToolbar, rendered
              just below this header — not duplicated here. */}
          <div className="flex items-center gap-1.5">
            {demoMode ? (
              <Link
                href="/"
                className="rounded-full p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
                aria-label="Exit Demo"
              >
                <LogOut className="h-4 w-4" />
              </Link>
            ) : (
              <button
                onClick={() => signOut()}
                aria-label="Sign Out"
                className="rounded-full p-2 text-text-secondary transition hover:bg-bg-elevated hover:text-text-primary"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
        <nav className="mx-auto flex max-w-[1400px] gap-1.5 overflow-x-auto px-4 pb-3 sm:px-8 lg:px-10 xl:px-12">
          {mappedNavItems.map((item) => {
            const Icon = item.icon;
            const isActive =
              item.href === "/" || item.href === routeBase
                ? pathname === item.href
                : pathname.startsWith(item.href);
            return (
              <Link
                key={item.href}
                href={item.href as any}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex flex-shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition",
                  isActive
                    ? "bg-text-primary text-bg-main shadow-sm"
                    : "bg-bg-elevated text-text-secondary hover:text-text-primary"
                )}
              >
                <Icon className="h-3.5 w-3.5 flex-shrink-0" />
                {item.label}
              </Link>
            );
          })}
        </nav>
      </header>
    </Dialog>
  );
}
