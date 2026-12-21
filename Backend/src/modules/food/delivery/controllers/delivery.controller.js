import mongoose from 'mongoose';
import { checkVehicleNumber, checkAadharNumber, checkPanNumber, checkEmail, registerDeliveryPartner, updateDeliveryPartnerProfile, updateDeliveryPartnerBankDetails, listSupportTicketsByPartner, createSupportTicket, getSupportTicketByIdAndPartner, updateDeliveryPartnerDetails, updateDeliveryPartnerProfilePhotoBase64, updateDeliveryAvailability, getDeliveryPartnerWallet, getDeliveryPartnerEarnings, getDeliveryPartnerTripHistory, getDeliveryPocketDetails, getActiveEarningAddonsForPartner } from '../services/delivery.service.js';
import { createDeliveryCashDepositOrder, getDeliveryPartnerWalletEnhanced, requestDeliveryWithdrawal, verifyDeliveryCashDepositPayment } from '../services/deliveryFinance.service.js';
import { getDeliveryCashLimitSettings, getDeliveryEmergencyHelp } from '../../admin/services/admin.service.js';
import { DeliveryBonusTransaction } from '../../admin/models/deliveryBonusTransaction.model.js';
import { validateDeliveryRegisterDto, validateDeliveryProfileUpdateDto, validateDeliveryBankDetailsDto } from '../validators/delivery.validator.js';
import { sendResponse } from '../../../../utils/response.js';
import { getDeliveryReferralStats } from '../services/deliveryReferral.service.js';
import { transformImageFields } from '../../../../utils/urlHelper.js';

export const checkVehicleNumberController = async (req, res, next) => {
    try {
        const { vehicleNumber } = req.query;
        if (!vehicleNumber) {
            return sendResponse(res, 400, 'Vehicle number is required');
        }
        
        const isRegistered = await checkVehicleNumber(vehicleNumber);
        return sendResponse(res, 200, 'Check complete', { isRegistered });
    } catch (error) {
        next(error);
    }
};

/** Unified field uniqueness check: ?field=aadhar|pan|email&value=... */
export const checkFieldController = async (req, res, next) => {
    try {
        const { field, value } = req.query;
        if (!field || !value) {
            return sendResponse(res, 400, 'field and value are required');
        }

        let isRegistered = false;
        if (field === 'aadhar') {
            isRegistered = await checkAadharNumber(value);
        } else if (field === 'pan') {
            isRegistered = await checkPanNumber(value);
        } else if (field === 'email') {
            isRegistered = await checkEmail(value);
        } else {
            return sendResponse(res, 400, 'Invalid field. Must be aadhar, pan, or email');
        }

        return sendResponse(res, 200, 'Check complete', { isRegistered });
    } catch (error) {
        next(error);
    }
};

export const registerDeliveryPartnerController = async (req, res, next) => {
    try {
        const validated = validateDeliveryRegisterDto(req.body);
        const partner = await registerDeliveryPartner(validated, req.files);
        return sendResponse(res, 201, 'Delivery partner registered successfully', transformImageFields(partner));
    } catch (error) {
        next(error);
    }
};

export const updateDeliveryPartnerProfileController = async (req, res, next) => {
    try {
        const userId = req.user?.userId;
        const validated = validateDeliveryProfileUpdateDto(req.body);
        const result = await updateDeliveryPartnerProfile(userId, validated, req.files);
        return sendResponse(res, 200, 'Profile updated successfully', transformImageFields(result));
    } catch (error) {
        next(error);
    }
};

export const updateDeliveryPartnerDetailsController = async (req, res, next) => {
    try {
        const userId = req.user?.userId;
        const partner = await updateDeliveryPartnerDetails(userId, req.body || {});
        return sendResponse(res, 200, 'Profile updated successfully', { partner: transformImageFields(partner) });
    } catch (error) {
        next(error);
    }
};

export const updateDeliveryPartnerProfilePhotoBase64Controller = async (req, res, next) => {
    try {
        const userId = req.user?.userId;
        const partner = await updateDeliveryPartnerProfilePhotoBase64(userId, req.body || {});
        return sendResponse(res, 200, 'Profile photo updated successfully', { partner: transformImageFields(partner) });
    } catch (error) {
        next(error);
    }
};

export const updateDeliveryPartnerBankDetailsController = async (req, res, next) => {
    try {
        const userId = req.user?.userId;
        const validated = validateDeliveryBankDetailsDto(req.body);
        const partner = await updateDeliveryPartnerBankDetails(userId, validated, req.files);
        const data = {
            bankDetails: {
                accountHolderName: partner.bankAccountHolderName,
                accountNumber: partner.bankAccountNumber,
                ifscCode: partner.bankIfscCode,
                bankName: partner.bankName,
                upiId: partner.upiId,
                upiQrCode: partner.upiQrCode
            },
            panNumber: partner.panNumber
        };
        return sendResponse(res, 200, 'Bank details updated successfully', transformImageFields(data));
    } catch (error) {
        next(error);
    }
};

export const listSupportTicketsController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const tickets = await listSupportTicketsByPartner(deliveryPartnerId);
        return sendResponse(res, 200, 'Tickets fetched successfully', { tickets: transformImageFields(tickets) });
    } catch (error) {
        next(error);
    }
};

export const createSupportTicketController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const ticket = await createSupportTicket(deliveryPartnerId, req.body);
        return sendResponse(res, 201, 'Ticket created successfully', transformImageFields(ticket));
    } catch (error) {
        next(error);
    }
};

export const getSupportTicketByIdController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const ticket = await getSupportTicketByIdAndPartner(req.params.id, deliveryPartnerId);
        if (!ticket) {
            return res.status(404).json({ success: false, message: 'Ticket not found' });
        }
        return sendResponse(res, 200, 'Ticket fetched successfully', transformImageFields(ticket));
    } catch (error) {
        next(error);
    }
};


export const updateAvailabilityController = async (req, res, next) => {
    try {
        const userId = req.user?.userId;
        const data = await updateDeliveryAvailability(userId, req.body || {});
        return sendResponse(res, 200, 'Availability updated successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getWalletController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const requestedTypeRaw = String(req.query?.type || '').trim().toLowerCase();
        const rawLimit = Number.parseInt(String(req.query?.limit || ''), 10);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 200) : 50;

        const normalizeWalletTransaction = (tx) => ({
            ...tx,
            id: tx?.id || tx?._id,
            _id: tx?._id || tx?.id,
            amount: Number(tx?.amount) || 0,
            date: tx?.date || tx?.createdAt,
            createdAt: tx?.createdAt || tx?.date
        });

        if (requestedTypeRaw === 'bonus' || requestedTypeRaw === 'deposit' || requestedTypeRaw === 'withdrawal' || requestedTypeRaw === 'deduction') {
            if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
                return sendResponse(res, 200, 'Wallet fetched successfully', { wallet: { transactions: [] } });
            }

            const wallet = await getDeliveryPartnerWalletEnhanced(deliveryPartnerId);
            
            if (requestedTypeRaw === 'bonus') {
                const bonusList = await DeliveryBonusTransaction.find({ deliveryPartnerId })
                    .sort({ createdAt: -1 })
                    .limit(limit)
                    .lean();

                wallet.transactions = (bonusList || []).map((b) => ({
                    id: b._id,
                    _id: b._id,
                    type: 'bonus',
                    amount: b.amount || 0,
                    status: 'Completed',
                    date: b.createdAt,
                    createdAt: b.createdAt,
                    description: b.reference || 'Bonus',
                    transactionId: b.transactionId
                }));
            } else if (requestedTypeRaw === 'deposit') {
                const deposits = await mongoose.model('FoodDeliveryCashDeposit').find({ 
                    deliveryPartnerId,
                    status: 'Completed'
                })
                .sort({ createdAt: -1 })
                .limit(limit)
                .lean();

                wallet.transactions = deposits.map(d => ({
                    id: d._id,
                    _id: d._id,
                    type: 'deposit',
                    amount: d.amount || 0,
                    status: d.status || 'Completed',
                    date: d.createdAt,
                    createdAt: d.createdAt,
                    description: 'Cash limit settlement'
                }));
            } else if (requestedTypeRaw === 'withdrawal') {
                const withdrawals = await mongoose.model('FoodDeliveryWithdrawal').find({ 
                    deliveryPartnerId 
                })
                .sort({ createdAt: -1 })
                .limit(limit)
                .lean();

                const formatWithdrawalStatusLabel = (status) => {
                    const s = String(status || '').toLowerCase();
                    if (s === 'approved') return 'Completed';
                    if (s === 'awaiting_delivery') return 'Awaiting Acceptance';
                    if (s === 'accepted_by_delivery') return 'Accepted - Ready to Pay';
                    if (s === 'pending') return 'Pending';
                    return 'Rejected';
                };

                wallet.transactions = withdrawals.map(w => ({
                    id: w._id,
                    _id: w._id,
                    type: w.status === 'denied' || w.status === 'rejected' ? 'rejection' : 'withdrawal',
                    amount: w.amount || 0,
                    status: formatWithdrawalStatusLabel(w.status),
                    rawStatus: String(w.status || '').toLowerCase(),
                    initiatedBy: w.initiatedBy || 'delivery',
                    adminNote: w.adminNote || '',
                    rejectionReason: w.rejectionReason || '',
                    failureReason: w.rejectionReason || null,
                    transactionId: w.transactionId || '',
                    processedAt: w.processedAt || null,
                    date: w.createdAt,
                    createdAt: w.createdAt,
                    description: w.initiatedBy === 'admin'
                        ? `Admin Payout Request${w.adminNote ? ` - ${w.adminNote}` : ''}`
                        : `Withdrawal Request - ${w.paymentMethod || 'bank_transfer'}`
                }));
            } else if (requestedTypeRaw === 'deduction') {
                // Return both deposits and withdrawals for deduction statement
                const [deposits, withdrawals] = await Promise.all([
                   mongoose.model('FoodDeliveryCashDeposit').find({ deliveryPartnerId, status: 'Completed' }).sort({ createdAt: -1 }).limit(limit).lean(),
                   mongoose.model('FoodDeliveryWithdrawal').find({ deliveryPartnerId }).sort({ createdAt: -1 }).limit(limit).lean()
                ]);

                const txs = [
                   ...deposits.map(d => ({ id: d._id, _id: d._id, type: 'deposit', amount: d.amount, status: d.status, createdAt: d.createdAt, description: 'Limit settlement' })),
                   ...withdrawals.map(w => ({ id: w._id, _id: w._id, type: 'withdrawal', amount: w.amount, status: w.status, rawStatus: w.status, initiatedBy: w.initiatedBy || 'delivery', createdAt: w.createdAt, description: w.initiatedBy === 'admin' ? 'Admin Payout Request' : `Withdrawal - ${w.paymentMethod}` }))
                ].sort((a,b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, limit);

                wallet.transactions = txs;
            }

            return sendResponse(res, 200, 'Wallet fetched successfully', { wallet });
        }

        const wallet = await getDeliveryPartnerWalletEnhanced(deliveryPartnerId);
        return sendResponse(res, 200, 'Wallet fetched successfully', { wallet });
    } catch (error) {
        next(error);
    }
};

export const createWithdrawalRequestController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;

        // Auto payout is on: money may only go to a bank/UPI account that was verified AND confirmed by the rider.
        const { checkPayoutReady } = await import('../../../../core/payments/services/autoPayout.service.js');
        const ready = await checkPayoutReady('delivery', deliveryPartnerId);
        if (!ready.ok) {
            return res.status(400).json({
                success: false,
                code: 'PAYOUT_ACCOUNT_REQUIRED',
                message: 'Please add and verify your bank / UPI details before withdrawing.'
            });
        }

        const result = await requestDeliveryWithdrawal(deliveryPartnerId, req.body || {});

        // Automatic payout (Razorpay X). If it can't run (disabled / no bank details) the request stays pending for admin.
        let message = 'Withdrawal request submitted successfully';
        let latest = result;
        let paid = false;
        try {
            const { autoPayWithdrawal } = await import('../../../../core/payments/services/autoPayout.service.js');
            const { FoodDeliveryWithdrawal } = await import('../models/foodDeliveryWithdrawal.model.js');
            const payout = await autoPayWithdrawal('delivery', result._id);
            paid = Boolean(payout.paid);
            if (paid) message = 'Withdrawal approved - payout initiated to your bank/UPI';
            latest = (await FoodDeliveryWithdrawal.findById(result._id).lean()) || result;
        } catch (err) {
            console.error('Auto payout error (delivery withdrawal):', err?.message || err);
        }

        try {
            const { FoodDeliveryPartner } = await import('../models/deliveryPartner.model.js');
            const { notifyAdminEvent } = await import('../../../../core/notifications/adminAlert.service.js');
            const partner = await FoodDeliveryPartner.findById(deliveryPartnerId).select('name phone').lean();
            const name = partner?.name || 'Delivery Partner';
            void notifyAdminEvent({
                type: 'delivery_withdrawal_request',
                title: paid ? '💸 Delivery Payout Sent' : '💸 Delivery Withdrawal Request',
                message: paid
                    ? `${name} withdrew ₹${latest?.amount ?? ''} of earnings. Auto payout initiated.`
                    : `${name} requested a withdrawal of ₹${latest?.amount ?? ''} from earnings. Pending admin review.`,
                link: '/admin/food/delivery-withdrawal',
                entityId: String(result._id),
                metadata: { name, phone: partner?.phone || '', amount: latest?.amount, status: latest?.status || '' },
            });
        } catch (err) {
            console.error('Admin notify failed (delivery withdrawal):', err?.message || err);
        }

        return sendResponse(res, 201, message, { withdrawal: latest });
    } catch (error) {
        next(error);
    }
};

export const getEarningsController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const data = await getDeliveryPartnerEarnings(deliveryPartnerId, req.query || {});
        return sendResponse(res, 200, 'Earnings fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getActiveEarningAddonsController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const data = await getActiveEarningAddonsForPartner(deliveryPartnerId);
        return sendResponse(res, 200, 'Active earning addons fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const createCashDepositOrderController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const amount = req.body?.amount;
        const data = await createDeliveryCashDepositOrder(deliveryPartnerId, amount);
        return sendResponse(res, 201, 'Cash deposit order created successfully', data);
    } catch (error) {
        next(error);
    }
};

export const verifyCashDepositPaymentController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const data = await verifyDeliveryCashDepositPayment(deliveryPartnerId, {
            razorpayOrderId: req.body?.razorpay_order_id,
            razorpayPaymentId: req.body?.razorpay_payment_id,
            razorpaySignature: req.body?.razorpay_signature,
            amount: req.body?.amount
        });
        return sendResponse(res, 200, 'Cash deposit verified successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getTripHistoryController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const data = await getDeliveryPartnerTripHistory(deliveryPartnerId, req.query || {});
        return sendResponse(res, 200, 'Trip history fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getPocketDetailsController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const data = await getDeliveryPocketDetails(deliveryPartnerId, req.query || {});
        return sendResponse(res, 200, 'Pocket details fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getEmergencyHelpController = async (req, res, next) => {
    try {
        const data = await getDeliveryEmergencyHelp();
        return sendResponse(res, 200, 'Emergency help fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getCashLimitController = async (req, res, next) => {
    try {
        const data = await getDeliveryCashLimitSettings();
        return sendResponse(res, 200, 'Cash limit fetched successfully', data);
    } catch (error) {
        next(error);
    }
};

export const getDeliveryReferralStatsController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const stats = await getDeliveryReferralStats(deliveryPartnerId);
        return sendResponse(res, 200, 'Referral stats fetched successfully', { stats });
    } catch (error) {
        next(error);
    }
};

export const getTodayTargetProgressController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const { getDriverTargetProgress } = await import('../services/deliveryTarget.service.js');
        const progress = await getDriverTargetProgress(deliveryPartnerId);
        return sendResponse(res, 200, 'Target progress fetched successfully', { targetProgress: progress });
    } catch (error) {
        next(error);
    }
};

export const respondToAdminDeliveryPayoutRequestController = async (req, res, next) => {
    try {
        const deliveryPartnerId = req.user?.userId;
        const { id } = req.params;
        const actionRaw = String(req.body?.action || '').trim().toLowerCase();
        const note = String(req.body?.note || '').trim();

        if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
            return res.status(400).json({ success: false, message: 'Invalid payout request ID' });
        }
        if (!['accept', 'reject'].includes(actionRaw)) {
            return res.status(400).json({ success: false, message: 'Action must be accept or reject' });
        }

        const { FoodDeliveryWithdrawal } = await import('../models/foodDeliveryWithdrawal.model.js');
        const { FoodDeliveryPartner } = await import('../models/deliveryPartner.model.js');
        const { FoodNotification } = await import('../../../../core/notifications/models/notification.model.js');
        const { notifyAdminEvent } = await import('../../../../core/notifications/adminAlert.service.js');

        const isAccept = actionRaw === 'accept';
        const nextStatus = isAccept ? 'accepted_by_delivery' : 'rejected';

        const updated = await FoodDeliveryWithdrawal.findOneAndUpdate(
            {
                _id: id,
                deliveryPartnerId: new mongoose.Types.ObjectId(String(deliveryPartnerId)),
                initiatedBy: 'admin',
                status: 'awaiting_delivery'
            },
            {
                $set: {
                    status: nextStatus,
                    deliveryResponseNote: note,
                    ...(isAccept
                        ? { deliveryAcceptedAt: new Date() }
                        : { deliveryRejectedAt: new Date(), rejectionReason: note || 'Declined by delivery partner', processedAt: new Date() })
                }
            },
            { new: true }
        ).lean();

        if (!updated) {
            const existing = await FoodDeliveryWithdrawal.findOne({
                _id: id,
                deliveryPartnerId: new mongoose.Types.ObjectId(String(deliveryPartnerId))
            }).select('status initiatedBy').lean();
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Payout request not found' });
            }
            if (existing.initiatedBy !== 'admin') {
                return res.status(400).json({ success: false, message: 'Only admin-initiated payout requests can be accepted or declined here' });
            }
            return res.status(409).json({
                success: false,
                message: `Payout request has already been processed (current status: ${existing.status})`
            });
        }

        await FoodNotification.updateMany(
            {
                ownerType: 'DELIVERY_PARTNER',
                ownerId: new mongoose.Types.ObjectId(String(deliveryPartnerId)),
                'metadata.withdrawalId': String(id)
            },
            { $set: { 'metadata.status': nextStatus } }
        ).catch(() => {});

        try {
            const partner = await FoodDeliveryPartner.findById(deliveryPartnerId).select('name phone').lean();
            const partnerName = partner?.name || 'Delivery Partner';
            void notifyAdminEvent({
                type: isAccept ? 'delivery_payout_accepted' : 'delivery_payout_rejected',
                title: isAccept ? '✅ Delivery Partner Accepted Payout' : '❌ Delivery Partner Declined Payout',
                message: isAccept
                    ? `${partnerName} accepted payout request of ₹${updated.amount}. You can now complete the payment.`
                    : `${partnerName} declined payout request of ₹${updated.amount}${note ? `: ${note}` : '.'}`,
                link: '/admin/food/delivery-payouts',
                entityId: String(updated._id),
                metadata: {
                    name: partnerName,
                    phone: partner?.phone || '',
                    amount: updated.amount,
                    status: nextStatus
                }
            });
        } catch (notifyErr) {
            console.error('Admin notify failed (delivery payout response):', notifyErr?.message || notifyErr);
        }

        const wallet = await getDeliveryPartnerWalletEnhanced(deliveryPartnerId).catch(() => null);

        return sendResponse(
            res,
            200,
            isAccept
                ? 'Payout request accepted! Admin can now complete your payment.'
                : 'Payout request declined.',
            { withdrawal: updated, wallet }
        );
    } catch (error) {
        next(error);
    }
};

