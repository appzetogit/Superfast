import mongoose from 'mongoose';

const foodRestaurantWithdrawalSchema = new mongoose.Schema({
    restaurantId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'FoodRestaurant',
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
        enum: ['awaiting_restaurant', 'accepted_by_restaurant', 'pending', 'approved', 'rejected'],
        default: 'pending',
        index: true
    },
    initiatedBy: {
        type: String,
        enum: ['restaurant', 'admin'],
        default: 'restaurant',
        index: true
    },
    requestedByAdminId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'FoodAdmin',
        default: null
    },
    restaurantAcceptedAt: { type: Date, default: null },
    restaurantRejectedAt: { type: Date, default: null },
    restaurantResponseNote: { type: String, default: '' },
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
    adminNote: String,
    rejectionReason: String,
    transactionId: String, // Final bank transaction reference from admin
    processedAt: Date,
    // Razorpay X automatic payout tracking
    payoutId: { type: String, index: true, sparse: true },
    payoutStatus: String,
    payoutError: String
}, { 
    collection: 'food_restaurant_withdrawals', 
    timestamps: true 
});

foodRestaurantWithdrawalSchema.index({ createdAt: -1 });

export const FoodRestaurantWithdrawal = mongoose.model('FoodRestaurantWithdrawal', foodRestaurantWithdrawalSchema, 'food_restaurant_withdrawals');
