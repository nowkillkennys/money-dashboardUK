"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useAuth } from "./auth-provider";
import { useMoneyData } from "./hooks/use-money-data";
import { useMoneyFx } from "./hooks/use-money-fx";
import {
  StatCard,
  ProgressBar,
  PageHeader,
  formatMoney,
  HIDDEN_BALANCE,
  EmptyState,
  nowEST,
  todayEST,
} from "./components/money-ui";
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Wallet,
  AlertTriangle,
  Plus,
  ArrowDownUp,
  Loader2,
  BarChart3,
  Target,
  Repeat,
  Copy,
  X,
} from "lucide-react";
import Link from "next/link";
import {
  getMonthRange,
  createTransaction,
  updateTransaction,
  createLinkedCreditCardCharge,
  computeCreditCardBalance,
} from "@/lib/money/queries";
import type { CurrencyCode, RecurrenceFrequency } from "@/lib/money/database.types";
import { convertCurrency } from "@/lib/money/fx";
import toast from "react-hot-toast";
import {
  NetWorthChart,
  ExpensesByCategoryChart,
  IncomeVsExpensesChart,
  GoalProgressChart,
} from "./components/money-charts";
import { useBalanceVisibility } from "./balance-visibility-provider";
import { computeGoalProgress } from "@/lib/money/goal-allocation";
import {
  detectSpendingAnomalies,
  forecastCashFlow,
  type CashFlowForecast,
} from "@/lib/money/forecasting";
import { isIncludedInMonthlyTotals, monthlyAmount } from "@/lib/money/transaction-filters";
import { TakeTourButton } from "./tour/take-tour-button";
import { londonCivilDate } from "@/lib/money/uk-locale";
import { computeNetWorthBase } from "@/lib/money/net-worth";

const AUTHENTICATED_APP = process.env.NEXT_PUBLIC_AUTHENTICATED_APP === "true";
const UK_DEMO_ONLY = process.env.NEXT_PUBLIC_UK_DEMO_ONLY === "true";

const AI_INSIGHTS_CACHE_KEY = "money:ai-insights:v2";

export function DashboardContent({
  demoMode = false,
  routeBase = "",
}: {
  demoMode?: boolean;
  routeBase?: string;
}) {
  const {
    accounts,
    transactions,
    goals,
    goalAccounts,
    holdings,
    dividends,
    subscriptions,
    creditCards,
    creditCardCharges,
    creditCardPayments,
    balances,
    settings,
    netWorthSnapshots,
    otherDebtTotal,
    unresolvedDebtCount,
    loading,
    error,
    refresh,
  } = useMoneyData({ demoMode });
  const { fx, ready: fxReady } = useMoneyFx();
  const { showBalances } = useBalanceVisibility();
  const [saving, setSaving] = useState(false);

  // AI insights state (start loading so card + skeleton show immediately, not empty)
  const [aiInsights, setAiInsights] = useState<string | null>(null);
  const [aiInsightsLoading, setAiInsightsLoading] = useState(true);

  const fetchAiInsights = useCallback(async (clearPrevious = false) => {
    setAiInsightsLoading(true);
    if (clearPrevious) setAiInsights(null);
    try {
      const res = await fetch("/api/ai/insights");
      if (!res.ok) {
        setAiInsightsLoading(false);
        return;
      }
      const data = await res.json();
      if (data.insights) {
        setAiInsights(data.insights);
        try {
          localStorage.setItem(
            AI_INSIGHTS_CACHE_KEY,
            JSON.stringify({ text: data.insights, ts: Date.now() })
          );
        } catch {}
      }
    } catch {
      /* silent */
    } finally {
      setAiInsightsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (UK_DEMO_ONLY || AUTHENTICATED_APP) {
      setAiInsights(null);
      setAiInsightsLoading(false);
      return;
    }
    if (demoMode) {
      setAiInsights(
        "Your savings rate jumped to 42% this month — nicely above your 3-month average of 35%. Food spending is well controlled at $134. Consider bumping your Emergency Fund transfer from $750 to $900/paycheck — at that pace you'd hit the $20K target by September instead of December. Your Condo Down Payment still needs attention — the $300/month broker top-ups alone won't close the $77K gap fast enough."
      );
      setAiInsightsLoading(false);
      return;
    }
    try {
      const cached = localStorage.getItem(AI_INSIGHTS_CACHE_KEY);
      if (cached) {
        const { text, ts } = JSON.parse(cached);
        if (Date.now() - ts < 24 * 60 * 60 * 1000) {
          setAiInsights(text);
          setAiInsightsLoading(false);
          return;
        }
      }
    } catch {}
    setAiInsightsLoading(true);
    const delay = setTimeout(() => fetchAiInsights(), 5000);
    return () => clearTimeout(delay);
  }, [demoMode, fetchAiInsights]);

  // AI greeting state
  const [aiGreeting, setAiGreeting] = useState<string | null>(null);
  const [aiGreetingLoading, setAiGreetingLoading] = useState(false);

  const fetchAiGreeting = useCallback(async () => {
    setAiGreetingLoading(true);
    try {
      const res = await fetch("/api/ai/greeting");
      if (!res.ok) {
        setAiGreetingLoading(false);
        return;
      }
      const data = await res.json();
      if (data.greeting) {
        setAiGreeting(data.greeting);
        try {
          localStorage.setItem(
            "money:ai-greeting",
            JSON.stringify({ text: data.greeting, ts: Date.now() })
          );
        } catch {}
      }
    } catch {
      /* silent */
    } finally {
      setAiGreetingLoading(false);
    }
  }, []);

  useEffect(() => {
    if (UK_DEMO_ONLY || AUTHENTICATED_APP) {
      setAiGreeting(
        AUTHENTICATED_APP
          ? "Your accounts and activity, together. Review reported balances and pending changes before relying on an estimate."
          : "Explore the UK preview using synthetic accounts and transactions. Changes reset when you reload."
      );
      return;
    }
    if (demoMode) {
      setAiGreeting(
        "You're saving 42% this month, up 7% from last month — keep that momentum rolling. Rent lands in 3 days, and you've got it covered."
      );
      return;
    }
    try {
      const cached = localStorage.getItem("money:ai-greeting");
      if (cached) {
        const { text, ts } = JSON.parse(cached);
        if (Date.now() - ts < 6 * 60 * 60 * 1000) {
          setAiGreeting(text);
          return;
        }
      }
    } catch {}
    fetchAiGreeting();
  }, [demoMode, fetchAiGreeting]);
  const appBase = routeBase;
  const baseCurrency: CurrencyCode = settings?.base_currency ?? "GBP";
  const m = (v: number) => (showBalances ? formatMoney(v, baseCurrency) : HIDDEN_BALANCE);
  const goalProgress = computeGoalProgress(
    goals,
    goalAccounts,
    balances,
    accounts,
    baseCurrency,
    fx
  );
  const getGoalCurrentInBase = (goalId: string) =>
    Object.entries(goalProgress.goalAccountCurrentByGoalId[goalId] ?? {}).reduce(
      (sum, [accountId, amount]) => {
        const acct = accounts.find((a) => a.id === accountId);
        return sum + convertCurrency(amount, acct?.currency ?? baseCurrency, baseCurrency, fx);
      },
      0
    );

  const savingsRate = (income: number, expenses: number) => {
    if (income <= 0) return null;
    return ((income - expenses) / income) * 100;
  };

  // Fetch stock quotes for portfolio summary
  const [stockQuotes, setStockQuotes] = useState<
    Record<
      string,
      { price: number; change: number; changePercent: number; name: string; currency: string }
    >
  >({});
  const uniqueSymbols = useMemo(
    () => [...new Set(holdings.map((h) => h.symbol.toUpperCase()))],
    [holdings]
  );
  const symbolsQuery = useMemo(() => uniqueSymbols.join(","), [uniqueSymbols]);

  const fetchQuotes = useCallback(async () => {
    if (!symbolsQuery) return;
    try {
      const quotesRes = await fetch(`/api/stocks?symbols=${symbolsQuery}`);
      const data = await quotesRes.json();
      if (data.results) setStockQuotes(data.results);
    } catch {
      /* silent */
    }
  }, [symbolsQuery]);

  useEffect(() => {
    fetchQuotes();
  }, [fetchQuotes]);

  // Capture today's net worth snapshot once per day (fire-and-forget). Gated by
  // localStorage so it runs at most once per browser/day, but the flag is only
  // set when the server confirms it actually wrote a row — if the capture was
  // skipped (e.g. stock quotes unavailable) we leave the flag unset so the next
  // load retries instead of locking in a missing/garbage day. Cron handles the
  // server-side schedule; this covers active users on days the cron might miss.
  useEffect(() => {
    if (demoMode || AUTHENTICATED_APP || loading || !fxReady) return;
    if (typeof window === "undefined") return;
    const today = nowEST().toISOString().slice(0, 10);
    const key = "money-snapshot-captured-v2";
    if (window.localStorage.getItem(key) === today) return;
    fetch("/api/snapshots/capture", { method: "POST" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        // Only mark done on a confirmed write; skipped/failed → retry next load.
        if (data && data.ok) window.localStorage.setItem(key, today);
      })
      .catch(() => {
        /* silent — cron will catch up */
      });
  }, [demoMode, loading, fxReady]);

  const { authenticated: snapshotAuthenticated, username: snapshotUsername } = useAuth();
  const snapshotIdentity = `${snapshotAuthenticated}:${snapshotUsername ?? ""}`;
  const snapshotIdentityRef = useRef(snapshotIdentity);
  useEffect(() => {
    snapshotIdentityRef.current = snapshotIdentity;
  }, [snapshotIdentity]);
  const snapshotAttempt = useRef<string | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);
  const [snapshotDay, setSnapshotDay] = useState(() => londonCivilDate());
  useEffect(() => {
    if (!AUTHENTICATED_APP || demoMode) return;
    const timer = window.setInterval(() => setSnapshotDay(londonCivilDate()), 60_000);
    return () => window.clearInterval(timer);
  }, [demoMode]);
  useEffect(() => {
    snapshotAttempt.current = null;
    setSnapshotNotice(null);
  }, [snapshotIdentity]);
  const snapshotOwner = settings?.user_id;
  useEffect(() => {
    if (
      !AUTHENTICATED_APP ||
      demoMode ||
      !snapshotAuthenticated ||
      loading ||
      error ||
      !snapshotOwner
    )
      return;
    const attempt = `${snapshotIdentity}:${snapshotOwner}:${snapshotDay}`;
    if (snapshotAttempt.current === attempt) return;
    snapshotAttempt.current = attempt;
    setSnapshotNotice(null);
    fetch("/api/workspace/snapshots/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expected_owner_id: snapshotOwner }),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Capture failed");
        const result = await response.json();
        if (snapshotAttempt.current !== attempt || snapshotIdentityRef.current !== snapshotIdentity)
          return;
        if (result.ok) {
          if (result.snapshot?.user_id !== snapshotOwner) throw new Error("Account changed");
          setSnapshotNotice(
            "Daily net worth history captured. The chart updates on your next dashboard load."
          );
          return;
        }
        const notices: Record<string, string> = {
          manual_disabled: "Daily net worth history was skipped because manual input is disabled.",
          incomplete_debt:
            "Daily net worth history was skipped. Review unresolved debt balances first.",
          missing_market_values:
            "Daily net worth history was skipped because current investment prices are unavailable.",
          unsupported_currency:
            "Daily net worth history was skipped because some balances use an unsupported currency.",
        };
        setSnapshotNotice(
          notices[result.reason] ?? "Daily net worth history could not be captured."
        );
      })
      .catch(() => {
        if (snapshotAttempt.current === attempt && snapshotIdentityRef.current === snapshotIdentity)
          setSnapshotNotice(
            "Daily net worth history could not be captured. A future dashboard visit will retry."
          );
      });
  }, [
    demoMode,
    loading,
    error,
    snapshotOwner,
    snapshotDay,
    snapshotAuthenticated,
    snapshotIdentity,
  ]);

  useEffect(() => {
    if (loading || error) return;
    if (typeof window === "undefined") return;

    const todayReminder = nowEST();
    const rentDayReminder = settings?.rent_day ?? 28;
    const rentReminderDays = Math.min(30, Math.max(0, settings?.rent_reminder_days ?? 7));
    const billReminderDays = Math.min(30, Math.max(0, settings?.bill_reminder_days ?? 3));
    const nextRentDateReminder = (() => {
      const thisMonth = new Date(
        todayReminder.getFullYear(),
        todayReminder.getMonth(),
        rentDayReminder
      );
      if (thisMonth > todayReminder) return thisMonth;
      return new Date(todayReminder.getFullYear(), todayReminder.getMonth() + 1, rentDayReminder);
    })();
    const daysUntilRentReminder = Math.max(
      0,
      Math.ceil((nextRentDateReminder.getTime() - todayReminder.getTime()) / (1000 * 60 * 60 * 24))
    );
    const nextRentDateKeyReminder = nextRentDateReminder.toISOString().slice(0, 10);

    const notify = async (key: string, title: string, body: string) => {
      const storageKey = `money:notify:${key}`;
      if (window.localStorage.getItem(storageKey) === "1") return;
      window.localStorage.setItem(storageKey, "1");
      toast(body, { duration: 6000 });

      if (!("Notification" in window)) return;
      try {
        if (Notification.permission === "granted") {
          new Notification(title, { body });
          return;
        }
        if (Notification.permission === "default") {
          const permission = await Notification.requestPermission();
          if (permission === "granted") {
            new Notification(title, { body });
          }
        }
      } catch {
        // ignore notification errors
      }
    };

    if (daysUntilRentReminder <= rentReminderDays) {
      const rentBody =
        daysUntilRentReminder === 0
          ? `Rent is due today (${nextRentDateReminder.toLocaleDateString("en-GB")}).`
          : `Rent is due in ${daysUntilRentReminder} day${daysUntilRentReminder !== 1 ? "s" : ""} (${nextRentDateReminder.toLocaleDateString("en-GB")}).`;
      notify(`rent:${nextRentDateKeyReminder}`, "Rent Reminder", rentBody);
    }

    const dueSubs = subscriptions
      .filter((sub) => sub.is_active)
      .map((sub) => {
        const dueDate = new Date(sub.next_billing + "T00:00:00");
        const dueDays = Math.ceil(
          (dueDate.getTime() - todayReminder.getTime()) / (1000 * 60 * 60 * 24)
        );
        return { sub, dueDate, dueDays };
      })
      .filter(({ dueDays }) => dueDays >= 0 && dueDays <= billReminderDays)
      .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());

    for (const { sub, dueDate, dueDays } of dueSubs.slice(0, 3)) {
      const dueLabel = dueDays === 0 ? "today" : `in ${dueDays} day${dueDays !== 1 ? "s" : ""}`;
      const body = `${sub.name} bill is due ${dueLabel} (${dueDate.toLocaleDateString("en-GB")}).`;
      notify(`sub:${sub.id}:${sub.next_billing}`, "Bill Reminder", body);
    }
  }, [
    loading,
    error,
    settings?.rent_day,
    settings?.rent_reminder_days,
    settings?.bill_reminder_days,
    subscriptions,
  ]);

  const portfolioPricesMissing = AUTHENTICATED_APP
    ? holdings.some((holding) => Number(holding.shares) > 0)
    : holdings.some(
        (h) =>
          !["CASH", "CASHCAD"].includes(h.symbol.toUpperCase()) &&
          !(stockQuotes[h.symbol.toUpperCase()]?.price > 0)
      );
  const netWorthIncomplete =
    AUTHENTICATED_APP && (portfolioPricesMissing || unresolvedDebtCount > 0);
  const investmentCashBase = AUTHENTICATED_APP
    ? accounts
        .filter((a) => a.type === "investing")
        .reduce(
          (sum, a) => sum + convertCurrency(balances[a.id] || 0, a.currency, baseCurrency, fx),
          0
        )
    : 0;
  const portfolioHoldings = AUTHENTICATED_APP
    ? holdings.filter((h) => !["CASH", "CASHCAD"].includes(h.symbol.toUpperCase()))
    : holdings;
  const portfolioMarketValueBase = portfolioHoldings.reduce((sum, h) => {
    const sym = h.symbol.toUpperCase();
    const quote = stockQuotes[sym];
    const rawCur = sym === "CASH" ? "USD" : sym === "CASHCAD" ? "CAD" : (quote?.currency ?? "USD");
    const quoteCurrency: CurrencyCode =
      rawCur === "GBP" ||
      rawCur === "EUR" ||
      rawCur === "CAD" ||
      rawCur === "USD" ||
      rawCur === "EGP"
        ? rawCur
        : "USD";
    const price = sym === "CASH" || sym === "CASHCAD" ? 1 : (quote?.price ?? 0);
    return sum + h.shares * convertCurrency(price, quoteCurrency, baseCurrency, fx);
  }, investmentCashBase);

  const totalDividendsBase = dividends
    .filter((d) => !d.reinvested)
    .reduce((s, d) => s + convertCurrency(d.amount, d.currency, baseCurrency, fx), 0);

  const portfolioCostBase = portfolioHoldings.reduce(
    (s, h) => s + convertCurrency(h.cost_basis, h.cost_currency, baseCurrency, fx),
    investmentCashBase
  );

  const portfolioGainBase = portfolioMarketValueBase - portfolioCostBase;

  const portfolioDayChangeBase = holdings.reduce((sum, h) => {
    const sym = h.symbol.toUpperCase();
    if (sym === "CASH" || sym === "CASHCAD") return sum;
    const quote = stockQuotes[sym];
    const rawCur = quote?.currency ?? "USD";
    const quoteCurrency: CurrencyCode =
      rawCur === "GBP" ||
      rawCur === "EUR" ||
      rawCur === "CAD" ||
      rawCur === "USD" ||
      rawCur === "EGP"
        ? rawCur
        : "USD";
    const dayChange = h.shares * (quote?.change ?? 0);
    return sum + convertCurrency(dayChange, quoteCurrency, baseCurrency, fx);
  }, 0);

  const topHoldings = (() => {
    const grouped: Record<
      string,
      { sym: string; value: number; quote: (typeof stockQuotes)[string] | undefined }
    > = {};
    for (const h of holdings) {
      const sym = h.symbol.toUpperCase();
      const quote = stockQuotes[sym];
      const rawCur =
        sym === "CASH" ? "USD" : sym === "CASHCAD" ? "CAD" : (quote?.currency ?? "USD");
      const quoteCurrency: CurrencyCode =
        rawCur === "GBP" ||
        rawCur === "EUR" ||
        rawCur === "CAD" ||
        rawCur === "USD" ||
        rawCur === "EGP"
          ? rawCur
          : "USD";
      const price = sym === "CASH" || sym === "CASHCAD" ? 1 : (quote?.price ?? 0);
      const valueBase = h.shares * convertCurrency(price, quoteCurrency, baseCurrency, fx);
      if (grouped[sym]) {
        grouped[sym].value += valueBase;
      } else {
        grouped[sym] = { sym, value: valueBase, quote };
      }
    }
    return Object.values(grouped)
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
  })();

  const today = nowEST();
  const { from, to } = getMonthRange(today);
  const monthlyTransactions = useMemo(
    () => transactions.filter(isIncludedInMonthlyTotals),
    [transactions]
  );

  // Recurring transactions (deduplicated) — exclude anything managed by the subscriptions feature
  const recurringItems = useMemo(() => {
    const recurring = transactions.filter(
      (t) =>
        t.is_recurring &&
        (t.type === "expense" || t.type === "income") &&
        !(t.notes && t.notes.includes("Subscription payment"))
    );
    const groups = new Map<string, typeof recurring>();
    for (const tx of recurring) {
      const key = `${tx.type}|${tx.category || ""}|${tx.merchant || ""}|${tx.account_id || ""}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(tx);
    }

    const todayStr = todayEST();
    const getPeriodStart = (freq: string | null): string => {
      const d = new Date(todayStr + "T00:00:00");
      if (freq === "weekly") {
        d.setDate(d.getDate() - d.getDay());
      } else if (freq === "bi-weekly") {
        d.setDate(d.getDate() - 13);
      } else if (freq === "yearly") {
        d.setMonth(0, 1);
      } else {
        // monthly default
        d.setDate(1);
      }
      return d.toISOString().slice(0, 10);
    };

    return Array.from(groups.values())
      .map((txs) => {
        txs.sort((a, b) => b.date.localeCompare(a.date));
        const latest = txs[0];
        const periodStart = getPeriodStart(latest.recurrence);
        const loggedThisPeriod = txs.some((t) => t.date >= periodStart && t.date <= todayStr);
        return { ...latest, loggedThisPeriod, occurrences: txs.length };
      })
      .sort((a, b) => a.type.localeCompare(b.type) || b.amount - a.amount);
  }, [transactions]);

  // AI: Spending anomaly detection
  const [dismissedAnomalies, setDismissedAnomalies] = useState<Set<string>>(new Set());
  const spendingAnomalies = useMemo(
    () =>
      detectSpendingAnomalies(transactions, (amount, currency) =>
        convertCurrency(amount, currency as CurrencyCode, baseCurrency, fx)
      ),
    [transactions, baseCurrency, fx]
  );
  const visibleAnomalies = useMemo(
    () => spendingAnomalies.filter((a) => !dismissedAnomalies.has(a.category)),
    [spendingAnomalies, dismissedAnomalies]
  );

  // AI: Cash flow forecast (cashTotalBase computed below, so use 0 as placeholder while loading)
  const cashForecastInput = useMemo(() => {
    if (!settings || transactions.length === 0) return null;
    const cashTotal = accounts
      .filter((a) => a.type === "checking")
      .reduce(
        (sum, a) => sum + convertCurrency(balances[a.id] || 0, a.currency, baseCurrency, fx),
        0
      );
    return { transactions: monthlyTransactions, subscriptions, settings, cashTotal };
  }, [
    transactions.length,
    monthlyTransactions,
    subscriptions,
    settings,
    accounts,
    balances,
    baseCurrency,
    fx,
  ]);

  const cashForecast = useMemo<CashFlowForecast | null>(() => {
    if (!cashForecastInput) return null;
    return forecastCashFlow(
      cashForecastInput.transactions,
      cashForecastInput.subscriptions,
      cashForecastInput.settings,
      cashForecastInput.cashTotal,
      90,
      fx,
      baseCurrency
    );
  }, [cashForecastInput, fx, baseCurrency]);

  if (loading || !fxReady) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-accent-purple" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <p className="text-red-400">{error}</p>
      </div>
    );
  }

  // Compute summary values
  const cashTotalBase = accounts
    .filter((a) => a.type === "checking")
    .reduce(
      (sum, a) => sum + convertCurrency(balances[a.id] || 0, a.currency, baseCurrency, fx),
      0
    );

  // Credit card debt is a liability — subtract it from net worth.
  const ccDebtBase = creditCards.reduce(
    (sum, c) =>
      sum +
      convertCurrency(
        computeCreditCardBalance(c.id, creditCardCharges, creditCardPayments, c),
        c.currency,
        baseCurrency,
        fx
      ),
    0
  );

  const netWorthBase = computeNetWorthBase({
    cashBase: cashTotalBase,
    holdingsBase: portfolioMarketValueBase,
    dividendsBase: AUTHENTICATED_APP ? 0 : totalDividendsBase,
    creditCardDebtBase: ccDebtBase + (otherDebtTotal || 0),
  });

  // This month
  const monthTxs = monthlyTransactions.filter((t) => t.date >= from && t.date <= to);
  const monthIncomeBase = monthTxs
    .filter((t) => t.type === "income")
    .reduce((s, t) => s + convertCurrency(monthlyAmount(t), t.currency, baseCurrency, fx), 0);
  const monthExpensesBase = monthTxs
    .filter((t) => t.type === "expense")
    .reduce((s, t) => s + convertCurrency(monthlyAmount(t), t.currency, baseCurrency, fx), 0);
  const monthSavingsBase = monthIncomeBase - monthExpensesBase;
  const monthSavingsRate = savingsRate(monthIncomeBase, monthExpensesBase);
  const previousMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const { from: previousFrom, to: previousTo } = getMonthRange(previousMonth);
  const previousMonthTxs = monthlyTransactions.filter(
    (t) => t.date >= previousFrom && t.date <= previousTo
  );
  const previousMonthIncomeBase = previousMonthTxs
    .filter((t) => t.type === "income")
    .reduce((s, t) => s + convertCurrency(monthlyAmount(t), t.currency, baseCurrency, fx), 0);
  const previousMonthExpensesBase = previousMonthTxs
    .filter((t) => t.type === "expense")
    .reduce((s, t) => s + convertCurrency(monthlyAmount(t), t.currency, baseCurrency, fx), 0);
  const previousMonthSavingsRate = savingsRate(previousMonthIncomeBase, previousMonthExpensesBase);
  const savingsRateDelta =
    monthSavingsRate !== null && previousMonthSavingsRate !== null
      ? monthSavingsRate - previousMonthSavingsRate
      : null;

  const displayName = settings?.display_name?.trim() || "there";

  const currentHour = today.getHours();
  const greeting =
    currentHour < 12 ? "Good morning" : currentHour < 18 ? "Good afternoon" : "Good evening";
  const todayLabel = today.toLocaleDateString("en-GB", {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
  const rentReminderDays = Math.min(30, Math.max(0, settings?.rent_reminder_days ?? 7));
  const billReminderDays = Math.min(30, Math.max(0, settings?.bill_reminder_days ?? 3));
  const dueSoonSubscriptions = subscriptions
    .filter((sub) => sub.is_active)
    .map((sub) => {
      const dueDate = new Date(sub.next_billing + "T00:00:00");
      const dueDays = Math.ceil((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      return { sub, dueDate, dueDays };
    })
    .filter(({ dueDays }) => dueDays >= 0 && dueDays <= billReminderDays)
    .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime());
  const dueSoonBillsCount = dueSoonSubscriptions.length;

  // Rent reminder
  const rentDay = settings?.rent_day ?? 28;
  const rentAmount = settings?.rent_amount ?? 2100;
  const nextRentDate = (() => {
    const thisMonth = new Date(today.getFullYear(), today.getMonth(), rentDay);
    if (thisMonth > today) {
      return thisMonth;
    }
    return new Date(today.getFullYear(), today.getMonth() + 1, rentDay);
  })();
  const daysUntilRent = Math.max(
    0,
    Math.ceil((nextRentDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
  );
  const rentPaidThisMonth = monthTxs.some(
    (t) => t.type === "expense" && t.category?.toLowerCase() === "rent"
  );
  const isRentDueSoon = daysUntilRent <= rentReminderDays && !rentPaidThisMonth;
  const budgetAmount = settings?.monthly_essentials_budget ?? 0;
  // Separate rent from budget tracking so the bar reflects day-to-day spending
  const monthRentBase = monthTxs
    .filter((t) => t.type === "expense" && t.category?.toLowerCase() === "rent")
    .reduce((s, t) => s + convertCurrency(monthlyAmount(t), t.currency, baseCurrency, fx), 0);
  const monthExpensesExRent = monthExpensesBase - monthRentBase;
  const budgetExRent = Math.max(0, budgetAmount - rentAmount);
  const isOverBudget = budgetExRent > 0 && monthExpensesExRent > budgetExRent;

  const hasBillsDueSoon = isRentDueSoon || dueSoonBillsCount > 0;
  const greetingMode = isOverBudget ? "over_budget" : hasBillsDueSoon ? "bills_due" : "stable";

  const greetingTheme =
    greetingMode === "over_budget"
      ? {
          card: "border-[color:color-mix(in_srgb,var(--status-negative)_25%,transparent)] bg-[var(--card-bg)] shadow-card",
          wash: "bg-[linear-gradient(90deg,var(--status-negative-soft),transparent)]",
          glowA: "hidden",
          glowB: "hidden",
          accent: "text-[var(--status-negative)]",
          chip: "border-[color:color-mix(in_srgb,var(--status-negative)_30%,transparent)] bg-[var(--status-negative-soft)] text-[var(--status-negative)]",
        }
      : greetingMode === "bills_due"
        ? {
            card: "border-[color:color-mix(in_srgb,var(--status-warning)_25%,transparent)] bg-[var(--card-bg)] shadow-card",
            wash: "bg-[linear-gradient(90deg,var(--status-warning-soft),transparent)]",
            glowA: "hidden",
            glowB: "hidden",
            accent: "text-[var(--status-warning)]",
            chip: "border-[color:color-mix(in_srgb,var(--status-warning)_30%,transparent)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]",
          }
        : {
            card: "border-border-subtle bg-[var(--card-bg)] shadow-card",
            wash: "bg-gradient-to-r from-accent-purple/[0.07] to-transparent dark:from-accent-purple/[0.08]",
            glowA: "hidden",
            glowB: "hidden",
            accent: "text-accent-blue",
            chip: "border-accent-blue/35 bg-accent-blue/10 text-text-primary dark:bg-accent-blue/18 dark:text-blue-100",
          };

  const formatRelativeDay = (days: number) => {
    if (days <= 0) return "today";
    if (days === 1) return "in 1 day";
    return `in ${days} days`;
  };

  const fallbackToneLine = () => {
    if (monthSavingsRate === null) {
      return "Add income this month so we can track your savings momentum.";
    }
    if (savingsRateDelta === null) {
      return `You're saving ${monthSavingsRate.toFixed(0)}% this month.`;
    }
    const direction = savingsRateDelta >= 0 ? "up" : "down";
    const absDelta = Math.abs(savingsRateDelta).toFixed(0);
    return `You're saving ${monthSavingsRate.toFixed(0)}% this month, ${direction} ${absDelta}% from last month.`;
  };

  const getNextPaycheckDate = () => {
    const freq = settings?.paycheck_frequency ?? "bi-weekly";
    const paycheckTxs = transactions
      .filter((tx) => tx.type === "income" && ["Salary", "Paycheck"].includes(tx.category || ""))
      .sort((a, b) => b.date.localeCompare(a.date));
    if (paycheckTxs.length === 0) return null;

    const next = new Date(paycheckTxs[0].date + "T00:00:00");
    const addStep = () => {
      if (freq === "weekly") next.setDate(next.getDate() + 7);
      else if (freq === "bi-weekly") next.setDate(next.getDate() + 14);
      else next.setMonth(next.getMonth() + 1);
    };

    while (next < today) addStep();
    return next;
  };

  const nextPaycheckDate = getNextPaycheckDate();
  const daysUntilPaycheck = nextPaycheckDate
    ? Math.ceil((nextPaycheckDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))
    : null;

  const timelineChips: string[] = [];
  for (const { sub, dueDays } of dueSoonSubscriptions.slice(0, 3)) {
    timelineChips.push(`${sub.name} ${formatRelativeDay(dueDays)}`);
  }
  if (daysUntilPaycheck !== null && daysUntilPaycheck >= 0 && daysUntilPaycheck <= 3) {
    timelineChips.push(`Salary ${formatRelativeDay(daysUntilPaycheck)}`);
  }
  if (timelineChips.length === 0) {
    timelineChips.push(
      `No bills due in the next ${billReminderDays} day${billReminderDays !== 1 ? "s" : ""}`
    );
  }

  if (accounts.length === 0) {
    return (
      <>
        <PageHeader title="Dashboard" description="Your personal finance overview" />
        <EmptyState
          icon={<Wallet className="h-6 w-6" />}
          title="Welcome to your Finance Dashboard"
          description="Add your first account to start tracking balances, spending, and the things you’re saving for."
          action={
            <Link
              href={`${appBase}/accounts` as any}
              className="money-primary-action inline-flex rounded-full px-5 py-3 text-sm font-semibold"
            >
              Set up an account
            </Link>
          }
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Overview"
        description="Your money, clearly organized."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {demoMode && <TakeTourButton />}
            <Link
              href={`${appBase}/income` as any}
              className="money-primary-action inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition"
            >
              <Wallet className="h-4 w-4" /> Income
            </Link>
            <Link
              href={`${appBase}/expenses` as any}
              className="money-secondary-action inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold transition"
            >
              <ArrowDownUp className="h-4 w-4" /> Expenses
            </Link>
          </div>
        }
      />

      <section
        data-tour="greeting"
        className={`relative mb-7 overflow-hidden rounded-[2rem] border ${greetingTheme.card}`}
      >
        <div className={`pointer-events-none absolute inset-0 ${greetingTheme.wash}`} />
        <div className="money-hero relative p-6 sm:p-8 lg:p-8">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-text-secondary">
                  {todayLabel}
                </p>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${greetingTheme.chip}`}
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  {greetingMode === "stable"
                    ? "On track"
                    : greetingMode === "bills_due"
                      ? "Payment due"
                      : "Needs attention"}
                </span>
              </div>
              <p className="mt-4 text-2xl font-semibold tracking-[-0.04em] text-text-primary sm:text-3xl">
                {greeting}, <span className={greetingTheme.accent}>{displayName}</span>.
              </p>
              <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                {aiGreetingLoading ? (
                  <span className="inline-flex items-center gap-1.5 text-text-secondary/60">
                    <Loader2 className="h-3 w-3 animate-spin" /> Thinking...
                  </span>
                ) : (
                  (aiGreeting ?? fallbackToneLine())
                )}
              </p>
            </div>
            {isRentDueSoon && (
              <div className="inline-flex w-fit items-center gap-2 rounded-full border border-[color:color-mix(in_srgb,var(--status-warning)_30%,transparent)] bg-[var(--status-warning-soft)] px-3 py-2 text-xs font-medium text-[var(--status-warning)]">
                <span className="h-2 w-2 rounded-full bg-[var(--status-warning)]" />
                {`Rent ${formatRelativeDay(daysUntilRent)}`}
              </div>
            )}
          </div>

          <div
            data-tour="summary-stats"
            className="mt-8 grid gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(260px,0.55fr)]"
          >
            <div className="flex min-h-[250px] flex-col justify-between rounded-[1.75rem] border border-border-subtle bg-bg-elevated p-6 text-text-primary sm:p-8">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-text-secondary">
                  Total net worth
                </p>
                <p className="mt-4 break-words text-4xl font-semibold leading-none tracking-[-0.065em] sm:text-5xl lg:text-6xl">
                  {netWorthIncomplete ? "Incomplete" : m(netWorthBase)}
                </p>
              </div>
              <div className="mt-10 flex flex-wrap items-center gap-3 text-xs font-semibold">
                <Link
                  href={`${appBase}/reports` as any}
                  className="rounded-full border border-border-subtle bg-[var(--card-bg)] px-4 py-2 text-text-primary transition hover:-translate-y-0.5"
                >
                  View reports
                </Link>
                <span className="text-text-secondary">Cash + investments − debts</span>
              </div>
            </div>

            <div className="money-hero-accounts grid grid-cols-2 gap-3 lg:grid-cols-1">
              <Link
                href={`${appBase}/accounts` as any}
                className="money-interactive-surface flex min-h-[116px] items-center justify-between rounded-[1.5rem] bg-bg-elevated p-5"
              >
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                    Available cash
                  </p>
                  <p className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-text-primary">
                    {m(cashTotalBase)}
                  </p>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--card-bg)] text-accent-purple">
                  <Wallet className="h-5 w-5" />
                </span>
              </Link>
              <Link
                href={`${appBase}/stocks` as any}
                className="money-interactive-surface flex min-h-[116px] items-center justify-between rounded-[1.5rem] bg-bg-elevated p-5"
              >
                <div>
                  <p className="text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                    Investments
                  </p>
                  <p className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-text-primary">
                    {AUTHENTICATED_APP && portfolioPricesMissing
                      ? "Value unavailable"
                      : m(portfolioMarketValueBase)}
                  </p>
                </div>
                <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--card-bg)] text-accent-purple">
                  <TrendingUp className="h-5 w-5" />
                </span>
              </Link>
            </div>
          </div>

          <div className="money-month-summary mt-4 grid overflow-hidden rounded-[1.5rem] border border-border-subtle bg-[var(--card-bg)] sm:grid-cols-3">
            <div className="p-5 sm:border-r sm:border-border-subtle">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                <span className="h-2 w-2 rounded-full bg-[var(--status-positive)]" /> Income this
                month
              </div>
              <p className="mt-2 text-xl font-semibold tracking-[-0.035em] text-text-primary">
                {m(monthIncomeBase)}
              </p>
            </div>
            <div className="border-t border-border-subtle p-5 sm:border-r sm:border-t-0">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                <span className="h-2 w-2 rounded-full bg-[var(--status-negative)]" /> Spending this
                month
              </div>
              <p className="mt-2 text-xl font-semibold tracking-[-0.035em] text-text-primary">
                {m(monthExpensesBase)}
              </p>
            </div>
            <div className="border-t border-border-subtle p-5 sm:border-t-0">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                <span className="h-2 w-2 rounded-full bg-accent-purple" /> Saved this month
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <p className="text-xl font-semibold tracking-[-0.035em] text-text-primary">
                  {m(monthSavingsBase)}
                </p>
                {showBalances && monthSavingsRate !== null && (
                  <span className="text-xs font-semibold text-accent-purple">
                    {monthSavingsRate.toFixed(0)}%
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {timelineChips.map((chip, index) => (
              <span
                key={`${chip}-${index}`}
                className={`inline-flex items-center rounded-full border px-3 py-1.5 text-[11px] font-medium ${greetingTheme.chip}`}
              >
                {chip}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* Spending anomaly alerts */}
      {visibleAnomalies.length > 0 && (
        <div className="mb-4 space-y-2">
          {visibleAnomalies.map((a) => (
            <div
              key={a.category}
              className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm ${
                a.severity === "alert"
                  ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-200"
                  : "border-[color:color-mix(in_srgb,var(--status-warning)_30%,transparent)] bg-[var(--status-warning-soft)] text-[var(--status-warning)]"
              }`}
            >
              <AlertTriangle className="h-4 w-4 flex-shrink-0" />
              <span className="flex-1">
                <strong>{a.category}</strong> spending is <strong>{a.ratio}x</strong> your 3-month
                average
                {showBalances
                  ? ` (${formatMoney(a.currentMonthSpend, baseCurrency)} vs avg ${formatMoney(a.averageSpend, baseCurrency)})`
                  : ""}
              </span>
              <button
                onClick={() => setDismissedAnomalies((prev) => new Set([...prev, a.category]))}
                className="rounded-lg p-2 opacity-60 transition hover:opacity-100"
                title="Dismiss"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {AUTHENTICATED_APP && snapshotNotice && (
        <div role="status" className="mb-4 rounded-xl border border-amber-300 p-4">
          {snapshotNotice}
        </div>
      )}
      {AUTHENTICATED_APP && portfolioPricesMissing && (
        <div role="note" className="mb-4 rounded-xl border border-amber-300 p-4">
          Market values are not tracked for your investment holdings. Net worth is incomplete;
          known cash minus reconciled debts is {m(netWorthBase)}. Position costs and dividend history
          are not additional cash or market value.
        </div>
      )}
      {unresolvedDebtCount > 0 && (
        <div role="note" className="mb-4 rounded-xl border border-amber-300 p-4">
          {unresolvedDebtCount} debt account(s) need reconciliation and are excluded from the
          displayed debt/net-worth estimate.{" "}
          <Link href="/debts" className="underline">
            Review debts
          </Link>
        </div>
      )}
      {/* AI Insights card */}
      {(UK_DEMO_ONLY || AUTHENTICATED_APP || aiInsights || aiInsightsLoading) && (
        <div
          data-tour="ai-insights"
          className="money-surface mb-5 p-6 animate-in fade-in duration-500"
        >
          <div className="flex items-start justify-between">
            <div className="flex items-center gap-2">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-bg-elevated text-accent-purple">
                <BarChart3 className="h-4 w-4" />
              </span>
              <h3 className="text-sm font-semibold text-text-primary">
                {UK_DEMO_ONLY || AUTHENTICATED_APP ? "AI integrations disabled" : "AI Insights"}
              </h3>
            </div>
            {!UK_DEMO_ONLY && !AUTHENTICATED_APP && (aiInsights || aiInsightsLoading) && (
              <button
                onClick={() => fetchAiInsights(true)}
                disabled={aiInsightsLoading}
                className="rounded-full border border-border-subtle px-3 py-1.5 text-[10px] font-semibold text-text-secondary hover:bg-bg-elevated hover:text-text-primary disabled:opacity-40"
              >
                {aiInsightsLoading ? "Analyzing…" : "Refresh"}
              </button>
            )}
          </div>
          {UK_DEMO_ONLY || AUTHENTICATED_APP ? (
            <p className="mt-2 text-sm leading-relaxed text-text-secondary">
              This preview does not generate financial advice or send account data to an AI
              provider. AI features need a separate privacy and product review before use.
            </p>
          ) : aiInsights ? (
            <p className="mt-2 text-sm leading-relaxed text-text-secondary whitespace-pre-line">
              {aiInsights
                .split(/(\$?\d[\d,]*\.?\d*%?|\bCA\$[\d,]+\.?\d*|\b\d+%)/g)
                .map((part, i) =>
                  /^\$?\d[\d,]*\.?\d*%?$|^CA\$[\d,]+\.?\d*$|^\d+%$/.test(part) ? (
                    <span key={i} className="font-semibold text-text-primary">
                      {part}
                    </span>
                  ) : (
                    part
                  )
                )}
            </p>
          ) : (
            <div className="mt-3 space-y-2.5">
              <div className="flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-purple/70" />
                <span className="text-xs font-medium text-accent-purple/80">Loading insights…</span>
              </div>
              <div className="h-3 w-[90%] animate-pulse rounded-full bg-accent-purple/20" />
              <div className="h-3 w-[75%] animate-pulse rounded-full bg-accent-purple/20" />
              <div className="h-3 w-[60%] animate-pulse rounded-full bg-accent-purple/20" />
            </div>
          )}
        </div>
      )}

      {/* Rent reminder */}
      {isRentDueSoon && (
        <div className="mt-6 flex items-center gap-3 rounded-2xl border border-[color:color-mix(in_srgb,var(--status-warning)_30%,transparent)] bg-[var(--status-warning-soft)] px-5 py-4">
          <AlertTriangle className="h-5 w-5 flex-shrink-0 text-[var(--status-warning)]" />
          <div>
            <p className="text-sm font-medium text-text-primary">
              Rent due in {daysUntilRent} day{daysUntilRent !== 1 ? "s" : ""}
            </p>
            <p className="text-xs text-text-secondary">
              {m(rentAmount)} due on{" "}
              {nextRentDate.toLocaleDateString("en-GB", {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </p>
          </div>
        </div>
      )}

      {/* Budget vs Actual (excluding rent) */}
      {(() => {
        if (budgetAmount <= 0) return null;
        const budgetPct = budgetExRent > 0 ? (monthExpensesExRent / budgetExRent) * 100 : 0;
        const isNearBudget = budgetPct >= 80 && !isOverBudget;
        // Category breakdown for this month's expenses (excluding rent)
        const catMap: Record<string, number> = {};
        for (const tx of monthTxs.filter(
          (t) => t.type === "expense" && t.category?.toLowerCase() !== "rent"
        )) {
          const cat = tx.category || "Other";
          catMap[cat] =
            (catMap[cat] || 0) + convertCurrency(monthlyAmount(tx), tx.currency, baseCurrency, fx);
        }
        const catBreakdown = Object.entries(catMap)
          .sort(([, a], [, b]) => b - a)
          .map(([name, amount]) => ({ name, amount }));
        const BUDGET_CAT_COLORS: Record<string, string> = {
          Food: "bg-[#d4875f]",
          Transport: "bg-[#6581c3]",
          Bills: "bg-[#8072b2]",
          Fun: "bg-[#bc7297]",
          Health: "bg-[#4f8f7e]",
          "Personal Care": "bg-[#966c98]",
          Other: "bg-[#7d8490]",
        };
        return (
          <div className="money-surface mt-10 p-6">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-text-secondary" />
                <h2 className="text-lg font-semibold text-text-primary">Monthly Budget</h2>
              </div>
              <span className="text-xs text-text-secondary">
                {showBalances
                  ? `${formatMoney(monthExpensesExRent, baseCurrency)} / ${formatMoney(budgetExRent, baseCurrency)}`
                  : HIDDEN_BALANCE}
              </span>
            </div>
            <p className="text-[10px] text-text-secondary mb-2">Excluding rent</p>
            <ProgressBar
              value={monthExpensesExRent}
              max={budgetExRent}
              color={
                isOverBudget
                  ? "bg-[var(--status-negative)]"
                  : isNearBudget
                    ? "bg-[var(--status-warning)]"
                    : "bg-[var(--status-positive)]"
              }
            />
            {isOverBudget && (
              <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-red-400">
                <AlertTriangle className="h-3.5 w-3.5" />
                Over budget by {m(monthExpensesExRent - budgetExRent)}
              </p>
            )}
            {isNearBudget && (
              <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5" />
                {m(budgetExRent - monthExpensesExRent)} remaining — approaching limit
              </p>
            )}
            {/* Rent status line */}
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-border-subtle bg-bg-elevated px-3 py-1.5">
              <div className="h-2 w-2 rounded-full bg-red-500" />
              <span className="text-[10px] text-text-secondary">Rent</span>
              <span className="text-[10px] font-semibold text-text-primary">
                {showBalances ? m(rentAmount) : HIDDEN_BALANCE}
              </span>
              {rentPaidThisMonth ? (
                <span className="ml-auto text-[10px] font-medium text-emerald-500">Paid</span>
              ) : (
                <span className="ml-auto text-[10px] font-medium text-text-secondary">
                  Due {nextRentDate.toLocaleDateString("en-GB", { month: "short", day: "numeric" })}
                </span>
              )}
            </div>
            {catBreakdown.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {catBreakdown.map(({ name, amount }) => (
                  <div
                    key={name}
                    className="flex items-center gap-1.5 rounded-lg border border-border-subtle bg-bg-elevated px-2.5 py-1"
                  >
                    <div
                      className={`h-2 w-2 rounded-full ${BUDGET_CAT_COLORS[name] || "bg-[#7d8490]"}`}
                    />
                    <span className="text-[10px] text-text-secondary">{name}</span>
                    <span className="text-[10px] font-semibold text-text-primary">{m(amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {/* Recurring Transactions */}
      {recurringItems.length > 0 && (
        <details className="money-disclosure">
          <summary>
            Recurring transactions
            <span className="ml-auto text-xs font-normal text-text-secondary">
              {recurringItems.length} regular payments
            </span>
          </summary>
          <div className="money-section-heading">
            <div className="flex items-center gap-2">
              <Repeat className="h-4 w-4 text-accent-purple" />
              <h2 className="text-lg font-semibold text-text-primary">Recurring Transactions</h2>
            </div>
            <span className="text-[10px] text-text-secondary">
              {recurringItems.filter((i) => i.loggedThisPeriod).length}/{recurringItems.length}{" "}
              logged this period
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {recurringItems.map((item) => (
              <div key={item.id} className="money-row flex items-center justify-between px-4 py-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`h-2 w-2 rounded-full flex-shrink-0 ${item.type === "income" ? "bg-[var(--status-positive)]" : { Food: "bg-[#d4875f]", Transport: "bg-[#6581c3]", Bills: "bg-[#8072b2]", Rent: "bg-[#c45f5f]", Fun: "bg-[#bc7297]", Health: "bg-[#4f8f7e]", "Personal Care": "bg-[#966c98]" }[item.category || ""] || "bg-[#7d8490]"}`}
                  />
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-text-primary truncate">
                      {item.merchant || item.category || "Unknown"}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span
                        className={`text-[10px] ${item.type === "income" ? "text-emerald-400" : "text-text-secondary"}`}
                      >
                        {item.type === "income" ? "Income" : "Expense"}
                      </span>
                      {item.recurrence && (
                        <span className="rounded bg-accent-purple/20 px-1.5 py-0.5 text-[10px] font-semibold text-accent-purple brightness-125">
                          {item.recurrence}
                        </span>
                      )}
                      {item.loggedThisPeriod && (
                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                          ✓ logged
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span
                    className={`text-sm font-semibold ${item.type === "income" ? "text-emerald-400" : "text-text-primary"}`}
                  >
                    {showBalances ? formatMoney(item.amount, item.currency) : HIDDEN_BALANCE}
                  </span>
                  <button
                    onClick={async () => {
                      setSaving(true);
                      try {
                        if (item.linked_charge_id) {
                          const charge = creditCardCharges.find(
                            (c) => c.id === item.linked_charge_id
                          );
                          const card = charge
                            ? creditCards.find((c) => c.id === charge.card_id)
                            : null;
                          if (charge && card) {
                            await createLinkedCreditCardCharge(
                              {
                                card_id: card.id,
                                date: todayEST(),
                                amount: charge.amount,
                                merchant: charge.merchant,
                                category: charge.category,
                                notes: charge.notes,
                              },
                              {
                                currency: card.currency,
                                cardName: card.name,
                                personal_share_percent: item.personal_share_percent ?? 100,
                                shared_with: item.shared_with ?? null,
                                exclude_from_monthly: item.exclude_from_monthly,
                                is_recurring: true,
                                recurrence: item.recurrence,
                              }
                            );
                          }
                        } else {
                          await createTransaction({
                            type: item.type as "income" | "expense",
                            date: todayEST(),
                            amount: item.amount,
                            currency: item.currency,
                            category: item.category,
                            account_id: item.account_id,
                            merchant: item.merchant,
                            notes: null,
                            personal_share_percent: item.personal_share_percent ?? 100,
                            shared_with: item.shared_with ?? null,
                            exclude_from_monthly: item.exclude_from_monthly,
                            is_recurring: true,
                            recurrence: item.recurrence as RecurrenceFrequency | null,
                            from_account_id: null,
                            to_account_id: null,
                          });
                        }
                        await refresh();
                        toast.success("Transaction logged!");
                      } catch {
                        toast.error("Failed to log transaction");
                      } finally {
                        setSaving(false);
                      }
                    }}
                    disabled={saving}
                    title="Log again today"
                    className="rounded-lg p-1.5 text-text-secondary hover:bg-accent-purple/10 hover:text-accent-purple transition"
                  >
                    <Copy className="h-4 w-4" />
                  </button>
                  <button
                    onClick={async () => {
                      setSaving(true);
                      try {
                        await updateTransaction(item.id, { is_recurring: false, recurrence: null });
                        await refresh();
                        toast.success("Removed from recurring");
                      } catch {
                        toast.error("Failed to update");
                      } finally {
                        setSaving(false);
                      }
                    }}
                    disabled={saving}
                    title="Remove recurring flag"
                    className="rounded-lg p-1.5 text-text-secondary hover:bg-red-500/10 hover:text-red-400 transition"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      {/* Goal progress */}
      {goals.length > 0 && (
        <div className="mt-10">
          <div className="money-section-heading">
            <h2 className="text-text-primary">Goal Progress</h2>
            <Link
              href={`${appBase}/goals` as any}
              className="text-xs font-semibold text-text-secondary transition hover:text-text-primary"
            >
              View goals →
            </Link>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {goals.map((goal) => {
              const currentAmt = getGoalCurrentInBase(goal.id);
              const target = goal.target_amount;
              return (
                <div key={goal.id} className="money-surface p-6">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-medium text-text-primary">{goal.name}</p>
                    <p className="text-xs text-text-secondary">
                      {showBalances ? formatMoney(currentAmt, baseCurrency) : HIDDEN_BALANCE}
                      {target
                        ? ` / ${showBalances ? formatMoney(target, baseCurrency) : HIDDEN_BALANCE}`
                        : ""}
                    </p>
                  </div>
                  {target ? (
                    <ProgressBar
                      value={currentAmt}
                      max={target}
                      className="mt-3"
                      color={currentAmt >= target ? "bg-emerald-500" : "bg-accent-purple"}
                    />
                  ) : (
                    <p className="mt-2 text-xs text-text-secondary">
                      No cap — {m(currentAmt)} invested
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Quick account balances */}
      <div className="mt-10">
        <div className="money-section-heading">
          <h2 className="text-text-primary">Account Balances</h2>
          <Link
            href={`${appBase}/accounts` as any}
            className="text-xs font-semibold text-text-secondary transition hover:text-text-primary"
          >
            Manage accounts →
          </Link>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accounts.map((acct) => {
            const bal = balances[acct.id] || 0;
            const isNative = acct.currency === baseCurrency;
            const convertedBal = isNative
              ? bal
              : convertCurrency(bal, acct.currency, baseCurrency, fx);
            return (
              <div key={acct.id} className="money-row flex items-center justify-between px-4 py-4">
                <div className="flex items-center gap-3">
                  <div
                    className={`h-2 w-2 rounded-full ${
                      acct.type === "investing" ? "bg-emerald-400" : "bg-accent-blue"
                    }`}
                  />
                  <span className="text-sm text-text-primary">{acct.name}</span>
                </div>
                <div className="text-right">
                  <span className="text-sm font-semibold text-text-primary">
                    {showBalances ? formatMoney(bal, acct.currency) : HIDDEN_BALANCE}
                  </span>
                  {showBalances && !isNative && (
                    <p className="text-[10px] text-text-secondary">
                      ≈ {formatMoney(convertedBal, baseCurrency)}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Portfolio summary */}
      {holdings.length > 0 && (
        <div className="mt-10">
          <div className="money-section-heading">
            <h2 className="text-text-primary">Portfolio</h2>
            <Link
              href={`${appBase}/stocks` as any}
              className="text-xs font-semibold text-text-secondary transition hover:text-text-primary"
            >
              View all →
            </Link>
          </div>
          <div className="mb-5 grid gap-5 sm:grid-cols-3">
            <StatCard
              title="Portfolio Value"
              value={portfolioPricesMissing ? "Unavailable" : m(portfolioMarketValueBase)}
              icon={<BarChart3 className="h-5 w-5" />}
            />
            <StatCard
              title="Total Gain/Loss"
              value={
                portfolioPricesMissing
                  ? "Unavailable"
                  : showBalances
                    ? `${portfolioGainBase >= 0 ? "+" : ""}${formatMoney(portfolioGainBase, baseCurrency)}`
                    : HIDDEN_BALANCE
              }
              subtitle={
                !portfolioPricesMissing && showBalances && portfolioCostBase > 0
                  ? `${portfolioGainBase >= 0 ? "+" : ""}${((portfolioGainBase / portfolioCostBase) * 100).toFixed(1)}%`
                  : undefined
              }
              icon={
                portfolioGainBase >= 0 ? (
                  <TrendingUp className="h-5 w-5" />
                ) : (
                  <TrendingDown className="h-5 w-5" />
                )
              }
            />
            <StatCard
              title="Today's Change"
              value={
                portfolioPricesMissing
                  ? "Unavailable"
                  : showBalances
                    ? `${portfolioDayChangeBase >= 0 ? "+" : ""}${formatMoney(portfolioDayChangeBase, baseCurrency)}`
                    : HIDDEN_BALANCE
              }
              icon={<DollarSign className="h-5 w-5" />}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {topHoldings.map((h) => (
              <div key={h.sym} className="money-row flex items-center justify-between px-4 py-4">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-semibold text-text-primary">{h.sym}</span>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-text-primary">
                    {!["CASH", "CASHCAD"].includes(h.sym) && !(h.quote?.price && h.quote.price > 0)
                      ? "Awaiting price"
                      : m(h.value)}
                  </p>
                  {showBalances && h.quote && (
                    <p
                      className={`text-[10px] font-medium ${
                        h.quote.changePercent >= 0 ? "text-emerald-400" : "text-red-400"
                      }`}
                    >
                      {h.quote.changePercent >= 0 ? "+" : ""}
                      {h.quote.changePercent.toFixed(2)}%
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Cash flow forecast */}
      {cashForecast && (
        <div className="money-surface mt-10 p-6">
          <div className="money-section-heading">
            <h3 className="flex items-center gap-2 text-text-primary">
              <TrendingUp className="h-4 w-4 text-accent-purple" />
              90-Day Cash Flow Forecast
            </h3>
            <span
              className={`rounded-full px-3 py-1 text-[10px] font-semibold ${cashForecast.monthlyNet >= 0 ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-300" : "bg-red-500/10 text-red-600 dark:text-red-300"}`}
            >
              {cashForecast.monthlyNet >= 0 ? "Positive trajectory" : "Negative trajectory"}
            </span>
          </div>
          <div className="mt-5 grid overflow-hidden rounded-[1.25rem] border border-border-subtle sm:grid-cols-3">
            <div className="p-5 sm:border-r sm:border-border-subtle">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-secondary">
                Avg monthly income
              </p>
              <p className="mt-2 text-xl font-semibold tracking-[-0.035em] text-emerald-600 dark:text-emerald-300">
                {m(cashForecast.monthlyIncome)}
              </p>
            </div>
            <div className="border-t border-border-subtle p-5 sm:border-r sm:border-t-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-secondary">
                Avg monthly expenses
              </p>
              <p className="mt-2 text-xl font-semibold tracking-[-0.035em] text-[var(--status-negative)]">
                {m(cashForecast.monthlyExpenses)}
              </p>
            </div>
            <div className="border-t border-border-subtle p-5 sm:border-t-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-text-secondary">
                Monthly net
              </p>
              <p
                className={`mt-2 text-xl font-semibold tracking-[-0.035em] ${cashForecast.monthlyNet >= 0 ? "text-emerald-600 dark:text-emerald-300" : "text-red-500"}`}
              >
                {m(cashForecast.monthlyNet)}
              </p>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-4">
            {cashForecast.points
              .filter((p) => p.label)
              .map((p) => (
                <div key={p.label} className="money-row px-4 py-3">
                  <p className="text-[10px] font-medium uppercase tracking-wider text-text-secondary">
                    {p.label}
                  </p>
                  <p
                    className={`text-sm font-bold ${p.balance >= 0 ? "text-text-primary" : "text-red-400"}`}
                  >
                    {m(p.balance)}
                  </p>
                  <p className="text-[10px] text-text-secondary">{p.date}</p>
                </div>
              ))}
          </div>
        </div>
      )}

      <details className="money-disclosure" data-tour="charts">
        <summary>
          Explore charts &amp; trends
          <span className="ml-auto text-xs font-normal text-text-secondary">
            Your money over time
          </span>
        </summary>
        {/* Charts */}
        <div className="money-section-heading mt-10">
          <h2 className="flex items-center gap-2 text-text-primary">
            <BarChart3 className="h-4 w-4 text-accent-purple" /> Charts &amp; Trends
          </h2>
          <Link
            href={`${appBase}/reports` as any}
            className="text-xs font-semibold text-text-secondary transition hover:text-text-primary"
          >
            Open reports →
          </Link>
        </div>
        <div className="grid gap-6 lg:grid-cols-2">
          <NetWorthChart baseCurrency={baseCurrency} netWorthSnapshots={netWorthSnapshots} />
          <ExpensesByCategoryChart
            transactions={transactions}
            baseCurrency={baseCurrency}
            fx={fx}
          />
          <IncomeVsExpensesChart
            transactions={monthlyTransactions}
            baseCurrency={baseCurrency}
            fx={fx}
          />
          <GoalProgressChart
            goals={goals.map((g) => ({
              name: g.name,
              current: getGoalCurrentInBase(g.id),
              target: g.target_amount,
            }))}
            baseCurrency={baseCurrency}
          />
        </div>
      </details>
    </>
  );
}
