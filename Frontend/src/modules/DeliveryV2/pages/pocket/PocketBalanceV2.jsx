import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  ArrowLeft, AlertTriangle, Loader2, IndianRupee,
  HelpCircle, ChevronRight
} from 'lucide-react';
import { deliveryAPI } from '@food/api';
import { toast } from 'sonner';
import PayoutAccountModal from '@shared/components/PayoutAccountModal';
import { formatCurrency } from '@food/utils/currency';
import useDeliveryBackNavigation from '../../hooks/useDeliveryBackNavigation';

/**
 * PocketBalanceV2 - 1:1 Match with Old PocketBalance Page.
 * Features: Big Withdraw amount display, Withdraw button, and Detail rows.
 * Background: #f6e9dc
 * Font: Poppins
 */
export const PocketBalanceV2 = () => {
  const navigate = useNavigate();
  const goBack = useDeliveryBackNavigation();
  const [loading, setLoading] = useState(true);
  const [walletState, setWalletState] = useState({
     pocketBalance: 0,
     totalEarned: 0,
     weeklyEarnings: 0,
     totalBonus: 0,
     totalWithdrawn: 0,
     pendingWithdrawals: 0,
     cashCollected: 0,
     deductions: 0,
     withdrawalLimit: 100,
     withdrawableAmount: 0,
     canWithdraw: false
  });
  const [withdrawSubmitting, setWithdrawSubmitting] = useState(false);
  const [showPayoutModal, setShowPayoutModal] = useState(false);
  const [pendingAdminPayouts, setPendingAdminPayouts] = useState([]);
  const [respondingPayoutId, setRespondingPayoutId] = useState(null);

  const loadData = React.useCallback(async () => {
    try {
      setLoading(true);
      const [profileRes, earningsRes, walletRes, withdrawalsRes] = await Promise.all([
        deliveryAPI.getProfile(),
        deliveryAPI.getEarnings({ period: 'week' }),
        deliveryAPI.getWallet(),
        deliveryAPI.getWalletTransactions({ type: 'withdrawal', limit: 25 }).catch(() => null),
      ]);
      
      const profile = profileRes?.data?.data?.profile || {};
      const summary = earningsRes?.data?.data?.summary || {};
      const wallet = walletRes?.data?.data?.wallet || {};
      const wdTx = withdrawalsRes?.data?.data?.wallet?.transactions || withdrawalsRes?.data?.data?.transactions || [];
      setPendingAdminPayouts(
        (Array.isArray(wdTx) ? wdTx : []).filter(
          (w) => String(w?.initiatedBy || '').toLowerCase() === 'admin' && String(w?.rawStatus || '').toLowerCase() === 'awaiting_delivery'
        )
      );
      
      const bonus = Number(wallet.totalBonus || wallet.bonus || 0);
      const pocketBalance = Number(wallet.pocketBalance) || 0;
      
      const withdrawalLimit = Number(wallet.deliveryWithdrawalLimit) || 100;
      const withdrawableAmount = pocketBalance; 

      setWalletState({
         pocketBalance: pocketBalance,
         totalEarned: Number(wallet.totalEarned) || 0,
         weeklyEarnings: Number(summary.totalEarnings || summary.earnings || 0),
         totalBonus: bonus,
         totalWithdrawn: Number(wallet.totalWithdrawn) || 0,
         pendingWithdrawals: Number(wallet.pendingWithdrawals) || 0,
         cashCollected: Number(wallet.cashInHand) || 0,
         deductions: 0, 
         withdrawalLimit,
         withdrawableAmount,
         canWithdraw: withdrawableAmount >= withdrawalLimit
      });
    } catch (err) {
      toast.error('Failed to load pocket details');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const onRefresh = () => loadData();
    window.addEventListener('deliveryPayoutRequestsRefresh', onRefresh);
    return () => window.removeEventListener('deliveryPayoutRequestsRefresh', onRefresh);
  }, [loadData]);

  const handleRespondToPayout = async (withdrawalId, action) => {
    if (!withdrawalId || respondingPayoutId) return;
    try {
      setRespondingPayoutId(withdrawalId);
      const res = await deliveryAPI.respondToPayoutRequest(withdrawalId, action);
      if (res?.data?.success) {
        toast.success(
          action === 'accept'
            ? 'Payout request accepted! Admin can now complete your payment.'
            : 'Payout request declined.'
        );
        await loadData();
      } else {
        toast.error(res?.data?.message || 'Failed to update payout request');
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to respond to payout request');
    } finally {
      setRespondingPayoutId(null);
    }
  };

  const handleWithdraw = async () => {
     setWithdrawSubmitting(true);
     try {
        const res = await deliveryAPI.createWithdrawalRequest({
           amount: walletState.withdrawableAmount,
           paymentMethod: 'bank_transfer'
        });
        if (res?.data?.success) {
           toast.success(res?.data?.message || "Withdrawal request submitted");
           goBack();
        }
     } catch (err) {
        if (err?.response?.data?.code === 'PAYOUT_ACCOUNT_REQUIRED') {
           setShowPayoutModal(true);
        } else {
           toast.error(err?.response?.data?.message || "Withdrawal failed");
        }
     } finally {
        setWithdrawSubmitting(false);
     }
  };

  const DetailRow = ({ label, value, subLabel }) => (
     <div className="py-4 flex justify-between items-start border-b border-gray-100">
        <div className="flex-1 pr-4">
           <p className="text-sm font-semibold text-gray-800">{label}</p>
           {subLabel && <p className="text-[10px] text-gray-400 font-medium leading-tight mt-0.5">{subLabel}</p>}
        </div>
        <p className="text-sm font-bold text-black">{value}</p>
     </div>
  );

  return (
    <div className="min-h-screen bg-[#f6e9dc] font-poppins pb-32">
       {/* Header */}
       <div className="bg-white border-b border-gray-200 px-4 py-4 safe-top flex items-center gap-4">
          <button onClick={goBack} className="p-2 hover:bg-gray-100 rounded-lg">
             <ArrowLeft className="w-5 h-5 text-gray-600" />
          </button>
          <h1 className="text-lg font-bold text-gray-900 leading-none">Pocket balance</h1>
       </div>

       {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
             <Loader2 className="w-8 h-8 animate-spin text-[var(--primary-theme)]" />
             <p className="text-gray-400 text-xs font-bold uppercase tracking-widest">Loading Balance...</p>
          </div>
       ) : (
          <>
             {/* Warning Banner */}
             {!walletState.canWithdraw && (
               <div className="bg-yellow-400 p-4 flex items-start gap-3 border-b border-yellow-500/10">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <div>
                     <p className="text-xs font-bold">Withdraw currently disabled</p>
                     <p className="text-[10px] font-medium opacity-80 leading-tight mt-1">
                        {walletState.withdrawableAmount <= 0 ? 'Withdrawable amount is ₹0' : `Minimum withdrawal requirement is ₹${walletState.withdrawalLimit}`}
                     </p>
                  </div>
               </div>
             )}

             {/* Top Withdraw Section */}
             {pendingAdminPayouts.length > 0 && (
               <div className="p-4 space-y-2.5 bg-amber-50/70 border-b border-amber-200">
                 {pendingAdminPayouts.map((req) => {
                   const reqId = req.id || req._id;
                   const isBusy = respondingPayoutId === reqId;
                   return (
                     <div key={reqId} className="bg-white border border-amber-300 rounded-xl p-3.5 shadow-sm">
                       <p className="text-xs font-bold uppercase text-amber-800">
                         Admin Payout Request
                       </p>
                       <p className="text-base font-bold text-gray-900 mt-0.5">
                         ₹{Number(req.amount || 0).toFixed(2)} awaiting your acceptance
                       </p>
                       {req.adminNote && (
                         <p className="text-xs text-gray-600 mt-1">Note: {req.adminNote}</p>
                       )}
                       <div className="flex items-center gap-2 mt-2.5">
                         <button
                           type="button"
                           disabled={isBusy}
                           onClick={() => handleRespondToPayout(reqId, 'accept')}
                           className="flex-1 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50"
                         >
                           {isBusy ? 'Processing...' : 'Accept Payout'}
                         </button>
                         <button
                           type="button"
                           disabled={isBusy}
                           onClick={() => handleRespondToPayout(reqId, 'reject')}
                           className="py-2 px-3 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-600 text-xs font-bold disabled:opacity-50"
                         >
                           Decline
                         </button>
                       </div>
                     </div>
                   );
                 })}
               </div>
             )}
             <div className="bg-white p-8 mb-4 text-center border-b border-gray-100 shadow-sm">
                <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">Withdrawable Amount</p>
                <h2 className="text-5xl font-black text-black mb-6 tracking-tighter">₹{walletState.withdrawableAmount.toFixed(0)}</h2>
                
                <button 
                  onClick={handleWithdraw}
                  disabled={!walletState.canWithdraw || withdrawSubmitting}
                  className={`w-full py-4 rounded-xl font-bold text-sm shadow-lg transition-all active:scale-[0.98] ${
                     walletState.canWithdraw 
                     ? 'bg-black text-white' 
                     : 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  } flex items-center justify-center gap-2`}
                >
                   {withdrawSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
                   {withdrawSubmitting ? 'Processing...' : 'Withdraw'}
                </button>
             </div>

             {/* Details Section */}
             <div className="bg-gray-100/50 py-2 px-4">
                <p className="text-[10px] font-black text-gray-400 uppercase tracking-widest text-center">Pocket Details</p>
             </div>

             <div className="bg-white px-4">
                <DetailRow
                   label="Total order earnings"
                   value={formatCurrency(walletState.totalEarned)}
                   subLabel={`This week: ${formatCurrency(walletState.weeklyEarnings)}`}
                />
                <DetailRow label="Bonus" value={formatCurrency(walletState.totalBonus)} />
                <DetailRow label="Amount withdrawn" value={formatCurrency(walletState.totalWithdrawn)} />
                {walletState.pendingWithdrawals > 0 && (
                  <DetailRow label="Pending / active payout requests" value={formatCurrency(walletState.pendingWithdrawals)} />
                )}
                <DetailRow
                   label="Pocket balance"
                   value={formatCurrency(walletState.pocketBalance)}
                   subLabel="Earned + Bonus - Withdrawn - Pending requests"
                />
                <DetailRow
                   label="Cash collected (COD in hand)"
                   value={formatCurrency(walletState.cashCollected)}
                   subLabel="Collected from COD customers (deposit to company, separate from pocket earnings)"
                />
                <DetailRow 
                   label="Min. withdrawal amount" 
                   value={formatCurrency(walletState.withdrawalLimit)} 
                   subLabel="Withdrawal allowed only when withdrawable amount reaches this limit."
                />
                <DetailRow label="Withdrawable amount" value={formatCurrency(walletState.withdrawableAmount)} />
             </div>
          </>
       )}

       <PayoutAccountModal
          kind="delivery"
          open={showPayoutModal}
          onClose={() => setShowPayoutModal(false)}
          onVerified={() => {
             setShowPayoutModal(false);
             toast.success('Account verified. Tap Withdraw again to get paid.');
          }}
       />
    </div>
  );
};
