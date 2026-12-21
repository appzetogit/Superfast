import { useEffect, useMemo, useState, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Bell, Check, Clock, IndianRupee, Trash2 } from "lucide-react";
import { deliveryAPI } from "@food/api";
import { toast } from "sonner";
import {
  getDeliveryNotifications,
  saveDeliveryNotifications,
  markDeliveryNotificationAsRead,
} from "@food/utils/deliveryNotifications";
import useNotificationInbox from "@food/hooks/useNotificationInbox";

const toTimeLabel = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "Just now";
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
};

const normalizeNotifications = (items = []) =>
  (Array.isArray(items) ? items : []).map((item, index) => ({
    id: String(item?.id || item?._id || `delivery-notification-${index}`),
    title: String(item?.title || "Notification").trim(),
    message: String(item?.message || item?.body || "").trim(),
    read: Boolean(item?.read),
    createdAt: item?.createdAt || item?.timestamp || Date.now(),
  }));

export default function NotificationsV2() {
  const navigate = useNavigate();
  const [notifications, setNotifications] = useState(() =>
    normalizeNotifications(getDeliveryNotifications())
  );
  const [payoutRequests, setPayoutRequests] = useState([]);
  const [respondingId, setRespondingId] = useState(null);
  const {
    items: broadcastNotifications,
    unreadCount: broadcastUnreadCount,
    loading: broadcastLoading,
    markAsRead: markBroadcastAsRead,
    dismiss: dismissBroadcastNotification,
    dismissAll: dismissAllBroadcastNotifications,
    refresh: refreshBroadcastNotifications,
  } = useNotificationInbox("delivery", { limit: 100 });

  const fetchPayoutRequests = useCallback(async () => {
    try {
      const res = await deliveryAPI.getWalletTransactions({ type: "withdrawal", limit: 100 });
      const list = res?.data?.data?.wallet?.transactions || res?.data?.data?.transactions || [];
      setPayoutRequests(Array.isArray(list) ? list : []);
    } catch {
      // Keep previous list quietly on transient errors
    }
  }, []);

  useEffect(() => {
    fetchPayoutRequests();
  }, [fetchPayoutRequests]);

  useEffect(() => {
    const syncNotifications = () => {
      setNotifications(normalizeNotifications(getDeliveryNotifications()));
    };
    const syncPayouts = () => {
      fetchPayoutRequests();
      refreshBroadcastNotifications();
    };

    window.addEventListener("deliveryNotificationsUpdated", syncNotifications);
    window.addEventListener("deliveryPayoutRequestsRefresh", syncPayouts);
    window.addEventListener("storage", syncNotifications);
    return () => {
      window.removeEventListener("deliveryNotificationsUpdated", syncNotifications);
      window.removeEventListener("deliveryPayoutRequestsRefresh", syncPayouts);
      window.removeEventListener("storage", syncNotifications);
    };
  }, [fetchPayoutRequests, refreshBroadcastNotifications]);

  const withdrawalById = useMemo(() => {
    const map = new Map();
    for (const req of payoutRequests || []) {
      const id = String(req?._id || req?.id || "").trim();
      if (id) map.set(id, req);
    }
    return map;
  }, [payoutRequests]);

  const pendingAdminPayouts = useMemo(
    () =>
      (payoutRequests || []).filter(
        (req) =>
          String(req?.initiatedBy || "").toLowerCase() === "admin" &&
          String(req?.rawStatus || "").toLowerCase() === "awaiting_delivery"
      ),
    [payoutRequests]
  );

  const handleRespondToPayout = async (withdrawalId, action) => {
    if (!withdrawalId || respondingId) return;
    try {
      setRespondingId(withdrawalId);
      const res = await deliveryAPI.respondToPayoutRequest(withdrawalId, action);
      if (res?.data?.success) {
        toast.success(
          action === "accept"
            ? "Payout request accepted! Admin can now complete your payment."
            : "Payout request declined."
        );
        await Promise.all([fetchPayoutRequests(), refreshBroadcastNotifications()]);
        window.dispatchEvent(new CustomEvent("deliveryPayoutRequestsRefresh"));
      } else {
        toast.error(res?.data?.message || "Failed to update payout request");
      }
    } catch (error) {
      toast.error(error?.response?.data?.message || "Failed to respond to payout request");
    } finally {
      setRespondingId(null);
    }
  };

  const mergedNotifications = [
    ...(broadcastNotifications || []).map((item) => {
      const meta = item?.metadata && typeof item.metadata === "object" ? item.metadata : {};
      const withdrawalId = meta.withdrawalId ? String(meta.withdrawalId) : "";
      const linked = withdrawalId ? withdrawalById.get(withdrawalId) : null;
      const payoutStatus = String(linked?.rawStatus || meta.status || "").toLowerCase();
      return {
        ...item,
        withdrawalId,
        payoutStatus,
        source: "broadcast",
      };
    }),
    ...(notifications || []).map((item) => ({
      ...item,
      source: "local",
    })),
  ].sort(
    (a, b) =>
      new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );

  const unreadCount = notifications.filter((item) => !item.read).length + broadcastUnreadCount;

  const handleMarkAsRead = (id, source = "local") => {
    if (source === "broadcast") {
      markBroadcastAsRead(id);
      return;
    }
    markDeliveryNotificationAsRead(id);
    setNotifications((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, read: true } : item
      )
    );
    window.dispatchEvent(new CustomEvent("deliveryNotificationsUpdated"));
  };

  const handleDismissAll = () => {
    setNotifications([]);
    saveDeliveryNotifications([]);
    dismissAllBroadcastNotifications();
    window.dispatchEvent(new CustomEvent("deliveryNotificationsUpdated"));
  };

  return (
    <div className="min-h-screen bg-white flex flex-col">
      <div className="px-4 pt-4 pb-3 flex items-center gap-3 border-b border-gray-200">
        <button
          onClick={() => navigate("/food/delivery/profile")}
          className="p-2 rounded-full hover:bg-gray-100"
          aria-label="Back"
        >
          <ArrowLeft className="w-5 h-5 text-gray-900" />
        </button>
        <div className="flex items-center gap-2 flex-1">
          <Bell className="w-5 h-5 text-[#EB590E]" />
          <h1 className="text-base font-semibold text-gray-900">Notifications</h1>
          {unreadCount > 0 && (
            <span className="inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full bg-[#EB590E] text-white text-[10px] font-semibold">
              {unreadCount}
            </span>
          )}
        </div>
        {mergedNotifications.length > 0 && (
          <button
            onClick={handleDismissAll}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50"
            aria-label="Clear all"
          >
            <Trash2 className="w-4 h-4" />
            Clear all
          </button>
        )}
      </div>

      <div className="flex-1 px-4 pt-4 pb-28">
        {pendingAdminPayouts.length > 0 && (
          <div className="mb-4 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">
              Payout Requests Requiring Your Acceptance
            </p>
            {pendingAdminPayouts.map((req) => {
              const id = String(req._id || req.id);
              const isBusy = respondingId === id;
              return (
                <div
                  key={`delivery-payout-pending-${id}`}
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
                        Requested: {toTimeLabel(req.createdAt || req.date)}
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
              );
            })}
          </div>
        )}

        {broadcastLoading ? (
          <div className="text-center text-sm text-gray-600 py-12">Loading notifications...</div>
        ) : mergedNotifications.length === 0 ? (
          <div className="text-center text-sm text-gray-600 py-12">No notifications</div>
        ) : (
          <div className="space-y-2">
            {mergedNotifications.map((item) => (
              <div
                key={item.id}
                onClick={() => handleMarkAsRead(item.id, item.source)}
                className={`border rounded-lg p-3 flex items-start justify-between gap-3 cursor-pointer ${
                  item.read ? "border-gray-200" : "border-orange-200 bg-orange-50/40"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-900">{item.title}</p>
                  <p className="text-sm text-gray-700 mt-0.5">{item.message || "Delivery notification"}</p>
                  {item.withdrawalId && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                          item.payoutStatus === "accepted_by_delivery"
                            ? "bg-emerald-100 text-emerald-700"
                            : item.payoutStatus === "approved"
                            ? "bg-green-100 text-green-700"
                            : item.payoutStatus === "rejected"
                            ? "bg-red-100 text-red-700"
                            : "bg-amber-100 text-amber-800"
                        }`}
                      >
                        {item.payoutStatus === "awaiting_delivery"
                          ? "Awaiting your acceptance"
                          : item.payoutStatus === "accepted_by_delivery"
                          ? "Accepted — Ready for admin payment"
                          : item.payoutStatus === "approved"
                          ? "Paid & Settled"
                          : item.payoutStatus === "rejected"
                          ? "Declined"
                          : item.payoutStatus || "Payout Request"}
                      </span>
                      {item.payoutStatus === "awaiting_delivery" && (
                        <>
                          <button
                            type="button"
                            disabled={respondingId === item.withdrawalId}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRespondToPayout(item.withdrawalId, "accept");
                            }}
                            className="px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                          >
                            {respondingId === item.withdrawalId ? "Please wait..." : "Accept"}
                          </button>
                          <button
                            type="button"
                            disabled={respondingId === item.withdrawalId}
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRespondToPayout(item.withdrawalId, "reject");
                            }}
                            className="px-2.5 py-1 rounded-md border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-semibold disabled:opacity-50"
                          >
                            Decline
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  <p className="text-xs text-gray-500 mt-1 flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" />
                    {toTimeLabel(item.createdAt)}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
