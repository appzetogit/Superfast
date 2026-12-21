import React, { useState, useEffect, useCallback } from 'react';
import { 
  ArrowLeft,
  Loader2,
  CheckCircle2,
  Clock,
  XCircle
} from 'lucide-react';
import { deliveryAPI } from '@food/api';
import { toast } from 'sonner';
import useDeliveryBackNavigation from '../../hooks/useDeliveryBackNavigation';

/**
 * PayoutV2 - 1:1 Match with Old Payout UI.
 * Background: #f6e9dc (for consistency with Pocket) or gray-50 (original)
 * Font: Poppins
 */
export const PayoutV2 = () => {
  const goBack = useDeliveryBackNavigation();
  const [loading, setLoading] = useState(true);
  const [withdrawals, setWithdrawals] = useState([]);
  const [respondingId, setRespondingId] = useState(null);

  const fetchData = useCallback(async () => {
    try {
      setLoading(true);
      const response = await deliveryAPI.getWalletTransactions({ 
        type: 'withdrawal', 
        limit: 100 
      });
      
      if (response?.data?.success) {
        const transactions = response.data.data?.wallet?.transactions || response.data.data?.transactions || [];
        setWithdrawals(transactions.map(t => ({
          id: t._id || t.id,
          amount: t.amount || 0,
          status: t.status || 'Pending',
          rawStatus: String(t.rawStatus || '').toLowerCase(),
          initiatedBy: t.initiatedBy || 'delivery',
          adminNote: t.adminNote || '',
          date: new Date(t.date || t.createdAt).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }),
          processedAt: t.processedAt ? new Date(t.processedAt).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          }) : null,
          failureReason: t.failureReason || null
        })));
      }
    } catch (err) {
      toast.error('Failed to load payout history');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const onRefresh = () => fetchData();
    window.addEventListener('deliveryPayoutRequestsRefresh', onRefresh);
    return () => window.removeEventListener('deliveryPayoutRequestsRefresh', onRefresh);
  }, [fetchData]);

  const handleRespondToPayout = async (withdrawalId, action) => {
    if (!withdrawalId || respondingId) return;
    try {
      setRespondingId(withdrawalId);
      const res = await deliveryAPI.respondToPayoutRequest(withdrawalId, action);
      if (res?.data?.success) {
        toast.success(
          action === 'accept'
            ? 'Payout request accepted! Admin can now complete your payment.'
            : 'Payout request declined.'
        );
        await fetchData();
        window.dispatchEvent(new CustomEvent('deliveryPayoutRequestsRefresh'));
      } else {
        toast.error(res?.data?.message || 'Failed to update payout request');
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to respond to payout request');
    } finally {
      setRespondingId(null);
    }
  };

  const getStatusInfo = (status, rawStatus) => {
    const raw = String(rawStatus || '').toLowerCase();
    const s = String(status || '').toLowerCase();
    if (raw === 'awaiting_delivery' || s === 'awaiting acceptance') {
      return {
        icon: Clock,
        color: 'text-amber-700',
        bgColor: 'bg-amber-50',
        borderColor: 'border-amber-300'
      };
    }
    if (raw === 'accepted_by_delivery' || s.startsWith('accepted')) {
      return {
        icon: CheckCircle2,
        color: 'text-emerald-700',
        bgColor: 'bg-emerald-50',
        borderColor: 'border-emerald-200'
      };
    }
    switch (s) {
      case 'completed':
      case 'approved':
        return {
          icon: CheckCircle2,
          color: 'text-green-600',
          bgColor: 'bg-green-50',
          borderColor: 'border-green-200'
        };
      case 'pending':
        return {
          icon: Clock,
          color: 'text-blue-600',
          bgColor: 'bg-blue-50',
          borderColor: 'border-blue-200'
        };
      case 'denied':
      case 'rejected':
        return {
          icon: XCircle,
          color: 'text-red-600',
          bgColor: 'bg-red-50',
          borderColor: 'border-red-200'
        };
      default:
        return {
          icon: Clock,
          color: 'text-gray-600',
          bgColor: 'bg-gray-50',
          borderColor: 'border-gray-200'
        };
    }
  };

  return (
    <div className="min-h-screen bg-[#f6e9dc] font-poppins pb-24">
      {/* Header (Old Style) */}
      <div className="bg-white border-b border-gray-200 px-4 py-4 safe-top flex items-center gap-4">
        <button
          onClick={goBack}
          className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
        >
          <ArrowLeft className="w-5 h-5 text-gray-600" />
        </button>
        <h1 className="text-lg font-bold text-gray-900">Withdrawal History</h1>
      </div>

      {/* Main Content */}
      <div className="px-4 py-6">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-12">
            <Loader2 className="w-8 h-8 animate-spin text-gray-400 mb-4" />
            <p className="text-gray-600 text-base">Loading withdrawal history...</p>
          </div>
        ) : withdrawals.length > 0 ? (
          <div className="space-y-4">
            {withdrawals.map((withdrawal, index) => {
              const statusInfo = getStatusInfo(withdrawal.status, withdrawal.rawStatus);
              const StatusIcon = statusInfo.icon;
              const isAwaitingAcceptance = withdrawal.rawStatus === 'awaiting_delivery';
              const isResponding = respondingId === withdrawal.id;
              
              return (
                <div
                  key={withdrawal.id || index}
                  className={`bg-white rounded-xl p-4 shadow-sm border ${statusInfo.borderColor} transition-all hover:shadow-md`}
                >
                  <div className="flex items-start justify-between mb-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 flex-wrap mb-2">
                        <StatusIcon className={`w-5 h-5 ${statusInfo.color}`} />
                        <span className={`text-[10px] uppercase tracking-wider font-bold px-2.5 py-1 rounded-full ${statusInfo.bgColor} ${statusInfo.color}`}>
                          {withdrawal.status}
                        </span>
                        {withdrawal.initiatedBy === 'admin' && (
                          <span className="text-[10px] uppercase tracking-wider font-bold px-2.5 py-1 rounded-full bg-slate-100 text-slate-700">
                            Admin Payout Request
                          </span>
                        )}
                      </div>
                      <p className="text-gray-900 text-xl font-bold mb-1">
                        ₹{withdrawal.amount}
                      </p>
                      {withdrawal.adminNote && (
                        <p className="text-gray-600 text-xs font-medium mb-1">
                          Note: {withdrawal.adminNote}
                        </p>
                      )}
                      <p className="text-gray-500 text-[11px] font-medium">
                        Requested: {withdrawal.date}
                      </p>
                      {withdrawal.processedAt && (
                        <p className="text-gray-500 text-[11px] font-medium mt-1">
                          Processed: {withdrawal.processedAt}
                        </p>
                      )}
                      {withdrawal.failureReason && (
                        <p className="text-red-600 text-[11px] mt-2 font-bold">
                          Reason: {withdrawal.failureReason}
                        </p>
                      )}
                    </div>
                  </div>
                  {isAwaitingAcceptance && withdrawal.id && (
                    <div className="flex items-center gap-2 pt-3 border-t border-amber-200/80">
                      <button
                        type="button"
                        disabled={isResponding}
                        onClick={() => handleRespondToPayout(withdrawal.id, 'accept')}
                        className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                      >
                        {isResponding ? 'Processing...' : 'Accept Payout'}
                      </button>
                      <button
                        type="button"
                        disabled={isResponding}
                        onClick={() => handleRespondToPayout(withdrawal.id, 'reject')}
                        className="py-2 px-3 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-bold disabled:opacity-50"
                      >
                        Decline
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-20 px-8 text-center">
            <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center mb-6 shadow-sm">
              <Clock className="w-8 h-8 text-gray-200" />
            </div>
            <p className="text-gray-900 text-lg font-bold mb-2">No withdrawal history</p>
            <p className="text-gray-400 text-sm font-medium">
              You haven't made any withdrawal requests yet. Your withdrawal history will appear here.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
