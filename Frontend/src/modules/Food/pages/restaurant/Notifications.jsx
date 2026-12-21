import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Bell, Check, IndianRupee, RefreshCw, X } from "lucide-react"
import { toast } from "sonner"
import { restaurantAPI } from "@food/api"
import useNotificationInbox from "@food/hooks/useNotificationInbox"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}


const DISMISSED_KEY = "restaurant_dismissed_notifications"

const getStatusLabel = (status = "") => {
  const normalized = String(status).toLowerCase()
  if (normalized === "confirmed") return "New order received"
  if (normalized === "preparing") return "Order is preparing"
  if (normalized === "ready") return "Order is ready for pickup"
  if (normalized === "out_for_delivery") return "Order out for delivery"
  if (normalized === "delivered") return "Order delivered"
  if (normalized === "cancelled") return "Order cancelled"
  if (normalized === "rejected") return "Order rejected"
  return "Order update"
}

export default function Notifications() {
  const navigate = useNavigate()
  const [loading, setLoading] = useState(true)
  const [orders, setOrders] = useState([])
  const [payoutRequests, setPayoutRequests] = useState([])
  const [respondingId, setRespondingId] = useState(null)
  const [dismissedIds, setDismissedIds] = useState(() => {
    try {
      const saved = localStorage.getItem(DISMISSED_KEY)
      return saved ? JSON.parse(saved) : []
    } catch {
      return []
    }
  })
  const {
    items: broadcastNotifications,
    loading: broadcastLoading,
    markAsRead: markBroadcastAsRead,
    dismiss: dismissBroadcastNotification,
    dismissAll: dismissAllBroadcastNotifications,
    refresh: refreshBroadcastNotifications,
  } = useNotificationInbox("restaurant", { limit: 100, pollMs: 5 * 60 * 1000 })

  const fetchNotifications = async () => {
    try {
      setLoading(true)
      const [ordersRes, withdrawalsRes] = await Promise.allSettled([
        restaurantAPI.getOrders({ page: 1, limit: 30 }),
        restaurantAPI.getWithdrawalHistory(),
      ])
      if (ordersRes.status === "fulfilled") {
        const rows = ordersRes.value?.data?.data?.orders || ordersRes.value?.data?.data?.data?.orders || []
        setOrders(rows)
      } else {
        if (ordersRes.reason?.response?.status !== 401) {
          debugError("Error fetching notifications:", ordersRes.reason)
        }
        setOrders([])
      }

      if (withdrawalsRes.status === "fulfilled") {
        const rawWdData = withdrawalsRes.value?.data?.data
        const list = Array.isArray(rawWdData)
          ? rawWdData
          : rawWdData?.withdrawals || withdrawalsRes.value?.data?.withdrawals || []
        setPayoutRequests(Array.isArray(list) ? list : [])
      }
    } catch (error) {
      if (error.response?.status !== 401) {
        debugError("Error fetching notifications:", error)
      }
      setOrders([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchNotifications()
  }, [])

  useEffect(() => {
    const handlePayoutRefresh = () => {
      fetchNotifications()
      refreshBroadcastNotifications()
    }
    window.addEventListener("restaurantPayoutRequestsRefresh", handlePayoutRefresh)
    return () => window.removeEventListener("restaurantPayoutRequestsRefresh", handlePayoutRefresh)
  }, [refreshBroadcastNotifications])

  const withdrawalById = useMemo(() => {
    const map = new Map()
    for (const req of payoutRequests || []) {
      const id = String(req?._id || req?.id || "").trim()
      if (id) map.set(id, req)
    }
    return map
  }, [payoutRequests])

  const pendingAdminPayouts = useMemo(
    () =>
      (payoutRequests || []).filter(
        (req) =>
          String(req?.initiatedBy || "").toLowerCase() === "admin" &&
          String(req?.status || "").toLowerCase() === "awaiting_restaurant"
      ),
    [payoutRequests]
  )

  const handleRespondToPayout = async (withdrawalId, action) => {
    if (!withdrawalId || respondingId) return
    try {
      setRespondingId(withdrawalId)
      const res = await restaurantAPI.respondToPayoutRequest(withdrawalId, action)
      if (res?.data?.success) {
        toast.success(
          action === "accept"
            ? "Payout request accepted. Admin can now complete the payment."
            : "Payout request declined."
        )
        await Promise.all([fetchNotifications(), refreshBroadcastNotifications()])
      } else {
        toast.error(res?.data?.message || "Failed to update payout request")
      }
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to respond to payout request")
    } finally {
      setRespondingId(null)
    }
  }

  useEffect(() => {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(dismissedIds))
  }, [dismissedIds])

  const notifications = useMemo(() => {
    const orderNotifications = (orders || [])
      .map((order) => {
        const id = order._id || order.orderId
        const timestamp = order.updatedAt || order.createdAt
        return {
          id,
          orderId: order.orderId || "N/A",
          message: getStatusLabel(order.orderStatus || order.status),
          timeValue: timestamp ? new Date(timestamp).getTime() : 0,
          time: timestamp
            ? new Date(timestamp).toLocaleString("en-IN", {
                day: "2-digit",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true,
              })
            : "N/A",
        }
      })
      .filter((item) => item.id && !dismissedIds.includes(item.id))
    const cleanText = (str) => String(str || "").replace(/\[(user|shop|restaurant|seller|delivery)\]/gi, "").replace(/\s+/g, " ").trim()
    const broadcastRows = (broadcastNotifications || []).map((item) => {
      const metadata = item?.metadata && typeof item.metadata === "object" ? item.metadata : {}
      const withdrawalId = metadata.withdrawalId ? String(metadata.withdrawalId) : ""
      const linkedWithdrawal = withdrawalId ? withdrawalById.get(withdrawalId) : null
      const payoutStatus = String(linkedWithdrawal?.status || metadata.status || "").toLowerCase()
      const payoutAmount = linkedWithdrawal?.amount ?? metadata.amount
      return {
        id: item.id,
        message: cleanText(item.title) || "Broadcast notification",
        detail: cleanText(item.message) || "",
        source: "broadcast",
        read: item.read,
        withdrawalId,
        payoutStatus,
        payoutAmount,
        timeValue: item.createdAt ? new Date(item.createdAt).getTime() : 0,
        time: item.createdAt
          ? new Date(item.createdAt).toLocaleString("en-IN", {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
              hour12: true,
            })
          : "N/A",
      }
    })

    const combined = [...broadcastRows, ...orderNotifications]
    const seen = new Set()
    const unique = []
    for (const item of combined) {
      const key = item.id || `${item.message}-${item.orderId || ""}`
      if (!seen.has(key)) {
        seen.add(key)
        unique.push(item)
      }
    }
    return unique.sort((a, b) => b.timeValue - a.timeValue)
  }, [broadcastNotifications, dismissedIds, orders, withdrawalById])

  const removeNotification = (id, source = "order") => {
    if (source === "broadcast") {
      dismissBroadcastNotification(id)
      return
    }
    setDismissedIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
  }

  const clearAll = () => {
    dismissAllBroadcastNotifications()
    const ids = notifications
      .filter((item) => item.source !== "broadcast")
      .map((n) => n.id)
      .filter(Boolean)
    setDismissedIds((prev) => [...new Set([...prev, ...ids])])
  }

  const handleRefresh = async () => {
    await Promise.all([fetchNotifications(), refreshBroadcastNotifications()])
  }

  return (
    <div className="min-h-screen bg-white flex flex-col">
      {/* Header */}
      <div className="px-4 pt-4 pb-3 flex items-center gap-3 border-b border-gray-200">
        <button
          onClick={() => navigate("/restaurant")}
          className="p-2 rounded-full hover:bg-gray-100"
          aria-label="Back"
        >
          <ArrowLeft className="w-5 h-5 text-gray-900" />
        </button>
        <h1 className="text-base font-semibold text-gray-900 flex-1">Notifications</h1>
        <button
          onClick={handleRefresh}
          className="p-2 rounded-full hover:bg-gray-100"
          aria-label="Refresh"
        >
          <RefreshCw className="w-4 h-4 text-gray-700" />
        </button>
      </div>

      <div className="flex-1 px-4 pt-4 pb-28">
        {pendingAdminPayouts.length > 0 && (
          <div className="mb-4 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
              Payout Requests Requiring Your Acceptance
            </p>
            {pendingAdminPayouts.map((req) => {
              const id = String(req._id || req.id)
              const isBusy = respondingId === id
              return (
                <div
                  key={`payout-pending-${id}`}
                  className="border border-amber-300 bg-amber-50/70 rounded-xl p-3.5 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-amber-900 font-semibold text-sm">
                        <IndianRupee className="w-4 h-4 shrink-0" />
                        <span>
                          Admin Payout Request: ₹{Number(req.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      <p className="text-xs text-amber-800 mt-1">
                        {req.adminNote
                          ? `Note: ${req.adminNote}`
                          : "Accept this payout request so admin can transfer the amount to your account."}
                      </p>
                      <p className="text-[11px] text-amber-700 mt-1">
                        Requested:{" "}
                        {req.createdAt
                          ? new Date(req.createdAt).toLocaleString("en-IN", {
                              day: "2-digit",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: true,
                            })
                          : "N/A"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 mt-3">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRespondToPayout(id, "accept")}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {isBusy ? "Processing..." : "Accept Payout"}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleRespondToPayout(id, "reject")}
                      className="px-3 py-2 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-semibold disabled:opacity-50"
                    >
                      Decline
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {!loading && notifications.length > 0 && (
          <div className="flex justify-end mb-2">
            <button
              onClick={clearAll}
              className="text-xs font-medium text-red-600 hover:text-red-700"
            >
              Clear all
            </button>
          </div>
        )}

        {loading || broadcastLoading ? (
          <div className="text-center text-sm text-gray-600 py-12">Loading notifications...</div>
        ) : notifications.length === 0 ? (
          <div className="text-center text-sm text-gray-600 py-12">No notifications</div>
        ) : (
          <div className="space-y-2">
            {notifications.map((item) => (
              <div
                key={item.id}
                onClick={() => item.source === "broadcast" ? markBroadcastAsRead(item.id) : undefined}
                className={`border rounded-lg p-3 flex items-start justify-between gap-3 ${item.source === "broadcast" && !item.read ? "border-blue-200 bg-blue-50/40 cursor-pointer" : "border-gray-200"}`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {item.source === "broadcast" && <Bell className="w-4 h-4 text-blue-600" />}
                    <p className="text-sm font-medium text-gray-900">{item.message}</p>
                  </div>
                  {item.source === "broadcast" ? (
                    <p className="text-xs text-gray-600 mt-0.5">{item.detail || "Admin notification"}</p>
                  ) : (
                    <p className="text-xs text-gray-600 mt-0.5">Order: {item.orderId}</p>
                  )}
                  {item.withdrawalId && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          item.payoutStatus === "accepted_by_restaurant"
                            ? "bg-emerald-100 text-emerald-700"
                            : item.payoutStatus === "approved"
                            ? "bg-green-100 text-green-700"
                            : item.payoutStatus === "rejected"
                            ? "bg-red-100 text-red-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {item.payoutStatus === "awaiting_restaurant"
                          ? "Awaiting your acceptance"
                          : item.payoutStatus === "accepted_by_restaurant"
                          ? "Accepted — Ready for admin payment"
                          : item.payoutStatus === "approved"
                          ? "Paid & Settled"
                          : item.payoutStatus === "rejected"
                          ? "Declined"
                          : item.payoutStatus || "Payout Request"}
                      </span>
                      {item.payoutStatus === "awaiting_restaurant" && (
                        <>
                          <button
                            type="button"
                            disabled={respondingId === item.withdrawalId}
                            onClick={(event) => {
                              event.stopPropagation()
                              handleRespondToPayout(item.withdrawalId, "accept")
                            }}
                            className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                          >
                            {respondingId === item.withdrawalId ? "Please wait..." : "Accept"}
                          </button>
                          <button
                            type="button"
                            disabled={respondingId === item.withdrawalId}
                            onClick={(event) => {
                              event.stopPropagation()
                              handleRespondToPayout(item.withdrawalId, "reject")
                            }}
                            className="px-2.5 py-1 rounded-md border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-semibold disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <p className="text-xs text-gray-500 mt-1">{item.time}</p>
                </div>
                <button
                  onClick={(event) => {
                    event.stopPropagation()
                    removeNotification(item.id, item.source)
                  }}
                  className="p-1.5 rounded-full hover:bg-gray-100"
                  aria-label="Remove notification"
                >
                  <X className="w-4 h-4 text-gray-600" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

