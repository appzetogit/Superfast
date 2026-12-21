import { useState, useEffect } from "react"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Wallet } from "lucide-react"
import BottomNavOrders from "@food/components/restaurant/BottomNavOrders"
import { restaurantAPI } from "@food/api"
import { toast } from "sonner"
const debugLog = (...args) => {}
const debugWarn = (...args) => {}
const debugError = (...args) => {}


export default function WithdrawalHistoryPage() {
  const navigate = useNavigate()
  const [withdrawalHistoryTab, setWithdrawalHistoryTab] = useState('pending')
  const [withdrawalRequests, setWithdrawalRequests] = useState([])
  const [loadingWithdrawalRequests, setLoadingWithdrawalRequests] = useState(false)
  const [respondingId, setRespondingId] = useState(null)

  const fetchWithdrawalRequests = async () => {
    try {
      setLoadingWithdrawalRequests(true)
      const response = await restaurantAPI.getWithdrawalHistory()
      const rawData = response?.data?.data
      const history = Array.isArray(rawData)
        ? rawData
        : Array.isArray(rawData?.withdrawals)
        ? rawData.withdrawals
        : []

      const mapStatusLabel = (statusVal) => {
        const s = String(statusVal || '').toLowerCase()
        if (s === 'approved') return 'Approved'
        if (s === 'rejected') return 'Rejected'
        if (s === 'awaiting_restaurant') return 'Awaiting Acceptance'
        if (s === 'accepted_by_restaurant') return 'Accepted - Ready to Pay'
        return 'Pending'
      }

      const mapped = history.map(h => ({
        id: h._id || h.id,
        amount: h.amount,
        rawStatus: String(h.status || '').toLowerCase(),
        initiatedBy: h.initiatedBy || 'restaurant',
        adminNote: h.adminNote || '',
        status: mapStatusLabel(h.status),
        requestedAt: h.createdAt,
        processedAt: h.processedAt
      }))

      setWithdrawalRequests(mapped)
    } catch (error) {
      if (error.response?.status !== 401) {
        debugError('Error fetching withdrawal requests:', error)
      }
    } finally {
      setLoadingWithdrawalRequests(false)
    }
  }

  // Fetch withdrawal requests on mount & on realtime payout notifications
  useEffect(() => {
    fetchWithdrawalRequests()
    const handleRefresh = () => fetchWithdrawalRequests()
    window.addEventListener('restaurantPayoutRequestsRefresh', handleRefresh)
    return () => window.removeEventListener('restaurantPayoutRequestsRefresh', handleRefresh)
  }, [])

  const handleRespondToPayout = async (withdrawalId, action) => {
    if (!withdrawalId || respondingId) return
    try {
      setRespondingId(withdrawalId)
      const res = await restaurantAPI.respondToPayoutRequest(withdrawalId, action)
      if (res?.data?.success) {
        toast.success(
          action === 'accept'
            ? 'Payout request accepted. Admin can now settle your payment.'
            : 'Payout request declined.'
        )
        await fetchWithdrawalRequests()
      } else {
        toast.error(res?.data?.message || 'Failed to update payout request')
      }
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Failed to respond to payout request')
    } finally {
      setRespondingId(null)
    }
  }

  return (
    <div className="min-h-screen bg-gray-100 flex flex-col">
      {/* Header */}
      <div className="sticky bg-white top-0 z-40 px-4 py-3 border-b border-gray-200">
        <div className="flex items-center gap-3">
          <button
            onClick={() => navigate("/restaurant/hub-finance")}
            className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
            aria-label="Go back"
          >
            <ArrowLeft className="w-6 h-6 text-gray-900" />
          </button>
          <div className="flex-1">
            <h1 className="text-lg font-bold text-gray-900">Withdrawal History</h1>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="bg-white px-4 pt-4 border-b border-gray-200">
        <div className="flex gap-2">
          <button
            onClick={() => setWithdrawalHistoryTab('pending')}
            className={`flex-1 px-4 py-3 rounded-lg font-medium text-sm transition-colors ${
              withdrawalHistoryTab === 'pending'
                ? "bg-black text-white"
                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            Withdrawal Pending
          </button>
          <button
            onClick={() => setWithdrawalHistoryTab('successful')}
            className={`flex-1 px-4 py-3 rounded-lg font-medium text-sm transition-colors ${
              withdrawalHistoryTab === 'successful'
                ? "bg-black text-white"
                : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            Withdrawal Successful
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 py-6">
        {loadingWithdrawalRequests ? (
          <div className="py-8 text-center text-gray-500">Loading...</div>
        ) : (
          <>
            {withdrawalHistoryTab === 'pending' ? (
              <div className="space-y-3">
                {withdrawalRequests
                  .filter(req => ['Pending', 'Awaiting Acceptance', 'Accepted - Ready to Pay'].includes(req.status))
                  .length === 0 ? (
                  <div className="text-center py-12">
                    <Wallet className="w-16 h-16 text-gray-300 mx-auto mb-4" />
                    <p className="text-gray-500 text-lg font-medium">No pending withdrawal requests</p>
                  </div>
                ) : (
                  withdrawalRequests
                    .filter(req => ['Pending', 'Awaiting Acceptance', 'Accepted - Ready to Pay'].includes(req.status))
                    .map((request) => (
                      <div
                        key={request.id}
                        className={`bg-white rounded-lg p-4 border shadow-sm ${
                          request.rawStatus === 'awaiting_restaurant' ? 'border-amber-300 bg-amber-50/50' : 'border-gray-200'
                        }`}
                      >
                        <div className="flex justify-between items-start gap-3">
                          <div className="flex-1">
                            <div className="flex items-center gap-2 flex-wrap mb-1.5">
                              <p className="text-lg font-bold text-gray-900">
                                ₹{request.amount?.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </p>
                              {request.initiatedBy === 'admin' && (
                                <span className="px-2 py-0.5 bg-slate-100 text-slate-700 rounded-full text-[10px] font-semibold">
                                  Admin Payout Request
                                </span>
                              )}
                            </div>
                            {request.adminNote && (
                              <p className="text-xs text-gray-600 mb-1">Note: {request.adminNote}</p>
                            )}
                            <p className="text-xs text-gray-600">
                              Requested: {request.requestedAt ? new Date(request.requestedAt).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              }) : 'N/A'}
                            </p>
                          </div>
                          <span
                            className={`px-3 py-1 rounded-full text-xs font-medium shrink-0 ${
                              request.rawStatus === 'accepted_by_restaurant'
                                ? 'bg-emerald-100 text-emerald-700'
                                : request.rawStatus === 'awaiting_restaurant'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-yellow-100 text-yellow-800'
                            }`}
                          >
                            {request.status}
                          </span>
                        </div>
                        {request.rawStatus === 'awaiting_restaurant' && (
                          <div className="flex items-center gap-2 mt-3 pt-2.5 border-t border-amber-200">
                            <button
                              type="button"
                              disabled={respondingId === request.id}
                              onClick={() => handleRespondToPayout(request.id, 'accept')}
                              className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold disabled:opacity-50"
                            >
                              {respondingId === request.id ? 'Processing...' : 'Accept Payout'}
                            </button>
                            <button
                              type="button"
                              disabled={respondingId === request.id}
                              onClick={() => handleRespondToPayout(request.id, 'reject')}
                              className="py-2 px-3 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-semibold disabled:opacity-50"
                            >
                              Decline
                            </button>
                          </div>
                        )}
                      </div>
                    ))
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {withdrawalRequests
                  .filter(req => req.status === 'Approved' || req.status === 'Processed')
                  .length === 0 ? (
                  <div className="text-center py-12">
                    <Wallet className="w-16 h-16 text-gray-300 mx-auto mb-4" />
                    <p className="text-gray-500 text-lg font-medium">No successful withdrawals</p>
                  </div>
                ) : (
                  withdrawalRequests
                    .filter(req => req.status === 'Approved' || req.status === 'Processed')
                    .map((request) => (
                      <div
                        key={request.id}
                        className="bg-white rounded-lg p-4 border border-gray-200 shadow-sm"
                      >
                        <div className="flex justify-between items-start">
                          <div className="flex-1">
                            <p className="text-lg font-bold text-gray-900 mb-2">
                              ₹{request.amount?.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </p>
                            <p className="text-xs text-gray-600">
                              Processed: {request.processedAt ? new Date(request.processedAt).toLocaleString('en-IN', {
                                day: 'numeric',
                                month: 'short',
                                year: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit'
                              }) : 'N/A'}
                            </p>
                          </div>
                          <span className="px-3 py-1 bg-green-100 text-green-800 rounded-full text-xs font-medium">
                            {request.status === 'Approved' ? 'Approved' : 'Processed'}
                          </span>
                        </div>
                      </div>
                    ))
                )}
              </div>
            )}
          </>
        )}
      </div>

      <BottomNavOrders />
    </div>
  )
}


