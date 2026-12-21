import mongoose from 'mongoose';

const foodDeliveryWithdrawalSchema = new mongoose.Schema({
    deliveryPartnerId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'FoodDeliveryPartner',
        required: true,
        index: true
    },
    amount: {
        type: Number,
        required: true,
        min: [1, 'Minimum withdrawal amount is ₹1']
    },
    status: {
        type: String,
        enum: ['awaiting_delivery', 'accepted_by_delivery', 'pending', 'approved', 'rejected'],
        default: 'pending',
        index: true
    },
    initiatedBy: {
        type: String,
        enum: ['delivery', 'admin'],
        default: 'delivery',
        index: true
    },
    requestedByAdminId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'FoodAdmin',
        default: null
    },
    deliveryAcceptedAt: Date,
    deliveryRejectedAt: Date,
    deliveryResponseNote: String,
    paymentMethod: {
        type: String,
        default: 'bank_transfer'
    },
    bankDetails: {
        accountNumber: String,
        ifscCode: String,
        bankName: String,
        accountHolderName: String
    },
    upiId: String,
    upiQrCode: String,
    adminNote: String,
    rejectionReason: String,
    transactionId: String, // Final bank transaction reference from admin
    processedAt: Date,
    // Razorpay X automatic payout tracking
    payoutId: { type: String, index: true, sparse: true },
    payoutStatus: String,
    payoutError: String
}, { 
    collection: 'food_delivery_withdrawals', 
    timestamps: true 
});

foodDeliveryWithdrawalSchema.index({ createdAt: -1 });

export const FoodDeliveryWithdrawal = mongoose.model('FoodDeliveryWithdrawal', foodDeliveryWithdrawalSchema, 'food_delivery_withdrawals');
