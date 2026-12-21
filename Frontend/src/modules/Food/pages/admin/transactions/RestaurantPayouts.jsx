import { useState, useMemo, useEffect, useCallback } from "react"
import {
  Search,
  Wallet,
  Send,
  CheckCircle2,
  Clock,
  IndianRupee,
  Eye,
  XCircle,
  Loader2,
  RefreshCw,
  Building,
  BadgeCheck,
} from "lucide-react"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@food/components/ui/dialog"
import { adminAPI } from "@food/api"
import { toast } from "sonner"

const formatCurrency = (amount) =>
  `\u20B9${(Number(amount) || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`

const formatDateTime = (val) => {
  if (!val) return "N/A"
  try {
    return new Date(val).toLocaleString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: true,
    })
  } catch {
    return "N/A"
  }
}

export default function RestaurantPayouts() {
  const [activeTab, setActiveTab] = useState("due")
  const [searchQuery, setSearchQuery] = useState("")
  const [loading, setLoading] = useState(true)
  const [restaurants, setRestaurants] = useState([])
  const [summary, setSummary] = useState({
    totalEarned: 0,
    totalPaid: 0,
    totalRemaining: 0,
    restaurantsWithDue: 0,
    awaitingCount: 0,
    readyToPayCount: 0,
  })
  const [autoPayoutEnabled, setAutoPayoutEnabled] = useState(false)

  // Send Payout Request modal
  const [requestModalRest, setRequestModalRest] = useState(null)
  const [requestAmount, setRequestAmount] = useState("")
  const [requestNote, setRequestNote] = useState("")
  const [sendingRequest, setSendingRequest] = useState(false)

  // Pay Accepted Request modal
  const [payModalData, setPayModalData] = useState(null) // { restaurant, request }
  const [paymentMethod, setPaymentMethod] = useState("bank_transfer")
  const [transactionId, setTransactionId] = useState("")
  const [payAdminNote, setPayAdminNote] = useState("")
  const [useAutoPayout, setUseAutoPayout] = useState(false)
  const [payingId, setPayingId] = useState(null)

  // Details modal
  const [detailsRest, setDetailsRest] = useState(null)
  const [cancellingId, setCancellingId] = useState(null)

  const fetchPayoutBalances = useCallback(async () => {
    try {
      setLoading(true)
      const res = await adminAPI.getRestaurantPayouts({
        filter: activeTab,
        search: searchQuery.trim() || undefined,
      })
      if (res?.data?.success && res.data.data) {
        setRestaurants(res.data.data.restaurants || [])
        setSummary(
          res.data.data.summary || {
            totalEarned: 0,
            totalPaid: 0,
            totalRemaining: 0,
            restaurantsWithDue: 0,
            awaitingCount: 0,
            readyToPayCount: 0,
          }
        )
        setAutoPayoutEnabled(Boolean(res.data.data.autoPayoutEnabled))
      } else {
        toast.error(res?.data?.message || "Failed to load restaurant payout balances")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to load restaurant payout balances")
    } finally {
      setLoading(false)
    }
  }, [activeTab, searchQuery])

  useEffect(() => {
    const t = setTimeout(() => {
      fetchPayoutBalances()
    }, 250)
    return () => clearTimeout(t)
  }, [fetchPayoutBalances])

  const openSendRequestModal = (rest) => {
    setRequestModalRest(rest)
    setRequestAmount(rest.requestableBalance > 0 ? String(rest.requestableBalance) : "")
    setRequestNote("")
  }

  const handleSendPayoutRequest = async () => {
    if (!requestModalRest) return
    const amt = Number(requestAmount)
    if (!Number.isFinite(amt) || amt < 1) {
      toast.error("Please enter a valid amount (minimum ₹1)")
      return
    }
    if (amt > requestModalRest.requestableBalance) {
      toast.error(`Amount cannot exceed requestable balance (${formatCurrency(requestModalRest.requestableBalance)})`)
      return
    }

    try {
      setSendingRequest(true)
      const res = await adminAPI.sendRestaurantPayoutRequest({
        restaurantId: requestModalRest.id,
        amount: amt,
        adminNote: requestNote.trim(),
      })
      if (res?.data?.success) {
        toast.success(`Payout request of ${formatCurrency(amt)} sent to ${requestModalRest.restaurantName}`)
        setRequestModalRest(null)
        setRequestAmount("")
        setRequestNote("")
        await fetchPayoutBalances()
      } else {
        toast.error(res?.data?.message || "Failed to send payout request")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to send payout request")
    } finally {
      setSendingRequest(false)
    }
  }

  const openPayModal = (restaurant, request) => {
    setPayModalData({ restaurant, request })
    setPaymentMethod(restaurant?.bankDetails?.upiId ? "upi" : "bank_transfer")
    setTransactionId("")
    setPayAdminNote(request?.adminNote || "")
    setUseAutoPayout(Boolean(autoPayoutEnabled && restaurant?.payoutVerified))
  }

  const handleConfirmPay = async () => {
    if (!payModalData?.request?._id) return
    if (!useAutoPayout && !transactionId.trim()) {
      toast.error("Please enter Transaction ID / UTR reference (or enable Auto Payout)")
      return
    }

    try {
      setPayingId(payModalData.request._id)
      const res = await adminAPI.payRestaurantPayoutRequest(payModalData.request._id, {
        paymentMethod,
        transactionId: transactionId.trim(),
        adminNote: payAdminNote.trim(),
        useAutoPayout,
      })
      if (res?.data?.success) {
        toast.success(`Paid ${formatCurrency(payModalData.request.amount)} to ${payModalData.restaurant.restaurantName}`)
        setPayModalData(null)
        await fetchPayoutBalances()
      } else {
        toast.error(res?.data?.message || "Failed to complete payment")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to complete payment")
    } finally {
      setPayingId(null)
    }
  }

  const handleCancelRequest = async (reqId) => {
    if (!confirm("Cancel this payout request?")) return
    try {
      setCancellingId(reqId)
      const res = await adminAPI.cancelRestaurantPayoutRequest(reqId, "Cancelled by admin")
      if (res?.data?.success) {
        toast.success("Payout request cancelled")
        await fetchPayoutBalances()
      } else {
        toast.error(res?.data?.message || "Failed to cancel request")
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || "Failed to cancel request")
    } finally {
      setCancellingId(null)
    }
  }

  const tabs = useMemo(
    () => [
      { key: "due", label: `Balance Due (${summary.restaurantsWithDue || 0})` },
      { key: "awaiting_restaurant", label: `Awaiting Acceptance (${summary.awaitingCount || 0})` },
      { key: "accepted_by_restaurant", label: `Ready to Pay (${summary.readyToPayCount || 0})` },
      { key: "paid", label: "Fully Paid" },
      { key: "all", label: "All Restaurants" },
    ],
    [summary]
  )

  return (
    <div className="p-4 lg:p-6 bg-slate-50 min-h-screen">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center">
              <Wallet className="w-5 h-5 text-emerald-600" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-900">Restaurant Payouts & Balances</h1>
              <p className="text-sm text-slate-500">
                View paid &amp; remaining balances, send payout requests to restaurants, and pay once accepted.
              </p>
            </div>
          </div>
          <button
            onClick={fetchPayoutBalances}
            disabled={loading}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-sm font-medium text-slate-700"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </button>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
            <p className="text-xs font-semibold text-slate-500 uppercase">Total Payable (Earned)</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{formatCurrency(summary.totalEarned)}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
            <p className="text-xs font-semibold text-emerald-600 uppercase">Total Paid (De Diya)</p>
            <p className="text-2xl font-bold text-emerald-700 mt-1">{formatCurrency(summary.totalPaid)}</p>
          </div>
          <div className="bg-white rounded-xl border border-amber-200 bg-amber-50/40 p-4 shadow-sm">
            <p className="text-xs font-semibold text-amber-700 uppercase">Total Remaining (Baki Hai)</p>
            <p className="text-2xl font-bold text-amber-800 mt-1">{formatCurrency(summary.totalRemaining)}</p>
          </div>
          <div className="bg-white rounded-xl border border-blue-200 bg-blue-50/40 p-4 shadow-sm">
            <p className="text-xs font-semibold text-blue-700 uppercase">Accepted &amp; Ready to Pay</p>
            <p className="text-2xl font-bold text-blue-800 mt-1">{summary.readyToPayCount || 0} restaurants</p>
          </div>
        </div>

        {/* Tabs & Search */}
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
            {tabs.map((t) => (
              <button
                key={t.key}
                onClick={() => setActiveTab(t.key)}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                  activeTab === t.key
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="relative flex-1 max-w-md">
              <input
                type="text"
                placeholder="Search by restaurant name, owner, or phone..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-10 pr-4 py-2.5 w-full text-sm rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-slate-400"
              />
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            </div>
            <span className="text-sm text-slate-500 font-medium">
              Showing {restaurants.length} restaurant{restaurants.length === 1 ? "" : "s"}
            </span>
          </div>

          {/* Table */}
          {loading ? (
            <div className="py-16 text-center">
              <Loader2 className="w-8 h-8 animate-spin text-slate-700 mx-auto mb-3" />
              <p className="text-sm text-slate-600">Loading restaurant balances...</p>
            </div>
          ) : restaurants.length === 0 ? (
            <div className="py-16 text-center">
              <Building className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-base font-semibold text-slate-700">No restaurants match this filter</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 text-left text-[11px] font-bold text-slate-600 uppercase">Restaurant</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold text-slate-600 uppercase">Total Earned</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold text-emerald-700 uppercase">Paid (De Diya)</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold text-amber-700 uppercase">Remaining (Baki Hai)</th>
                    <th className="px-4 py-3 text-left text-[11px] font-bold text-slate-600 uppercase">Request Status</th>
                    <th className="px-4 py-3 text-right text-[11px] font-bold text-slate-600 uppercase">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {restaurants.map((rest) => {
                    const acceptedReq = (rest.activeAdminRequests || []).find(
                      (r) => r.status === "accepted_by_restaurant"
                    )
                    const awaitingReq = (rest.activeAdminRequests || []).find(
                      (r) => r.status === "awaiting_restaurant"
                    )

                    return (
                      <tr key={rest.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-4">
                          <div className="font-semibold text-sm text-slate-900">{rest.restaurantName}</div>
                          <div className="text-xs text-slate-500">
                            {rest.restaurantIdString} {rest.phone ? `• ${rest.phone}` : ""}
                          </div>
                          {rest.payoutVerified ? (
                            <span className="inline-flex items-center gap-1 mt-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
                              <BadgeCheck className="w-3 h-3" /> Verified Payout Account
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-4 text-sm font-medium text-slate-800">
                          {formatCurrency(rest.totalEarned)}
                        </td>
                        <td className="px-4 py-4 text-sm font-semibold text-emerald-700">
                          {formatCurrency(rest.totalPaid)}
                        </td>
                        <td className="px-4 py-4">
                          <span
                            className={`text-sm font-bold ${
                              rest.remainingBalance > 0 ? "text-amber-700" : "text-slate-400"
                            }`}
                          >
                            {formatCurrency(rest.remainingBalance)}
                          </span>
                          {rest.requestableBalance < rest.remainingBalance && (
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              Requestable: {formatCurrency(rest.requestableBalance)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-4">
                          <div className="space-y-1.5">
                            {acceptedReq && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-100 text-green-800">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Accepted {formatCurrency(acceptedReq.amount)} (Pay Now)
                              </span>
                            )}
                            {awaitingReq && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">
                                <Clock className="w-3.5 h-3.5" />
                                Waiting Acceptance ({formatCurrency(awaitingReq.amount)})
                              </span>
                            )}
                            {rest.pendingRestaurantWithdrawals > 0 && (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-100 text-blue-800">
                                Restaurant Withdrawal Pending ({formatCurrency(rest.pendingRestaurantWithdrawals)})
                              </span>
                            )}
                            {!acceptedReq && !awaitingReq && rest.pendingRestaurantWithdrawals <= 0 && (
                              <span className="text-xs text-slate-400">
                                {rest.remainingBalance > 0 ? "No active request" : "Settled"}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-4">
                          <div className="flex items-center justify-end gap-2 flex-wrap">
                            {acceptedReq && (
                              <button
                                onClick={() => openPayModal(rest, acceptedReq)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm"
                              >
                                <IndianRupee className="w-3.5 h-3.5" />
                                Pay Now
                              </button>
                            )}
                            {awaitingReq && (
                              <button
                                onClick={() => handleCancelRequest(awaitingReq._id)}
                                disabled={cancellingId === awaitingReq._id}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold disabled:opacity-50"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Cancel
                              </button>
                            )}
                            {rest.requestableBalance >= 1 && (
                              <button
                                onClick={() => openSendRequestModal(rest)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
                              >
                                <Send className="w-3.5 h-3.5" />
                                Send Request
                              </button>
                            )}
                            <button
                              onClick={() => setDetailsRest(rest)}
                              className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700"
                              title="View Bank Details & History"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Send Payout Request Modal */}
      <Dialog open={Boolean(requestModalRest)} onOpenChange={(open) => !open && setRequestModalRest(null)}>
        <DialogContent className="max-w-md bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-3">
            <DialogTitle>Send Payout Request to Restaurant</DialogTitle>
          </DialogHeader>
          {requestModalRest && (
            <div className="px-6 pb-4 space-y-4">
              <div className="bg-slate-50 rounded-lg p-3 border border-slate-200 text-sm space-y-1">
                <div className="font-semibold text-slate-900">{requestModalRest.restaurantName}</div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Remaining Balance (Baki Hai):</span>
                  <span className="font-semibold text-amber-700">{formatCurrency(requestModalRest.remainingBalance)}</span>
                </div>
                <div className="flex justify-between text-xs text-slate-600">
                  <span>Available to Request:</span>
                  <span className="font-semibold text-slate-900">{formatCurrency(requestModalRest.requestableBalance)}</span>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Payout Amount (₹)</label>
                <input
                  type="number"
                  min="1"
                  max={requestModalRest.requestableBalance}
                  step="0.01"
                  value={requestAmount}
                  onChange={(e) => setRequestAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Note for Restaurant (Optional)</label>
                <textarea
                  rows={3}
                  value={requestNote}
                  onChange={(e) => setRequestNote(e.target.value)}
                  placeholder="e.g. Weekly settlement for delivered orders..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-slate-400"
                />
              </div>

              <p className="text-xs text-slate-500">
                Restaurant ko notification milega. Jaise hi restaurant accept karega, aap yahan se payment complete kar payenge.
              </p>
            </div>
          )}
          <DialogFooter className="px-6 pb-6 flex gap-2">
            <button
              onClick={() => setRequestModalRest(null)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              onClick={handleSendPayoutRequest}
              disabled={sendingRequest}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-50 inline-flex items-center gap-2"
            >
              {sendingRequest && <Loader2 className="w-4 h-4 animate-spin" />}
              Send Request
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Pay Accepted Request Modal */}
      <Dialog open={Boolean(payModalData)} onOpenChange={(open) => !open && setPayModalData(null)}>
        <DialogContent className="max-w-md bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-3">
            <DialogTitle>Pay Restaurant Payout</DialogTitle>
          </DialogHeader>
          {payModalData && (
            <div className="px-6 pb-4 space-y-4">
              <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                <div className="text-xs font-semibold text-emerald-700 uppercase">Accepted by Restaurant</div>
                <div className="text-lg font-bold text-emerald-900 mt-0.5">
                  {formatCurrency(payModalData.request.amount)} — {payModalData.restaurant.restaurantName}
                </div>
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1 text-slate-700">
                <div><span className="font-semibold">Account Holder:</span> {payModalData.restaurant.bankDetails?.accountHolderName || "N/A"}</div>
                <div><span className="font-semibold">Account Number:</span> {payModalData.restaurant.bankDetails?.accountNumber || "N/A"}</div>
                <div><span className="font-semibold">IFSC:</span> {payModalData.restaurant.bankDetails?.ifscCode || "N/A"}</div>
                <div><span className="font-semibold">UPI ID:</span> {payModalData.restaurant.bankDetails?.upiId || "N/A"}</div>
              </div>

              {autoPayoutEnabled && payModalData.restaurant.payoutVerified && (
                <label className="flex items-center gap-2 text-sm font-medium text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={useAutoPayout}
                    onChange={(e) => setUseAutoPayout(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  Send automatically via Razorpay X
                </label>
              )}

              {!useAutoPayout && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">Payment Method</label>
                    <select
                      value={paymentMethod}
                      onChange={(e) => setPaymentMethod(e.target.value)}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm bg-white"
                    >
                      <option value="bank_transfer">Bank Transfer (IMPS / NEFT / RTGS)</option>
                      <option value="upi">UPI</option>
                      <option value="cash">Cash</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">
                      Transaction / UTR Reference <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={transactionId}
                      onChange={(e) => setTransactionId(e.target.value)}
                      placeholder="Enter UTR / UPI Ref / Receipt No."
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1">Admin Note (Optional)</label>
                <input
                  type="text"
                  value={payAdminNote}
                  onChange={(e) => setPayAdminNote(e.target.value)}
                  placeholder="Optional settlement note"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                />
              </div>
            </div>
          )}
          <DialogFooter className="px-6 pb-6 flex gap-2">
            <button
              onClick={() => setPayModalData(null)}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmPay}
              disabled={Boolean(payingId)}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 inline-flex items-center gap-2"
            >
              {payingId && <Loader2 className="w-4 h-4 animate-spin" />}
              {useAutoPayout ? "Send Auto Payout" : "Mark as Paid"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Details & History Modal */}
      <Dialog open={Boolean(detailsRest)} onOpenChange={(open) => !open && setDetailsRest(null)}>
        <DialogContent className="max-w-lg bg-white p-0">
          <DialogHeader className="px-6 pt-6 pb-3">
            <DialogTitle>{detailsRest?.restaurantName} — Payout Details</DialogTitle>
          </DialogHeader>
          {detailsRest && (
            <div className="px-6 pb-6 space-y-4 max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-slate-50 rounded-lg p-2.5 border border-slate-200">
                  <div className="text-[11px] text-slate-500 uppercase">Earned</div>
                  <div className="text-sm font-bold text-slate-900">{formatCurrency(detailsRest.totalEarned)}</div>
                </div>
                <div className="bg-emerald-50 rounded-lg p-2.5 border border-emerald-200">
                  <div className="text-[11px] text-emerald-700 uppercase">Paid</div>
                  <div className="text-sm font-bold text-emerald-800">{formatCurrency(detailsRest.totalPaid)}</div>
                </div>
                <div className="bg-amber-50 rounded-lg p-2.5 border border-amber-200">
                  <div className="text-[11px] text-amber-700 uppercase">Remaining</div>
                  <div className="text-sm font-bold text-amber-800">{formatCurrency(detailsRest.remainingBalance)}</div>
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3 text-xs space-y-1 text-slate-700">
                <div className="font-semibold text-slate-500 uppercase mb-1">Bank &amp; UPI Details</div>
                <div><span className="font-semibold">Account Holder:</span> {detailsRest.bankDetails?.accountHolderName || "N/A"}</div>
                <div><span className="font-semibold">Account Number:</span> {detailsRest.bankDetails?.accountNumber || "N/A"}</div>
                <div><span className="font-semibold">IFSC:</span> {detailsRest.bankDetails?.ifscCode || "N/A"}</div>
                <div><span className="font-semibold">UPI ID:</span> {detailsRest.bankDetails?.upiId || "N/A"}</div>
              </div>

              <div className="border-t border-slate-200 pt-3">
                <div className="text-xs font-semibold text-slate-500 uppercase mb-2">Recent Requests &amp; Payouts</div>
                {(detailsRest.recentWithdrawals || []).length === 0 ? (
                  <p className="text-xs text-slate-500">No payouts or requests yet.</p>
                ) : (
                  <div className="space-y-2">
                    {detailsRest.recentWithdrawals.map((w) => (
                      <div key={w._id} className="border border-slate-200 rounded-lg p-2.5 text-xs flex items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-slate-900">
                            {formatCurrency(w.amount)} • <span className="capitalize">{w.initiatedBy || "restaurant"}</span> initiated
                          </div>
                          <div className="text-slate-500">{formatDateTime(w.createdAt)}</div>
                          {w.transactionId && <div className="text-slate-600">Ref: {w.transactionId}</div>}
                        </div>
                        <span className="px-2 py-0.5 rounded-full font-semibold bg-slate-100 text-slate-700 capitalize">
                          {String(w.status || "").replace(/_/g, " ")}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
