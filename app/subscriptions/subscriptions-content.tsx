"use client";

import { useState, useMemo, useEffect, useCallback, useRef } from "react";
import { usePathname } from "next/navigation";
import { isAuthenticatedMainApp } from "@/lib/workspace/main-client";
import { useMoneyData } from "../hooks/use-money-data";
import { useMoneyFx } from "../hooks/use-money-fx";
import { useBalanceVisibility } from "../balance-visibility-provider";
import type { DetectedSubscription } from "@/lib/money/subscription-detection";
import {
  PageHeader,
  Modal,
  formatMoney,
  HIDDEN_BALANCE,
  EmptyState,
  StatCard,
  todayEST,
} from "../components/money-ui";
import {
  CreditCard,
  Plus,
  Trash2,
  Pencil,
  Loader2,
  Pause,
  Play,
  Calendar,
  DollarSign,
  Check,
  ArrowUp,
  ArrowDown,
  X,
  Sparkles,
} from "lucide-react";
import {
  recordSubscriptionPayment,
  createSubscription,
  updateSubscription,
  deleteSubscription,
  createTransaction,
  createLinkedCreditCardCharge,
} from "@/lib/money/queries";
import type { Subscription, RecurrenceFrequency, CurrencyCode } from "@/lib/money/database.types";
import { convertCurrency } from "@/lib/money/fx";
import { advanceSubscriptionBilling } from "@/lib/money/subscription-billing";
import { subscriptionMonthlyEquivalent } from "@/lib/money/subscription-costs";

/* ------------------------------------------------------------------ */
/*  Helpers                                                           */
/* ------------------------------------------------------------------ */

const CATEGORIES = [
  "Cloud",
  "Finance",
  "Fitness",
  "Food",
  "Gaming",
  "Music",
  "News",
  "Software",
  "Streaming",
  "Other",
] as const;

function frequencyLabel(freq: RecurrenceFrequency): string {
  switch (freq) {
    case "weekly":
      return "Weekly";
    case "bi-weekly":
      return "Bi-weekly";
    case "monthly":
      return "Monthly";
    case "yearly":
      return "Yearly";
  }
}

function daysUntil(dateStr: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(dateStr + "T00:00:00");
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

/* Purely presentational: a short "31 May – 29 Jun"-style range covering the
   next four weeks, used only as a schedule-style header above the lists. */
function billsRangeLabel(): string {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + 29);
  const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return `${fmt(start)} – ${fmt(end)}`;
}

function formatUkDate(dateStr: string): string {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-GB");
}

/* Rotating per-row accent palette for the small circular provider icon —
   purely decorative, not tied to any real brand colour. */
const ROW_ACCENTS = [
  { bg: "bg-blue-500/15", text: "text-blue-600 dark:text-blue-400" },
  { bg: "bg-violet-500/15", text: "text-violet-600 dark:text-violet-400" },
  { bg: "bg-pink-500/15", text: "text-pink-600 dark:text-pink-400" },
  { bg: "bg-orange-500/15", text: "text-orange-600 dark:text-orange-400" },
  { bg: "bg-teal-500/15", text: "text-teal-600 dark:text-teal-400" },
  { bg: "bg-indigo-500/15", text: "text-indigo-600 dark:text-indigo-400" },
] as const;

/* ------------------------------------------------------------------ */
/*  Component                                                         */
/* ------------------------------------------------------------------ */

const DEMO_DETECTED_SUBS: DetectedSubscription[] = [
  {
    merchant: "Uber Eats",
    avgAmount: 42,
    frequency: "monthly",
    occurrences: 4,
    lastDate: todayEST(),
    confidence: 82,
    currency: "GBP",
  },
  {
    merchant: "Spotify",
    avgAmount: 11.99,
    frequency: "monthly",
    occurrences: 6,
    lastDate: todayEST(),
    confidence: 95,
    currency: "GBP",
  },
];

export function SubscriptionsContent() {
  const pathname = usePathname();
  const isDemoMode = pathname.startsWith("/demo");
  const authenticated = isAuthenticatedMainApp();
  const [commandError, setCommandError] = useState("");
  const { subscriptions, accounts, creditCards, settings, loading, refresh } = useMoneyData();
  const { fx, ready: fxReady } = useMoneyFx();
  const { showBalances } = useBalanceVisibility();
  const baseCurrency: CurrencyCode = settings?.base_currency ?? "GBP";
  const m = (v: number) => (showBalances ? formatMoney(v, baseCurrency) : HIDDEN_BALANCE);

  /* Form state */
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState<Subscription | null>(null);
  const [name, setName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<CurrencyCode>(baseCurrency);
  const [frequency, setFrequency] = useState<RecurrenceFrequency>("monthly");
  const [category, setCategory] = useState("Other");
  const [nextBilling, setNextBilling] = useState("");
  const [isActive, setIsActive] = useState(true);
  const [notes, setNotes] = useState("");
  const [defaultPaymentAccountId, setDefaultPaymentAccountId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  /* Payment modal state */
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [payingSub, setPayingSub] = useState<Subscription | null>(null);
  const [paymentAccountId, setPaymentAccountId] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [paymentDate, setPaymentDate] = useState("");
  const [paymentPending, setPaymentPending] = useState(false);
  const [paymentNextBilling, setPaymentNextBilling] = useState<string | null>(null);
  const paymentInFlight = useRef(false);
  const [paymentSources, setPaymentSources] = useState<
    Array<{ id: string; name: string; currency: CurrencyCode; version?: number }>
  >([]);
  const closePaymentModal = () => {
    if (paymentInFlight.current) return;
    setShowPaymentModal(false);
    setPayingSub(null);
    setPaymentError("");
  };

  /* Inline edit state */
  const [inlineEditId, setInlineEditId] = useState<string | null>(null);
  const [editSubName, setEditSubName] = useState("");
  const [editSubAmount, setEditSubAmount] = useState("");
  const [editSubCurrency, setEditSubCurrency] = useState<CurrencyCode>("GBP");
  const [editSubFrequency, setEditSubFrequency] = useState<RecurrenceFrequency>("monthly");
  const [editSubNextBilling, setEditSubNextBilling] = useState("");

  // Detected subscriptions (AI feature)
  const [detectedSubs, setDetectedSubs] = useState<DetectedSubscription[]>([]);
  const [detectLoading, setDetectLoading] = useState(false);

  const fetchDetectedSubs = useCallback(async () => {
    setDetectLoading(true);
    try {
      const res = await fetch("/api/ai/detect-subscriptions");
      if (!res.ok) {
        setDetectLoading(false);
        return;
      }
      const data = await res.json();
      setDetectedSubs(data.detected ?? []);
    } catch {
      /* silent */
    } finally {
      setDetectLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isDemoMode) {
      setDetectedSubs(DEMO_DETECTED_SUBS);
      return;
    }
    if (!authenticated) fetchDetectedSubs();
  }, [fetchDetectedSubs, isDemoMode, authenticated]);

  const handleAddDetected = async (d: DetectedSubscription) => {
    setSaving(true);
    try {
      await createSubscription({
        name: d.merchant,
        amount: d.avgAmount,
        currency: d.currency as CurrencyCode,
        frequency: d.frequency,
        category: "Other",
        next_billing: d.lastDate,
        is_active: true,
        notes: "Auto-detected",
        payment_account_id: null,
      });
      setDetectedSubs((prev) => prev.filter((s) => s.merchant !== d.merchant));
      await refresh();
    } catch {
      /* ignore */
    } finally {
      setSaving(false);
    }
  };

  const startInlineEdit = (sub: Subscription) => {
    setInlineEditId(sub.id);
    setEditSubName(sub.name);
    setEditSubAmount(sub.amount.toString());
    setEditSubCurrency(sub.currency ?? baseCurrency);
    setEditSubFrequency(sub.frequency);
    setEditSubNextBilling(sub.next_billing);
  };

  const handleInlineSave = async (id: string) => {
    const amt = parseFloat(editSubAmount);
    if (isNaN(amt) || amt <= 0 || !editSubName.trim()) return;
    setSaving(true);
    try {
      await updateSubscription(id, {
        name: editSubName.trim(),
        amount: amt,
        currency: editSubCurrency,
        frequency: editSubFrequency,
        next_billing: editSubNextBilling,
      });
      await refresh();
      setInlineEditId(null);
    } catch (err) {
      setCommandError(err instanceof Error ? err.message : "Unable to update subscription");
    } finally {
      setSaving(false);
    }
  };

  /* Sorting */
  const [sortKey, setSortKey] = useState<"name" | "amount" | "monthly" | "next">("next");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const toggleSort = (key: typeof sortKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "next" ? "asc" : "asc");
    }
  };
  const SortIcon = ({ col }: { col: typeof sortKey }) =>
    sortKey === col ? (
      sortDir === "asc" ? (
        <ArrowUp className="ml-1 inline h-3 w-3" />
      ) : (
        <ArrowDown className="ml-1 inline h-3 w-3" />
      )
    ) : null;

  const sortSubs = (list: Subscription[]) => {
    const sorted = [...list];
    sorted.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "amount":
          cmp = a.amount - b.amount;
          break;
        case "monthly":
          cmp =
            convertCurrency(
              subscriptionMonthlyEquivalent(a.amount, a.frequency),
              a.currency ?? baseCurrency,
              baseCurrency,
              fx
            ) -
            convertCurrency(
              subscriptionMonthlyEquivalent(b.amount, b.frequency),
              b.currency ?? baseCurrency,
              baseCurrency,
              fx
            );
          break;
        case "next":
          cmp = a.next_billing.localeCompare(b.next_billing);
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });
    return sorted;
  };

  /* Computed */
  const activeSubs = useMemo(() => subscriptions.filter((s) => s.is_active), [subscriptions]);
  const inactiveSubs = useMemo(() => subscriptions.filter((s) => !s.is_active), [subscriptions]);

  const totalMonthly = useMemo(
    () =>
      activeSubs.reduce((sum, s) => {
        const monthly = subscriptionMonthlyEquivalent(s.amount, s.frequency);
        return sum + convertCurrency(monthly, s.currency ?? baseCurrency, baseCurrency, fx);
      }, 0),
    [activeSubs, fx, baseCurrency]
  );
  const totalYearly = useMemo(() => totalMonthly * 12, [totalMonthly]);

  const upcomingCount = useMemo(
    () => activeSubs.filter((s) => daysUntil(s.next_billing) <= 7).length,
    [activeSubs]
  );

  const byCategory = useMemo(() => {
    const map: Record<string, number> = {};
    for (const s of activeSubs) {
      const cat = s.category || "Other";
      const monthly = subscriptionMonthlyEquivalent(s.amount, s.frequency);
      map[cat] =
        (map[cat] || 0) + convertCurrency(monthly, s.currency ?? baseCurrency, baseCurrency, fx);
    }
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [activeSubs, fx, baseCurrency]);

  /* Form handlers */
  const resetForm = () => {
    setName("");
    setAmount("");
    setCurrency(baseCurrency);
    setFrequency("monthly");
    setCategory("Other");
    setNextBilling("");
    setIsActive(true);
    setNotes("");
    setDefaultPaymentAccountId("");
    setFormError("");
  };

  const openAdd = () => {
    resetForm();
    setShowModal(true);
    setEditing(null);
  };

  const openEdit = (sub: Subscription) => {
    setEditing(sub);
    setName(sub.name);
    setAmount(sub.amount.toString());
    setCurrency(sub.currency ?? baseCurrency);
    setFrequency(sub.frequency);
    setCategory(sub.category || "Other");
    setNextBilling(sub.next_billing);
    setIsActive(sub.is_active);
    setNotes(sub.notes || "");
    setDefaultPaymentAccountId(sub.payment_account_id ?? "");
    setFormError("");
    setShowModal(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!name.trim()) {
      setFormError("Name is required");
      return;
    }
    const amt = parseFloat(amount);
    if (isNaN(amt) || amt <= 0) {
      setFormError("Enter a valid amount");
      return;
    }
    if (!nextBilling) {
      setFormError("Next billing date is required");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        amount: amt,
        currency,
        frequency,
        category,
        next_billing: nextBilling,
        is_active: isActive,
        notes: notes.trim() || null,
        payment_account_id: defaultPaymentAccountId || null,
      };
      if (editing) {
        await updateSubscription(editing.id, payload);
      } else {
        await createSubscription(payload);
      }
      await refresh();
      setShowModal(false);
      resetForm();
      setEditing(null);
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (sub: Subscription) => {
    setCommandError("");
    try {
      await updateSubscription(sub.id, { is_active: !sub.is_active });
      await refresh();
    } catch (err) {
      setCommandError(err instanceof Error ? err.message : "Unable to update subscription");
    }
  };

  const handleDelete = async (sub: Subscription) => {
    if (!confirm(`Delete "${sub.name}" subscription?`)) return;
    setCommandError("");
    try {
      await deleteSubscription(sub.id);
      await refresh();
    } catch (err) {
      setCommandError(err instanceof Error ? err.message : "Unable to delete subscription");
    }
  };

  const openPaymentModal = (sub: Subscription) => {
    const sources = [
      ...accounts
        .filter((a) => !a.archived)
        .map((a) => ({
          id: a.id,
          name: `${a.name} (${a.type}, ${a.currency})`,
          currency: a.currency,
          version: a.version,
        })),
      ...creditCards
        .filter((c) => !c.archived)
        .map((c) => ({
          id: `cc:${c.id}`,
          name: `${c.name} (${c.currency})`,
          currency: c.currency,
          version: c.version,
        })),
    ];
    setPaymentSources(sources);
    setPayingSub({ ...sub });
    setPaymentAccountId(
      sources.find((source) => source.id.toLowerCase() === sub.payment_account_id?.toLowerCase())
        ?.id ?? ""
    );
    setPaymentDate(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/London",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date())
    );
    try {
      setPaymentNextBilling(advanceSubscriptionBilling(sub.next_billing, sub.frequency));
      setPaymentError("");
    } catch {
      setPaymentNextBilling(null);
      setPaymentError(
        "This schedule cannot advance to a valid next billing date. Edit the schedule before recording payment."
      );
    }
    setShowPaymentModal(true);
  };

  const handleMarkAsPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payingSub || paymentInFlight.current || !paymentNextBilling) return;
    setPaymentError("");

    if (!paymentAccountId) {
      setPaymentError("Please select an account or credit card");
      return;
    }

    const source = paymentSources.find((item) => item.id === paymentAccountId);
    if (!source || !paymentDate) {
      setPaymentError("Choose an active account or card and a payment date.");
      return;
    }
    const isCC = paymentAccountId.startsWith("cc:");

    paymentInFlight.current = true;
    setPaymentPending(true);
    try {
      if (authenticated) {
        await recordSubscriptionPayment(payingSub, source, paymentDate);
      } else {
        const subCurrency = payingSub.currency ?? baseCurrency;

        if (isCC) {
          const cardId = paymentAccountId.slice(3);
          const card = creditCards.find((c) => c.id === cardId);
          const cardCurrency = card?.currency ?? baseCurrency;
          const convertedAmount =
            subCurrency !== cardCurrency
              ? convertCurrency(payingSub.amount, subCurrency, cardCurrency, fx)
              : payingSub.amount;

          await createLinkedCreditCardCharge(
            {
              card_id: cardId,
              date: paymentDate,
              amount: Math.round(convertedAmount * 100) / 100,
              merchant: payingSub.name,
              category: "Bills",
              notes:
                subCurrency !== cardCurrency
                  ? `Subscription payment (${frequencyLabel(payingSub.frequency).toLowerCase()}) — ${formatMoney(payingSub.amount, subCurrency)} converted`
                  : `Subscription payment (${frequencyLabel(payingSub.frequency).toLowerCase()})`,
            },
            {
              currency: cardCurrency,
              cardName: card?.name ?? "Credit Card",
              is_recurring: true,
              recurrence: payingSub.frequency,
            }
          );
        } else {
          const account = accounts.find((a) => a.id === paymentAccountId);
          if (!account) {
            setPaymentError("Invalid account");
            return;
          }
          const acctCurrency = account.currency;
          const convertedAmount =
            subCurrency !== acctCurrency
              ? convertCurrency(payingSub.amount, subCurrency, acctCurrency, fx)
              : payingSub.amount;

          await createTransaction({
            type: "expense",
            date: paymentDate,
            amount: Math.round(convertedAmount * 100) / 100,
            currency: acctCurrency,
            category: "Bills",
            account_id: paymentAccountId,
            from_account_id: null,
            to_account_id: null,
            merchant: payingSub.name,
            notes:
              subCurrency !== acctCurrency
                ? `Subscription payment (${frequencyLabel(payingSub.frequency).toLowerCase()}) — ${formatMoney(payingSub.amount, subCurrency)} converted`
                : `Subscription payment (${frequencyLabel(payingSub.frequency).toLowerCase()})`,
            is_recurring: true,
            recurrence: payingSub.frequency,
          });
        }

        // Advance next billing date
        const newNextBilling = advanceSubscriptionBilling(
          payingSub.next_billing,
          payingSub.frequency
        );
        await updateSubscription(payingSub.id, { next_billing: newNextBilling });
      }
      setShowPaymentModal(false);
      setPayingSub(null);
      await refresh();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to record payment";
      setPaymentError(
        /stale|conflict|version|out.of.date|changed/i.test(message)
          ? `${message} Refresh and review the subscription and payment source before trying again.`
          : message
      );
    } finally {
      paymentInFlight.current = false;
      setPaymentPending(false);
    }
  };

  /* Render */
  if ((loading || !fxReady) && !showPaymentModal) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-accent-purple" />
      </div>
    );
  }

  const renderSubRow = (sub: Subscription, index: number) => {
    const days = daysUntil(sub.next_billing);
    const isOverdue = days < 0;
    const isSoon = days >= 0 && days <= 7;
    const accent = ROW_ACCENTS[index % ROW_ACCENTS.length];

    return (
      <tr
        key={sub.id}
        className={`border-b border-border-subtle last:border-0 hover:bg-bg-elevated/50 ${
          !sub.is_active ? "opacity-50" : ""
        }`}
      >
        <td className="px-4 py-3" data-field="merchant">
          {
            <div className="flex items-center gap-3">
              <span
                aria-hidden="true"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${accent.bg} ${accent.text}`}
              >
                <CreditCard className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="flex max-w-[200px] items-center gap-1.5">
                  <span className="truncate font-medium text-text-primary" title={sub.name}>
                    {sub.name}
                  </span>
                  {sub.category && (
                    <span className="shrink-0 rounded-full bg-accent-purple/20 px-2 py-0.5 text-[10px] font-medium text-accent-purple brightness-125">
                      {sub.category}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 truncate text-[11px] text-text-secondary">
                  {frequencyLabel(sub.frequency)}
                  {sub.is_active && (
                    <span className="whitespace-nowrap">
                      {" "}
                      &middot; Renews on {formatUkDate(sub.next_billing)}
                    </span>
                  )}
                </p>
              </div>
            </div>
          }
        </td>
        <td className="px-4 py-3 text-right text-text-primary font-semibold" data-field="amount">
          {showBalances ? formatMoney(sub.amount, sub.currency ?? baseCurrency) : HIDDEN_BALANCE}
        </td>
        <td className="px-4 py-3 text-right text-text-secondary" data-field="note">
          {
            <>
              {showBalances
                ? formatMoney(
                    convertCurrency(
                      subscriptionMonthlyEquivalent(sub.amount, sub.frequency),
                      sub.currency ?? baseCurrency,
                      baseCurrency,
                      fx
                    ),
                    baseCurrency
                  )
                : HIDDEN_BALANCE}
              <span className="text-[10px]">/mo</span>
            </>
          }
        </td>
        <td className="px-4 py-3 text-right" data-field="date">
          {
            <span
              className={
                isOverdue ? "text-red-400" : isSoon ? "text-yellow-400" : "text-text-secondary"
              }
            >
              {new Date(sub.next_billing + "T00:00:00").toLocaleDateString("en-GB", {
                month: "short",
                day: "numeric",
              })}
              {isOverdue && <span className="ml-1 text-[10px]">({Math.abs(days)}d overdue)</span>}
              {isSoon && !isOverdue && (
                <span className="ml-1 text-[10px]">({days === 0 ? "today" : `in ${days}d`})</span>
              )}
            </span>
          }
        </td>
        <td className="px-4 py-3 text-right" data-field="actions">
          {
            <div className="flex items-center justify-end gap-1">
              {sub.is_active && (
                <button
                  onClick={() => openPaymentModal(sub)}
                  className="rounded-lg p-1 text-text-secondary hover:bg-emerald-500/10 hover:text-emerald-400"
                  aria-label="Mark as Paid"
                  title="Mark as Paid"
                >
                  <Check className="h-4 w-4" />
                </button>
              )}
              <button
                onClick={() => handleToggleActive(sub)}
                className={`rounded-lg p-1 transition ${
                  sub.is_active
                    ? "text-emerald-400 hover:bg-emerald-500/10"
                    : "text-text-secondary hover:bg-accent-purple/10 hover:text-accent-purple"
                }`}
                title={sub.is_active ? "Pause" : "Resume"}
              >
                {sub.is_active ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              </button>
              <button
                aria-label="Edit subscription"
                onClick={() => openEdit(sub)}
                className="rounded-lg p-1 text-text-secondary hover:bg-accent-blue/10 hover:text-accent-blue"
              >
                <Pencil className="h-4 w-4" />
              </button>
              <button
                onClick={() => handleDelete(sub)}
                className="rounded-lg p-1 text-text-secondary hover:bg-red-500/10 hover:text-red-400"
                aria-label="Delete"
                title="Delete"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>
          }
        </td>
      </tr>
    );
  };

  return (
    <>
      {commandError && (
        <p role="alert" className="mb-4 rounded-xl bg-red-500/10 p-4 text-sm text-red-400">
          {commandError}
        </p>
      )}
      {authenticated && (
        <p className="mb-4 text-sm text-text-secondary">
          Schedules plan recurring bills such as Netflix, mobile plans, broadband and memberships.
          Mark as Paid records a payment you already made and advances the schedule; it does not
          send money. External notifications and automatic detection are off.
        </p>
      )}
      <div data-tour="subscriptions-header">
        <PageHeader
          title="Subscriptions"
          description="Track recurring subscriptions and memberships"
          action={
            <button
              onClick={openAdd}
              className="inline-flex items-center gap-2 rounded-xl bg-accent-purple px-4 py-2 text-sm font-medium text-white shadow-glow transition hover:-translate-y-0.5"
            >
              <Plus className="h-4 w-4" /> Add Subscription
            </button>
          }
        />
      </div>

      {/* Summary stats */}
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard
          title="Monthly Cost"
          value={m(totalMonthly)}
          icon={<DollarSign className="h-5 w-5" />}
        />
        <StatCard
          title="Yearly Cost"
          value={m(totalYearly)}
          icon={<CreditCard className="h-5 w-5" />}
        />
        <StatCard
          title="Active Subs"
          value={activeSubs.length.toString()}
          subtitle={inactiveSubs.length > 0 ? `${inactiveSubs.length} paused` : undefined}
          icon={<Play className="h-5 w-5" />}
        />
        <StatCard
          title="Due Soon"
          value={upcomingCount.toString()}
          subtitle="Within 7 days"
          icon={<Calendar className="h-5 w-5" />}
        />
      </div>

      {/* Category breakdown */}
      {byCategory.length > 0 && showBalances && (
        <div className="mb-6 rounded-2xl border border-border-subtle bg-bg-secondary p-5">
          <h3 className="mb-3 text-sm font-semibold text-text-primary">Monthly by Category</h3>
          <div className="flex flex-wrap gap-2">
            {byCategory.map(([cat, amt]) => (
              <div
                key={cat}
                className="rounded-xl border border-border-subtle bg-bg-elevated px-3 py-2 text-xs"
              >
                <span className="text-text-secondary">{cat}</span>
                <span className="ml-2 font-semibold text-text-primary">{formatMoney(amt)}/mo</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Detected subscriptions (AI) */}
      {detectedSubs.length > 0 && (
        <div className="mb-6 rounded-2xl border border-accent-purple/30 bg-accent-purple/5 p-5">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-text-primary">
            <Sparkles className="h-4 w-4 text-accent-purple" />
            Detected Recurring Charges
          </h3>
          <p className="mb-3 text-xs text-text-secondary">
            These look like subscriptions based on your transaction history.
          </p>
          <div className="space-y-2">
            {detectedSubs.map((d) => (
              <div
                key={d.merchant}
                className="flex items-center justify-between rounded-xl border border-border-subtle bg-bg-secondary px-4 py-3"
              >
                <div>
                  <p className="text-sm font-medium text-text-primary">{d.merchant}</p>
                  <p className="text-xs text-text-secondary">
                    ~{formatMoney(d.avgAmount, d.currency as CurrencyCode)} / {d.frequency} &middot;{" "}
                    {d.occurrences} occurrences &middot; {d.confidence}% confidence
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleAddDetected(d)}
                    disabled={saving}
                    className="rounded-xl bg-accent-purple px-3 py-1.5 text-xs font-medium text-white transition hover:bg-accent-purple/80 disabled:opacity-60"
                  >
                    <Plus className="mr-1 inline h-3 w-3" />
                    Add
                  </button>
                  <button
                    onClick={async () => {
                      setDetectedSubs((prev) => prev.filter((s) => s.merchant !== d.merchant));
                      try {
                        await fetch("/api/ai/dismiss-merchant", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ merchant: d.merchant }),
                        });
                      } catch {
                        /* silent */
                      }
                    }}
                    className="rounded-lg p-1 text-text-secondary hover:bg-red-500/10 hover:text-red-400"
                    title="Dismiss — won't show again"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {subscriptions.length === 0 ? (
        <EmptyState
          icon={<CreditCard className="h-6 w-6" />}
          title="No subscriptions yet"
          description="Add recurring subscriptions to track your monthly commitments."
          action={
            <button
              onClick={openAdd}
              className="rounded-xl bg-accent-purple px-4 py-2 text-sm font-medium text-white shadow-glow transition hover:-translate-y-0.5"
            >
              Add Subscription
            </button>
          }
        />
      ) : (
        <>
          <p className="mb-3 px-1 text-xs font-semibold uppercase tracking-wide text-text-secondary">
            {billsRangeLabel()}
          </p>

          {/* Active subscriptions */}
          {activeSubs.length > 0 && (
            <details open className="money-disclosure">
              <summary>
                <span className="flex items-center gap-2">
                  <Play className="h-4 w-4 text-accent-purple" />
                  Upcoming
                  <span className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-accent-purple/15 px-2 py-0.5 text-xs font-semibold text-accent-purple">
                    {activeSubs.length}
                  </span>
                </span>
                <span className="text-xs font-normal text-text-secondary">{m(totalMonthly)}/mo</span>
              </summary>
              <div className="overflow-x-auto rounded-2xl border border-border-subtle">
                <table className="money-ledger-list money-subscription-list w-full min-w-[500px] text-sm [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                  <thead>
                    <tr className="border-b border-border-subtle bg-bg-secondary">
                      <th
                        className="px-4 py-3 text-left text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("name")}
                      >
                        Subscription
                        <SortIcon col="name" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("amount")}
                      >
                        Amount
                        <SortIcon col="amount" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("monthly")}
                      >
                        Monthly Eq.
                        <SortIcon col="monthly" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("next")}
                      >
                        Next Billing
                        <SortIcon col="next" />
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-text-secondary">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortSubs(activeSubs).map((sub, i) => renderSubRow(sub, i))}
                  </tbody>
                </table>
              </div>
            </details>
          )}

          {/* Inactive subscriptions */}
          {inactiveSubs.length > 0 && (
            <details open className="money-disclosure">
              <summary>
                <span className="flex items-center gap-2">
                  <Pause className="h-4 w-4 text-text-secondary" />
                  Paused
                  <span className="inline-flex min-w-[1.5rem] items-center justify-center rounded-full bg-bg-elevated px-2 py-0.5 text-xs font-semibold text-text-secondary">
                    {inactiveSubs.length}
                  </span>
                </span>
              </summary>
              <div className="overflow-x-auto rounded-2xl border border-border-subtle">
                <table className="money-ledger-list money-subscription-list w-full min-w-[500px] text-sm [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                  <thead>
                    <tr className="border-b border-border-subtle bg-bg-secondary">
                      <th
                        className="px-4 py-3 text-left text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("name")}
                      >
                        Subscription
                        <SortIcon col="name" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("amount")}
                      >
                        Amount
                        <SortIcon col="amount" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("monthly")}
                      >
                        Monthly Eq.
                        <SortIcon col="monthly" />
                      </th>
                      <th
                        className="px-4 py-3 text-right text-xs font-medium text-text-secondary cursor-pointer select-none hover:text-text-primary"
                        onClick={() => toggleSort("next")}
                      >
                        Next Billing
                        <SortIcon col="next" />
                      </th>
                      <th className="px-4 py-3 text-right text-xs font-medium text-text-secondary">
                        Actions
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortSubs(inactiveSubs).map((sub, i) => renderSubRow(sub, i))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </>
      )}

      {/* Add / Edit Modal */}
      <Modal
        open={showModal}
        onClose={() => {
          setShowModal(false);
          setEditing(null);
          resetForm();
        }}
        title={editing ? "Edit Subscription" : "Add Subscription"}
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-1"
              >
                Name
              </label>
              <input
                type="text"
                aria-label="Name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Netflix, Spotify…"
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-1"
              />
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-2"
              >
                Category
              </label>
              <select
                aria-label="Category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-2"
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-3"
              >
                Amount ({currency})
              </label>
              <input
                type="number"
                step="0.01"
                aria-label="Amount"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="9.99"
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-3"
              />
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-4"
              >
                Currency
              </label>
              <select
                aria-label="Currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-4"
              >
                <option value="GBP">GBP</option>
                <option value="EUR">EUR</option>
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
                <option value="EGP">EGP</option>
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-5"
              >
                Frequency
              </label>
              <select
                aria-label="Frequency"
                value={frequency}
                onChange={(e) => setFrequency(e.target.value as RecurrenceFrequency)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-5"
              >
                <option value="weekly">Weekly</option>
                <option value="bi-weekly">Bi-weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="subscriptions-field-6"
              >
                Next Billing Date
              </label>
              <input
                type="date"
                aria-label="Next billing date"
                value={nextBilling}
                onChange={(e) => setNextBilling(e.target.value)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="subscriptions-field-6"
              />
            </div>
            <div className="flex items-end">
              <label className="flex items-center gap-2 text-sm text-text-secondary pb-2">
                <input
                  type="checkbox"
                  checked={isActive}
                  onChange={(e) => setIsActive(e.target.checked)}
                  className="h-4 w-4 rounded border-border-subtle accent-accent-purple"
                />
                Active
              </label>
            </div>
          </div>
          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="subscriptions-field-7"
            >
              Notes (optional)
            </label>
            <input
              type="text"
              aria-label="Notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Shared with family, annual plan…"
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="subscriptions-field-7"
            />
          </div>
          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="subscriptions-field-8"
            >
              Default pay from (account or card)
            </label>
            <p className="mb-2 text-[11px] text-text-secondary">
              Link this subscription to an account or credit card. When you mark as paid, this will
              be pre-selected (you can still change it).
            </p>
            <select
              aria-label="Default pay from"
              value={defaultPaymentAccountId}
              onChange={(e) => setDefaultPaymentAccountId(e.target.value)}
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="subscriptions-field-8"
            >
              <option value="">None — choose each time</option>
              {accounts.length > 0 && (
                <optgroup label="Accounts">
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.type}, {a.currency})
                    </option>
                  ))}
                </optgroup>
              )}
              {creditCards.length > 0 && (
                <optgroup label="Credit Cards">
                  {creditCards.map((cc) => (
                    <option key={cc.id} value={`cc:${cc.id}`}>
                      {cc.name} ({cc.currency})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
          {formError && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">{formError}</p>
          )}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => {
                setShowModal(false);
                setEditing(null);
                resetForm();
              }}
              className="flex-1 rounded-xl border border-border-subtle px-4 py-2.5 text-sm text-text-primary transition hover:bg-bg-elevated"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-accent-purple px-4 py-2.5 text-sm font-medium text-white shadow-glow transition hover:-translate-y-0.5 disabled:opacity-60"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              {editing ? "Save Changes" : "Add Subscription"}
            </button>
          </div>
        </form>
      </Modal>

      {/* Payment Modal */}
      <Modal open={showPaymentModal} onClose={closePaymentModal} title="Mark as Paid">
        {payingSub && (
          <form onSubmit={handleMarkAsPaid} className="space-y-4">
            <div className="rounded-lg border border-border-subtle bg-bg-elevated p-4">
              <div className="text-sm text-text-secondary mb-1">Subscription</div>
              <div className="text-lg font-semibold text-text-primary">{payingSub.name}</div>
              <div className="mt-2 text-sm text-text-secondary">
                Amount:{" "}
                <span className="font-semibold text-text-primary">
                  {showBalances
                    ? formatMoney(payingSub.amount, payingSub.currency ?? baseCurrency)
                    : HIDDEN_BALANCE}
                </span>
              </div>
              {(() => {
                const isCC = paymentAccountId.startsWith("cc:");
                const subCur = payingSub.currency ?? baseCurrency;
                if (!showBalances || authenticated) return null;
                if (isCC) {
                  const card = creditCards.find((c) => c.id === paymentAccountId.slice(3));
                  if (card && card.currency !== subCur) {
                    const converted = convertCurrency(payingSub.amount, subCur, card.currency, fx);
                    return (
                      <div className="mt-1 text-sm text-yellow-400">
                        ≈ {formatMoney(Math.round(converted * 100) / 100, card.currency)} will be
                        charged
                      </div>
                    );
                  }
                } else {
                  const selectedAcct = accounts.find((a) => a.id === paymentAccountId);
                  if (selectedAcct && selectedAcct.currency !== subCur) {
                    const converted = convertCurrency(
                      payingSub.amount,
                      subCur,
                      selectedAcct.currency,
                      fx
                    );
                    return (
                      <div className="mt-1 text-sm text-yellow-400">
                        ≈ {formatMoney(Math.round(converted * 100) / 100, selectedAcct.currency)}{" "}
                        will be deducted
                      </div>
                    );
                  }
                }
                return null;
              })()}
            </div>

            <div>
              <label
                htmlFor="subscription-payment-date"
                className="mb-1 block text-xs font-medium text-text-secondary"
              >
                Payment date
              </label>
              <input
                id="subscription-payment-date"
                type="date"
                required
                disabled={paymentPending}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary"
              />
            </div>
            <div>
              <label
                htmlFor="subscription-payment-source"
                className="mb-1 block text-xs font-medium text-text-secondary"
              >
                Pay from
              </label>
              <select
                id="subscription-payment-source"
                disabled={paymentPending}
                value={paymentAccountId}
                onChange={(e) => setPaymentAccountId(e.target.value)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary"
              >
                <option value="">Select account or card…</option>
                {paymentSources.map((source) => (
                  <option key={source.id} value={source.id}>
                    {source.name}
                  </option>
                ))}
              </select>
              {paymentSources.length === 0 && (
                <p className="mt-2 text-xs text-yellow-400">
                  Create an active account or credit card first.
                </p>
              )}
            </div>

            {paymentError && (
              <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">
                {paymentError}
              </p>
            )}

            <div className="rounded-lg border border-accent-blue/20 bg-accent-blue/5 px-4 py-2.5 text-xs text-text-secondary">
              This records an actual payment only; it does not send money. It will{" "}
              {paymentAccountId.startsWith("cc:")
                ? "add one credit card charge with one linked expense"
                : "create an expense transaction"}{" "}
              and advance the next billing date by one cycle to{" "}
              <span className="font-semibold text-text-primary">
                {paymentNextBilling
                  ? new Date(paymentNextBilling + "T00:00:00Z").toLocaleDateString("en-GB", {
                      timeZone: "UTC",
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })
                  : "an unavailable date"}
              </span>
              .
            </div>

            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={closePaymentModal}
                disabled={paymentPending}
                className="flex-1 rounded-xl border border-border-subtle px-4 py-2.5 text-sm text-text-primary transition hover:bg-bg-elevated"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={paymentPending || paymentSources.length === 0 || !paymentNextBilling}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-medium text-white shadow-glow transition hover:-translate-y-0.5 disabled:opacity-60"
              >
                {paymentPending && <Loader2 className="h-4 w-4 animate-spin" />}
                Mark as Paid
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
