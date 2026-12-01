"use client";
import { isAuthenticatedMainApp } from "@/lib/workspace/main-client";
import { TransactionEditDialog, EditField } from "../components/transaction-edit-dialog";

import { useState, useMemo, useCallback, useEffect } from "react";
import { useMoneyData } from "../hooks/use-money-data";
import { useMoneyFx } from "../hooks/use-money-fx";
import {
  PageHeader,
  Modal,
  formatMoney,
  HIDDEN_BALANCE,
  EmptyState,
  todayEST,
} from "../components/money-ui";
import {
  PiggyBank,
  Loader2,
  Plus,
  Trash2,
  Wallet,
  TrendingUp,
  Pencil,
  ArrowRightLeft,
  Check,
  X,
  ArrowUp,
  ArrowDown,
  BookOpen,
} from "lucide-react";
import {
  createAccount,
  updateAccount,
  deleteAccount as deleteAccountApi,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  computeCreditCardBalance,
  reorderAccounts,
} from "@/lib/money/queries";
import type {
  AccountType,
  Account,
  CurrencyCode,
  TransactionWithBalance,
} from "@/lib/money/database.types";
import { convertCurrency } from "@/lib/money/fx";
import { format } from "date-fns";
import { useBalanceVisibility } from "../balance-visibility-provider";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  rectSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable";
import { SortableCard } from "../components/sortable-card";
import { CARD_COLORS, cardColorClasses } from "../components/card-colors";

export function AccountsContent() {
  const {
    accounts,
    transactions,
    balances,
    creditCards,
    creditCardCharges,
    creditCardPayments,
    settings,
    loading,
    refresh,
  } = useMoneyData();
  const [orderError, setOrderError] = useState("");
  const [reordering, setReordering] = useState(false);
  const [orderedAccounts, setOrderedAccounts] = useState<Account[]>([]);
  // Mirror server-provided order locally so drag-end can update optimistically.
  useEffect(() => {
    setOrderedAccounts(accounts);
  }, [accounts]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    if (reordering) return;
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = orderedAccounts.findIndex((a) => a.id === active.id);
    const newIdx = orderedAccounts.findIndex((a) => a.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    // Only allow reorder within the same archived group (active or archived)
    if (orderedAccounts[oldIdx].archived !== orderedAccounts[newIdx].archived) return;
    const next = arrayMove(orderedAccounts, oldIdx, newIdx);
    setOrderedAccounts(next);
    setReordering(true);
    setOrderError("");
    try {
      // Persist positions for each archive group independently so the seeded
      // positions stay contiguous when items are added/archived later.
      const activeIds = next.filter((a) => !a.archived).map((a) => a.id);
      const archivedIds = next.filter((a) => a.archived).map((a) => a.id);
      if (isAuthenticatedMainApp()) await reorderAccounts([...activeIds, ...archivedIds], next);
      else await Promise.all([reorderAccounts(activeIds), reorderAccounts(archivedIds)]);
      await refresh();
    } catch (error) {
      setOrderedAccounts(accounts);
      setOrderError(error instanceof Error ? error.message : "Unable to save account order.");
    } finally {
      setReordering(false);
    }
  };
  const { fx, ready: fxReady } = useMoneyFx();
  const { showBalances } = useBalanceVisibility();
  const baseCurrency: CurrencyCode = settings?.base_currency ?? "GBP";
  const m = (v: number) => (showBalances ? formatMoney(v, baseCurrency) : HIDDEN_BALANCE);
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("checking");
  const [currency, setCurrency] = useState<CurrencyCode>("GBP");
  const [startingBalance, setStartingBalance] = useState("");
  const [formError, setFormError] = useState("");

  // Edit state
  const [editing, setEditing] = useState<Account | null>(null);
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<AccountType>("checking");
  const [editCurrency, setEditCurrency] = useState<CurrencyCode>("GBP");
  const [editStarting, setEditStarting] = useState("");
  const [editColor, setEditColor] = useState<string | null>(null);
  const [editArchived, setEditArchived] = useState(false);
  const [editError, setEditError] = useState("");

  // Transfer state
  const [showTransfer, setShowTransfer] = useState(false);
  const [transferFrom, setTransferFrom] = useState("");
  const [transferTo, setTransferTo] = useState("");
  const [transferAmount, setTransferAmount] = useState("");
  const [transferReceivedAmount, setTransferReceivedAmount] = useState("");
  const [transferRate, setTransferRate] = useState("");
  const [transferNote, setTransferNote] = useState("");
  const [transferError, setTransferError] = useState("");
  const [transferDate, setTransferDate] = useState(todayEST());

  // Balance correction state
  const [showCorrection, setShowCorrection] = useState(false);
  const [correctionAccountId, setCorrectionAccountId] = useState("");
  const [correctionAmount, setCorrectionAmount] = useState("");
  const [correctionError, setCorrectionError] = useState("");

  // Inline transfer edit state
  const [editingTransferId, setEditingTransferId] = useState<string | null>(null);
  const [editTxDate, setEditTxDate] = useState("");
  const [editTxFrom, setEditTxFrom] = useState("");
  const [editTxTo, setEditTxTo] = useState("");
  const [editTxAmount, setEditTxAmount] = useState("");
  const [editTxReceivedAmount, setEditTxReceivedAmount] = useState("");
  const [editTxNote, setEditTxNote] = useState("");

  // Transfer sorting
  // Running balance ledger state
  const [ledgerAccountId, setLedgerAccountId] = useState<string>("");
  const [ledgerTxs, setLedgerTxs] = useState<TransactionWithBalance[]>([]);
  const [ledgerLoading, setLedgerLoading] = useState(false);

  const loadLedger = useCallback(
    async (accountId: string) => {
      if (!accountId) return;
      setLedgerAccountId(accountId);
      setLedgerLoading(true);
      try {
        const res = await fetch(
          `${process.env.NEXT_PUBLIC_AUTHENTICATED_APP === "true" ? "/api/workspace/running-balance" : "/api/running-balance"}?account_id=${accountId}`
        );
        const data = await res.json();
        if (res.ok) {
          setLedgerTxs(data.transactions || []);
        }
      } catch {
        /* ignore */
      } finally {
        setLedgerLoading(false);
      }
    },
    [setLedgerAccountId, setLedgerLoading, setLedgerTxs]
  );

  const [txSortKey, setTxSortKey] = useState<"date" | "from" | "to" | "amount">("date");
  const [txSortDir, setTxSortDir] = useState<"asc" | "desc">("desc");
  const toggleTxSort = (key: typeof txSortKey) => {
    if (txSortKey === key) setTxSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setTxSortKey(key);
      setTxSortDir(key === "date" ? "desc" : "asc");
    }
  };
  const TxSortIcon = ({ col }: { col: typeof txSortKey }) =>
    txSortKey === col ? (
      txSortDir === "asc" ? (
        <ArrowUp className="ml-1 inline h-3 w-3" />
      ) : (
        <ArrowDown className="ml-1 inline h-3 w-3" />
      )
    ) : null;

  // Ledger sorting
  const [ledgerSortKey, setLedgerSortKey] = useState<
    "date" | "type" | "description" | "amount" | "balance"
  >("date");
  const [ledgerSortDir, setLedgerSortDir] = useState<"asc" | "desc">("desc");
  const toggleLedgerSort = (key: typeof ledgerSortKey) => {
    if (ledgerSortKey === key) setLedgerSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setLedgerSortKey(key);
      setLedgerSortDir(key === "date" ? "desc" : "asc");
    }
  };
  const LedgerSortIcon = ({ col }: { col: typeof ledgerSortKey }) =>
    ledgerSortKey === col ? (
      ledgerSortDir === "asc" ? (
        <ArrowUp className="ml-1 inline h-3 w-3" />
      ) : (
        <ArrowDown className="ml-1 inline h-3 w-3" />
      )
    ) : null;

  const sortedLedgerTxs = useMemo(() => {
    const sorted = [...ledgerTxs];
    sorted.sort((a, b) => {
      let cmp = 0;
      switch (ledgerSortKey) {
        case "date":
          cmp = a.date.localeCompare(b.date);
          break;
        case "type":
          cmp = a.type.localeCompare(b.type);
          break;
        case "description":
          cmp = (a.merchant || a.category || a.notes || "").localeCompare(
            b.merchant || b.category || b.notes || ""
          );
          break;
        case "amount":
          cmp = a.signed_amount - b.signed_amount;
          break;
        case "balance":
          cmp = a.running_balance - b.running_balance;
          break;
      }
      if (cmp === 0) {
        cmp = a.date.localeCompare(b.date);
        if (cmp === 0) cmp = (a.created_at || "").localeCompare(b.created_at || "");
      }
      return ledgerSortDir === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [ledgerTxs, ledgerSortKey, ledgerSortDir]);

  const startEditTransfer = (tx: {
    id: string;
    date: string;
    from_account_id: string | null;
    to_account_id: string | null;
    amount: number;
    received_amount: number | null;
    notes: string | null;
  }) => {
    setEditingTransferId(tx.id);
    setEditTxDate(tx.date);
    setEditTxFrom(tx.from_account_id || "");
    setEditTxTo(tx.to_account_id || "");
    setEditTxAmount(tx.amount.toString());
    setEditTxReceivedAmount(tx.received_amount?.toString() || "");
    setEditTxNote(tx.notes || "");
  };

  const handleSaveTransfer = async (id: string) => {
    const amt = parseFloat(editTxAmount);
    if (isNaN(amt) || amt <= 0) return;
    if (!editTxFrom || !editTxTo || editTxFrom === editTxTo)
      throw new Error("Choose two different accounts.");
    const fromA = accounts.find((a) => a.id === editTxFrom);
    const toA = accounts.find((a) => a.id === editTxTo);
    const isCross = fromA && toA && fromA.currency !== toA.currency;
    const recv = isCross ? parseFloat(editTxReceivedAmount) : null;
    if (isCross && (!recv || recv <= 0))
      throw new Error("Enter the amount received in the destination currency.");
    setSaving(true);
    try {
      await updateTransaction(id, {
        date: editTxDate,
        amount: amt,
        from_account_id: editTxFrom,
        to_account_id: editTxTo,
        notes: editTxNote.trim() || null,
        received_amount: recv,
      });
      await refresh();
      setEditingTransferId(null);
    } finally {
      setSaving(false);
    }
  };

  const cashTotalBase = accounts
    .filter((a) => a.type === "checking")
    .reduce((sum, a) => {
      const bal = balances[a.id] || 0;
      return sum + convertCurrency(bal, a.currency, baseCurrency, fx);
    }, 0);
  const investTotalBase = accounts
    .filter((a) => a.type === "investing")
    .reduce((sum, a) => {
      const bal = balances[a.id] || 0;
      return sum + convertCurrency(bal, a.currency, baseCurrency, fx);
    }, 0);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!name.trim()) {
      setFormError("Name is required");
      return;
    }
    setSaving(true);
    try {
      const sb = parseFloat(startingBalance) || 0;
      await createAccount({ name: name.trim(), type, currency, starting_balance: sb });
      await refresh();
      setShowAdd(false);
      setName("");
      setStartingBalance("");
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : "Failed to create");
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (acct: Account) => {
    setEditing(acct);
    setEditName(acct.name);
    setEditType(acct.type);
    setEditCurrency(acct.currency);
    setEditStarting((acct.starting_balance ?? 0).toString());
    setEditColor(acct.color ?? null);
    setEditArchived(acct.archived ?? false);
    setEditError("");
  };

  const fromAcct = accounts.find((a) => a.id === transferFrom);
  const toAcct = accounts.find((a) => a.id === transferTo);
  const isCrossCurrency = !!(fromAcct && toAcct && fromAcct.currency !== toAcct.currency);

  const computeDefaultRate = useCallback(() => {
    if (!fromAcct || !toAcct || fromAcct.currency === toAcct.currency) return "";
    return convertCurrency(1, fromAcct.currency, toAcct.currency, fx).toFixed(4);
  }, [fromAcct, toAcct, fx]);

  useEffect(() => {
    if (isCrossCurrency) {
      const r = computeDefaultRate();
      if (r) {
        setTransferRate(r);
        const amt = parseFloat(transferAmount);
        if (amt > 0) setTransferReceivedAmount((amt * parseFloat(r)).toFixed(2));
      }
    } else {
      setTransferRate("");
      setTransferReceivedAmount("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferFrom, transferTo, isCrossCurrency, computeDefaultRate]);

  const handleFromAmountChange = (val: string) => {
    setTransferAmount(val);
    const amt = parseFloat(val);
    const rate = parseFloat(transferRate);
    if (amt > 0 && rate > 0) setTransferReceivedAmount((amt * rate).toFixed(2));
  };

  const handleReceivedAmountChange = (val: string) => {
    setTransferReceivedAmount(val);
    const recv = parseFloat(val);
    const rate = parseFloat(transferRate);
    if (recv > 0 && rate > 0) setTransferAmount((recv / rate).toFixed(2));
  };

  const handleRateChange = (val: string) => {
    setTransferRate(val);
    const rate = parseFloat(val);
    const amt = parseFloat(transferAmount);
    if (rate > 0 && amt > 0) setTransferReceivedAmount((amt * rate).toFixed(2));
  };

  const handleTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError("");
    if (!transferFrom) {
      setTransferError("Select source account");
      return;
    }
    if (!transferTo) {
      setTransferError("Select destination account");
      return;
    }
    if (transferFrom === transferTo) {
      setTransferError("Pick two different accounts");
      return;
    }
    const amt = parseFloat(transferAmount);
    if (!amt || amt <= 0) {
      setTransferError("Enter a valid amount");
      return;
    }
    if (!fromAcct || !toAcct) {
      setTransferError("Invalid account selection");
      return;
    }

    let receivedAmount: number | null = null;
    if (isCrossCurrency) {
      receivedAmount = parseFloat(transferReceivedAmount);
      if (!receivedAmount || receivedAmount <= 0) {
        setTransferError("Enter the received amount");
        return;
      }
    }

    setSaving(true);
    try {
      await createTransaction({
        type: "transfer",
        date: transferDate,
        amount: amt,
        currency: fromAcct.currency,
        category: "Transfer",
        account_id: null,
        from_account_id: transferFrom,
        to_account_id: transferTo,
        merchant: null,
        notes: transferNote.trim() || null,
        is_recurring: false,
        recurrence: null,
        received_amount: receivedAmount,
      });
      await refresh();
      setShowTransfer(false);
      setTransferFrom("");
      setTransferTo("");
      setTransferAmount("");
      setTransferReceivedAmount("");
      setTransferRate("");
      setTransferNote("");
      setTransferDate(todayEST());
    } catch (err: unknown) {
      setTransferError(err instanceof Error ? err.message : "Transfer failed");
    } finally {
      setSaving(false);
    }
  };

  const handleCorrection = async (e: React.FormEvent) => {
    e.preventDefault();
    setCorrectionError("");
    const acct = accounts.find((a) => a.id === correctionAccountId);
    if (!acct) {
      setCorrectionError("Invalid account");
      return;
    }
    const target = parseFloat(correctionAmount);
    if (isNaN(target)) {
      setCorrectionError("Enter a valid amount");
      return;
    }
    const current = balances[acct.id] || 0;
    const diff = Math.round((target - current) * 100) / 100;
    if (diff === 0) {
      setCorrectionError("Balance already matches");
      return;
    }

    setSaving(true);
    try {
      await createTransaction({
        type: "correction",
        date: todayEST(),
        amount: Math.abs(diff),
        currency: acct.currency,
        category: "Balance Correction",
        account_id: null,
        from_account_id: diff < 0 ? acct.id : null,
        to_account_id: diff > 0 ? acct.id : null,
        merchant: null,
        notes: `Corrected from ${formatMoney(current, acct.currency)} to ${formatMoney(target, acct.currency)}`,
        is_recurring: false,
        recurrence: null,
      });
      await refresh();
      setShowCorrection(false);
    } catch (err: unknown) {
      setCorrectionError(err instanceof Error ? err.message : "Correction failed");
    } finally {
      setSaving(false);
    }
  };

  const openCorrection = (acctId: string) => {
    setCorrectionAccountId(acctId);
    setCorrectionAmount("");
    setCorrectionError("");
    setShowCorrection(true);
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setEditError("");
    if (!editName.trim()) {
      setEditError("Name is required");
      return;
    }
    setSaving(true);
    try {
      await updateAccount(editing.id, {
        name: editName.trim(),
        type: editType,
        currency: editCurrency,
        starting_balance: parseFloat(editStarting) || 0,
        color: editColor,
        archived: editArchived,
      });
      await refresh();
      setEditing(null);
    } catch (err: unknown) {
      setEditError(err instanceof Error ? err.message : "Failed to update");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string, accountName: string) => {
    const linkedTxs = transactions.filter(
      (t) => t.account_id === id || t.from_account_id === id || t.to_account_id === id
    );
    if (linkedTxs.length > 0) {
      const ok = confirm(
        `"${accountName}" has ${linkedTxs.length} linked transaction(s). These references will be cleared. Continue?`
      );
      if (!ok) return;
    } else {
      if (!confirm(`Delete "${accountName}"?`)) return;
    }
    await deleteAccountApi(id);
    await refresh();
  };

  if (loading || !fxReady) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-accent-purple" />
      </div>
    );
  }

  return (
    <>
      {orderError && (
        <div role="alert" className="mb-4 rounded-xl border border-red-400 p-4">
          {orderError}
        </div>
      )}
      <PageHeader
        title="Accounts"
        description="Manage your financial accounts"
        action={
          <div className="flex items-center gap-2">
            {accounts.length >= 2 && (
              <button
                onClick={() => setShowTransfer(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-border-subtle bg-bg-secondary px-4 py-2 text-sm font-medium text-text-primary transition hover:-translate-y-0.5 hover:border-accent-blue/40"
              >
                <ArrowRightLeft className="h-4 w-4" /> Transfer
              </button>
            )}
            <button
              onClick={() => setShowAdd(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-accent-purple px-4 py-2 text-sm font-medium text-white shadow-glow transition hover:-translate-y-0.5"
            >
              <Plus className="h-4 w-4" /> Add Account
            </button>
          </div>
        }
      />

      <div className="money-surface mb-6 p-6 sm:p-8">
        <p className="text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
          Net balance · All accounts
        </p>
        <p className="mt-2 text-4xl font-bold tracking-[-0.03em] text-text-primary sm:text-5xl">
          {m(cashTotalBase + investTotalBase)}
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-sm text-text-secondary">
          <span className="inline-flex items-center gap-1.5">
            <Wallet className="h-3.5 w-3.5" />
            Current accounts <span className="font-semibold text-text-primary">{m(cashTotalBase)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5" />
            Investing <span className="font-semibold text-text-primary">{m(investTotalBase)}</span>
          </span>
          <span>
            {accounts.length} account{accounts.length !== 1 ? "s" : ""}
          </span>
        </div>
      </div>

      {accounts.length === 0 ? (
        <EmptyState
          icon={<PiggyBank className="h-6 w-6" />}
          title="No accounts"
          description="Create your first account to start tracking."
        />
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={orderedAccounts.map((a) => a.id)} strategy={rectSortingStrategy}>
            <div className="space-y-6">
              {(
                [
                  { key: "checking", label: "Current accounts" },
                  { key: "investing", label: "Investing" },
                ] as const
              ).map((group) => {
                const groupAccounts = orderedAccounts.filter((a) => a.type === group.key);
                if (groupAccounts.length === 0) return null;
                return (
                  <section key={group.key}>
                    <h2 className="mb-2 px-1 text-xs font-semibold uppercase tracking-[0.1em] text-text-secondary">
                      {group.label}
                    </h2>
                    <div className="flex flex-col gap-3">
                      {groupAccounts.map((acct) => {
                        const bal = balances[acct.id] || 0;
                        const isNegative = bal < 0;
                        const txCount = transactions.filter(
                          (t) =>
                            t.account_id === acct.id ||
                            t.from_account_id === acct.id ||
                            t.to_account_id === acct.id
                        ).length;
                        const fallbackClasses =
                          acct.type === "investing"
                            ? { icon: "bg-emerald-500/10 text-emerald-400", bar: "bg-emerald-500" }
                            : { icon: "bg-accent-blue/10 text-accent-blue", bar: "bg-accent-blue" };
                        const colorClasses = cardColorClasses(acct.color, fallbackClasses);
                        return (
                          <SortableCard key={acct.id} id={acct.id}>
                            {({ renderHandle }) => (
                              <div
                                className={`money-surface money-interactive-surface overflow-hidden ${acct.archived ? "opacity-60" : ""}`}
                              >
                                <div className="flex items-center gap-3 p-4 sm:p-5">
                                  <div
                                    className={`flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full ${colorClasses.icon}`}
                                  >
                                    {acct.type === "investing" ? (
                                      <TrendingUp className="h-5 w-5" />
                                    ) : (
                                      <Wallet className="h-5 w-5" />
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <h3 className="truncate text-sm font-semibold text-text-primary">
                                      {acct.name}
                                      {acct.archived && (
                                        <span className="ml-2 rounded bg-bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-text-secondary">
                                          Archived
                                        </span>
                                      )}
                                    </h3>
                                    <p className="truncate text-xs text-text-secondary">
                                      {acct.type === "investing" ? "Investing" : "Current account"} •{" "}
                                      {acct.currency}
                                    </p>
                                  </div>
                                  <div className="flex-shrink-0 text-right">
                                    <p
                                      className={`text-lg font-bold sm:text-xl ${isNegative ? "text-accent-pink" : "text-text-primary"}`}
                                    >
                                      {showBalances ? formatMoney(bal, acct.currency) : HIDDEN_BALANCE}
                                    </p>
                                    {(() => {
                                      // Pending CC payments for this account
                                      const pendingCC = creditCards
                                        .filter((c) => c.linked_account_id === acct.id)
                                        .reduce((sum, c) => {
                                          const ccBal = computeCreditCardBalance(
                                            c.id,
                                            creditCardCharges,
                                            creditCardPayments,
                                            c
                                          );
                                          return sum + (ccBal > 0 ? ccBal : 0);
                                        }, 0);
                                      const afterCC = bal - pendingCC;
                                      return showBalances && pendingCC > 0 ? (
                                        <p className="mt-0.5 text-[10px] text-text-secondary">
                                          After CC: {formatMoney(afterCC, acct.currency)}
                                        </p>
                                      ) : null;
                                    })()}
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle px-4 py-2.5 sm:px-5">
                                  <p className="text-xs text-text-secondary">
                                    {txCount} transaction{txCount !== 1 ? "s" : ""}
                                    {(acct.starting_balance ?? 0) > 0 && (
                                      <>
                                        {" "}
                                        · Starting:{" "}
                                        {showBalances
                                          ? formatMoney(acct.starting_balance ?? 0, acct.currency)
                                          : HIDDEN_BALANCE}
                                      </>
                                    )}
                                  </p>
                                  <div className="flex items-center gap-1">
                                    <button
                                      onClick={() => loadLedger(acct.id)}
                                      className="rounded-lg p-1.5 text-text-secondary hover:bg-accent-blue/10 hover:text-accent-blue"
                                      aria-label="Ledger"
                                      title="Ledger"
                                    >
                                      <BookOpen className="h-4 w-4" />
                                    </button>
                                    <button
                                      onClick={() => openCorrection(acct.id)}
                                      className="rounded-lg p-1.5 text-text-secondary hover:bg-accent-purple/10 hover:text-accent-purple"
                                      aria-label="Correct balance"
                                      title="Correct balance"
                                    >
                                      <Check className="h-4 w-4" />
                                    </button>
                                    {renderHandle()}
                                    <button
                                      onClick={() => openEdit(acct)}
                                      className="rounded-lg p-1.5 text-text-secondary hover:bg-accent-blue/10 hover:text-accent-blue"
                                      aria-label="Edit"
                                      title="Edit"
                                    >
                                      <Pencil className="h-4 w-4" />
                                    </button>
                                    <button
                                      onClick={() => handleDelete(acct.id, acct.name)}
                                      className="rounded-lg p-1.5 text-text-secondary hover:bg-red-500/10 hover:text-red-400"
                                      aria-label="Delete"
                                      title="Delete"
                                    >
                                      <Trash2 className="h-4 w-4" />
                                    </button>
                                  </div>
                                </div>
                              </div>
                            )}
                          </SortableCard>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {/* Transfer History */}
      {(() => {
        const transfers = transactions.filter((t) => t.type === "transfer");
        if (transfers.length === 0) return null;
        const accountName = (id: string | null) => accounts.find((a) => a.id === id)?.name ?? "—";
        const sortedTransfers = [...transfers].sort((a, b) => {
          let cmp = 0;
          switch (txSortKey) {
            case "date":
              cmp = a.date.localeCompare(b.date);
              break;
            case "amount":
              cmp = a.amount - b.amount;
              break;
            case "from":
              cmp = accountName(a.from_account_id).localeCompare(accountName(b.from_account_id));
              break;
            case "to":
              cmp = accountName(a.to_account_id).localeCompare(accountName(b.to_account_id));
              break;
          }
          return txSortDir === "asc" ? cmp : -cmp;
        });
        return (
          <section className="mt-8">
            <h2 className="mb-3 text-base font-semibold text-text-primary flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-accent-blue" />
              Transfer History
            </h2>
            <div className="overflow-x-auto rounded-2xl border border-border-subtle">
              <table className="w-full min-w-[500px] text-sm [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                <thead>
                  <tr className="border-b border-border-subtle bg-bg-secondary">
                    <th
                      className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                      onClick={() => toggleTxSort("date")}
                    >
                      Date
                      <TxSortIcon col="date" />
                    </th>
                    <th
                      className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                      onClick={() => toggleTxSort("from")}
                    >
                      From
                      <TxSortIcon col="from" />
                    </th>
                    <th
                      className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                      onClick={() => toggleTxSort("to")}
                    >
                      To
                      <TxSortIcon col="to" />
                    </th>
                    <th
                      className="px-3 py-3 text-right text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                      onClick={() => toggleTxSort("amount")}
                    >
                      Amount
                      <TxSortIcon col="amount" />
                    </th>
                    <th className="hidden sm:table-cell px-4 py-3 text-left text-xs font-medium text-text-secondary">
                      Note
                    </th>
                    <th className="px-3 py-3 text-right text-xs font-medium text-text-secondary sm:px-4">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedTransfers.map((tx) => {
                    return (
                      <tr
                        key={tx.id}
                        className="border-b border-border-subtle last:border-0 hover:bg-bg-elevated/50"
                      >
                        <td className="whitespace-nowrap px-3 py-3 text-text-primary sm:px-4">
                          {format(new Date(tx.date + "T00:00:00"), "d MMM yyyy")}
                        </td>
                        <td className="px-3 py-3 text-text-primary sm:px-4">
                          {
                            <span
                              className="block max-w-[130px] truncate"
                              title={accountName(tx.from_account_id)}
                            >
                              {accountName(tx.from_account_id)}
                            </span>
                          }
                        </td>
                        <td className="px-3 py-3 text-text-primary sm:px-4">
                          {
                            <span
                              className="block max-w-[130px] truncate"
                              title={
                                tx.preserved_card_payment
                                  ? tx.merchant || "Removed card"
                                  : accountName(tx.to_account_id)
                              }
                            >
                              {tx.preserved_card_payment
                                ? "Removed card"
                                : accountName(tx.to_account_id)}
                            </span>
                          }
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-right font-semibold text-accent-blue sm:px-4">
                          {showBalances ? (
                            <span>
                              {formatMoney(tx.amount, tx.currency)}
                              {tx.received_amount != null &&
                                tx.received_amount !== tx.amount &&
                                (() => {
                                  const destAcct = accounts.find((a) => a.id === tx.to_account_id);
                                  return (
                                    <span className="block text-[10px] font-normal text-text-secondary">
                                      {"→"}{" "}
                                      {formatMoney(
                                        tx.received_amount,
                                        destAcct?.currency ?? tx.currency
                                      )}
                                    </span>
                                  );
                                })()}
                            </span>
                          ) : (
                            HIDDEN_BALANCE
                          )}
                        </td>
                        <td className="hidden sm:table-cell px-4 py-3 text-text-secondary">
                          {
                            <span
                              className="block max-w-[160px] truncate"
                              title={tx.notes || undefined}
                            >
                              {tx.notes || "—"}
                            </span>
                          }
                        </td>
                        <td className="px-3 py-3 text-right sm:px-4">
                          {
                            <span className="inline-flex gap-1">
                              {tx.preserved_card_payment ? (
                                <span
                                  className="text-xs text-text-secondary"
                                  title="Bank payment retained after card deletion. This record cannot be edited or deleted."
                                >
                                  Preserved payment · Read only
                                </span>
                              ) : (
                                <>
                                  <button
                                    aria-label="Edit transfer"
                                    onClick={() => startEditTransfer(tx)}
                                    className="rounded-lg p-1 text-text-secondary hover:bg-accent-blue/10 hover:text-accent-blue"
                                  >
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    onClick={async () => {
                                      if (!confirm("Delete this transfer?")) return;
                                      await deleteTransaction(tx.id);
                                      await refresh();
                                    }}
                                    className="rounded-lg p-1 text-text-secondary hover:bg-red-500/10 hover:text-red-400"
                                    aria-label="Delete"
                                    title="Delete"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                            </span>
                          }
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        );
      })()}

      {/* Running Balance Ledger */}
      {ledgerAccountId &&
        (() => {
          const acct = accounts.find((a) => a.id === ledgerAccountId);
          if (!acct) return null;
          return (
            <section className="mt-8">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-base font-semibold text-text-primary flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-accent-purple" />
                  Ledger — {acct.name}
                </h2>
                <button
                  onClick={() => {
                    setLedgerAccountId("");
                    setLedgerTxs([]);
                  }}
                  className="rounded-lg p-1 text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
                  aria-label="Close"
                  title="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {ledgerLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-accent-purple" />
                </div>
              ) : ledgerTxs.length === 0 ? (
                <p className="rounded-2xl border border-border-subtle bg-bg-secondary p-6 text-center text-sm text-text-secondary">
                  No transactions for this account.
                </p>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-border-subtle">
                  <table className="w-full min-w-[600px] text-sm [&_th]:whitespace-nowrap [&_td]:whitespace-nowrap">
                    <thead>
                      <tr className="border-b border-border-subtle bg-bg-secondary">
                        <th
                          className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                          onClick={() => toggleLedgerSort("date")}
                        >
                          Date
                          <LedgerSortIcon col="date" />
                        </th>
                        <th
                          className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                          onClick={() => toggleLedgerSort("type")}
                        >
                          Type
                          <LedgerSortIcon col="type" />
                        </th>
                        <th
                          className="px-3 py-3 text-left text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                          onClick={() => toggleLedgerSort("description")}
                        >
                          Description
                          <LedgerSortIcon col="description" />
                        </th>
                        <th
                          className="px-3 py-3 text-right text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                          onClick={() => toggleLedgerSort("amount")}
                        >
                          Amount
                          <LedgerSortIcon col="amount" />
                        </th>
                        <th
                          className="px-3 py-3 text-right text-xs font-medium text-text-secondary sm:px-4 cursor-pointer select-none hover:text-text-primary"
                          onClick={() => toggleLedgerSort("balance")}
                        >
                          Balance
                          <LedgerSortIcon col="balance" />
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedLedgerTxs.map((tx) => {
                        const isPositive = tx.signed_amount >= 0;
                        return (
                          <tr
                            key={tx.id}
                            className="border-b border-border-subtle last:border-0 hover:bg-bg-elevated/50"
                          >
                            <td className="px-3 py-2.5 text-text-secondary sm:px-4">
                              {format(new Date(tx.date + "T00:00:00"), "d MMM yyyy")}
                            </td>
                            <td className="px-3 py-2.5 sm:px-4">
                              <span
                                className={`inline-flex rounded-lg px-2 py-0.5 text-[11px] font-medium ${
                                  tx.category === "CC Payment"
                                    ? "bg-accent-purple/10 text-accent-purple"
                                    : tx.type === "income"
                                      ? "bg-emerald-500/10 text-emerald-400"
                                      : tx.type === "correction"
                                        ? "bg-yellow-500/10 text-yellow-400"
                                        : tx.type === "expense"
                                          ? "bg-red-500/10 text-red-400"
                                          : "bg-accent-blue/10 text-accent-blue"
                                }`}
                              >
                                {tx.category === "CC Payment" ? "cc payment" : tx.type}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-text-primary sm:px-4">
                              <span
                                className="block max-w-[200px] truncate"
                                title={tx.merchant || tx.category || tx.notes || undefined}
                              >
                                {tx.merchant || tx.category || tx.notes || "—"}
                              </span>
                            </td>
                            <td
                              className={`px-3 py-2.5 text-right font-medium sm:px-4 ${
                                isPositive ? "text-emerald-400" : "text-red-400"
                              }`}
                            >
                              {showBalances ? (
                                <span>
                                  {isPositive ? "+" : ""}
                                  {formatMoney(tx.signed_amount, acct.currency)}
                                  {tx.currency !== acct.currency && (
                                    <span className="block text-[10px] font-normal text-text-secondary">
                                      {formatMoney(tx.amount, tx.currency)}
                                    </span>
                                  )}
                                </span>
                              ) : (
                                HIDDEN_BALANCE
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right font-semibold text-text-primary sm:px-4">
                              {showBalances
                                ? formatMoney(tx.running_balance, acct.currency)
                                : HIDDEN_BALANCE}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })()}

      {/* Add Account Modal */}
      <TransactionEditDialog
        open={!!editingTransferId}
        title="Edit Transfer"
        saving={saving}
        onClose={() => setEditingTransferId(null)}
        onSave={async () => {
          if (editingTransferId) await handleSaveTransfer(editingTransferId);
        }}
      >
        <div className="grid gap-5 sm:grid-cols-2">
          <EditField label="Date">
            <input
              aria-label="Date"
              type="date"
              required
              value={editTxDate}
              onChange={(event) => setEditTxDate(event.target.value)}
            />
          </EditField>
          <EditField label="Amount sent">
            <input
              aria-label="Amount sent"
              type="number"
              required
              min="0.01"
              step="0.01"
              value={editTxAmount}
              onChange={(event) => setEditTxAmount(event.target.value)}
            />
          </EditField>
          <EditField label="From">
            <select
              aria-label="From"
              required
              value={editTxFrom}
              onChange={(event) => setEditTxFrom(event.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
          </EditField>
          <EditField label="To">
            <select
              aria-label="To"
              required
              value={editTxTo}
              onChange={(event) => setEditTxTo(event.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.currency})
                </option>
              ))}
            </select>
          </EditField>
        </div>
        {accounts.find((a) => a.id === editTxFrom)?.currency !==
          accounts.find((a) => a.id === editTxTo)?.currency && (
          <EditField label="Amount received">
            <input
              aria-label="Amount received"
              type="number"
              required
              min="0.01"
              step="0.01"
              value={editTxReceivedAmount}
              onChange={(event) => setEditTxReceivedAmount(event.target.value)}
            />
          </EditField>
        )}
        <EditField label="Notes">
          <textarea
            aria-label="Notes"
            rows={2}
            value={editTxNote}
            onChange={(event) => setEditTxNote(event.target.value)}
          />
        </EditField>
      </TransactionEditDialog>
      <Modal open={showAdd} onClose={() => setShowAdd(false)} title="Add Account">
        <form onSubmit={handleAdd} className="space-y-4">
          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="accounts-field-1"
            >
              Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Savings"
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="accounts-field-1"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-2"
              >
                Type
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as AccountType)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-2"
              >
                <option value="checking">Current account</option>
                <option value="investing">Investing</option>
              </select>
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-3"
              >
                Currency
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-3"
              >
                <option value="GBP">GBP</option>
                <option value="EUR">EUR</option>
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
                <option value="EGP">EGP</option>
              </select>
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-4"
              >
                Starting Balance
              </label>
              <input
                type="number"
                step="0.01"
                value={startingBalance}
                onChange={(e) => setStartingBalance(e.target.value)}
                placeholder="0.00"
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-4"
              />
            </div>
          </div>
          {formError && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">{formError}</p>
          )}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowAdd(false)}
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
              Create
            </button>
          </div>
        </form>
      </Modal>

      {/* Edit Account Modal */}
      <Modal open={editing !== null} onClose={() => setEditing(null)} title="Edit Account">
        <form onSubmit={handleEdit} className="space-y-4">
          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="accounts-field-5"
            >
              Name
            </label>
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="accounts-field-5"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-6"
              >
                Type
              </label>
              <select
                value={editType}
                onChange={(e) => setEditType(e.target.value as AccountType)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-6"
              >
                <option value="checking">Current account</option>
                <option value="investing">Investing</option>
              </select>
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-7"
              >
                Currency
              </label>
              <select
                value={editCurrency}
                onChange={(e) => setEditCurrency(e.target.value as CurrencyCode)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-7"
              >
                <option value="GBP">GBP</option>
                <option value="EUR">EUR</option>
                <option value="CAD">CAD</option>
                <option value="USD">USD</option>
                <option value="EGP">EGP</option>
              </select>
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-8"
              >
                Starting Balance
              </label>
              <input
                type="number"
                step="0.01"
                value={editStarting}
                onChange={(e) => setEditStarting(e.target.value)}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-8"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-text-secondary">Color</label>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setEditColor(null)}
                aria-label="Default color"
                className={`h-7 w-7 rounded-full border border-border-subtle bg-bg-elevated text-[10px] text-text-secondary transition hover:border-accent-purple ${editColor === null ? "ring-2 ring-accent-purple ring-offset-2 ring-offset-bg-secondary" : ""}`}
              >
                –
              </button>
              {CARD_COLORS.map((c) => (
                <button
                  key={c.slug}
                  type="button"
                  onClick={() => setEditColor(c.slug)}
                  aria-label={c.slug}
                  className={`h-7 w-7 rounded-full ${c.swatch} transition hover:scale-110 ${editColor === c.slug ? "ring-2 ring-accent-purple ring-offset-2 ring-offset-bg-secondary" : ""}`}
                />
              ))}
            </div>
          </div>
          <label className="flex items-center gap-3 cursor-pointer">
            <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
              <input
                type="checkbox"
                aria-label="Archived"
                checked={editArchived}
                onChange={(event) => setEditArchived(event.target.checked)}
                className="h-4 w-4 accent-[var(--accent-blue)]"
              />
            </label>
            <span className="text-sm text-text-primary">Archive (sort to bottom)</span>
          </label>
          {editError && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">{editError}</p>
          )}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setEditing(null)}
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
              Save Changes
            </button>
          </div>
        </form>
      </Modal>

      {/* Transfer Modal */}
      <Modal
        open={showTransfer}
        onClose={() => setShowTransfer(false)}
        title="Transfer Between Accounts"
      >
        <form onSubmit={handleTransfer} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-9"
              >
                From
              </label>
              <select
                value={transferFrom}
                onChange={(e) => {
                  setTransferFrom(e.target.value);
                }}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-9"
              >
                <option value="">Select account…</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} ({a.currency}) —{" "}
                    {showBalances ? formatMoney(balances[a.id] || 0, a.currency) : HIDDEN_BALANCE}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                className="mb-1 block text-xs font-medium text-text-secondary"
                htmlFor="accounts-field-10"
              >
                To
              </label>
              <select
                value={transferTo}
                onChange={(e) => {
                  setTransferTo(e.target.value);
                }}
                className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                id="accounts-field-10"
              >
                <option value="">Select account…</option>
                {accounts
                  .filter((a) => a.id !== transferFrom)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.currency})
                    </option>
                  ))}
              </select>
            </div>
          </div>

          <div className="min-w-0">
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="accounts-field-11"
            >
              Date
            </label>
            <input
              type="date"
              value={transferDate}
              onChange={(e) => setTransferDate(e.target.value)}
              className="w-full max-w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple [&::-webkit-datetime-edit]:min-w-0"
              id="accounts-field-11"
            />
          </div>

          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="accounts-field-12"
            >
              Amount {fromAcct ? `(${fromAcct.currency})` : ""}
            </label>
            <input
              type="number"
              min="0.01"
              step="0.01"
              value={transferAmount}
              onChange={(e) => handleFromAmountChange(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="accounts-field-12"
            />
          </div>

          {isCrossCurrency && (
            <>
              <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-bg-elevated px-3 py-2">
                <span className="whitespace-nowrap text-xs text-text-secondary">
                  1 {fromAcct?.currency} =
                </span>
                <input
                  type="number"
                  step="0.0001"
                  value={transferRate}
                  onChange={(e) => handleRateChange(e.target.value)}
                  className="w-24 rounded-lg border border-border-subtle bg-bg-elevated px-2 py-1 text-center text-sm text-text-primary outline-none focus:border-accent-purple"
                />
                <span className="whitespace-nowrap text-xs text-text-secondary">
                  {toAcct?.currency}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const r = computeDefaultRate();
                    setTransferRate(r);
                    const a = parseFloat(transferAmount);
                    if (a > 0 && parseFloat(r) > 0)
                      setTransferReceivedAmount((a * parseFloat(r)).toFixed(2));
                  }}
                  className="ml-auto whitespace-nowrap rounded-lg px-2 py-1 text-[10px] font-medium text-accent-blue hover:bg-accent-blue/10"
                >
                  Use live rate
                </button>
              </div>
              <div>
                <label
                  className="mb-1 block text-xs font-medium text-text-secondary"
                  htmlFor="accounts-field-13"
                >
                  Received ({toAcct?.currency})
                </label>
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={transferReceivedAmount}
                  onChange={(e) => handleReceivedAmountChange(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                  id="accounts-field-13"
                />
              </div>
            </>
          )}

          <div>
            <label
              className="mb-1 block text-xs font-medium text-text-secondary"
              htmlFor="accounts-field-14"
            >
              Note (optional)
            </label>
            <input
              type="text"
              value={transferNote}
              onChange={(e) => setTransferNote(e.target.value)}
              placeholder="e.g., Moving to savings"
              className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
              id="accounts-field-14"
            />
          </div>
          {transferError && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {transferError}
            </p>
          )}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowTransfer(false)}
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
              Transfer
            </button>
          </div>
        </form>
      </Modal>

      {/* Balance Correction Modal */}
      <Modal open={showCorrection} onClose={() => setShowCorrection(false)} title="Correct Balance">
        <form onSubmit={handleCorrection} className="space-y-4">
          {(() => {
            const acct = accounts.find((a) => a.id === correctionAccountId);
            if (!acct) return null;
            const current = balances[acct.id] || 0;
            return (
              <>
                <div className="rounded-xl border border-border-subtle bg-bg-elevated p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-sm text-text-secondary">{acct.name}</span>
                    <span className="text-lg font-bold text-text-primary">
                      {showBalances ? formatMoney(current, acct.currency) : HIDDEN_BALANCE}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-text-secondary">Current computed balance</p>
                </div>
                <div>
                  <label
                    className="mb-1 block text-xs font-medium text-text-secondary"
                    htmlFor="accounts-field-15"
                  >
                    Correct Balance ({acct.currency})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={correctionAmount}
                    onChange={(e) => setCorrectionAmount(e.target.value)}
                    placeholder={current.toFixed(2)}
                    className="w-full rounded-xl border border-border-subtle bg-bg-elevated px-4 py-2.5 text-sm text-text-primary outline-none focus:border-accent-purple"
                    id="accounts-field-15"
                  />
                </div>
                {correctionAmount &&
                  !isNaN(parseFloat(correctionAmount)) &&
                  parseFloat(correctionAmount) !== current && (
                    <div
                      className={`rounded-xl border px-3 py-2 text-xs ${parseFloat(correctionAmount) > current ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-400" : "border-red-500/30 bg-red-500/5 text-red-400"}`}
                    >
                      Adjustment: {parseFloat(correctionAmount) > current ? "+" : ""}
                      {formatMoney(
                        Math.round((parseFloat(correctionAmount) - current) * 100) / 100,
                        acct.currency
                      )}
                    </div>
                  )}
              </>
            );
          })()}
          {correctionError && (
            <p className="rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-400">
              {correctionError}
            </p>
          )}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={() => setShowCorrection(false)}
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
              Apply Correction
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
