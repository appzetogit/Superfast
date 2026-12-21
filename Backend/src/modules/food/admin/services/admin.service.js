import mongoose from 'mongoose';
import { ValidationError } from '../../../../core/auth/errors.js';
import { assertRestaurantPhoneAvailable } from '../../restaurant/services/restaurantPhone.service.js';
import { FoodRestaurant } from '../../restaurant/models/restaurant.model.js';
import { FoodDeliveryPartner } from '../../delivery/models/deliveryPartner.model.js';
import { DeliverySupportTicket } from '../../delivery/models/supportTicket.model.js';
import { FoodZone } from '../models/zone.model.js';
import { FoodCategory } from '../models/category.model.js';
import { FoodItem } from '../models/food.model.js';
import { FoodOffer } from '../models/offer.model.js';
import { FoodOfferUsage } from '../models/offerUsage.model.js';
import { DeliveryBonusTransaction } from '../models/deliveryBonusTransaction.model.js';
import { FoodEarningAddon } from '../models/earningAddon.model.js';
import { FoodEarningAddonHistory } from '../models/earningAddonHistory.model.js';
import { FoodRestaurantCommission } from '../models/restaurantCommission.model.js';
import { FoodDeliveryCommissionRule } from '../models/deliveryCommissionRule.model.js';
import { FoodFeeSettings } from '../models/feeSettings.model.js';
import { FeedbackExperience } from '../models/feedbackExperience.model.js';
import { FoodUser } from '../../../../core/users/user.model.js';
import { FoodRefreshToken } from '../../../../core/refreshTokens/refreshToken.model.js';
import { FoodDeliveryCashLimit } from '../models/deliveryCashLimit.model.js';
import { QuickReturnRequest } from '../../../quick-commerce/models/ReturnRequest.model.js';
import { FoodDeliveryEmergencyHelp } from '../models/deliveryEmergencyHelp.model.js';
import { FoodReferralSettings } from '../models/referralSettings.model.js';
import { FoodReferralLog } from '../models/referralLog.model.js';
import { FoodSafetyEmergencyReport } from '../models/safetyEmergencyReport.model.js';
import { FoodAddon } from '../../restaurant/models/foodAddon.model.js';
import { FoodSupportTicket } from '../../user/models/supportTicket.model.js';
import { FoodRestaurantSupportTicket } from '../../restaurant/models/supportTicket.model.js';
import { FoodOrder } from '../../orders/models/order.model.js';
import {
    REPORT_TIMEZONE,
    buildOrderScopeFilter,
    cleanFilterValue,
    resolveCategoryItemIds,
    resolveDateRange
} from './adminFilters.service.js';
import { FoodTransaction } from '../../orders/models/foodTransaction.model.js';
import { FoodRestaurantWithdrawal } from '../../restaurant/models/foodRestaurantWithdrawal.model.js';
import { FoodRestaurantWallet } from '../../restaurant/models/restaurantWallet.model.js';
import {
    creditWallet,
    debitWallet
} from '../../../../core/payments/wallet.service.js';
import {
    getBalance,
    getTransactionsByEntity
} from '../../../../core/payments/transaction.service.js';
import { FoodDeliveryWithdrawal } from '../../delivery/models/foodDeliveryWithdrawal.model.js';
import { sendNotificationToOwner } from '../../../../core/notifications/firebase.service.js';
import { createInboxNotifications } from '../../../../core/notifications/notification.service.js';
import { FoodDeliveryWallet } from '../../delivery/models/deliveryWallet.model.js';
import { FoodDeliveryCashDeposit } from '../../delivery/models/foodDeliveryCashDeposit.model.js';
import { initiateRazorpayRefund } from '../../orders/helpers/razorpay.helper.js';
import { debitDeliveryForWithdrawal, autoPayWithdrawal, isAutoPayoutEnabled } from '../../../../core/payments/services/autoPayout.service.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { FoodNotification } from '../../../../core/notifications/models/notification.model.js';
import { refundWalletBalance } from '../../user/services/userWallet.service.js';
import { GlobalSettings } from '../../../common/models/settings.model.js';
import { FoodOtp } from '../../../../core/otp/otp.model.js';
import * as foodTransactionService from '../../orders/services/foodTransaction.service.js';
import { getDeliveryPartnerWalletEnhanced } from '../../delivery/services/deliveryFinance.service.js';

const syncBannedNumber = async (phone, isBanning) => {
    if (!phone) return;
    const cleanDigits = String(phone).replace(/\D/g, '').slice(-10);
    if (!cleanDigits || cleanDigits.length < 10) return;

    try {
        const settings = await GlobalSettings.findOne();
        if (settings) {
            let banned = Array.isArray(settings.bannedNumbers) ? [...settings.bannedNumbers] : [];
            if (isBanning) {
                if (!banned.includes(cleanDigits)) {
                    banned.push(cleanDigits);
                    await GlobalSettings.updateOne({ _id: settings._id }, { $set: { bannedNumbers: banned } });
                }
            } else {
                const updatedBanned = banned.filter(b => {
                    const bClean = String(b).replace(/\D/g, '').slice(-10);
                    return bClean !== cleanDigits;
                });
                if (updatedBanned.length !== banned.length) {
                    await GlobalSettings.updateOne({ _id: settings._id }, { $set: { bannedNumbers: updatedBanned } });
                }
            }
        }

        if (!isBanning) {
            const phoneCandidates = [cleanDigits, `91${cleanDigits}`, `+91${cleanDigits}`, `+91 ${cleanDigits}`];
            await FoodOtp.deleteMany({
                $or: [
                    { phone: { $in: phoneCandidates } },
                    { phone: { $regex: new RegExp(cleanDigits + '$') } }
                ]
            });
        }
    } catch (e) {
        console.error('Error syncing banned number:', e);
    }
};
import {
    backfillLegacyCategoryWorkflow,
    categoryAllowsFoodType,
    normalizeCategoryFoodTypeScope,
    serializeCategoryForResponse
} from '../../shared/categoryWorkflow.js';
import {
    extractRawFoodVariants,
    getFoodDisplayPrice,
    hasFoodVariants,
    normalizeFoodVariantsInput,
    serializeFoodVariants
} from './foodVariant.service.js';

const parseBooleanLike = (value, fieldName) => {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        if (['true', '1', 'yes', 'y', 'on', 'active'].includes(normalized)) return true;
        if (['false', '0', 'no', 'n', 'off', 'inactive'].includes(normalized)) return false;
    }
    throw new ValidationError(`${fieldName} must be a boolean`);
};

const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const num = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(num) ? num : null;
};

const normalizeRestaurantTime = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return '';

    const toHHMM = (hour, minute) => {
        const h = Number(hour);
        const m = Number(minute);
        if (!Number.isFinite(h) || !Number.isFinite(m)) return '';
        if (h < 0 || h > 23 || m < 0 || m > 59) return '';
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    };

    const hhmm = raw.match(/^(\d{1,2}):(\d{2})$/);
    if (hhmm) return toHHMM(hhmm[1], hhmm[2]);

    const ampm = raw.match(/^(\d{1,2}):(\d{2})\s*([AaPp][Mm])$/);
    if (ampm) {
        let hour = Number(ampm[1]);
        const minute = Number(ampm[2]);
        const period = ampm[3].toUpperCase();
        if (!Number.isFinite(hour) || !Number.isFinite(minute)) return '';
        if (hour < 1 || hour > 12 || minute < 0 || minute > 59) return '';
        if (period === 'AM') hour = hour === 12 ? 0 : hour;
        if (period === 'PM') hour = hour === 12 ? 12 : hour + 12;
        return toHHMM(hour, minute);
    }

    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
        return toHHMM(parsed.getHours(), parsed.getMinutes());
    }

    return '';
};

const isPointInPolygon = (lat, lng, polygon) => {
    if (!Array.isArray(polygon) || polygon.length < 3) return false;
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const xi = polygon[i].longitude;
        const yi = polygon[i].latitude;
        const xj = polygon[j].longitude;
        const yj = polygon[j].latitude;
        const intersect =
            yi > lat !== yj > lat &&
            lng < ((xj - xi) * (lat - yi)) / (yj - yi + 0.0) + xi;
        if (intersect) inside = !inside;
    }
    return inside;
};

const detectZoneFromPartner = (partner, zones) => {
    let detectedZone = null;
    if (partner.lastLat && partner.lastLng) {
        const match = zones.find(z => isPointInPolygon(partner.lastLat, partner.lastLng, z.coordinates));
        if (match) detectedZone = match.zoneName || match.name;
    }

    if (!detectedZone) {
        const city = (partner.city || '').trim().toLowerCase();
        const state = (partner.state || '').trim().toLowerCase();
        const address = (partner.address || '').trim().toLowerCase();
        const locStr = `${city} ${state} ${address}`;

        const match = zones.find(z => {
            const zName = (z.name || '').toLowerCase();
            const zZoneName = (z.zoneName || '').toLowerCase();
            const zLoc = (z.serviceLocation || '').toLowerCase();

            if (city && (zName === city || zZoneName === city || zLoc === city)) return true;
            if (zName && locStr.includes(zName)) return true;
            if (zZoneName && locStr.includes(zZoneName)) return true;
            if (zLoc && locStr.includes(zLoc)) return true;
            return false;
        });

        if (match) detectedZone = match.zoneName || match.name;
    }
    return detectedZone;
};

const timeToMinutes = (value) => {
    const normalized = normalizeRestaurantTime(value);
    if (!normalized) return null;
    const [h, m] = normalized.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
};

const validateOpeningClosingTimes = (openingTime, closingTime) => {
    const open = timeToMinutes(openingTime);
    const close = timeToMinutes(closingTime);
    if (open === null || close === null) return;
    if (open === close) {
        throw new ValidationError('Opening time and closing time cannot be same');
    }
    if (close < open) {
        throw new ValidationError('Closing time cannot be less than opening time');
    }
};

export async function getRestaurantComplaints(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { type: 'order' };
    if (query.status && query.status !== 'all') filter.status = query.status;
    if (query.complaintType && query.complaintType !== 'all') filter.issueType = query.complaintType;
    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = new mongoose.Types.ObjectId(query.restaurantId);
    }
    if (query.search) {
        const searchRegex = { $regex: query.search, $options: 'i' };
        const restaurantIds = await FoodRestaurant.find({ restaurantName: searchRegex }).select('_id').lean();
        const userIds = await FoodUser.find({ name: searchRegex }).select('_id').lean();
        const orderIds = await FoodOrder.find({ orderId: searchRegex, orderType: 'food' }).select('_id').lean();

        filter.$or = [
            { restaurantId: { $in: restaurantIds.map(r => r._id) } },
            { userId: { $in: userIds.map(u => u._id) } },
            { orderId: { $in: orderIds.map(o => o._id) } },
            { description: searchRegex },
            { issueType: searchRegex }
        ];
    }
    const fromDate = query.fromDate || query.startDate;
    const toDate = query.toDate || query.endDate;
    if (fromDate && toDate) {
        filter.createdAt = { $gte: new Date(fromDate), $lte: new Date(toDate) };
    }

    const [complaints, total] = await Promise.all([
        FoodSupportTicket.find(filter)
            .populate('userId', 'name phone profileImage')
            .populate('restaurantId', 'restaurantName profileImage area city')
            .populate('orderId', 'orderId orderStatus pricing createdAt')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodSupportTicket.countDocuments(filter)
    ]);

    return { complaints, total, page, limit };
}

export async function globalSearch(query = '') {
    const term = String(query || '').trim();
    if (!term) return [];
    
    // Strip '#' prefix for order searches
    const orderTerm = term.startsWith('#') ? term.substring(1) : term;
    const escapedOrder = orderTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const orderRegex = { $regex: escapedOrder, $options: 'i' };

    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = { $regex: escaped, $options: 'i' };

    const [orders, users, restaurants, items, categories, addons] = await Promise.all([
        FoodOrder.find({
            orderType: 'food',
            $or: [{ orderId: orderRegex }, { orderStatus: regex }]
        })
            .limit(5)
            .select('orderId orderStatus createdAt')
            .lean(),
        FoodUser.find({
            $or: [{ name: regex }, { email: regex }, { phone: regex }],
            role: 'USER'
        })
            .limit(5)
            .select('name email phone')
            .lean(),
        FoodRestaurant.find({
            $or: [{ restaurantName: regex }, { ownerName: regex }, { city: regex }]
        })
            .limit(5)
            .select('restaurantName city area status')
            .lean(),
        FoodItem.find({
            $or: [{ name: regex }, { description: regex }]
        })
            .limit(5)
            .select('name description price')
            .lean(),
        FoodCategory.find({ name: regex })
            .limit(3)
            .select('name image')
            .lean(),
        FoodAddon.find({
            $or: [
                { 'draft.name': regex },
                { 'published.name': regex }
            ]
        })
            .limit(3)
            .select('draft published')
            .lean()
    ]);

    const results = [];

    orders.forEach(o => results.push({
        id: o._id,
        type: 'Order',
        title: `#${o.orderId}`,
        description: `Status: ${o.orderStatus}`,
        path: `/admin/food/orders/all?orderId=${o._id}`
    }));

    users.forEach(u => results.push({
        id: u._id,
        type: 'User',
        title: u.name || 'Unnamed',
        description: `${u.email || u.phone || ''}`,
        path: `/admin/food/customers?userId=${u._id}`
    }));

    restaurants.forEach(r => results.push({
        id: r._id,
        type: 'Restaurant',
        title: r.restaurantName,
        description: `${r.area || ''}, ${r.city || ''} (${r.status})`,
        path: `/admin/food/restaurants?restaurantId=${r._id}`
    }));

    items.forEach(i => results.push({
        id: i._id,
        type: 'Product',
        title: i.name,
        description: `Price: ₹${i.price}`,
        path: `/admin/food/foods?productId=${i._id}`
    }));

    categories.forEach(c => results.push({
        id: c._id,
        type: 'Category',
        title: c.name,
        description: 'Menu Category',
        path: `/admin/food/categories`
    }));

    addons.forEach(a => {
        const name = a.published?.name || a.draft?.name || 'Addon';
        const price = a.published?.price ?? a.draft?.price ?? 0;
        results.push({
            id: a._id,
            type: 'Addon',
            title: name,
            description: `Price: ₹${price}`,
            path: `/admin/food/addons`
        });
    });

    return results;
}

export async function updateRestaurantComplaint(id, updateData) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
        throw new ValidationError('Invalid complaint ID');
    }
    const update = {};
    if (updateData.status) update.status = updateData.status;
    if (updateData.adminResponse !== undefined) update.adminResponse = updateData.adminResponse;

    const updated = await FoodSupportTicket.findByIdAndUpdate(
        id,
        { $set: update },
        { new: true }
    ).lean();

    if (!updated) throw new ValidationError('Complaint not found');
    return updated;
}

export async function getRestaurants(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const status = query.status;
    const filter = {};
    if (status && ['pending', 'approved', 'rejected'].includes(status)) {
        filter.status = status;
    }
    if (query.zoneId) {
        filter.zoneId = query.zoneId;
    }
    const [restaurants, total] = await Promise.all([
        FoodRestaurant.find(filter)
            .sort({ restaurantName: 1 })
            .collation({ locale: 'en', strength: 2 })
            .skip(skip)
            .limit(limit)
            .select('restaurantName location area city profileImage coverImages menuImages status ownerName ownerPhone zoneId priority pureVegRestaurant sponsorship')
            .populate('zoneId', 'name zoneName')
            .lean(),
        FoodRestaurant.countDocuments(filter)
    ]);
    return { restaurants, total, page, limit };
}

const CANCELLED_ORDER_STATUSES = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'];
const PENDING_ORDER_STATUSES = ['placed', 'created'];
const PROCESSING_ORDER_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup', 'picked_up'];

const getDateRangeByPeriod = (periodRaw) => {
    const period = String(periodRaw || 'overall').trim().toLowerCase();
    if (!period || period === 'overall' || period === 'all') return null;

    const now = new Date();
    const start = new Date(now);
    const end = new Date(now);

    if (period === 'today') {
        start.setHours(0, 0, 0, 0);
        end.setHours(23, 59, 59, 999);
        return { start, end };
    }

    if (period === 'week') {
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - start.getDay());
        end.setTime(start.getTime());
        end.setDate(start.getDate() + 6);
        end.setHours(23, 59, 59, 999);
        return { start, end };
    }

    if (period === 'month') {
        const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
        const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
        return { start: monthStart, end: monthEnd };
    }

    if (period === 'year') {
        const yearStart = new Date(now.getFullYear(), 0, 1);
        const yearEnd = new Date(now.getFullYear(), 11, 31, 23, 59, 59, 999);
        return { start: yearStart, end: yearEnd };
    }

    return null;
};

const formatMonthShort = (year, monthIndex) =>
    new Date(year, monthIndex, 1).toLocaleString('en-IN', { month: 'short' });

const dashboardStatsCache = new Map();
export function invalidateDashboardStatsCache() {
    dashboardStatsCache.clear();
}

export async function getDashboardStats(query = {}) {
    const cacheKey = JSON.stringify({ period: query.period, zoneId: query.zoneId, startDate: query.startDate, endDate: query.endDate });
    const cached = dashboardStatsCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp < 30000)) {
        return cached.data;
    }
    let periodRange = null;
    if (query.startDate && query.endDate) {
        const start = new Date(query.startDate);
        start.setHours(0, 0, 0, 0);
        const end = new Date(query.endDate);
        end.setHours(23, 59, 59, 999);
        periodRange = { start, end };
    } else {
        periodRange = getDateRangeByPeriod(query.period);
    }
    const zoneId = query.zoneId && mongoose.Types.ObjectId.isValid(query.zoneId)
        ? new mongoose.Types.ObjectId(query.zoneId)
        : null;

    const orderMatch = {
        orderType: 'food',
        $or: [
            { "payment.method": { $in: ["cash", "wallet"] } },
            { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
        ],
    };
    if (periodRange) {
        orderMatch.createdAt = { $gte: periodRange.start, $lte: periodRange.end };
    }
    if (zoneId) {
        orderMatch.zoneId = zoneId;
    }

    const restaurantMatch = {};
    if (zoneId) {
        restaurantMatch.zoneId = zoneId;
    }

    const zoneRestaurantIds = zoneId
        ? await FoodRestaurant.find({ zoneId }).distinct('_id')
        : null;
    const zoneScopedRestaurantMatch = zoneId
        ? { restaurantId: { $in: zoneRestaurantIds || [] } }
        : {};

    const [
        orderTotalsAgg,
        monthlyAgg,
        restaurantsTotal,
        restaurantsPending,
        deliveryTotal,
        deliveryPending,
        foodsTotal,
        addonsTotal,
        customersTotal,
        recentPendingRestaurants,
        recentPendingDelivery,
        recentPendingOrders,
        recentDeliveredOrders,
        recentCancelledOrders,
        recentCustomers
    ] = await Promise.all([
        FoodOrder.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: null,
                    totalOrders: { $sum: 1 },
                    delivered: { $sum: { $cond: [{ $eq: ['$orderStatus', 'delivered'] }, 1, 0] } },
                    cancelled: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', CANCELLED_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    pendingOnly: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', PENDING_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    processing: {
                        $sum: {
                            $cond: [{ $in: ['$orderStatus', PROCESSING_ORDER_STATUSES] }, 1, 0]
                        }
                    },
                    revenueTotal: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.total', 0] }, 0]
                        }
                    },
                    commissionTotal: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.restaurantCommission', 0] }, 0]
                        }
                    },
                    platformFeeTotal: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.platformFee', 0] }, 0]
                        }
                    },
                    deliveryFeeTotal: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.deliveryFee', 0] }, 0]
                        }
                    },
                    gstTotal: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.tax', 0] }, 0]
                        }
                    },
                    adminNetProfit: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$platformProfit', 0] }, 0]
                        }
                    }
                }
            }
        ]),
        FoodOrder.aggregate([
            {
                $match: {
                    ...orderMatch,
                    createdAt: {
                        $gte: new Date(new Date().getFullYear(), new Date().getMonth() - 11, 1),
                        $lte: new Date()
                    }
                }
            },
            {
                $group: {
                    _id: {
                        year: { $year: '$createdAt' },
                        month: { $month: '$createdAt' }
                    },
                    orders: { $sum: 1 },
                    revenue: {
                        $sum: {
                            $cond: [{ $eq: ['$orderStatus', 'delivered'] }, { $ifNull: ['$pricing.total', 0] }, 0]
                        }
                    },
                    commission: {
                        $sum: {
                            $cond: [
                                { $eq: ['$orderStatus', 'delivered'] },
                                { $ifNull: ['$platformProfit', { $ifNull: ['$pricing.platformFee', 0] }] },
                                0
                            ]
                        }
                    }
                }
            },
            { $sort: { '_id.year': 1, '_id.month': 1 } }
        ]),
        FoodRestaurant.countDocuments({ ...restaurantMatch, status: 'approved' }),
        FoodRestaurant.countDocuments({ ...restaurantMatch, status: 'pending' }),
        FoodDeliveryPartner.countDocuments({ status: 'approved', requestType: { $ne: 'VEHICLE_CHANGE' } }),
        FoodDeliveryPartner.countDocuments({ status: 'pending', requestType: { $ne: 'VEHICLE_CHANGE' } }),
        FoodItem.countDocuments({ approvalStatus: 'approved', ...zoneScopedRestaurantMatch }),
        FoodAddon.countDocuments({ approvalStatus: 'approved', isDeleted: { $ne: true }, ...zoneScopedRestaurantMatch }),
        zoneId
            ? FoodOrder.distinct('userId', { ...orderMatch, userId: { $ne: null } }).then((ids) => ids.length)
            : FoodUser.countDocuments({}),
        FoodRestaurant.find({ ...restaurantMatch, status: 'pending' }).sort({ createdAt: -1 }).limit(5).select('restaurantName createdAt').lean(),
        FoodDeliveryPartner.find({ status: 'pending', requestType: { $ne: 'VEHICLE_CHANGE' } }).sort({ createdAt: -1 }).limit(5).select('name createdAt').lean(),
        FoodOrder.find({
            ...orderMatch,
            orderStatus: { $in: [...PENDING_ORDER_STATUSES, ...PROCESSING_ORDER_STATUSES] },
        }).sort({ createdAt: -1 }).limit(5).select('orderId createdAt').lean(),
        FoodOrder.find({ ...orderMatch, orderStatus: 'delivered' }).sort({ updatedAt: -1 }).limit(5).select('orderId updatedAt').lean(),
        FoodOrder.find({
            ...orderMatch,
            orderStatus: { $in: CANCELLED_ORDER_STATUSES },
        }).sort({ updatedAt: -1 }).limit(5).select('orderId updatedAt').lean(),
        zoneId
            ? FoodOrder.aggregate([
                { $match: { ...orderMatch, userId: { $ne: null } } },
                { $sort: { createdAt: -1 } },
                {
                    $group: {
                        _id: '$userId',
                        createdAt: { $first: '$createdAt' }
                    }
                },
                { $sort: { createdAt: -1 } },
                { $limit: 5 },
                {
                    $lookup: {
                        from: 'users',
                        localField: '_id',
                        foreignField: '_id',
                        as: 'user'
                    }
                },
                { $unwind: '$user' },
                {
                    $project: {
                        _id: '$user._id',
                        name: '$user.name',
                        createdAt: 1
                    }
                }
            ])
            : FoodUser.find({}).sort({ createdAt: -1 }).limit(5).select('name createdAt').lean()
    ]);

    const liveSignals = [];

    (recentPendingRestaurants || []).forEach(r => {
        liveSignals.push({
            type: 'restaurant',
            title: 'New Restaurant Request',
            detail: `${r.restaurantName} is waiting for approval`,
            time: formatTimeAgo(r.createdAt),
            timestamp: r.createdAt
        });
    });

    (recentPendingDelivery || []).forEach(d => {
        liveSignals.push({
            type: 'delivery',
            title: 'New Delivery Partner',
            detail: `${d.name} requested to join`,
            time: formatTimeAgo(d.createdAt),
            timestamp: d.createdAt
        });
    });

    (recentPendingOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_pending',
            title: 'New Order Received',
            detail: `Order #${o.orderId} is pending`,
            time: formatTimeAgo(o.createdAt),
            timestamp: o.createdAt
        });
    });

    (recentDeliveredOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_delivered',
            title: 'Order Delivered',
            detail: `Order #${o.orderId} was successful`,
            time: formatTimeAgo(o.updatedAt),
            timestamp: o.updatedAt
        });
    });

    (recentCancelledOrders || []).forEach(o => {
        liveSignals.push({
            type: 'order_cancelled',
            title: 'Order Cancelled',
            detail: `Order #${o.orderId} was cancelled`,
            time: formatTimeAgo(o.updatedAt),
            timestamp: o.updatedAt
        });
    });

    (recentCustomers || []).forEach(c => {
        liveSignals.push({
            type: 'customer',
            title: 'New Customer',
            detail: `${c.name} just registered`,
            time: formatTimeAgo(c.createdAt),
            timestamp: c.createdAt
        });
    });

    // Sort by timestamp and take top 15
    liveSignals.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    const finalLiveSignals = liveSignals.slice(0, 15);

    const totals = orderTotalsAgg?.[0] || {};

    const now = new Date();
    const monthlyMap = new Map(
        (monthlyAgg || []).map((row) => {
            const key = `${row._id?.year}-${row._id?.month}`;
            return [key, row];
        })
    );

    const monthlyData = [];
    for (let i = 11; i >= 0; i -= 1) {
        const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const year = d.getFullYear();
        const month = d.getMonth() + 1;
        const key = `${year}-${month}`;
        const row = monthlyMap.get(key);
        monthlyData.push({
            month: formatMonthShort(year, month - 1),
            orders: Number(row?.orders || 0),
            revenue: Number(row?.revenue || 0),
            commission: Number(row?.commission || 0)
        });
    }

    return {
        orders: {
            total: Number(totals.totalOrders || 0),
            byStatus: {
                delivered: Number(totals.delivered || 0),
                cancelled: Number(totals.cancelled || 0),
                pending: Number(totals.pendingOnly || 0),
                processing: Number(totals.processing || 0)
            }
        },
        revenue: { total: Number(totals.revenueTotal || 0) },
        commission: { total: Number(totals.commissionTotal || 0) },
        platformFee: { total: Number(totals.platformFeeTotal || 0) },
        deliveryFee: { total: Number(totals.deliveryFeeTotal || 0) },
        gst: { total: Number(totals.gstTotal || 0) },
        totalAdminEarnings: Number(totals.adminNetProfit || 0) + Number(totals.gstTotal || 0),
        deliveryProfit: Number(totals.adminNetProfit || 0) - Number(totals.commissionTotal || 0) - Number(totals.platformFeeTotal || 0),
        restaurants: {
            total: Number(restaurantsTotal || 0),
            pendingRequests: Number(restaurantsPending || 0)
        },
        deliveryBoys: {
            total: Number(deliveryTotal || 0),
            pendingRequests: Number(deliveryPending || 0)
        },
        foods: { total: Number(foodsTotal || 0) },
        addons: { total: Number(addonsTotal || 0) },
        customers: { total: Number(customersTotal || 0) },
        orderStats: {
            pending: Number(totals.pendingOnly || 0),
            processing: Number(totals.processing || 0),
            completed: Number(totals.delivered || 0)
        },
        monthlyData,
        liveSignals: finalLiveSignals
    };
    dashboardStatsCache.set(cacheKey, { data: result, timestamp: Date.now() });
    return result;
}

function formatTimeAgo(date) {
    if (!date) return '';
    const seconds = Math.floor((new Date() - new Date(date)) / 1000);
    let interval = seconds / 31536000;
    if (interval > 1) return Math.floor(interval) + ' years ago';
    interval = seconds / 2592000;
    if (interval > 1) return Math.floor(interval) + ' months ago';
    interval = seconds / 86400;
    if (interval > 1) return Math.floor(interval) + ' days ago';
    interval = seconds / 3600;
    if (interval > 1) return Math.floor(interval) + ' hours ago';
    interval = seconds / 60;
    if (interval > 1) return Math.floor(interval) + ' minutes ago';
    return Math.floor(seconds) + ' seconds ago';
}


function escapeRegexLiteral(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const roundMoney = (value) => Math.round((Number(value) || 0) * 100) / 100;

/**
 * Day-wise earnings with zone / category / restaurant / date filters.
 * Earnings count delivered orders only; cancelled orders are reported as a count.
 * Days are bucketed in IST so an evening order lands on the day the admin sees it.
 */
export async function getEarningsReport(query = {}) {
    const emptyResult = {
        summary: {
            totalOrders: 0, deliveredOrders: 0, cancelledOrders: 0, grossSales: 0, foodSales: 0, tax: 0,
            discount: 0, deliveryFee: 0, platformFee: 0, restaurantCommission: 0,
            adminEarning: 0, restaurantEarning: 0, deliverymanEarning: 0
        },
        days: [], restaurants: [], zones: [], categories: [], timezone: REPORT_TIMEZONE
    };

    const { filter, empty } = await buildOrderScopeFilter(query);
    if (empty) return emptyResult;

    const num = (path) => ({ $ifNull: [path, 0] });
    const delivered = { $eq: ['$orderStatus', 'delivered'] };
    const onlyDelivered = (expr) => ({ $cond: [delivered, expr, 0] });

    const orderFields = {
        isCancelled: { $regexMatch: { input: { $ifNull: ['$orderStatus', ''] }, regex: '^cancelled' } },
        day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: REPORT_TIMEZONE } },
        gross: num('$pricing.total'),
        foodSubtotal: num('$pricing.subtotal'),
        orderTax: num('$pricing.tax'),
        orderDiscount: num('$pricing.discount'),
        orderDeliveryFee: num('$pricing.deliveryFee'),
        orderPlatformFee: num('$pricing.platformFee'),
        commission: num('$pricing.restaurantCommission'),
        rider: num('$riderEarning')
    };
    const earningFields = {
        restaurantShare: {
            $max: [
                0,
                {
                    $subtract: [
                        { $add: ['$foodSubtotal', num('$pricing.packagingFee')] },
                        {
                            $add: [
                                '$commission',
                                { $cond: [{ $eq: [{ $ifNull: ['$pricing.discountBearer', 'admin'] }, 'restaurant'] }, '$orderDiscount', 0] }
                            ]
                        }
                    ]
                }
            ]
        },
        adminShare: {
            $cond: [
                { $gt: [num('$platformProfit'), 0] },
                '$platformProfit',
                {
                    $max: [
                        0,
                        {
                            $subtract: [
                                { $add: ['$orderPlatformFee', '$orderDeliveryFee', '$commission'] },
                                {
                                    $add: [
                                        '$rider',
                                        { $cond: [{ $eq: [{ $ifNull: ['$pricing.discountBearer', 'admin'] }, 'restaurant'] }, 0, '$orderDiscount'] }
                                    ]
                                }
                            ]
                        }
                    ]
                }
            ]
        }
    };

    const baseStages = [
        { $match: filter },
        { $addFields: orderFields },
        { $addFields: earningFields }
    ];

    const [dayRows, restaurantRows, zoneRows, categoryRows] = await Promise.all([
        FoodOrder.aggregate([
            ...baseStages,
            {
                $group: {
                    _id: '$day',
                    totalOrders: { $sum: 1 },
                    deliveredOrders: { $sum: { $cond: [delivered, 1, 0] } },
                    cancelledOrders: { $sum: { $cond: ['$isCancelled', 1, 0] } },
                    grossSales: { $sum: onlyDelivered('$gross') },
                    foodSales: { $sum: onlyDelivered('$foodSubtotal') },
                    tax: { $sum: onlyDelivered('$orderTax') },
                    discount: { $sum: onlyDelivered('$orderDiscount') },
                    deliveryFee: { $sum: onlyDelivered('$orderDeliveryFee') },
                    platformFee: { $sum: onlyDelivered('$orderPlatformFee') },
                    restaurantCommission: { $sum: onlyDelivered('$commission') },
                    adminEarning: { $sum: onlyDelivered('$adminShare') },
                    restaurantEarning: { $sum: onlyDelivered('$restaurantShare') },
                    deliverymanEarning: { $sum: onlyDelivered('$rider') }
                }
            },
            { $sort: { _id: 1 } }
        ]),
        FoodOrder.aggregate([
            ...baseStages,
            { $match: { orderStatus: 'delivered', restaurantId: { $ne: null } } },
            {
                $group: {
                    _id: '$restaurantId',
                    orders: { $sum: 1 },
                    grossSales: { $sum: '$gross' },
                    adminEarning: { $sum: '$adminShare' },
                    restaurantEarning: { $sum: '$restaurantShare' },
                    deliverymanEarning: { $sum: '$rider' }
                }
            },
            { $lookup: { from: 'food_restaurants', localField: '_id', foreignField: '_id', as: 'restaurant' } },
            { $unwind: { path: '$restaurant', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    _id: 1, orders: 1, grossSales: 1, adminEarning: 1, restaurantEarning: 1, deliverymanEarning: 1,
                    restaurantName: { $ifNull: ['$restaurant.restaurantName', 'Unknown restaurant'] },
                    zoneId: '$restaurant.zoneId'
                }
            },
            { $sort: { grossSales: -1 } }
        ]),
        FoodOrder.aggregate([
            ...baseStages,
            { $match: { orderStatus: 'delivered' } },
            { $lookup: { from: 'food_restaurants', localField: 'restaurantId', foreignField: '_id', as: 'restaurant' } },
            { $addFields: { effectiveZoneId: { $ifNull: ['$zoneId', { $arrayElemAt: ['$restaurant.zoneId', 0] }] } } },
            {
                $group: {
                    _id: '$effectiveZoneId',
                    orders: { $sum: 1 },
                    grossSales: { $sum: '$gross' },
                    adminEarning: { $sum: '$adminShare' },
                    restaurantEarning: { $sum: '$restaurantShare' },
                    deliverymanEarning: { $sum: '$rider' }
                }
            },
            { $lookup: { from: 'food_zones', localField: '_id', foreignField: '_id', as: 'zone' } },
            { $unwind: { path: '$zone', preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    zoneId: '$_id', orders: 1, grossSales: 1, adminEarning: 1, restaurantEarning: 1, deliverymanEarning: 1,
                    zoneName: { $ifNull: ['$zone.name', { $ifNull: ['$zone.zoneName', 'No zone'] }] }
                }
            },
            { $sort: { grossSales: -1 } }
        ]),
        (async () => {
            const categoryFilter = await resolveCategoryItemIds(query.categoryId ?? query.category);
            return FoodOrder.aggregate([
                { $match: filter },
                { $match: { orderStatus: 'delivered' } },
                { $unwind: '$items' },
                { $match: { 'items.type': 'food', ...(categoryFilter.itemIds ? { 'items.itemId': { $in: categoryFilter.itemIds } } : {}) } },
                { $addFields: { itemObjectId: { $convert: { input: '$items.itemId', to: 'objectId', onError: null, onNull: null } } } },
                { $lookup: { from: 'food_items', localField: 'itemObjectId', foreignField: '_id', as: 'foodItem' } },
                { $unwind: { path: '$foodItem', preserveNullAndEmptyArrays: true } },
                { $lookup: { from: 'food_categories', localField: 'foodItem.categoryId', foreignField: '_id', as: 'category' } },
                { $unwind: { path: '$category', preserveNullAndEmptyArrays: true } },
                {
                    $group: {
                        _id: { $toLower: { $ifNull: ['$category.name', { $ifNull: ['$foodItem.categoryName', 'Uncategorized'] }] } },
                        name: { $first: { $ifNull: ['$category.name', { $ifNull: ['$foodItem.categoryName', 'Uncategorized'] }] } },
                        sales: { $sum: { $multiply: [{ $ifNull: ['$items.price', 0] }, { $ifNull: ['$items.quantity', 0] }] } },
                        units: { $sum: { $ifNull: ['$items.quantity', 0] } },
                        orderIds: { $addToSet: '$_id' }
                    }
                },
                { $project: { _id: 0, name: 1, sales: 1, units: 1, orders: { $size: '$orderIds' } } },
                { $sort: { sales: -1 } }
            ]);
        })()
    ]);

    const days = dayRows.map((row) => ({
        date: row._id,
        totalOrders: row.totalOrders,
        deliveredOrders: row.deliveredOrders,
        cancelledOrders: row.cancelledOrders,
        grossSales: roundMoney(row.grossSales),
        foodSales: roundMoney(row.foodSales),
        tax: roundMoney(row.tax),
        discount: roundMoney(row.discount),
        deliveryFee: roundMoney(row.deliveryFee),
        platformFee: roundMoney(row.platformFee),
        restaurantCommission: roundMoney(row.restaurantCommission),
        adminEarning: roundMoney(row.adminEarning),
        restaurantEarning: roundMoney(row.restaurantEarning),
        deliverymanEarning: roundMoney(row.deliverymanEarning)
    }));

    const summary = days.reduce((acc, day) => {
        for (const key of Object.keys(acc)) acc[key] += day[key] || 0;
        return acc;
    }, { ...emptyResult.summary });
    for (const key of Object.keys(summary)) summary[key] = roundMoney(summary[key]);

    const restaurants = restaurantRows.map((row) => ({
        restaurantId: row._id,
        restaurantName: row.restaurantName,
        orders: row.orders,
        grossSales: roundMoney(row.grossSales),
        adminEarning: roundMoney(row.adminEarning),
        restaurantEarning: roundMoney(row.restaurantEarning),
        deliverymanEarning: roundMoney(row.deliverymanEarning)
    }));

    const zones = zoneRows.map((row) => ({
        zoneId: row.zoneId || null,
        zoneName: row.zoneName,
        orders: row.orders,
        grossSales: roundMoney(row.grossSales),
        adminEarning: roundMoney(row.adminEarning),
        restaurantEarning: roundMoney(row.restaurantEarning),
        deliverymanEarning: roundMoney(row.deliverymanEarning)
    }));

    const categories = categoryRows.map((row) => ({ ...row, sales: roundMoney(row.sales) }));

    return { summary, days, restaurants, zones, categories, timezone: REPORT_TIMEZONE };
}

export async function getTransactionReport(query = {}) {
    try {
        const { search } = query;
        const match = {};
        const emptyReport = { transactions: [], summary: { completedTransaction: 0, refundedTransaction: 0, adminEarning: 0, restaurantEarning: 0, deliverymanEarning: 0 } };

        const dateRange = resolveDateRange(query);
        if (dateRange) {
            match.createdAt = dateRange;
        }

        // Zone / restaurant / category apply to the order each transaction belongs to.
        const scope = await buildOrderScopeFilter({ ...query, fromDate: undefined, toDate: undefined, startDate: undefined, endDate: undefined, time: undefined });
        if (scope.empty) return emptyReport;
        const hasScope = Boolean(scope.filter.$and?.length);
        if (hasScope) {
            const scopedOrders = await FoodOrder.find(scope.filter).select('_id').lean();
            if (!scopedOrders.length) return emptyReport;
            match.orderId = { $in: scopedOrders.map((o) => o._id) };
        }

        if (search) {
            const searchRegex = new RegExp(escapeRegexLiteral(String(search).trim()), "i");
            const matchingOrders = await FoodOrder.find({ orderId: { $regex: searchRegex } })
                .select('_id')
                .lean();

            match.$or = [
                { orderReadableId: { $regex: searchRegex } },
                { orderId: { $in: matchingOrders.map((order) => order._id) } }
            ];
        }

        let transactionRows = await FoodTransaction.find(match)
            .populate('orderId')
            .populate('userId', 'name')
            .populate('restaurantId', 'restaurantName')
            .populate('deliveryPartnerId', 'name')
            .sort({ createdAt: -1 })
            .lean();

        // Fallback: If FoodTransaction table has no rows for these filters, query FoodOrder directly
        if (!transactionRows || transactionRows.length === 0) {
            const orderMatch = {};
            if (dateRange) {
                orderMatch.createdAt = dateRange;
            }
            if (hasScope) {
                orderMatch.$and = scope.filter.$and;
            }
            if (search) {
                const searchRegex = new RegExp(escapeRegexLiteral(String(search).trim()), "i");
                orderMatch.$or = [
                    { orderId: { $regex: searchRegex } },
                    { customerName: { $regex: searchRegex } }
                ];
            }

            const ordersList = await FoodOrder.find(orderMatch)
                .populate('userId', 'name')
                .populate('restaurantId', 'restaurantName')
                .populate({ path: 'dispatch.deliveryPartnerId', select: 'name' })
                .sort({ createdAt: -1 })
                .lean();

            transactionRows = ordersList.map(o => ({
                _id: o._id,
                orderId: o,
                orderReadableId: o.orderId,
                userId: o.userId,
                restaurantId: o.restaurantId,
                deliveryPartnerId: o.dispatch?.deliveryPartnerId,
                status: o.orderStatus === 'delivered' ? 'captured' : (o.orderStatus?.startsWith('cancelled') ? 'refunded' : 'pending'),
                amounts: {
                    totalCustomerPaid: o.pricing?.total || 0,
                    restaurantShare: Math.max(0, (o.pricing?.subtotal || 0) - (o.pricing?.restaurantCommission || 0)),
                    restaurantCommission: o.pricing?.restaurantCommission || 0,
                    riderShare: o.riderEarning || 0,
                    platformNetProfit: o.adminEarning || 0,
                    taxAmount: o.pricing?.tax || 0
                },
                createdAt: o.createdAt
            }));
        }

        const transactions = transactionRows.map((tx) => {
            const order = (typeof tx.orderId === 'object' && tx.orderId !== null) ? tx.orderId : {};
            const pricing = order.pricing || {};
            const subtotal = Number(pricing.subtotal || 0) || Number(tx.amounts?.totalCustomerPaid || 0);
            const packagingFee = Number(pricing.packagingFee || 0) || 0;
            const deliveryFee = Number(pricing.deliveryFee || 0) || 0;
            const tax = Number(pricing.tax || 0) || Number(tx.amounts?.taxAmount || 0);
            const discount = Number(pricing.discount || 0) || 0;
            const total = Number(pricing.total || 0) || Number(tx.amounts?.totalCustomerPaid || 0);

            const platformFeeDerived = Math.max(
                0,
                total - subtotal - packagingFee - deliveryFee - tax + discount
            );
            const platformFee =
                pricing.platformFee !== undefined && pricing.platformFee !== null
                    ? Number(pricing.platformFee || 0) || 0
                    : platformFeeDerived;

            const rawAdminEarning = tx.amounts?.platformNetProfit !== undefined && tx.amounts?.platformNetProfit !== null
                ? tx.amounts.platformNetProfit
                : (platformFee + deliveryFee + (pricing.restaurantCommission || 0) - (tx.amounts?.riderShare || 0));
            const adminEarning = Math.max(0, rawAdminEarning);
            
            const restaurantEarning = tx.amounts?.restaurantShare !== undefined && tx.amounts?.restaurantShare !== null
                ? tx.amounts.restaurantShare
                : Math.max(0, subtotal + packagingFee - (pricing.restaurantCommission || 0));
                
            const deliverymanEarning = tx.amounts?.riderShare || order.riderEarning || 0;

            return {
                id: tx._id,
                orderId: tx.orderReadableId || order.orderId || 'N/A',
                restaurant: tx.restaurantId?.restaurantName || order.restaurantName || 'N/A',
                customerName: tx.userId?.name || order.customerName || 'Guest',
                totalItemAmount: subtotal,
                itemDiscount: discount,
                couponDiscount: discount,
                referralDiscount: 0,
                discountedAmount: Math.max(0, subtotal - discount),
                vatTax: tx.amounts?.taxAmount || pricing.tax || 0,
                deliveryCharge: pricing.deliveryFee || 0,
                platformFee,
                orderAmount: tx.amounts?.totalCustomerPaid || pricing.total || 0,
                adminEarning,
                restaurantEarning,
                deliverymanEarning,
                deliverymanName: tx.deliveryPartnerId?.name || 'N/A',
                status: tx.status
            };
        });

        let completedTransaction = 0;
        let refundedTransaction = 0;
        let adminEarning = 0;
        let restaurantEarning = 0;
        let deliverymanEarning = 0;

        for (const tx of transactions) {
            if (['captured', 'settled', 'delivered', 'paid', 'completed'].includes(String(tx.status).toLowerCase())) {
                completedTransaction += tx.orderAmount || 0;
                adminEarning += tx.adminEarning || 0;
                restaurantEarning += tx.restaurantEarning || 0;
                deliverymanEarning += tx.deliverymanEarning || 0;
            }
            if (['refunded', 'cancelled_by_admin', 'cancelled_by_user', 'cancelled_by_restaurant', 'failed'].includes(String(tx.status).toLowerCase())) {
                refundedTransaction += tx.orderAmount || 0;
            }
        }

        const summary = {
            completedTransaction,
            refundedTransaction,
            adminEarning,
            restaurantEarning,
            deliverymanEarning,
        };

        return { transactions, summary };
    } catch (err) {
        console.error('getTransactionReport service error:', err);
        return {
            transactions: [],
            summary: {
                completedTransaction: 0,
                refundedTransaction: 0,
                adminEarning: 0,
                restaurantEarning: 0,
                deliverymanEarning: 0
            }
        };
    }
}

export async function getRestaurantReport(query = {}) {
    const parseTimeRange = (timeLabel) => {
        const now = new Date();
        const start = new Date(now);
        const end = new Date(now);

        const value = String(timeLabel || '').trim().toLowerCase();
        if (!value || value === 'all time') return null;

        if (value === 'today') {
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this week') {
            const day = start.getDay(); // 0=Sun
            const diffToMonday = day === 0 ? 6 : day - 1;
            start.setDate(start.getDate() - diffToMonday);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this month') {
            start.setDate(1);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        if (value === 'this year') {
            start.setMonth(0, 1);
            start.setHours(0, 0, 0, 0);
            end.setHours(23, 59, 59, 999);
            return { $gte: start, $lte: end };
        }

        return null;
    };

    const formatCurrency = (value) => `\u20B9${Number(value || 0).toFixed(2)}`;

    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 1000, 1), 5000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const restaurantFilter = {};
    const allFilter = String(query.all || '').trim().toLowerCase();
    if (allFilter === 'active') {
        restaurantFilter.status = 'approved';
    } else if (allFilter === 'inactive') {
        restaurantFilter.status = { $ne: 'approved' };
    }

    const zoneRaw = String(query.zone || '').trim();
    if (zoneRaw) {
        if (mongoose.Types.ObjectId.isValid(zoneRaw)) {
            restaurantFilter.zoneId = new mongoose.Types.ObjectId(zoneRaw);
        } else {
            const matchedZone = await FoodZone.findOne({
                $or: [{ name: zoneRaw }, { zoneName: zoneRaw }]
            })
                .select('_id')
                .lean();
            if (matchedZone?._id) {
                restaurantFilter.zoneId = matchedZone._id;
            } else {
                return { restaurants: [], total: 0, page, limit };
            }
        }
    }

    const categoryRaw = cleanFilterValue(query.categoryId ?? query.category);
    if (categoryRaw) {
        const { itemIds, empty: noCategoryItems } = await resolveCategoryItemIds(categoryRaw);
        if (noCategoryItems) {
            return { restaurants: [], total: 0, page, limit };
        }
        const categoryRestaurants = await FoodItem.distinct('restaurantId', {
            _id: { $in: itemIds.map((id) => new mongoose.Types.ObjectId(id)) }
        });
        restaurantFilter._id = { $in: categoryRestaurants };
    }

    const typeRaw = String(query.type || '').trim().toLowerCase();
    if (typeRaw === 'commission') {
        const commissionRows = await FoodRestaurantCommission.find({ status: { $ne: false } })
            .select('restaurantId')
            .lean();
        const commissionRestaurantIds = commissionRows
            .map((row) => row?.restaurantId)
            .filter((id) => mongoose.Types.ObjectId.isValid(id))
            .map((id) => new mongoose.Types.ObjectId(id));

        const categoryScoped = restaurantFilter._id?.$in?.map(String);
        const scopedCommissionIds = categoryScoped
            ? commissionRestaurantIds.filter((id) => categoryScoped.includes(String(id)))
            : commissionRestaurantIds;

        if (!scopedCommissionIds.length) {
            return { restaurants: [], total: 0, page, limit };
        }
        restaurantFilter._id = { $in: scopedCommissionIds };
    }

    const searchRaw = String(query.search || '').trim();
    if (searchRaw) {
        const escaped = searchRaw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        restaurantFilter.$or = [
            { restaurantName: { $regex: escaped, $options: 'i' } },
            { ownerName: { $regex: escaped, $options: 'i' } },
            { ownerPhone: { $regex: escaped, $options: 'i' } },
            { city: { $regex: escaped, $options: 'i' } },
            { area: { $regex: escaped, $options: 'i' } }
        ];
    }

    const [restaurantDocs, total] = await Promise.all([
        FoodRestaurant.find(restaurantFilter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select('restaurantName profileImage rating totalRatings status zoneId')
            .populate('zoneId', 'name zoneName')
            .lean(),
        FoodRestaurant.countDocuments(restaurantFilter)
    ]);

    const restaurantIds = restaurantDocs.map((r) => r._id).filter(Boolean);
    if (!restaurantIds.length) {
        return { restaurants: [], total, page, limit };
    }

    const orderCreatedAtFilter = resolveDateRange(query) || parseTimeRange(query.time);
    const orderMatch = {
        orderType: 'food',
        restaurantId: { $in: restaurantIds },
        $or: [
            { "payment.method": { $in: ["cash", "wallet"] } },
            { "payment.status": { $in: ["paid", "authorized", "captured", "settled", "refunded"] } },
        ],
    };
    if (orderCreatedAtFilter) {
        orderMatch.createdAt = orderCreatedAtFilter;
    }

    const [foodsAgg, ordersAgg] = await Promise.all([
        FoodItem.aggregate([
            {
                $match: {
                    restaurantId: { $in: restaurantIds },
                    approvalStatus: 'approved'
                }
            },
            {
                $group: {
                    _id: '$restaurantId',
                    totalFood: { $sum: 1 }
                }
            }
        ]),
        FoodOrder.aggregate([
            { $match: orderMatch },
            {
                $group: {
                    _id: '$restaurantId',
                    totalOrder: { $sum: 1 },
                    totalOrderAmount: { $sum: { $ifNull: ['$pricing.total', 0] } },
                    totalDiscountGiven: { $sum: { $ifNull: ['$pricing.discount', 0] } },
                    totalVATTAX: { $sum: { $ifNull: ['$pricing.tax', 0] } },
                    totalAdminCommissionFromPlatformProfit: { $sum: { $ifNull: ['$platformProfit', 0] } },
                    totalAdminCommissionFromPlatformFee: { $sum: { $ifNull: ['$pricing.platformFee', 0] } }
                }
            }
        ])
    ]);

    const foodMap = new Map(foodsAgg.map((x) => [String(x._id), Number(x.totalFood || 0)]));
    const orderMap = new Map(
        ordersAgg.map((x) => [
            String(x._id),
            {
                totalOrder: Number(x.totalOrder || 0),
                totalOrderAmount: Number(x.totalOrderAmount || 0),
                totalDiscountGiven: Number(x.totalDiscountGiven || 0),
                totalVATTAX: Number(x.totalVATTAX || 0),
                totalAdminCommission:
                    Number(x.totalAdminCommissionFromPlatformProfit || 0) > 0
                        ? Number(x.totalAdminCommissionFromPlatformProfit || 0)
                        : Number(x.totalAdminCommissionFromPlatformFee || 0)
            }
        ])
    );

    const restaurants = restaurantDocs.map((restaurant, index) => {
        const key = String(restaurant._id);
        const counts = orderMap.get(key) || {
            totalOrder: 0,
            totalOrderAmount: 0,
            totalDiscountGiven: 0,
            totalVATTAX: 0,
            totalAdminCommission: 0
        };

        return {
            _id: restaurant._id,
            sl: skip + index + 1,
            icon: restaurant.profileImage || '',
            restaurantName: restaurant.restaurantName || '',
            totalFood: foodMap.get(key) || 0,
            totalOrder: counts.totalOrder,
            totalOrderAmount: formatCurrency(counts.totalOrderAmount),
            totalDiscountGiven: formatCurrency(counts.totalDiscountGiven),
            totalAdminCommission: formatCurrency(counts.totalAdminCommission),
            totalVATTAX: formatCurrency(counts.totalVATTAX),
            averageRatings: Number(restaurant.rating || 0),
            reviews: Number(restaurant.totalRatings || 0),
            status: restaurant.status || 'pending',
            zoneName: restaurant.zoneId?.name || restaurant.zoneId?.zoneName || ''
        };
    });

    return { restaurants, total, page, limit };
}

export async function getTaxReport(query = {}) {
    const { search, calculateTax, taxRate } = query;
    const emptyTaxReport = { reports: [], stats: { totalIncome: '₹0.00', totalTax: '₹0.00' } };

    const scope = await buildOrderScopeFilter(query);
    if (scope.empty) return emptyTaxReport;

    const match = {
        ...scope.filter,
        orderStatus: 'delivered'
    };

    if (search) {
        match.orderId = { $regex: escapeRegexLiteral(String(search).trim()), $options: 'i' };
    }

    const parsedTaxRate = taxRate && taxRate !== 'Select Tax Rate'
        ? parseFloat(String(taxRate).replace('%', ''))
        : null;

    const taxMethod = calculateTax || 'Percentage';

    const taxData = await FoodOrder.aggregate([
        { $match: match },
        {
            $group: {
                _id: '$restaurantId',
                totalIncome: { $sum: { $ifNull: ['$pricing.total', 0] } },
                totalSubtotal: { $sum: { $ifNull: ['$pricing.subtotal', 0] } },
                totalStoredTax: { $sum: { $ifNull: ['$pricing.tax', 0] } },
                orderCount: { $sum: 1 }
            }
        },
        {
            $lookup: {
                from: 'food_restaurants',
                localField: '_id',
                foreignField: '_id',
                as: 'restaurant'
            }
        },
        { $unwind: { path: '$restaurant', preserveNullAndEmptyArrays: true } },
        {
            $project: {
                incomeSource: { $ifNull: ['$restaurant.restaurantName', 'Unknown Restaurant'] },
                totalIncome: 1,
                totalSubtotal: 1,
                totalStoredTax: 1,
                orderCount: 1
            }
        },
        { $sort: { totalStoredTax: -1 } }
    ]);

    const stats = {
        totalIncome: 0,
        totalTax: 0
    };

    const reports = taxData.map((item, index) => {
        let computedTax = item.totalStoredTax;
        const effectiveRate = parsedTaxRate !== null && parsedTaxRate > 0 ? parsedTaxRate : 18;

        if (taxMethod === 'Percentage') {
            if (parsedTaxRate !== null && parsedTaxRate > 0) {
                computedTax = (item.totalSubtotal * parsedTaxRate) / 100;
            }
        } else if (taxMethod === 'Fixed Amount') {
            const fixedPerOrder = parsedTaxRate !== null && parsedTaxRate > 0 ? parsedTaxRate : 50;
            computedTax = fixedPerOrder * item.orderCount;
        } else if (taxMethod === 'Tiered') {
            if (item.totalSubtotal <= 1000) {
                computedTax = (item.totalSubtotal * 5) / 100;
            } else if (item.totalSubtotal <= 5000) {
                computedTax = (1000 * 5 / 100) + ((item.totalSubtotal - 1000) * 10) / 100;
            } else {
                computedTax = (1000 * 5 / 100) + (4000 * 10 / 100) + ((item.totalSubtotal - 5000) * effectiveRate) / 100;
            }
        }

        stats.totalIncome += item.totalIncome;
        stats.totalTax += computedTax;
        return {
            sl: index + 1,
            id: item._id,
            incomeSource: item.incomeSource,
            totalIncome: `\u20B9${item.totalIncome.toFixed(2)}`,
            totalTax: `\u20B9${computedTax.toFixed(2)}`,
            orderCount: item.orderCount
        };
    });

    return {
        reports,
        stats: {
            totalIncome: `\u20B9${stats.totalIncome.toFixed(2)}`,
            totalTax: `\u20B9${stats.totalTax.toFixed(2)}`
        }
    };
}

export async function getTaxReportDetail(restaurantId, query = {}) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Invalid restaurant ID');
    }

    // The detail view must use the same zone / category / date filters as the summary row.
    const scope = await buildOrderScopeFilter({ ...query, restaurantId: undefined, restaurant: undefined });
    const match = {
        ...scope.filter,
        orderType: 'food',
        restaurantId: new mongoose.Types.ObjectId(restaurantId),
        orderStatus: 'delivered'
    };
    if (scope.empty) match._id = null;

    const orders = await FoodOrder.find(match)
        .select('orderId pricing createdAt orderStatus')
        .sort({ createdAt: -1 })
        .lean();

    const restaurant = await FoodRestaurant.findById(restaurantId).select('restaurantName').lean();

    return {
        restaurantName: restaurant?.restaurantName || 'Unknown Restaurant',
        orders: orders.map(o => ({
            id: o._id,
            orderId: o.orderId,
            totalAmount: `\u20B9${(o.pricing?.total || 0).toFixed(2)}`,
            taxAmount: `\u20B9${(o.pricing?.tax || 0).toFixed(2)}`,
            date: o.createdAt
        }))
    };
}

// ----- Customers / Users (admin) -----
const FOOD_CUSTOMER_ORDER_TYPES = ['food', 'mixed'];

async function getEligibleFoodCustomerIds() {
    const ids = await FoodOrder.distinct('userId', {
        userId: { $exists: true, $ne: null },
        orderType: { $in: FOOD_CUSTOMER_ORDER_TYPES },
    });

    return ids.filter((id) => mongoose.Types.ObjectId.isValid(id));
}

export async function getCustomers(query = {}) {
    // `all=true` (used by export) returns every matching customer in a single request.
    const exportAll = String(query.all) === 'true';
    const limit = exportAll ? 100000 : Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = exportAll ? 1 : Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {
        role: 'USER',
        isDeleted: { $ne: true }
    };

    if (query.status) {
        if (String(query.status) === 'active') filter.isActive = true;
        if (String(query.status) === 'inactive') filter.isActive = false;
    }

    if (query.joiningDate && String(query.joiningDate).trim()) {
        const d = new Date(String(query.joiningDate));
        if (!Number.isNaN(d.getTime())) {
            const start = new Date(d);
            start.setHours(0, 0, 0, 0);
            const end = new Date(d);
            end.setHours(23, 59, 59, 999);
            filter.createdAt = { $gte: start, $lte: end };
        }
    }

    if (query.orderDate && String(query.orderDate).trim()) {
        const d = new Date(String(query.orderDate));
        if (!Number.isNaN(d.getTime())) {
            const start = new Date(d);
            start.setHours(0, 0, 0, 0);
            const end = new Date(d);
            end.setHours(23, 59, 59, 999);

            const userIds = await FoodOrder.distinct('userId', {
                orderType: { $in: FOOD_CUSTOMER_ORDER_TYPES },
                createdAt: { $gte: start, $lte: end },
                userId: { $exists: true, $ne: null }
            });

            filter._id = { $in: userIds };
        }
    }

    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 80);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { email: { $regex: term, $options: 'i' } },
            { phone: { $regex: term, $options: 'i' } }
        ];
    }

    const sort = {};
    const sortBy = String(query.sortBy || '').trim();
    if (sortBy === 'name-asc') sort.name = 1;
    else if (sortBy === 'name-desc') sort.name = -1;
    else sort.createdAt = -1;

    const userSelect = 'name email phone countryCode isVerified isActive createdAt profileImage isCodBlocked';
    const chooseFirstRaw = parseInt(query.chooseFirst, 10);
    const chooseFirstCap = Number.isFinite(chooseFirstRaw) && chooseFirstRaw > 0 ? chooseFirstRaw : null;
    const sortByOrders = sortBy === 'orders-asc' || sortBy === 'orders-desc';

    let docs = [];
    let matchedTotal = 0;
    // "Choose First N" limits the whole result set, so clamp this page to what is left of N.
    const pageLimit = (matchedCount) => {
        const available = chooseFirstCap ? Math.min(matchedCount, chooseFirstCap) : matchedCount;
        return Math.max(0, Math.min(limit, available - skip));
    };

    if (sortByOrders) {
        // Order count lives in another collection: count + sort + page inside ONE pipeline (uses the userId index),
        // so only the requested page ever leaves the database.
        matchedTotal = await FoodUser.countDocuments(filter);
        const take = pageLimit(matchedTotal);
        if (take > 0) {
            const projection = Object.fromEntries(userSelect.split(' ').map((f) => [f, 1]));
            docs = await FoodUser.aggregate([
                { $match: filter },
                {
                    $lookup: {
                        from: FoodOrder.collection.name,
                        let: { uid: '$_id' },
                        pipeline: [
                            {
                                $match: {
                                    $expr: { $eq: ['$userId', '$$uid'] },
                                    orderType: { $in: FOOD_CUSTOMER_ORDER_TYPES },
                                    orderStatus: 'delivered'
                                }
                            },
                            { $count: 'n' }
                        ],
                        as: '_oc'
                    }
                },
                { $addFields: { _orderCount: { $ifNull: [{ $first: '$_oc.n' }, 0] } } },
                { $sort: { _orderCount: sortBy === 'orders-asc' ? 1 : -1, _id: 1 } },
                { $skip: skip },
                { $limit: take },
                { $project: projection }
            ]);
        }
    } else {
        matchedTotal = await FoodUser.countDocuments(filter);
        const take = pageLimit(matchedTotal);
        if (take > 0) {
            docs = await FoodUser.find(filter)
                .sort(sort)
                .skip(skip)
                .limit(take)
                .select(userSelect)
                .lean();
        }
    }
    const total = chooseFirstCap ? Math.min(matchedTotal, chooseFirstCap) : matchedTotal;

    const sanitizeUrl = (s) => {
        if (!s) return '';
        const str = String(s).trim();
        return str.replace(/^`+|`+$/g, '').trim();
    };

    const userIds = docs.map((u) => u._id).filter(Boolean);
    const orderStats = userIds.length > 0
        ? await FoodOrder.aggregate([
            {
                $match: {
                    userId: { $in: userIds },
                    orderType: { $in: FOOD_CUSTOMER_ORDER_TYPES },
                    orderStatus: 'delivered'
                }
            },
            {
                $group: {
                    _id: '$userId',
                    totalOrder: { $sum: 1 },
                    totalOrderAmount: { $sum: { $ifNull: ['$pricing.total', 0] } }
                }
            }
        ])
        : [];

    const orderStatsMap = new Map(
        orderStats.map((x) => [
            String(x._id),
            {
                totalOrder: Number(x.totalOrder || 0),
                totalOrderAmount: Number(x.totalOrderAmount || 0)
            }
        ])
    );

    const customers = docs.map((u) => {
        const stats = orderStatsMap.get(String(u._id)) || { totalOrder: 0, totalOrderAmount: 0 };
        return ({
            id: u._id,
            _id: u._id,
            name: u.name || 'Unnamed',
            email: u.email || '',
            phone: u.phone || '',
            profileImage: sanitizeUrl(u.profileImage || ''),
            countryCode: u.countryCode || '+91',
            status: u.isActive !== false,
            isActive: u.isActive !== false,
            isVerified: u.isVerified === true,
            isCodBlocked: u.isCodBlocked === true,
            totalOrder: stats.totalOrder,
            totalOrderAmount: stats.totalOrderAmount,
            joiningDate: u.createdAt,
            createdAt: u.createdAt
        });
    });

    return { customers, total, page, limit };
}

export async function getCustomerById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

    const customerObjectId = new mongoose.Types.ObjectId(id);
    const u = await FoodUser.findById(id).select('-__v').lean();
    if (!u) return null;
    const orderStats = await FoodOrder.aggregate([
        {
            $match: {
                userId: customerObjectId,
                orderType: { $in: FOOD_CUSTOMER_ORDER_TYPES },
                orderStatus: 'delivered'
            }
        },
        {
            $group: {
                _id: '$userId',
                totalOrders: { $sum: 1 },
                totalOrderAmount: { $sum: { $ifNull: ['$pricing.total', 0] } }
            }
        }
    ]);
    const stats = orderStats?.[0] || {};
    const sanitizeUrl = (s) => {
        if (!s) return '';
        const str = String(s).trim();
        return str.replace(/^`+|`+$/g, '').trim();
    };
    return {
        id: u._id,
        _id: u._id,
        name: u.name || 'Unnamed',
        email: u.email || '',
        phone: u.phone || '',
        profileImage: sanitizeUrl(u.profileImage || ''),
        countryCode: u.countryCode || '+91',
        status: u.isActive !== false,
        isActive: u.isActive !== false,
        isVerified: u.isVerified === true,
        isCodBlocked: u.isCodBlocked === true,
        totalOrders: Number(stats.totalOrders || 0),
        totalOrder: Number(stats.totalOrders || 0),
        totalOrderAmount: Number(stats.totalOrderAmount || 0),
        joiningDate: u.createdAt,
        createdAt: u.createdAt,
        updatedAt: u.updatedAt
    };
}

export async function updateCustomerStatus(id, isActive) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

    const targetActive = Boolean(isActive);
    const updatedDoc = await FoodUser.findByIdAndUpdate(
        id,
        { $set: { isActive: targetActive } },
        { new: true }
    );
    if (!updatedDoc) return null;
    const updated = updatedDoc.toObject();

    if (updated.phone) {
        await syncBannedNumber(updated.phone, !targetActive);
    }

    if (targetActive === false) {
        await FoodRefreshToken.deleteMany({ userId: updated._id });
    }
    return {
        ...updated,
        id: updated._id,
        status: updated.isActive !== false,
        isActive: updated.isActive !== false,
    };
}

export async function updateCustomerCodBlock(id, isCodBlocked) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updatedDoc = await FoodUser.findByIdAndUpdate(
        id,
        { $set: { isCodBlocked: Boolean(isCodBlocked) } },
        { new: true }
    );
    if (!updatedDoc) return null;
    return updatedDoc.toObject();
}

export async function deleteCustomer(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;

    // Revoke all refresh tokens first so the user is logged out immediately
    try {
        await FoodRefreshToken.deleteMany({ userId: id });
    } catch (e) {
        // Non-fatal
    }

    // Permanently delete the user document from the database
    const deletedDoc = await FoodUser.findByIdAndDelete(id);
    if (!deletedDoc) return null;

    return { id };
}

export async function getSupportTickets(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const source = String(query.source || 'all').toLowerCase();
    const search = String(query.search || '').trim();

    const userFilter = {};
    const restaurantFilter = {};
    if (query.status && ['open', 'in-progress', 'resolved'].includes(String(query.status))) {
        userFilter.status = String(query.status);
        restaurantFilter.status = String(query.status);
    }
    if (query.type && ['order', 'restaurant', 'other'].includes(String(query.type))) {
        userFilter.type = String(query.type);
    }
    if (query.category && ['orders', 'payments', 'menu', 'restaurant', 'technical', 'other'].includes(String(query.category))) {
        restaurantFilter.category = String(query.category);
    }

    const userSearchOr = [];
    const restaurantSearchOr = [];
    if (search) {
        const searchRegex = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        userSearchOr.push(
            { issueType: searchRegex },
            { description: searchRegex }
        );
        restaurantSearchOr.push(
            { issueType: searchRegex },
            { subject: searchRegex },
            { description: searchRegex },
            { orderRef: searchRegex }
        );
        const [restaurantIds, userIds, orderIds] = await Promise.all([
            FoodRestaurant.find({ restaurantName: searchRegex }).select('_id').lean(),
            FoodUser.find({ name: searchRegex }).select('_id').lean(),
            FoodOrder.find({ orderId: searchRegex, orderType: 'food' }).select('_id').lean()
        ]);
        if (restaurantIds.length) {
            const ids = restaurantIds.map((r) => r._id);
            userSearchOr.push({ restaurantId: { $in: ids } });
            restaurantSearchOr.push({ restaurantId: { $in: ids } });
        }
        if (userIds.length) {
            userSearchOr.push({ userId: { $in: userIds.map((u) => u._id) } });
        }
        if (orderIds.length) {
            userSearchOr.push({ orderId: { $in: orderIds.map((o) => o._id) } });
        }
    }
    if (userSearchOr.length) userFilter.$or = userSearchOr;
    if (restaurantSearchOr.length) restaurantFilter.$or = restaurantSearchOr;

    const shouldFetchUser = source === 'all' || source === 'user';
    const shouldFetchRestaurant = source === 'all' || source === 'restaurant';

    const [userList, userTotal, restaurantList, restaurantTotal] = await Promise.all([
        shouldFetchUser
            ? FoodSupportTicket.find(userFilter)
                .sort({ createdAt: -1 })
                .skip(source === 'all' ? 0 : skip)
                .limit(source === 'all' ? limit * page : limit)
                .populate('userId', 'name phone email')
                .populate('restaurantId', 'restaurantName city area')
                .populate({
                    path: 'orderId',
                    select: 'restaurantId',
                    populate: { path: 'restaurantId', select: 'restaurantName city area' }
                })
                .lean()
            : Promise.resolve([]),
        shouldFetchUser ? FoodSupportTicket.countDocuments(userFilter) : Promise.resolve(0),
        shouldFetchRestaurant
            ? FoodRestaurantSupportTicket.find(restaurantFilter)
                .sort({ createdAt: -1 })
                .skip(source === 'all' ? 0 : skip)
                .limit(source === 'all' ? limit * page : limit)
                .populate('restaurantId', 'restaurantName city area')
                .lean()
            : Promise.resolve([]),
        shouldFetchRestaurant ? FoodRestaurantSupportTicket.countDocuments(restaurantFilter) : Promise.resolve(0)
    ]);

    const mappedUserTickets = userList.map((t) => {
        const user =
            t.userId && typeof t.userId === 'object' && t.userId !== null
                ? {
                    _id: t.userId._id,
                    name: t.userId.name || '',
                    phone: t.userId.phone || '',
                    email: t.userId.email || ''
                }
                : null;
        const userId =
            t.userId && typeof t.userId === 'object' && t.userId !== null ? String(t.userId._id) : String(t.userId);

        let restaurantDoc = null;
        if (t.restaurantId && typeof t.restaurantId === 'object' && t.restaurantId !== null) {
            restaurantDoc = t.restaurantId;
        } else if (t.orderId && typeof t.orderId === 'object' && t.orderId !== null) {
            const rid = t.orderId.restaurantId;
            if (rid && typeof rid === 'object' && rid !== null) {
                restaurantDoc = rid;
            }
        }

        const restaurant =
            restaurantDoc && typeof restaurantDoc === 'object'
                ? {
                    _id: restaurantDoc._id,
                    name: restaurantDoc.restaurantName || '',
                    city: restaurantDoc.city || '',
                    area: restaurantDoc.area || ''
                }
                : null;

        const restaurantId =
            restaurant && restaurant._id
                ? String(restaurant._id)
                : t.restaurantId
                    ? String(t.restaurantId)
                    : t.orderId && typeof t.orderId === 'object' && t.orderId !== null && t.orderId.restaurantId
                        ? String(t.orderId.restaurantId)
                        : null;

        const restaurantName = restaurant ? restaurant.name : '';

        return {
            _id: t._id,
            source: 'user',
            userId,
            type: t.type,
            orderId: t.orderId || null,
            restaurantId,
            issueType: t.issueType,
            description: t.description,
            status: t.status,
            adminResponse: t.adminResponse,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
            user,
            restaurant,
            restaurantName
        };
    });

    const mappedRestaurantTickets = restaurantList.map((t) => {
        const restaurant =
            t.restaurantId && typeof t.restaurantId === 'object'
                ? {
                    _id: t.restaurantId._id,
                    name: t.restaurantId.restaurantName || '',
                    city: t.restaurantId.city || '',
                    area: t.restaurantId.area || ''
                }
                : null;
        const restaurantId =
            restaurant && restaurant._id ? String(restaurant._id) : t.restaurantId ? String(t.restaurantId) : null;
        return {
            _id: t._id,
            source: 'restaurant',
            userId: null,
            type: 'restaurant-support',
            category: t.category || 'other',
            orderId: null,
            orderRef: t.orderRef || '',
            restaurantId,
            issueType: t.issueType,
            subject: t.subject || '',
            description: t.description,
            priority: t.priority || 'medium',
            status: t.status,
            adminResponse: t.adminResponse,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
            user: null,
            restaurant,
            restaurantName: restaurant ? restaurant.name : ''
        };
    });

    let tickets = [];
    let total = 0;
    if (source === 'user') {
        tickets = mappedUserTickets;
        total = userTotal;
    } else if (source === 'restaurant') {
        tickets = mappedRestaurantTickets;
        total = restaurantTotal;
    } else {
        const merged = [...mappedUserTickets, ...mappedRestaurantTickets].sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        tickets = merged.slice(skip, skip + limit);
        total = userTotal + restaurantTotal;
    }

    return { tickets, total, page, limit };
}

export async function updateSupportTicket(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const source = String(body.source || 'user').toLowerCase();
    const set = {};
    if (body.status && ['open', 'in-progress', 'resolved'].includes(String(body.status))) {
        set.status = String(body.status);
    }
    if (typeof body.adminResponse === 'string') {
        set.adminResponse = body.adminResponse;
    }
    if (!Object.keys(set).length) return null;
    const model = source === 'restaurant' ? FoodRestaurantSupportTicket : FoodSupportTicket;
    const updated = await model.findByIdAndUpdate(id, { $set: set }, { new: true }).lean();
    return updated || null;
}

// ----- Restaurant Commission (admin) -----
export async function getRestaurantCommissions() {
    const list = await FoodRestaurantCommission.find({})
        .sort({ createdAt: -1 })
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();

    const commissions = list.map((c, index) => ({
        _id: c._id,
        sl: index + 1,
        restaurantId: c.restaurantId?._id ? String(c.restaurantId._id) : String(c.restaurantId),
        restaurantName: c.restaurantId?.restaurantName || '',
        restaurant: c.restaurantId?._id ? { _id: c.restaurantId._id, name: c.restaurantId.restaurantName } : null,
        defaultCommission: c.defaultCommission || { type: 'percentage', value: 0 },
        notes: c.notes || '',
        status: c.status !== false
    }));

    return { commissions };
}

export async function getRestaurantCommissionBootstrap() {
    const [commissionsData, restaurantsData] = await Promise.all([
        getRestaurantCommissions(),
        getRestaurants({ status: 'approved', limit: 1000, page: 1 })
    ]);

    const commissionByRestaurantId = new Set(
        (commissionsData.commissions || []).map((c) => String(c.restaurantId))
    );

    const restaurants = (restaurantsData.restaurants || []).map((r) => ({
        _id: r._id,
        name: r.restaurantName || r.name || '',
        restaurantId: r._id ? `REST${r._id.toString().slice(-6).padStart(6, '0')}` : '',
        ownerName: r.ownerName || '',
        hasCommissionSetup: commissionByRestaurantId.has(String(r._id))
    }));

    return { commissions: commissionsData.commissions || [], restaurants };
}

export async function getRestaurantCommissionById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurantCommission.findById(id)
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();
    if (!doc) return null;
    return {
        _id: doc._id,
        restaurantId: doc.restaurantId?._id ? String(doc.restaurantId._id) : String(doc.restaurantId),
        restaurant: doc.restaurantId?._id ? { _id: doc.restaurantId._id, name: doc.restaurantId.restaurantName } : null,
        restaurantName: doc.restaurantId?.restaurantName || '',
        defaultCommission: doc.defaultCommission || { type: 'percentage', value: 0 },
        notes: doc.notes || '',
        status: doc.status !== false
    };
}

export async function createRestaurantCommission(body) {
    const exists = await FoodRestaurantCommission.findOne({ restaurantId: body.restaurantId }).lean();
    if (exists) {
        throw new ValidationError('Commission already exists for this restaurant');
    }
    const created = await FoodRestaurantCommission.create({
        restaurantId: body.restaurantId,
        defaultCommission: body.defaultCommission,
        notes: body.notes || '',
        status: true
    });
    return created.toObject();
}

export async function updateRestaurantCommission(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodRestaurantCommission.findByIdAndUpdate(
        id,
        { $set: { defaultCommission: body.defaultCommission, notes: body.notes || '' } },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteRestaurantCommission(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodRestaurantCommission.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleRestaurantCommissionStatus(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurantCommission.findById(id);
    if (!doc) return null;
    doc.status = !Boolean(doc.status);
    await doc.save();
    return doc.toObject();
}

// ----- Delivery Boy Commission Rule (admin) -----
export async function getDeliveryCommissionRules() {
    const list = await FoodDeliveryCommissionRule.find({}).sort({ createdAt: -1 }).lean();
    const commissions = list.map((r, index) => ({
        _id: r._id,
        sl: index + 1,
        name: r.name || '',
        minDistance: r.minDistance,
        maxDistance: r.maxDistance ?? null,
        commissionPerKm: r.commissionPerKm,
        basePayout: r.basePayout,
        status: r.status !== false
    }));
    return { commissions };
}

function validateCommissionRuleSet(rules) {
    const active = (rules || []).filter((r) => r && r.status !== false);
    if (!active.length) {
        throw new ValidationError('A base slab with minDistance = 0 is required');
    }
    const baseRules = active.filter((r) => Number(r.minDistance || 0) === 0);
    if (baseRules.length !== 1) {
        throw new ValidationError('A base slab with minDistance = 0 is required');
    }
    const sorted = [...active].sort((a, b) => Number(a.minDistance || 0) - Number(b.minDistance || 0));
    for (let i = 0; i < sorted.length; i += 1) {
        const current = sorted[i];
        const min = Number(current.minDistance || 0);
        const max = current.maxDistance == null ? null : Number(current.maxDistance);
        if (max != null && max <= min) {
            throw new ValidationError('maxDistance must be greater than minDistance');
        }
        if (i > 0) {
            const prev = sorted[i - 1];
            const prevMin = Number(prev.minDistance || 0);
            const prevMax = prev.maxDistance == null ? null : Number(prev.maxDistance);
            const effectivePrevMax = prevMax == null ? Infinity : prevMax;
            if (min < effectivePrevMax) {
                throw new ValidationError('Distance slabs must not overlap');
            }
            if (min === prevMin) {
                throw new ValidationError('Distance slabs must not share the same minDistance');
            }
        }
    }
}

export async function createDeliveryCommissionRule(body) {
    const existing = await FoodDeliveryCommissionRule.find({}).lean();
    const candidate = [
        ...existing,
        {
            minDistance: body.minDistance,
            maxDistance: body.maxDistance ?? null,
            commissionPerKm: body.commissionPerKm,
            basePayout: body.basePayout,
            status: body.status ?? true
        }
    ];
    validateCommissionRuleSet(candidate);
    const created = await FoodDeliveryCommissionRule.create({
        name: body.name || '',
        minDistance: body.minDistance,
        maxDistance: body.maxDistance ?? null,
        commissionPerKm: body.commissionPerKm,
        basePayout: body.basePayout,
        status: body.status ?? true
    });
    return created.toObject();
}

export async function updateDeliveryCommissionRule(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const existing = await FoodDeliveryCommissionRule.find({}).lean();
    const candidate = existing.map((r) =>
        String(r._id) === String(id)
            ? {
                ...r,
                minDistance: body.minDistance,
                maxDistance: body.maxDistance ?? null,
                commissionPerKm: body.commissionPerKm,
                basePayout: body.basePayout,
                status: r.status !== false
            }
            : r
    );
    validateCommissionRuleSet(candidate);
    const updated = await FoodDeliveryCommissionRule.findByIdAndUpdate(
        id,
        {
            $set: {
                name: body.name || '',
                minDistance: body.minDistance,
                maxDistance: body.maxDistance ?? null,
                commissionPerKm: body.commissionPerKm,
                basePayout: body.basePayout
            }
        },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteDeliveryCommissionRule(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodDeliveryCommissionRule.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleDeliveryCommissionRuleStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodDeliveryCommissionRule.findByIdAndUpdate(
        id,
        { $set: { status: Boolean(status) } },
        { new: true }
    ).lean();
    return updated;
}

// ----- Fee Settings (admin) -----
export async function getFeeSettings() {
    const doc = await FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    // If not configured yet, return null so UI does not show defaults automatically.
    return { feeSettings: doc || null };
}

export async function upsertFeeSettings(body) {
    // Single active doc pattern: keep only one active record.
    const existing = await FoodFeeSettings.findOne({ isActive: true }).sort({ createdAt: -1 });

    let processedRanges = undefined;
    if (Array.isArray(body.deliveryFeeRanges)) {
        processedRanges = body.deliveryFeeRanges.map(r => {
            const zidStr = r.zoneId && typeof r.zoneId === 'object' ? String(r.zoneId._id) : (r.zoneId ? String(r.zoneId) : null);
            return {
                min: Number(r.min),
                max: Number(r.max),
                fee: Number(r.fee),
                zoneId: zidStr && mongoose.Types.ObjectId.isValid(zidStr) ? new mongoose.Types.ObjectId(zidStr) : null
            };
        });
    }

    let processedZoneFees = undefined;
    if (Array.isArray(body.zoneDeliveryFees)) {
        processedZoneFees = body.zoneDeliveryFees
            .map(z => {
                const zidStr = z.zoneId && typeof z.zoneId === 'object' ? String(z.zoneId._id) : (z.zoneId ? String(z.zoneId) : null);
                if (!zidStr || !mongoose.Types.ObjectId.isValid(zidStr)) return null;
                return {
                    zoneId: new mongoose.Types.ObjectId(zidStr),
                    deliveryFee: z.deliveryFee !== undefined && z.deliveryFee !== null && z.deliveryFee !== "" ? Number(z.deliveryFee) : undefined,
                    perKmDeliveryFee: z.perKmDeliveryFee !== undefined && z.perKmDeliveryFee !== null && z.perKmDeliveryFee !== "" ? Number(z.perKmDeliveryFee) : undefined
                };
            })
            .filter(Boolean);
    }

    if (existing) {
        const $set = {};
        const $unset = {};

        if (body.deliveryFee === null) $unset.deliveryFee = 1;
        else if (body.deliveryFee !== undefined) $set.deliveryFee = body.deliveryFee;

        if (body.perKmDeliveryFee === null) $unset.perKmDeliveryFee = 1;
        else if (body.perKmDeliveryFee !== undefined) $set.perKmDeliveryFee = body.perKmDeliveryFee;

        if (processedRanges !== undefined) $set.deliveryFeeRanges = processedRanges;
        if (processedZoneFees !== undefined) $set.zoneDeliveryFees = processedZoneFees;

        if (body.freeDeliveryThreshold === null) $unset.freeDeliveryThreshold = 1;
        else if (body.freeDeliveryThreshold !== undefined) $set.freeDeliveryThreshold = body.freeDeliveryThreshold;

        if (body.platformFee === null) $unset.platformFee = 1;
        else if (body.platformFee !== undefined) $set.platformFee = body.platformFee;

        if (body.gstRate === null) $unset.gstRate = 1;
        else if (body.gstRate !== undefined) $set.gstRate = body.gstRate;
        if (body.mixedOrderDistanceLimit !== undefined) $set.mixedOrderDistanceLimit = body.mixedOrderDistanceLimit;
        if (body.mixedOrderAngleLimit !== undefined) $set.mixedOrderAngleLimit = body.mixedOrderAngleLimit;
        if (body.maxRiderActiveOrders !== undefined) $set.maxRiderActiveOrders = body.maxRiderActiveOrders;
        if (body.isIncentiveEnabled !== undefined) $set.isIncentiveEnabled = body.isIncentiveEnabled;
        if (body.incentiveThreshold === null) $unset.incentiveThreshold = 1;
        else if (body.incentiveThreshold !== undefined) $set.incentiveThreshold = body.incentiveThreshold;
        if (body.incentivePercentage === null) $unset.incentivePercentage = 1;
        else if (body.incentivePercentage !== undefined) $set.incentivePercentage = body.incentivePercentage;

        if (body.enableRangeFee !== undefined) $set.enableRangeFee = body.enableRangeFee;
        if (body.enablePerKmFee !== undefined) $set.enablePerKmFee = body.enablePerKmFee;
        if (body.enableZoneFees !== undefined) $set.enableZoneFees = body.enableZoneFees;
        if (body.enableDefaultFee !== undefined) $set.enableDefaultFee = body.enableDefaultFee;

        if (body.enableDistanceBasedFee !== undefined) $set.enableDistanceBasedFee = body.enableDistanceBasedFee;
        if (body.baseDistanceKm !== undefined) $set.baseDistanceKm = body.baseDistanceKm;
        if (body.baseDistanceFee !== undefined) $set.baseDistanceFee = body.baseDistanceFee;
        if (body.extraFeePerKm !== undefined) $set.extraFeePerKm = body.extraFeePerKm;

        if (body.isActive !== undefined) $set.isActive = body.isActive;

        const update = {};
        if (Object.keys($set).length) update.$set = $set;
        if (Object.keys($unset).length) update.$unset = $unset;
        if (!Object.keys(update).length) return existing.toObject();

        const updated = await FoodFeeSettings.findByIdAndUpdate(existing._id, update, { new: true }).lean();
        return updated;
    }

    const payload = {
        deliveryFeeRanges: processedRanges ?? [],
        zoneDeliveryFees: processedZoneFees ?? [],
        isActive: body.isActive !== false
    };
    if (body.deliveryFee !== undefined && body.deliveryFee !== null) payload.deliveryFee = body.deliveryFee;
    if (body.perKmDeliveryFee !== undefined && body.perKmDeliveryFee !== null) payload.perKmDeliveryFee = body.perKmDeliveryFee;
    if (body.freeDeliveryThreshold !== undefined && body.freeDeliveryThreshold !== null) payload.freeDeliveryThreshold = body.freeDeliveryThreshold;
    if (body.platformFee !== undefined && body.platformFee !== null) payload.platformFee = body.platformFee;
    if (body.gstRate !== undefined && body.gstRate !== null) payload.gstRate = body.gstRate;
    if (body.mixedOrderDistanceLimit !== undefined) payload.mixedOrderDistanceLimit = body.mixedOrderDistanceLimit;
    if (body.mixedOrderAngleLimit !== undefined) payload.mixedOrderAngleLimit = body.mixedOrderAngleLimit;
    if (body.maxRiderActiveOrders !== undefined) payload.maxRiderActiveOrders = body.maxRiderActiveOrders;
    if (body.isIncentiveEnabled !== undefined) payload.isIncentiveEnabled = body.isIncentiveEnabled;
    if (body.incentiveThreshold !== undefined && body.incentiveThreshold !== null) payload.incentiveThreshold = body.incentiveThreshold;
    if (body.incentivePercentage !== undefined && body.incentivePercentage !== null) payload.incentivePercentage = body.incentivePercentage;
    if (body.enableRangeFee !== undefined) payload.enableRangeFee = body.enableRangeFee;
    if (body.enablePerKmFee !== undefined) payload.enablePerKmFee = body.enablePerKmFee;
    if (body.enableZoneFees !== undefined) payload.enableZoneFees = body.enableZoneFees;
    if (body.enableDefaultFee !== undefined) payload.enableDefaultFee = body.enableDefaultFee;
    if (body.enableDistanceBasedFee !== undefined) payload.enableDistanceBasedFee = body.enableDistanceBasedFee;
    if (body.baseDistanceKm !== undefined) payload.baseDistanceKm = body.baseDistanceKm;
    if (body.baseDistanceFee !== undefined) payload.baseDistanceFee = body.baseDistanceFee;
    if (body.extraFeePerKm !== undefined) payload.extraFeePerKm = body.extraFeePerKm;

    const created = await FoodFeeSettings.create(payload);
    return created.toObject();
}

// ----- Referral Settings (admin) -----
export async function getReferralSettings() {
    const doc = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    return { referralSettings: doc || null };
}

export async function upsertReferralSettings(body = {}) {
    const existing = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 });

    const formattedData = {
        user: {
            referrerReward: Math.max(0, Number(body.user?.referrerReward) || 0),
            refereeReward: Math.max(0, Number(body.user?.refereeReward) || 0),
            limit: Math.max(0, Number(body.user?.limit) || 0)
        },
        delivery: {
            referrerReward: Math.max(0, Number(body.delivery?.referrerReward) || 0),
            refereeReward: Math.max(0, Number(body.delivery?.refereeReward) || 0),
            limit: Math.max(0, Number(body.delivery?.limit) || 0)
        },
        isActive: body.isActive !== false
    };

    if (existing) {
        const updated = await FoodReferralSettings.findByIdAndUpdate(
            existing._id,
            { $set: formattedData },
            { new: true }
        ).lean();
        return updated;
    }

    const created = await FoodReferralSettings.create(formattedData);
    return created.toObject();
}

// ----- Safety / Emergency Reports (admin) -----
export async function getSafetyEmergencyReports(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.status && ['unread', 'read', 'urgent', 'resolved'].includes(String(query.status))) {
        filter.status = String(query.status);
    }
    if (query.priority && ['low', 'medium', 'high', 'critical'].includes(String(query.priority))) {
        filter.priority = String(query.priority);
    }
    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 120);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        filter.$or = [
            { userName: { $regex: term, $options: 'i' } },
            { userEmail: { $regex: term, $options: 'i' } },
            { message: { $regex: term, $options: 'i' } }
        ];
    }

    const [list, total] = await Promise.all([
        FoodSafetyEmergencyReport.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        FoodSafetyEmergencyReport.countDocuments(filter)
    ]);

    return {
        safetyEmergencies: list || [],
        pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 }
    };
}

export async function updateSafetyEmergencyStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const next = String(status);
    if (!['unread', 'read', 'urgent', 'resolved'].includes(next)) throw new ValidationError('Invalid status');
    const updated = await FoodSafetyEmergencyReport.findByIdAndUpdate(
        id,
        { $set: { status: next } },
        { new: true }
    ).lean();
    return updated;
}

export async function updateSafetyEmergencyPriority(id, priority) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const next = String(priority);
    if (!['low', 'medium', 'high', 'critical'].includes(next)) throw new ValidationError('Invalid priority');
    const updated = await FoodSafetyEmergencyReport.findByIdAndUpdate(
        id,
        { $set: { priority: next } },
        { new: true }
    ).lean();
    return updated;
}

export async function deleteSafetyEmergencyReport(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid report id');
    const deleted = await FoodSafetyEmergencyReport.findByIdAndDelete(id).lean();
    return deleted;
}

export async function getContactMessages(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 100);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    // Fix old records with 'User' instead of 'FoodUser' for population to work
    await FeedbackExperience.updateMany({ userModel: 'User' }, { $set: { userModel: 'FoodUser' } });

    const filter = {};
    if (query.rating && !isNaN(query.rating)) {
        filter.rating = parseInt(query.rating);
    }

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');

        const [users, restaurants, partners] = await Promise.all([
            FoodUser.find({
                $or: [{ name: searchRegex }, { email: searchRegex }, { phone: searchRegex }]
            }).select('_id').lean(),
            FoodRestaurant.find({
                $or: [{ restaurantName: searchRegex }, { ownerEmail: searchRegex }, { ownerPhone: searchRegex }]
            }).select('_id').lean(),
            FoodDeliveryPartner.find({
                $or: [{ name: searchRegex }, { email: searchRegex }, { phone: searchRegex }]
            }).select('_id').lean()
        ]);

        filter.$or = [
            { comment: searchRegex },
            { userId: { $in: [...users.map(u => u._id), ...restaurants.map(r => r._id), ...partners.map(p => p._id)] } }
        ];
    }

    const [list, total] = await Promise.all([
        FeedbackExperience.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId')
            .lean(),
        FeedbackExperience.countDocuments(filter)
    ]);

    const reviews = list.map((doc) => {
        const user = (doc.userId && typeof doc.userId === 'object') ? doc.userId : {};
        return {
            _id: doc._id,
            customer: {
                name: user.name || user.restaurantName || 'Unknown',
                email: user.email || user.ownerEmail || 'N/A',
                phone: user.phone || user.ownerPhone || 'N/A'
            },
            comment: doc.comment || '',
            rating: doc.rating || 0,
            submittedAt: doc.createdAt,
            module: doc.module
        };
    });

    return {
        reviews,
        pagination: {
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1
        }
    };
}

// ----- Delivery Cash Limit (admin) -----
export async function getDeliveryCashLimitSettings() {
    const doc = await FoodDeliveryCashLimit.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    const settings = doc || { deliveryCashLimit: 0, deliveryWithdrawalLimit: 100, isActive: true };
    return {
        deliveryCashLimit: Number(settings.deliveryCashLimit) || 0,
        deliveryWithdrawalLimit: Number(settings.deliveryWithdrawalLimit) || 100
    };
}

export async function upsertDeliveryCashLimitSettings(body = {}) {
    const existing = await FoodDeliveryCashLimit.findOne({ isActive: true }).sort({ createdAt: -1 });
    const nextCashLimit = body.deliveryCashLimit;
    const nextWithdrawalLimit = body.deliveryWithdrawalLimit;

    if (existing) {
        if (nextCashLimit !== undefined) existing.deliveryCashLimit = Math.max(0, Number(nextCashLimit) || 0);
        if (nextWithdrawalLimit !== undefined) existing.deliveryWithdrawalLimit = Math.max(0, Number(nextWithdrawalLimit) || 0);
        await existing.save();
        return {
            deliveryCashLimit: existing.deliveryCashLimit,
            deliveryWithdrawalLimit: existing.deliveryWithdrawalLimit
        };
    }

    const created = await FoodDeliveryCashLimit.create({
        deliveryCashLimit: nextCashLimit !== undefined ? Math.max(0, Number(nextCashLimit) || 0) : 0,
        deliveryWithdrawalLimit: nextWithdrawalLimit !== undefined ? Math.max(0, Number(nextWithdrawalLimit) || 0) : 100,
        isActive: true
    });

    return {
        deliveryCashLimit: created.deliveryCashLimit,
        deliveryWithdrawalLimit: created.deliveryWithdrawalLimit
    };
}

// ----- Delivery Emergency Help (admin) -----
export async function getDeliveryEmergencyHelp() {
    const doc = await FoodDeliveryEmergencyHelp.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();
    const data = doc || {
        medicalEmergency: '',
        accidentHelpline: '',
        contactPolice: '',
        insurance: '',
        isActive: true
    };
    return {
        medicalEmergency: data.medicalEmergency || '',
        accidentHelpline: data.accidentHelpline || '',
        contactPolice: data.contactPolice || '',
        insurance: data.insurance || ''
    };
}

export async function upsertDeliveryEmergencyHelp(body = {}) {
    const existing = await FoodDeliveryEmergencyHelp.findOne({ isActive: true }).sort({ createdAt: -1 });
    if (existing) {
        if (body.medicalEmergency !== undefined) existing.medicalEmergency = String(body.medicalEmergency || '').trim();
        if (body.accidentHelpline !== undefined) existing.accidentHelpline = String(body.accidentHelpline || '').trim();
        if (body.contactPolice !== undefined) existing.contactPolice = String(body.contactPolice || '').trim();
        if (body.insurance !== undefined) existing.insurance = String(body.insurance || '').trim();
        await existing.save();
        return {
            medicalEmergency: existing.medicalEmergency || '',
            accidentHelpline: existing.accidentHelpline || '',
            contactPolice: existing.contactPolice || '',
            insurance: existing.insurance || ''
        };
    }
    const created = await FoodDeliveryEmergencyHelp.create({
        medicalEmergency: String(body.medicalEmergency || '').trim(),
        accidentHelpline: String(body.accidentHelpline || '').trim(),
        contactPolice: String(body.contactPolice || '').trim(),
        insurance: String(body.insurance || '').trim(),
        isActive: true
    });
    return {
        medicalEmergency: created.medicalEmergency || '',
        accidentHelpline: created.accidentHelpline || '',
        contactPolice: created.contactPolice || '',
        insurance: created.insurance || ''
    };
}

export async function getRestaurantReviews(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {
        'ratings.restaurant.rating': { $exists: true, $ne: null },
        orderType: 'food'
    };

    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = new mongoose.Types.ObjectId(query.restaurantId);
    }

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');

        const restaurants = await FoodRestaurant.find({
            $or: [{ restaurantName: searchRegex }]
        }).select('_id').lean();

        const customers = await FoodUser.find({
            $or: [{ name: searchRegex }, { email: searchRegex }]
        }).select('_id').lean();

        filter.$or = [
            { orderId: searchRegex },
            { 'ratings.restaurant.comment': searchRegex },
            { restaurantId: { $in: restaurants.map(r => r._id) } },
            { userId: { $in: customers.map(c => c._id) } }
        ];
    }

    const [docs, total] = await Promise.all([
        FoodOrder.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId', 'name email phone')
            .populate('restaurantId', 'restaurantName')
            .select('orderId userId restaurantId ratings.restaurant createdAt')
            .lean(),
        FoodOrder.countDocuments(filter)
    ]);

    const reviews = docs.map((doc, index) => ({
        sl: skip + index + 1,
        orderId: doc.orderId,
        restaurant: doc.restaurantId?.restaurantName || 'Unknown',
        restaurantId: doc.restaurantId?._id || 'N/A',
        customer: doc.userId?.name || 'Unknown',
        customerId: doc.userId?._id || 'N/A',
        review: doc.ratings?.restaurant?.comment || '',
        rating: doc.ratings?.restaurant?.rating || 0,
        submittedAt: doc.ratings?.restaurant?.ratedAt || doc.createdAt
    }));

    return { reviews, total, page, limit };
}

export async function getRestaurantById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    return FoodRestaurant.findById(id)
        .select('-__v')
        .populate('zoneId', 'name zoneName serviceLocation isActive')
        .lean();
}

/** Summary numbers for the admin restaurant view page (wallet, withdrawals, order and food counts). */
export async function getRestaurantOverviewStats(restaurantId) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) return null;
    const rId = new mongoose.Types.ObjectId(restaurantId);
    const cancelled = ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'];
    const [wallet, withdrawalAgg, orderAgg, scheduled, foodAgg] = await Promise.all([
        FoodRestaurantWallet.findOne({ restaurantId: rId }).lean(),
        FoodRestaurantWithdrawal.aggregate([
            { $match: { restaurantId: rId } },
            { $group: { _id: '$status', total: { $sum: '$amount' } } },
        ]),
        FoodOrder.aggregate([
            { $match: { restaurantId: rId } },
            { $group: { _id: '$orderStatus', count: { $sum: 1 } } },
        ]),
        FoodOrder.countDocuments({ restaurantId: rId, scheduledAt: { $ne: null }, orderStatus: { $nin: ['delivered', ...cancelled] } }),
        FoodItem.aggregate([
            { $match: { restaurantId: rId } },
            { $group: { _id: '$isAvailable', count: { $sum: 1 } } },
        ]),
    ]);
    const wd = Object.fromEntries(withdrawalAgg.map((r) => [r._id, r.total]));
    const byStatus = Object.fromEntries(orderAgg.map((r) => [r._id, r.count]));
    const sumOf = (keys) => keys.reduce((n, k) => n + (byStatus[k] || 0), 0);
    const active = foodAgg.find((r) => r._id !== false)?.count || 0;
    const inactive = foodAgg.find((r) => r._id === false)?.count || 0;
    return {
        wallet: {
            balance: Number(wallet?.balance || 0),
            totalEarnings: Number(wallet?.totalEarnings || 0),
            pendingWithdraw: Number(wd.pending || 0),
            totalWithdrawn: Number(wd.approved || 0),
        },
        orders: {
            all: Object.values(byStatus).reduce((a, b) => a + b, 0),
            scheduled,
            pending: sumOf(['created', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up']),
            delivered: sumOf(['delivered']),
            canceled: sumOf(cancelled),
        },
        foods: { all: active + inactive, active, inactive },
    };
}

export async function getRestaurantAnalytics(restaurantId) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) return null;
    const rId = new mongoose.Types.ObjectId(restaurantId);

    const [restaurant, commissionDoc, orders, txRows] = await Promise.all([
        FoodRestaurant.findById(rId).lean(),
        FoodRestaurantCommission.findOne({ restaurantId: rId, status: { $ne: false } }).lean(),
        FoodOrder.find({ restaurantId: rId, orderType: 'food' }).lean(),
        FoodTransaction.find({ restaurantId: rId })
            .populate('orderId', 'orderStatus createdAt pricing')
            .sort({ createdAt: -1 })
            .lean(),
    ]);

    if (!restaurant) return null;

    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    const completedOrders = orders.filter(o => o.orderStatus === 'delivered');
    const cancelledOrders = orders.filter(o => ['cancelled_by_user', 'cancelled_by_restaurant', 'cancelled_by_admin'].includes(o.orderStatus));

    // Money metrics should come from the ledger (FoodTransaction), not FoodOrder.
    const completedTx = (txRows || []).filter((tx) => {
        const orderStatus = tx?.orderId?.orderStatus;
        if (orderStatus) return orderStatus === 'delivered';
        return tx?.status === 'captured' || tx?.status === 'authorized' || tx?.status === 'settled';
    });

    const sum = (arr, pick) => (arr || []).reduce((s, it) => s + (Number(pick(it)) || 0), 0);

    // 1) Total order value (gross customer paid)
    const totalRevenue = sum(completedTx, (tx) => tx?.amounts?.totalCustomerPaid ?? tx?.pricing?.total ?? tx?.orderId?.pricing?.total);

    // 2) Restaurant share (payout to restaurant)
    const restaurantEarning = sum(completedTx, (tx) => tx?.amounts?.restaurantShare);

    // 3) Restaurant commission paid to admin
    const totalCommission = sum(completedTx, (tx) => tx?.amounts?.restaurantCommission ?? tx?.pricing?.restaurantCommission);

    // 4) Restaurant profit (in this system, equals restaurant share)
    const restaurantProfit = restaurantEarning;

    const monthlyOrdersList = orders.filter(o => {
        const d = new Date(o.createdAt);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    });
    const monthlyCompletedTx = completedTx.filter((tx) => {
        const d = new Date(tx?.createdAt || tx?.orderId?.createdAt || 0);
        return d.getMonth() === currentMonth && d.getFullYear() === currentYear;
    });
    const monthlyProfit = sum(monthlyCompletedTx, (tx) => tx?.amounts?.restaurantShare);

    const yearlyOrdersList = orders.filter(o => {
        const d = new Date(o.createdAt);
        return d.getFullYear() === currentYear;
    });
    const yearlyCompletedTx = completedTx.filter((tx) => {
        const d = new Date(tx?.createdAt || tx?.orderId?.createdAt || 0);
        return d.getFullYear() === currentYear;
    });
    const yearlyProfit = sum(yearlyCompletedTx, (tx) => tx?.amounts?.restaurantShare);

    const totalOrdersCount = orders.length;
    const avgOrderValue = completedTx.length > 0 ? totalRevenue / completedTx.length : 0;

    const uniqueCustomers = new Set(orders.map(o => String(o.userId))).size;
    const customerOrderCounts = orders.reduce((acc, o) => {
        const uid = String(o.userId);
        acc[uid] = (acc[uid] || 0) + 1;
        return acc;
    }, {});
    const repeatCustomers = Object.values(customerOrderCounts).filter(count => count > 1).length;

    // 5) Restaurant commission percent
    const commissionType = commissionDoc?.defaultCommission?.type || 'percentage';
    const commissionValue = Number(commissionDoc?.defaultCommission?.value || 0) || 0;
    const completedSubtotal = sum(completedTx, (tx) => tx?.pricing?.subtotal ?? tx?.orderId?.pricing?.subtotal);
    const computedCommissionPercent =
        commissionType === 'percentage'
            ? commissionValue
            : (completedSubtotal > 0 ? (totalCommission / completedSubtotal) * 100 : 0);

    const analytics = {
        totalOrders: totalOrdersCount,
        cancelledOrders: cancelledOrders.length,
        completedOrders: completedOrders.length,
        averageRating: Number(restaurant.rating || 0),
        totalRatings: Number(restaurant.totalRatings || 0),
        commissionPercentage: computedCommissionPercent,
        monthlyProfit,
        yearlyProfit,
        averageOrderValue: avgOrderValue,
        totalRevenue,
        totalCommission,
        restaurantEarning, // restaurant share
        restaurantProfit,
        monthlyOrders: monthlyOrdersList.length,
        yearlyOrders: yearlyOrdersList.length,
        averageMonthlyProfit: monthlyProfit, // Placeholder: can be improved if historical data exists
        averageYearlyProfit: yearlyProfit,   // Placeholder: can be improved if historical data exists
        status: restaurant.status === 'approved' ? 'active' : 'inactive',
        joinDate: restaurant.createdAt,
        totalCustomers: uniqueCustomers,
        repeatCustomers,
        cancellationRate: totalOrdersCount > 0 ? (cancelledOrders.length / totalOrdersCount) * 100 : 0,
        completionRate: totalOrdersCount > 0 ? (completedOrders.length / totalOrdersCount) * 100 : 0
    };

    const paymentSummary = {
        // Pricing (what customer paid components)
        subtotal: sum(completedTx, (tx) => tx?.pricing?.subtotal ?? tx?.orderId?.pricing?.subtotal),
        tax: sum(completedTx, (tx) => tx?.pricing?.tax ?? tx?.amounts?.taxAmount ?? tx?.orderId?.pricing?.tax),
        packagingFee: sum(completedTx, (tx) => tx?.pricing?.packagingFee ?? tx?.orderId?.pricing?.packagingFee),
        deliveryFee: sum(completedTx, (tx) => tx?.pricing?.deliveryFee ?? tx?.orderId?.pricing?.deliveryFee),
        platformFee: sum(completedTx, (tx) => tx?.pricing?.platformFee ?? tx?.orderId?.pricing?.platformFee),
        discount: sum(completedTx, (tx) => tx?.pricing?.discount ?? tx?.orderId?.pricing?.discount),
        total: totalRevenue,
        currency: 'INR',

        // Split (who got what)
        restaurantShare: restaurantEarning,
        restaurantCommission: totalCommission,
        riderShare: sum(completedTx, (tx) => tx?.amounts?.riderShare),
        platformNetProfit: sum(completedTx, (tx) => tx?.amounts?.platformNetProfit),
    };

    return { restaurant, analytics, paymentSummary };
}

export async function getRestaurantMenuById(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id).select('menu').lean();
    if (!doc) return null;
    return doc.menu || { sections: [] };
}

export async function updateRestaurantMenuById(id, menu) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;
    const sections = Array.isArray(menu?.sections) ? menu.sections : [];
    doc.menu = { sections };
    await doc.save();
    return doc.menu || { sections: [] };
}

export async function getPendingRestaurants() {
    const restaurants = await FoodRestaurant.find({ status: { $in: ['pending', 'rejected'] } })
        .populate('zoneId', 'name zoneName serviceLocation')
        .sort({ createdAt: -1 })
        .lean();
    return restaurants.map((r, i) => ({
        ...r,
        sl: i + 1,
        zone: r.zoneId?.serviceLocation || r.zoneId?.zoneName || r.zoneId?.name || null,
    }));
}

export async function getPendingCustomOrderRequests() {
    const restaurants = await FoodRestaurant.find({ customOrdersRequestStatus: 'pending' })
        .populate('zoneId', 'name zoneName serviceLocation')
        .sort({ updatedAt: -1 })
        .lean();
    return restaurants.map((r, i) => ({
        ...r,
        sl: i + 1,
        zone: r.zoneId?.serviceLocation || r.zoneId?.zoneName || r.zoneId?.name || null,
    }));
}

export async function approveCustomOrderRequest(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    doc.customOrdersRequestStatus = 'approved';
    doc.customOrdersEnabled = doc.customOrdersRequestedState;
    await doc.save();

    if (doc) {
        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            void notifyOwnerSafely({ ownerType: 'RESTAURANT', ownerId: String(doc._id) }, {
                title: doc.customOrdersEnabled ? 'Custom Orders Approved! 🎉' : 'Custom Orders Disabled',
                body: doc.customOrdersEnabled ? 'You can now accept custom cake requests.' : 'Custom orders have been disabled for your bakery.',
                data: { type: 'custom_orders_approved', restaurantId: String(doc._id) }
            });
        } catch (e) {
            console.error('Failed to send notification for custom orders approval', e);
        }
    }
    return doc;
}

export async function rejectCustomOrderRequest(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    doc.customOrdersRequestStatus = 'rejected';
    // We do NOT change customOrdersEnabled on rejection, we leave it as whatever it currently is.
    await doc.save();

    if (doc) {
        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            void notifyOwnerSafely({ ownerType: 'RESTAURANT', ownerId: String(doc._id) }, {
                title: 'Custom Orders Request Rejected',
                body: 'Your recent request for custom orders was declined.',
                data: { type: 'custom_orders_rejected', restaurantId: String(doc._id) }
            });
        } catch (e) {
            console.error('Failed to send notification for custom orders rejection', e);
        }
    }
    return doc;
}


export async function updateRestaurantById(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    const toStr = (v) => (v != null ? String(v).trim() : '');
    const toFinite = (v) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
    };

    if (body.name !== undefined || body.restaurantName !== undefined) {
        const name = toStr(body.name !== undefined ? body.name : body.restaurantName);
        if (!name) throw new ValidationError('Restaurant name cannot be empty');
        doc.restaurantName = name;
    }

    if (body.ownerName !== undefined) doc.ownerName = toStr(body.ownerName);
    if (body.ownerEmail !== undefined) doc.ownerEmail = toStr(body.ownerEmail).toLowerCase();
    // Store phones as plain 10 digits so OTP login (which matches on the number) always finds the restaurant.
    const normalizePhone = (v, label) => {
        const digits = toStr(v).replace(/\D/g, '');
        if (!digits) return '';
        const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
        if (!/^\d{10}$/.test(national)) throw new ValidationError(`${label} must be a valid 10 digit number`);
        return national;
    };
    const last10Of = (v) => String(v || '').replace(/\D/g, '').slice(-10);
    if (body.ownerPhone !== undefined) {
        const nextOwnerPhone = normalizePhone(body.ownerPhone, 'Owner phone');
        // One phone number = one restaurant (OTP login looks the restaurant up by phone).
        if (nextOwnerPhone && nextOwnerPhone !== last10Of(doc.ownerPhone)) {
            await assertRestaurantPhoneAvailable(nextOwnerPhone, doc._id);
        }
        doc.ownerPhone = nextOwnerPhone;
    }
    if (body.primaryContactNumber !== undefined) {
        const nextPrimary = normalizePhone(body.primaryContactNumber, 'Primary contact number');
        if (nextPrimary && nextPrimary !== last10Of(doc.primaryContactNumber)) {
            await assertRestaurantPhoneAvailable(nextPrimary, doc._id);
        }
        doc.primaryContactNumber = nextPrimary;
    }

    if (body.pureVegRestaurant !== undefined) {
        doc.pureVegRestaurant = parseBooleanLike(body.pureVegRestaurant, 'pureVegRestaurant');
    }

    if (body.isAcceptingOrders !== undefined) {
        doc.isAcceptingOrders = parseBooleanLike(body.isAcceptingOrders, 'isAcceptingOrders');
        doc.manualOffline = !doc.isAcceptingOrders;
    }

    if (body.cuisines !== undefined) {
        if (Array.isArray(body.cuisines)) {
            doc.cuisines = body.cuisines
                .map((c) => toStr(c))
                .filter(Boolean)
                .slice(0, 50);
        } else if (typeof body.cuisines === 'string') {
            doc.cuisines = body.cuisines
                .split(',')
                .map((c) => toStr(c))
                .filter(Boolean)
                .slice(0, 50);
        } else {
            throw new ValidationError('cuisines must be an array or comma-separated string');
        }
    }

    if (body.openingTime !== undefined) doc.openingTime = normalizeRestaurantTime(body.openingTime) || '';
    if (body.closingTime !== undefined) doc.closingTime = normalizeRestaurantTime(body.closingTime) || '';
    validateOpeningClosingTimes(doc.openingTime, doc.closingTime);
    if (body.openDays !== undefined && Array.isArray(body.openDays)) {
        doc.openDays = body.openDays.map(d => toStr(d)).filter(Boolean);
        if (doc.onboarding?.step2) {
            doc.onboarding.step2.openDays = doc.openDays;
            doc.markModified('onboarding');
        }
        doc.markModified('openDays');
    }
    if (body.offer !== undefined) doc.offer = toStr(body.offer);

    if (body.estimatedDeliveryTime !== undefined) {
        doc.estimatedDeliveryTime = toStr(body.estimatedDeliveryTime);
    }
    if (body.estimatedDeliveryTimeMinutes !== undefined) {
        const minutes = toFiniteNumber(body.estimatedDeliveryTimeMinutes);
        if (minutes === null) {
            doc.estimatedDeliveryTimeMinutes = undefined;
        } else if (minutes < 0) {
            throw new ValidationError('estimatedDeliveryTimeMinutes must be >= 0');
        } else {
            doc.estimatedDeliveryTimeMinutes = Math.round(minutes);
        }
    }

    // Business & Docs
    if (body.panNumber !== undefined) doc.panNumber = toStr(body.panNumber);
    if (body.nameOnPan !== undefined) doc.nameOnPan = toStr(body.nameOnPan);
    if (body.gstRegistered !== undefined) doc.gstRegistered = parseBooleanLike(body.gstRegistered, 'gstRegistered');
    if (body.gstNumber !== undefined) doc.gstNumber = toStr(body.gstNumber);
    if (body.gstLegalName !== undefined) doc.gstLegalName = toStr(body.gstLegalName);
    if (body.gstAddress !== undefined) doc.gstAddress = toStr(body.gstAddress);
    if (body.fssaiNumber !== undefined) doc.fssaiNumber = toStr(body.fssaiNumber);
    if (body.fssaiExpiry !== undefined) doc.fssaiExpiry = body.fssaiExpiry ? new Date(body.fssaiExpiry) : undefined;

    // Bank Details
    if (body.accountNumber !== undefined) doc.accountNumber = toStr(body.accountNumber);
    if (body.ifscCode !== undefined) doc.ifscCode = toStr(body.ifscCode);
    if (body.accountHolderName !== undefined) doc.accountHolderName = toStr(body.accountHolderName);
    if (body.accountType !== undefined) doc.accountType = toStr(body.accountType);

    // Featured Info
    if (body.featuredDish !== undefined) doc.featuredDish = toStr(body.featuredDish);
    if (body.featuredPrice !== undefined) doc.featuredPrice = toFinite(body.featuredPrice);

    // Images
    const getUrl = (v) => (v && typeof v === 'object' ? (v.url || v.secure_url) : v);
    if (body.profileImage !== undefined) doc.profileImage = toStr(getUrl(body.profileImage)) || undefined;
    if (body.panImage !== undefined) doc.panImage = toStr(getUrl(body.panImage)) || undefined;
    if (body.gstImage !== undefined) doc.gstImage = toStr(getUrl(body.gstImage)) || undefined;
    if (body.fssaiImage !== undefined) doc.fssaiImage = toStr(getUrl(body.fssaiImage)) || undefined;

    if (body.menuImages !== undefined) {
        if (Array.isArray(body.menuImages)) {
            doc.menuImages = body.menuImages.map(m => toStr(getUrl(m))).filter(Boolean);
        } else {
            doc.menuImages = [toStr(getUrl(body.menuImages))].filter(Boolean);
        }
    }

    if (body.priority !== undefined) {
        doc.priority = toFinite(body.priority) ?? 0;
    }

    if (body.sponsorship !== undefined && body.sponsorship !== null && typeof body.sponsorship === 'object') {
        const s = body.sponsorship;
        const startsAt = s.startsAt ? new Date(s.startsAt) : undefined;
        const endsAt = s.endsAt ? new Date(s.endsAt) : undefined;
        if ((startsAt && Number.isNaN(startsAt.getTime())) || (endsAt && Number.isNaN(endsAt.getTime()))) {
            throw new ValidationError('Invalid sponsorship dates');
        }
        if (startsAt && endsAt && endsAt < startsAt) {
            throw new ValidationError('Sponsorship end date must be after start date');
        }
        const keywords = Array.isArray(s.keywords)
            ? s.keywords
            : String(s.keywords || '').split(',');
        doc.sponsorship = {
            isSponsored: s.isSponsored === true || s.isSponsored === 'true',
            startsAt,
            endsAt,
            keywords: [...new Set(keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean))].slice(0, 20),
            label: toStr(s.label) || 'Sponsored'
        };
    }

    // Zone assignment — allows admin to assign restaurant to a delivery zone
    if (body.zoneId !== undefined) {
        if (body.zoneId === null || body.zoneId === '' || body.zoneId === 'none') {
            doc.zoneId = undefined;
        } else if (mongoose.Types.ObjectId.isValid(String(body.zoneId))) {
            doc.zoneId = new mongoose.Types.ObjectId(String(body.zoneId));
        } else {
            throw new ValidationError('Invalid zoneId');
        }
    }

    await doc.save();
    return FoodRestaurant.findById(id).select('-__v').populate('zoneId', 'name zoneName serviceLocation isActive').lean();
}

export async function updateRestaurantStatus(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const raw = body.status !== undefined ? body.status : body.isActive;
    const isActive = parseBooleanLike(raw, 'status');
    const status = isActive ? 'approved' : 'rejected';

    const updatedDoc = await FoodRestaurant.findByIdAndUpdate(
        id,
        {
            $set: {
                status,
                approvedAt: isActive ? new Date() : undefined,
                rejectedAt: isActive ? undefined : new Date(),
                rejectionReason: isActive ? undefined : 'Disabled by admin'
            }
        },
        { new: true, runValidators: false }
    );

    if (!updatedDoc) return null;
    const updated = updatedDoc.toObject();

    const phoneToSync = updated.ownerPhone || updated.primaryContactNumber;
    if (phoneToSync) {
        await syncBannedNumber(phoneToSync, !isActive);
    }

    if (!isActive) {
        await FoodRefreshToken.deleteMany({ userId: updated._id });
    }

    return updated;
}

export async function updateRestaurantLocation(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodRestaurant.findById(id);
    if (!doc) return null;

    const source = (body.location && typeof body.location === 'object') ? body.location : body;
    const toStr = (v) => (v != null ? String(v).trim() : '');

    const coordinates = Array.isArray(source.coordinates) ? source.coordinates : [];
    const lngFromCoordinates = toFiniteNumber(coordinates[0]);
    const latFromCoordinates = toFiniteNumber(coordinates[1]);
    const latitude = toFiniteNumber(source.latitude ?? latFromCoordinates);
    const longitude = toFiniteNumber(source.longitude ?? lngFromCoordinates);

    const addressLine1 = toStr(source.addressLine1 || source.formattedAddress || source.address);
    const addressLine2 = toStr(source.addressLine2);
    const area = toStr(source.area);
    const city = toStr(source.city);
    const state = toStr(source.state);
    const pincode = toStr(source.pincode || source.zipCode || source.postalCode);
    const landmark = toStr(source.landmark);
    const formattedAddress = toStr(source.formattedAddress || source.address || addressLine1);

    if (!doc.location || typeof doc.location !== 'object') {
        doc.location = { type: 'Point' };
    }
    doc.location.type = 'Point';
    if (latitude !== null && longitude !== null) {
        doc.location.latitude = latitude;
        doc.location.longitude = longitude;
        doc.location.coordinates = [longitude, latitude];
    }
    doc.location.formattedAddress = formattedAddress;
    doc.location.address = toStr(source.address || formattedAddress);
    doc.location.addressLine1 = addressLine1;
    doc.location.addressLine2 = addressLine2;
    doc.location.area = area;
    doc.location.city = city;
    doc.location.state = state;
    doc.location.pincode = pincode;
    doc.location.landmark = landmark;

    // Keep flat fields in sync for legacy readers.
    doc.addressLine1 = addressLine1;
    doc.addressLine2 = addressLine2;
    doc.area = area;
    doc.city = city;
    doc.state = state;
    doc.pincode = pincode;
    doc.landmark = landmark;

    if (body.zoneId !== undefined) {
        const zoneId = String(body.zoneId || '').trim();
        if (!zoneId) {
            doc.zoneId = undefined;
        } else if (!mongoose.Types.ObjectId.isValid(zoneId)) {
            throw new ValidationError('Invalid zoneId');
        } else {
            doc.zoneId = new mongoose.Types.ObjectId(zoneId);
        }
    }

    await doc.save();
    return FoodRestaurant.findById(id).select('-__v').populate('zoneId', 'name zoneName serviceLocation isActive').lean();
}

// ----- Categories -----
export async function getCategories(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    // The admin list shows admin categories including disabled ones (so they can be re-enabled).
    // Legacy restaurant-owned categories are hidden unless asked for (includeInactive=true) or when
    // reviewing restaurant requests (approvalStatus filter).
    const includeInactive = ['true', '1'].includes(String(query.includeInactive ?? '').toLowerCase());
    if (!includeInactive && !query.approvalStatus) {
        filter.restaurantId = null;
    }
    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim();
        filter.$or = [{ name: { $regex: term, $options: 'i' } }];
    }
    // Optional zone filter for admin list.
    // - zoneId=global => only global categories (zoneId missing)
    // - zoneId=<ObjectId> => only categories bound to that zone
    if (query.zoneId && String(query.zoneId).trim()) {
        const zid = String(query.zoneId).trim();
        if (zid === 'global') {
            filter.$or = [...(filter.$or || []), { zoneId: { $exists: false } }, { zoneId: null }];
        } else if (mongoose.Types.ObjectId.isValid(zid)) {
            filter.zoneId = new mongoose.Types.ObjectId(zid);
        }
    }
    if (query.approvalStatus) {
        const approvalStatus = String(query.approvalStatus);
        if (approvalStatus === 'pending') {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'pending' },
                    { approvalStatus: { $exists: false }, isApproved: false }
                ]
            }];
        } else {
            filter.approvalStatus = approvalStatus;
        }
    } else if (query.isApproved !== undefined) {
        if (query.isApproved === true) {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'approved' },
                    { approvalStatus: { $exists: false }, isApproved: { $ne: false } }
                ]
            }];
        } else {
            filter.$and = [...(filter.$and || []), {
                $or: [
                    { approvalStatus: 'pending' },
                    { approvalStatus: { $exists: false }, isApproved: false }
                ]
            }];
        }
    }

    const [list, total] = await Promise.all([
        FoodCategory.find(filter)
            .populate('zoneId', 'name zoneName')
            .populate('parentId', 'name')
            .sort({ name: 1 })
            .collation({ locale: 'en', strength: 2 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodCategory.countDocuments(filter)
    ]);

    const statsById = await backfillLegacyCategoryWorkflow(list);
    const restaurantIds = Array.from(
        new Set(
            list
                .flatMap((category) => [category?.restaurantId, category?.createdByRestaurantId])
                .map((value) => (value ? String(value) : ''))
                .filter(Boolean)
        )
    );
    const restaurants = restaurantIds.length
        ? await FoodRestaurant.find({ _id: { $in: restaurantIds } })
            .select('restaurantName ownerName ownerPhone')
            .lean()
        : [];
    const restaurantMap = new Map(restaurants.map((restaurant) => [String(restaurant._id), restaurant]));

    const hydratedList = list.map((category) => ({
        ...category,
        restaurantId: category?.restaurantId ? restaurantMap.get(String(category.restaurantId)) || category.restaurantId : category.restaurantId,
        createdByRestaurantId: category?.createdByRestaurantId ? restaurantMap.get(String(category.createdByRestaurantId)) || category.createdByRestaurantId : category.createdByRestaurantId
    }));
    const categories = hydratedList.map((category) => serializeCategoryForResponse(category, { includeCounts: true, statsById }));

    return { categories, total, page, limit };
}

const escapeCategoryRegex = (s) => String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Same name (case-insensitive) is not allowed twice among admin categories when they share a zone
// or either one is global (no zone).
async function assertUniqueAdminCategoryName(name, zoneId, excludeId) {
    const filter = {
        name: { $regex: new RegExp(`^${escapeCategoryRegex(name)}$`, 'i') },
        restaurantId: { $exists: false }
    };
    if (excludeId) filter._id = { $ne: excludeId };
    if (zoneId) {
        filter.$or = [{ zoneId }, { zoneId: null }, { zoneId: { $exists: false } }];
    }
    const existing = await FoodCategory.findOne(filter).select('name').lean();
    if (existing) {
        throw new ValidationError(`A category named "${existing.name}" already exists`);
    }
}

// Resolves a requested parent category for an admin category. Returns an ObjectId, or null for "no parent".
// One level only: the parent must be a top-level admin category, and a category that already has
// subcategories cannot become a subcategory itself. Foods are never touched.
async function resolveCategoryParentId(rawParentId, selfId) {
    const raw = String(rawParentId ?? '').trim();
    if (!raw || raw === 'none' || raw === 'null') return null;
    if (!mongoose.Types.ObjectId.isValid(raw)) throw new ValidationError('Invalid parent category');
    if (selfId && String(selfId) === raw) throw new ValidationError('A category cannot be its own parent');

    const parent = await FoodCategory.findById(raw).select('parentId restaurantId').lean();
    if (!parent) throw new ValidationError('Parent category not found');
    if (parent.restaurantId) throw new ValidationError('Parent must be an admin category');
    if (parent.parentId) throw new ValidationError('Parent category is already a subcategory');

    if (selfId) {
        const childCount = await FoodCategory.countDocuments({ parentId: selfId });
        if (childCount > 0) {
            throw new ValidationError('This category has subcategories, so it cannot become a subcategory');
        }
    }
    return new mongoose.Types.ObjectId(raw);
}

import { readAvailabilityWindow } from '../../shared/foodAvailabilityWindow.js';

export async function createCategory(body) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new ValidationError('Category name is required');
    const parentId = await resolveCategoryParentId(body.parentId, null);

    {
        const zid = String(body.zoneId || '').trim();
        const zoneObjectId = zid && zid !== 'global' && mongoose.Types.ObjectId.isValid(zid)
            ? new mongoose.Types.ObjectId(zid)
            : null;
        await assertUniqueAdminCategoryName(name, zoneObjectId);
    }

    const doc = new FoodCategory({
        name,
        image: typeof body.image === 'string' ? body.image.trim() : '',
        type: typeof body.type === 'string' ? body.type.trim() : '',
        foodTypeScope: normalizeCategoryFoodTypeScope(body.foodTypeScope, 'Both'),
        parentId: parentId || undefined,
        zoneId:
            body.zoneId && String(body.zoneId).trim()
                ? (() => {
                    const zid = String(body.zoneId).trim();
                    if (zid === 'global') return undefined;
                    if (!mongoose.Types.ObjectId.isValid(zid)) throw new ValidationError('Invalid zoneId');
                    return new mongoose.Types.ObjectId(zid);
                })()
                : undefined,
        isActive: body.isActive !== false,
        sortOrder: Number.isFinite(Number(body.sortOrder)) ? Number(body.sortOrder) : 0,
        // Admin-created categories are globally available immediately.
        approvalStatus: 'approved',
        isApproved: true,
        approvedAt: new Date(),
        rejectionReason: '',
        restaurantId: undefined,
        createdByRestaurantId: undefined
    });
    await doc.save();
    return doc.toObject();
}

export async function approveCategory(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    doc.approvalStatus = 'approved';
    doc.isApproved = true;
    doc.approvedAt = new Date();
    doc.rejectedAt = undefined;
    doc.rejectionReason = '';
    await doc.save();
    return doc.toObject();
}

export async function rejectCategory(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;
    if (!doc.restaurantId && !doc.createdByRestaurantId) {
        throw new ValidationError('Only restaurant-created categories can be rejected');
    }

    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    doc.approvalStatus = 'rejected';
    doc.isApproved = false;
    doc.rejectionReason = String(reason || '').trim();
    doc.rejectedAt = new Date();
    doc.approvedAt = undefined;
    await doc.save();
    return doc.toObject();
}

export async function makeCategoryGlobal(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    if (!doc.restaurantId && !doc.createdByRestaurantId) {
        return doc.toObject();
    }
    if (String(doc.approvalStatus || '') !== 'approved' && doc.isApproved !== true) {
        throw new ValidationError('Only approved categories can be made global');
    }

    await assertUniqueAdminCategoryName(doc.name.trim(), null, doc._id);

    doc.createdByRestaurantId = doc.createdByRestaurantId || doc.restaurantId;
    doc.restaurantId = undefined;
    doc.zoneId = undefined;
    doc.approvalStatus = 'approved';
    doc.isApproved = true;
    doc.rejectionReason = '';
    doc.globalizedAt = new Date();
    doc.approvedAt = doc.approvedAt || new Date();
    await doc.save();
    return doc.toObject();
}

export async function updateCategory(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;

    const nextFoodTypeScope = body.foodTypeScope !== undefined
        ? normalizeCategoryFoodTypeScope(body.foodTypeScope, doc.foodTypeScope || 'Both')
        : normalizeCategoryFoodTypeScope(doc.foodTypeScope, 'Both');

    if (body.foodTypeScope !== undefined && nextFoodTypeScope !== 'Both') {
        const incompatibleFoods = await FoodItem.countDocuments({
            categoryId: doc._id,
            foodType: nextFoodTypeScope === 'Veg' ? 'Non-Veg' : 'Veg'
        });
        if (incompatibleFoods > 0) {
            throw new ValidationError(`This category already has ${incompatibleFoods} food item(s) outside the selected diet scope`);
        }
    }

    const previousName = String(doc.name || '').trim();
    const previousZone = doc.zoneId ? String(doc.zoneId) : '';
    if (body.name !== undefined) doc.name = String(body.name || '').trim();
    if (!doc.name) throw new ValidationError('Category name is required');
    if (body.image !== undefined) doc.image = String(body.image || '').trim();
    if (body.type !== undefined) doc.type = String(body.type || '').trim();
    if (body.foodTypeScope !== undefined) doc.foodTypeScope = nextFoodTypeScope;
    if (body.parentId !== undefined && !doc.restaurantId) {
        doc.parentId = (await resolveCategoryParentId(body.parentId, doc._id)) || undefined;
    }
    if (!doc.restaurantId && !doc.createdByRestaurantId && (body.name !== undefined || body.zoneId !== undefined)) {
        let nextZone = doc.zoneId || null;
        if (body.zoneId !== undefined) {
            const raw = String(body.zoneId || '').trim();
            nextZone = raw && raw !== 'global' && mongoose.Types.ObjectId.isValid(raw)
                ? new mongoose.Types.ObjectId(raw)
                : null;
        }
        // Only re-validate when the name or zone actually changed, so editing image/status/diet
        // of an existing category is never blocked by the duplicate check.
        const nameChanged = doc.name.toLowerCase() !== previousName.toLowerCase();
        const zoneChanged = (nextZone ? String(nextZone) : '') !== previousZone;
        if (nameChanged || zoneChanged) {
            await assertUniqueAdminCategoryName(doc.name, nextZone, doc._id);
        }
    }
    if (!doc.restaurantId && doc.createdByRestaurantId) {
        doc.zoneId = undefined;
    } else if (body.zoneId !== undefined) {
        const raw = String(body.zoneId || '').trim();
        if (!raw || raw === 'global') {
            doc.zoneId = undefined;
        } else {
            if (!mongoose.Types.ObjectId.isValid(raw)) throw new ValidationError('Invalid zoneId');
            doc.zoneId = new mongoose.Types.ObjectId(raw);
        }
    }
    if (body.isActive !== undefined) doc.isActive = body.isActive !== false;
    if (body.sortOrder !== undefined) doc.sortOrder = Number(body.sortOrder) || 0;
    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    await doc.save();
    return doc.toObject();
}

export async function deleteCategory(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const inUse = await FoodItem.countDocuments({ categoryId: id });
    if (inUse > 0) {
        throw new ValidationError('Cannot delete category while it has items');
    }
    if (await FoodCategory.countDocuments({ parentId: id }) > 0) {
        throw new ValidationError('Cannot delete category while it has subcategories');
    }
    const deleted = await FoodCategory.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleCategoryStatus(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodCategory.findById(id);
    if (!doc) return null;
    doc.isActive = !doc.isActive;
    if (!doc.createdByRestaurantId && doc.restaurantId) {
        doc.createdByRestaurantId = doc.restaurantId;
    }
    await doc.save();
    return doc.toObject();
}

// ----- Restaurant Add-ons approval (admin) -----
export async function getRestaurantAddonsAdmin(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = { isDeleted: { $ne: true } };

    const approvalStatus = String(query.approvalStatus || '').trim();
    if (approvalStatus && ['pending', 'approved', 'rejected'].includes(approvalStatus)) {
        filter.approvalStatus = approvalStatus;
    }

    if (query.restaurantId && mongoose.Types.ObjectId.isValid(String(query.restaurantId))) {
        filter.restaurantId = new mongoose.Types.ObjectId(String(query.restaurantId));
    }

    if (query.search && String(query.search).trim()) {
        const raw = String(query.search).trim().slice(0, 80);
        const term = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const matchingRestaurantIds = await FoodRestaurant.find({
            restaurantName: { $regex: term, $options: 'i' }
        })
            .select('_id')
            .lean();

        filter.$or = [
            { 'draft.name': { $regex: term, $options: 'i' } },
            { restaurantId: { $in: matchingRestaurantIds.map((restaurant) => restaurant._id) } }
        ];
    }

    const [list, total] = await Promise.all([
        FoodAddon.find(filter)
            .sort({ requestedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate({
                path: 'restaurantId',
                select: 'restaurantName ownerName ownerPhone zoneId',
                populate: { path: 'zoneId', select: 'name zoneName' }
            })
            .lean(),
        FoodAddon.countDocuments(filter)
    ]);

    const addons = list.map((a) => ({
        id: a._id,
        _id: a._id,
        restaurantId: a.restaurantId?._id ? String(a.restaurantId._id) : String(a.restaurantId),
        restaurant: a.restaurantId?._id
            ? {
                _id: a.restaurantId._id,
                name: a.restaurantId.restaurantName || '',
                ownerName: a.restaurantId.ownerName || '',
                ownerPhone: a.restaurantId.ownerPhone || '',
                zoneId: a.restaurantId.zoneId?._id ? String(a.restaurantId.zoneId._id) : '',
                zoneName: a.restaurantId.zoneId?.name || a.restaurantId.zoneId?.zoneName || ''
            }
            : null,
        approvalStatus: a.approvalStatus || 'pending',
        rejectionReason: a.rejectionReason || '',
        requestedAt: a.requestedAt,
        approvedAt: a.approvedAt,
        rejectedAt: a.rejectedAt,
        isAvailable: a.isAvailable !== false,
        draft: a.draft || null,
        published: a.published || null,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt
    }));

    return { addons, total, page, limit };
}

export async function updateRestaurantAddonAdmin(addonId, body) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));

    const addon = await FoodAddon.findOne({ _id, isDeleted: { $ne: true } });
    if (!addon) return null;

    const updatePayload = {};
    if (body.name !== undefined) updatePayload.name = String(body.name || '').trim();
    if (body.description !== undefined) updatePayload.description = String(body.description || '').trim();
    if (body.price !== undefined) {
        const p = Number(body.price);
        if (!Number.isFinite(p) || p < 0) throw new ValidationError('Price must be a valid positive number');
        updatePayload.price = p;
    }
    if (body.image !== undefined) updatePayload.image = String(body.image || '').trim();
    if (body.images !== undefined && Array.isArray(body.images)) {
        updatePayload.images = body.images.map(img => typeof img === 'string' ? img : img?.url).filter(Boolean);
    } else if (updatePayload.image) {
        updatePayload.images = [updatePayload.image];
    }

    // Update draft fields
    if (addon.draft) {
        Object.assign(addon.draft, updatePayload);
    } else {
        addon.draft = updatePayload;
    }

    // If already approved, update published state as well
    if (addon.approvalStatus === 'approved') {
        if (addon.published) {
            Object.assign(addon.published, updatePayload);
        } else {
            addon.published = updatePayload;
        }
    }

    if (body.isAvailable !== undefined) {
        addon.isAvailable = body.isAvailable === true;
    }

    await addon.save();
    return addon.toObject();
}

export async function approveRestaurantAddon(addonId) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));

    // Use update pipeline to copy draft -> published atomically.
    const updated = await FoodAddon.findOneAndUpdate(
        { _id, isDeleted: { $ne: true } },
        [
            {
                $set: {
                    published: '$draft',
                    approvalStatus: 'approved',
                    approvedAt: '$$NOW',
                    rejectedAt: null,
                    rejectionReason: ''
                }
            }
        ],
        { new: true }
    ).lean();

    if (updated?.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated.restaurantId }],
                {
                    title: 'Addon Approved! âœ…',
                    body: `Your addon "${updated.published?.name || 'New Addon'}" has been approved and is now live.`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'addon_approved',
                        addonId: String(updated._id),
                        restaurantId: String(updated.restaurantId)
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send addon approval notification:', e);
        }
    }

    return updated || null;
}

export async function rejectRestaurantAddon(addonId, reason) {
    if (!addonId || !mongoose.Types.ObjectId.isValid(String(addonId))) return null;
    const _id = new mongoose.Types.ObjectId(String(addonId));
    const rejectionReason = String(reason || '').trim();
    if (!rejectionReason) {
        throw new ValidationError('Rejection reason is required');
    }
    const updated = await FoodAddon.findOneAndUpdate(
        { _id, isDeleted: { $ne: true } },
        {
            $set: {
                approvalStatus: 'rejected',
                rejectionReason,
                rejectedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (updated?.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated.restaurantId }],
                {
                    title: 'Addon Rejected ❌',
                    body: `Your addon request for "${updated.draft?.name || 'New Addon'}" was rejected. Reason: ${rejectionReason}`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'addon_rejected',
                        addonId: String(updated._id),
                        restaurantId: String(updated.restaurantId),
                        reason: rejectionReason
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send addon rejection notification:', e);
        }
    }

    return updated || null;
}

// ----- Foods (separate collection) -----
export async function getFoods(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const filter = {};

    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = query.restaurantId;
    }
    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim();
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { categoryName: { $regex: term, $options: 'i' } }
        ];
    }
    if (query.approvalStatus && ['pending', 'approved', 'rejected'].includes(String(query.approvalStatus))) {
        filter.approvalStatus = String(query.approvalStatus);
    }

    const [list, total] = await Promise.all([
        FoodItem.find(filter)
            .sort({ name: 1 })
            .collation({ locale: 'en', strength: 2 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodItem.countDocuments(filter)
    ]);

    const restaurantIds = Array.from(new Set(list.map((f) => String(f.restaurantId)).filter(Boolean)));
    const restaurants = restaurantIds.length
        ? await FoodRestaurant.find({ _id: { $in: restaurantIds } }).select('restaurantName').lean()
        : [];
    const restaurantMap = new Map(restaurants.map((r) => [String(r._id), r.restaurantName]));

    // Parent category name for items filed under a subcategory (customer category matching).
    const foodCategoryIds = Array.from(new Set(list.map((f) => (f.categoryId ? String(f.categoryId) : '')).filter(Boolean)));
    const foodCategoryDocs = foodCategoryIds.length
        ? await FoodCategory.find({ _id: { $in: foodCategoryIds }, parentId: { $exists: true, $ne: null } }).select('parentId').lean()
        : [];
    const foodParentDocs = foodCategoryDocs.length
        ? await FoodCategory.find({ _id: { $in: foodCategoryDocs.map((c) => c.parentId) } }).select('name').lean()
        : [];
    const foodParentNameById = new Map(foodParentDocs.map((p) => [String(p._id), String(p.name || '').trim()]));
    const parentNameByCategoryId = new Map(
        foodCategoryDocs.map((c) => [String(c._id), foodParentNameById.get(String(c.parentId)) || ''])
    );

    const foods = list.map((f) => ({
        id: f._id,
        _id: f._id,
        restaurantId: f.restaurantId,
        restaurantName: restaurantMap.get(String(f.restaurantId)) || 'Unknown Restaurant',
        categoryId: f.categoryId || null,
        categoryName: f.categoryName || '',
        parentCategoryName: f.categoryId ? parentNameByCategoryId.get(String(f.categoryId)) || '' : '',
        name: f.name,
        description: f.description || '',
        basePrice: f.price,
        price: f.price !== undefined && f.price !== null && Number(f.price) >= 0 ? f.price : getFoodDisplayPrice(f),
        variants: serializeFoodVariants(f.variants),
        variations: serializeFoodVariants(f.variants),
        image: f.image || '',
        foodType: f.foodType || 'Non-Veg',
        isAvailable: f.isAvailable !== false,
        preparationTime: f.preparationTime || '',
        availableFrom: f.availableFrom || '',
        availableTo: f.availableTo || '',
        approvalStatus: f.approvalStatus || 'approved',
        createdAt: f.createdAt,
        updatedAt: f.updatedAt
    }));

    return { foods, total, page, limit };
}

const resolveAdminFoodCategory = async ({ categoryId, categoryName, foodType, pureVegRestaurant }) => {
    let resolvedCategoryId = null;
    let resolvedCategoryName = typeof categoryName === 'string' ? categoryName.trim() : '';
    let categoryDoc = null;

    if (categoryId && mongoose.Types.ObjectId.isValid(categoryId)) {
        categoryDoc = await FoodCategory.findById(categoryId)
            .select('name foodTypeScope')
            .lean();
        if (categoryDoc?._id) {
            resolvedCategoryId = categoryDoc._id;
            resolvedCategoryName = categoryDoc.name || resolvedCategoryName;
        }
    } else if (categoryId && typeof categoryId === 'string' && !resolvedCategoryName) {
        resolvedCategoryName = categoryId.trim();
    }

    if (!resolvedCategoryName) {
        throw new ValidationError('Category is required');
    }

    if (categoryDoc?.foodTypeScope) {
        if (pureVegRestaurant && String(categoryDoc.foodTypeScope || '') === 'Non-Veg') {
            throw new ValidationError('Pure veg restaurants cannot use Non-Veg categories');
        }
        if (!categoryAllowsFoodType(categoryDoc.foodTypeScope, foodType)) {
            throw new ValidationError(`This ${categoryDoc.foodTypeScope} category cannot accept ${foodType} food`);
        }
    }

    return {
        categoryId: resolvedCategoryId,
        categoryName: resolvedCategoryName
    };
};

const getAdminFoodCreatePricing = (body = {}) => {
    const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
    const sentPrice = Number(body.price);

    if (Number.isFinite(sentPrice) && sentPrice >= 0) {
        return {
            price: sentPrice,
            variants
        };
    }

    if (variants.length > 0) {
        return {
            price: getFoodDisplayPrice({ variants }),
            variants
        };
    }

    if (!Number.isFinite(sentPrice) || sentPrice <= 0) throw new ValidationError('Price must be greater than 0');
    return {
        price: sentPrice,
        variants: []
    };
};

const getAdminFoodUpdatedPricing = (existing = {}, body = {}) => {
    const variantsTouched = body.variants !== undefined || body.variations !== undefined;
    const update = {};

    if (variantsTouched) {
        const variants = normalizeFoodVariantsInput(extractRawFoodVariants(body));
        update.variants = variants;
    }

    if (body.price !== undefined) {
        const price = Number(body.price);
        if (!Number.isFinite(price) || price < 0) {
            throw new ValidationError('Price must be a valid non-negative number');
        }
        update.price = price;
    } else if (variantsTouched && update.variants.length > 0 && (existing.price === undefined || existing.price === null)) {
        update.price = getFoodDisplayPrice({ variants: update.variants });
    }

    return update;
};

export async function createFood(body) {
    const restaurantId = body.restaurantId;
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(restaurantId)) {
        throw new ValidationError('Valid restaurantId is required');
    }
    const restaurant = await FoodRestaurant.findById(restaurantId)
        .select('pureVegRestaurant')
        .lean();
    if (!restaurant?._id) {
        throw new ValidationError('Restaurant not found');
    }
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw new ValidationError('Food name is required');
    const foodType = body.foodType === 'Veg' ? 'Veg' : 'Non-Veg';
    if (restaurant.pureVegRestaurant === true && foodType !== 'Veg') {
        throw new ValidationError('Pure veg restaurants can only use veg foods');
    }
    const { price, variants } = getAdminFoodCreatePricing(body);

    let categoryName = typeof body.categoryName === 'string' ? body.categoryName.trim() : '';
    if (!categoryName && typeof body.category === 'string') categoryName = body.category.trim();
    const { categoryId, categoryName: resolvedCategoryName } = await resolveAdminFoodCategory({
        categoryId: body.categoryId,
        categoryName,
        foodType,
        pureVegRestaurant: restaurant.pureVegRestaurant === true
    });

    const finalPrice = Number.isFinite(price) && price >= 0
        ? price
        : (variants.length > 0 ? Number(variants[0].price || 0) : 0);

    const doc = new FoodItem({
        restaurantId,
        categoryId,
        categoryName: resolvedCategoryName,
        name,
        description: typeof body.description === 'string' ? body.description.trim() : '',
        price: finalPrice,
        variants,
        image: typeof body.image === 'string' ? body.image.trim() : '',
        foodType,
        isAvailable: body.isAvailable !== false,
        preparationTime: typeof body.preparationTime === 'string' ? body.preparationTime.trim() : '',
        ...(readAvailabilityWindow(body) || {}),
        approvalStatus: 'approved'
    });
    await doc.save();
    return doc.toObject();
}

export async function updateFood(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodItem.findById(id);
    if (!doc) return null;
    const restaurant = await FoodRestaurant.findById(doc.restaurantId)
        .select('pureVegRestaurant')
        .lean();
    if (!restaurant?._id) {
        throw new ValidationError('Restaurant not found');
    }
    if (body.name !== undefined) doc.name = String(body.name || '').trim();
    if (body.description !== undefined) doc.description = String(body.description || '').trim();
    const targetFoodType = body.foodType !== undefined ? (body.foodType === 'Veg' ? 'Veg' : 'Non-Veg') : (doc.foodType === 'Veg' ? 'Veg' : 'Non-Veg');
    if (restaurant.pureVegRestaurant === true && targetFoodType !== 'Veg') {
        throw new ValidationError('Pure veg restaurants can only use veg foods');
    }
    const pricingUpdate = getAdminFoodUpdatedPricing(doc.toObject(), body);
    if (pricingUpdate.price !== undefined) doc.price = pricingUpdate.price;
    if (pricingUpdate.variants !== undefined) doc.variants = pricingUpdate.variants;
    if (body.image !== undefined) doc.image = String(body.image || '').trim();
    if (body.foodType !== undefined) doc.foodType = targetFoodType;
    if (body.isAvailable !== undefined) doc.isAvailable = body.isAvailable !== false;
    if (body.preparationTime !== undefined) doc.preparationTime = String(body.preparationTime || '').trim();
    Object.assign(doc, readAvailabilityWindow(body) || {});
    if (body.categoryId !== undefined || body.categoryName !== undefined || body.category !== undefined || body.foodType !== undefined) {
        const nextCategoryName = body.categoryName !== undefined
            ? String(body.categoryName || '').trim()
            : (body.category !== undefined ? String(body.category || '').trim() : doc.categoryName);
        const { categoryId, categoryName } = await resolveAdminFoodCategory({
            categoryId: body.categoryId !== undefined ? body.categoryId : doc.categoryId,
            categoryName: nextCategoryName,
            foodType: targetFoodType,
            pureVegRestaurant: restaurant.pureVegRestaurant === true
        });
        doc.categoryId = categoryId;
        doc.categoryName = categoryName;
    }
    await doc.save();
    return doc.toObject();
}

export async function deleteFood(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodItem.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

/** Admin creates a restaurant (JSON body with image URLs already uploaded). Single API. */
export async function createRestaurantByAdmin(body) {
    const loc = body.location || {};
    const toStr = (v) => (v != null && v !== undefined ? String(v).trim() : '');
    const toUrl = (v) => (v && (typeof v === 'string' ? v : v.url)) ? (typeof v === 'string' ? v : v.url) : undefined;
    const coordinates = Array.isArray(loc.coordinates) ? loc.coordinates : [];
    const lngFromCoordinates = toFiniteNumber(coordinates[0]);
    const latFromCoordinates = toFiniteNumber(coordinates[1]);
    const latitude = toFiniteNumber(loc.latitude ?? latFromCoordinates);
    const longitude = toFiniteNumber(loc.longitude ?? lngFromCoordinates);
    const menuUrls = Array.isArray(body.menuImages)
        ? body.menuImages.map((m) => toUrl(m)).filter(Boolean)
        : [];

    const normalizedOpeningTime = normalizeRestaurantTime(body.openingTime) || '09:00';
    const normalizedClosingTime = normalizeRestaurantTime(body.closingTime) || '22:00';
    validateOpeningClosingTimes(normalizedOpeningTime, normalizedClosingTime);

    const doc = {
        restaurantName: toStr(body.restaurantName) || toStr(body.name),
        ownerName: toStr(body.ownerName),
        ownerEmail: toStr(body.ownerEmail),
        ownerPhone: toStr(body.ownerPhone),
        primaryContactNumber: toStr(body.primaryContactNumber) || toStr(body.ownerPhone),
        pureVegRestaurant: body.pureVegRestaurant !== undefined
            ? parseBooleanLike(body.pureVegRestaurant, 'pureVegRestaurant')
            : false,
        addressLine1: toStr(loc.addressLine1),
        addressLine2: toStr(loc.addressLine2),
        area: toStr(loc.area),
        city: toStr(loc.city),
        state: toStr(loc.state),
        pincode: toStr(loc.pincode),
        landmark: toStr(loc.landmark),
        cuisines: Array.isArray(body.cuisines) ? body.cuisines : [],
        openingTime: normalizedOpeningTime,
        closingTime: normalizedClosingTime,
        openDays: Array.isArray(body.openDays) ? body.openDays : [],
        panNumber: toStr(body.panNumber),
        nameOnPan: toStr(body.nameOnPan),
        gstRegistered: Boolean(body.gstRegistered),
        gstNumber: toStr(body.gstNumber),
        gstLegalName: toStr(body.gstLegalName),
        gstAddress: toStr(body.gstAddress),
        fssaiNumber: toStr(body.fssaiNumber),
        fssaiExpiry: body.fssaiExpiry ? new Date(body.fssaiExpiry) : undefined,
        accountNumber: toStr(body.accountNumber),
        ifscCode: toStr(body.ifscCode),
        accountHolderName: toStr(body.accountHolderName),
        accountType: toStr(body.accountType),
        menuImages: menuUrls,
        profileImage: toUrl(body.profileImage),
        panImage: toUrl(body.panImage),
        gstImage: toUrl(body.gstImage),
        fssaiImage: toUrl(body.fssaiImage),
        estimatedDeliveryTime: toStr(body.estimatedDeliveryTime),
        featuredDish: toStr(body.featuredDish),
        featuredPrice: typeof body.featuredPrice === 'number' ? body.featuredPrice : (parseFloat(body.featuredPrice) || undefined),
        offer: toStr(body.offer),
        diningSettings: body.diningSettings && typeof body.diningSettings === 'object'
            ? {
                isEnabled: Boolean(body.diningSettings.isEnabled),
                maxGuests: Math.max(1, parseInt(body.diningSettings.maxGuests, 10) || 6),
                diningType: toStr(body.diningSettings.diningType) || 'family-dining'
            }
            : undefined,
        status: 'approved',
        approvedAt: new Date(),
        adminCommission: 10,
        adminCommissionType: 'percent'
    };

    if (body.zoneId !== undefined) {
        const zoneId = String(body.zoneId || '').trim();
        if (!zoneId) {
            doc.zoneId = undefined;
        } else if (!mongoose.Types.ObjectId.isValid(zoneId)) {
            throw new ValidationError('Invalid zoneId');
        } else {
            doc.zoneId = new mongoose.Types.ObjectId(zoneId);
        }
    }

    if (latitude !== null && longitude !== null) {
        doc.location = {
            type: 'Point',
            coordinates: [longitude, latitude],
            latitude,
            longitude,
            formattedAddress: toStr(loc.formattedAddress || loc.address || loc.addressLine1),
            address: toStr(loc.address || loc.formattedAddress || loc.addressLine1),
            addressLine1: toStr(loc.addressLine1 || loc.formattedAddress || loc.address),
            addressLine2: toStr(loc.addressLine2),
            area: toStr(loc.area),
            city: toStr(loc.city),
            state: toStr(loc.state),
            pincode: toStr(loc.pincode || loc.zipCode || loc.postalCode),
            landmark: toStr(loc.landmark),
        };
    }

    if (!doc.restaurantName || !doc.ownerName) {
        throw new ValidationError('Restaurant name and owner name are required');
    }
    if (!doc.ownerPhone && !doc.primaryContactNumber) {
        throw new ValidationError('Owner phone or primary contact number is required');
    }

    await assertRestaurantPhoneAvailable(doc.ownerPhone || doc.primaryContactNumber);
    if (doc.ownerPhone && doc.primaryContactNumber && doc.primaryContactNumber !== doc.ownerPhone) {
        await assertRestaurantPhoneAvailable(doc.primaryContactNumber);
    }
    const restaurant = await FoodRestaurant.create(doc);
    return restaurant.toObject();
}

export async function approveRestaurant(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodRestaurant.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'approved',
                isActive: true,
                approvedAt: new Date(),
                rejectedAt: undefined,
                rejectionReason: undefined,
                adminCommission: 10,
                adminCommissionType: 'percent'
            },
            $unset: { reVerification: "" }
        },
        { new: true, runValidators: false }
    ).lean();

    if (updated) {
        try {
            const { invalidateCache } = await import('../../../../middleware/cache.js');
            await invalidateCache('restaurants:*');
            await invalidateCache('restaurant_detail:*');
            const { invalidateLandingSettingsCache } = await import('../../landing/controllers/publicLanding.controller.js');
            invalidateLandingSettingsCache();
        } catch (e) {
            console.error('Failed to invalidate cache after restaurant approval:', e);
        }

        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated._id }],
                {
                    title: 'Congratulations! 🎉',
                    body: `Your restaurant account "${updated.restaurantName}" has been verified. You can now start receiving orders!`,
                    image: updated.profileImage || 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'restaurant_approved',
                        restaurantId: String(updated._id)
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send restaurant approval notification:', e);
        }
    }
    return updated;
}

export async function rejectRestaurant(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodRestaurant.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'rejected',
                rejectedAt: new Date(),
                rejectionReason: typeof reason === 'string' ? reason.trim() : undefined,
                approvedAt: null
            },
            $unset: { reVerification: "" }
        },
        { new: true, runValidators: false }
    ).lean();

    if (updated) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: updated._id }],
                {
                    title: 'Update on Registration 📋',
                    body: `Your restaurant registration for "${updated.restaurantName}" has been rejected. Reason: ${reason || 'Incomplete documents'}.`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'restaurant_rejected',
                        restaurantId: String(updated._id),
                        reason: reason || ''
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send restaurant rejection notification:', e);
        }
    }
    return updated;
}

// ----- Offers & Coupons -----
export async function getAllOffers(_query = {}) {
    const list = await FoodOffer.find({})
        .sort({ createdAt: -1 })
        .populate({ path: 'restaurantId', select: 'restaurantName' })
        .lean();

    // 1. Fetch usage counts from FoodOfferUsage by offerId
    const offerUsageByIdMap = new Map();
    try {
        const allUsages = await FoodOfferUsage.find({}).lean();
        (allUsages || []).forEach(u => {
            if (u.offerId) {
                const key = String(u.offerId);
                offerUsageByIdMap.set(key, (offerUsageByIdMap.get(key) || 0) + Number(u.count || 1));
            }
        });
    } catch {
        // Fallback gracefully
    }

    // 2. Scan all orders with coupon applied or discount > 0 from FoodOrder
    const usageByCodeMap = new Map();
    try {
        const couponOrders = await FoodOrder.find({
            $or: [
                { "pricing.couponCode": { $exists: true, $nin: [null, ""] } },
                { "pricing.appliedCoupon.code": { $exists: true, $nin: [null, ""] } },
                { "appliedCoupon.code": { $exists: true, $nin: [null, ""] } },
                { "couponCode": { $exists: true, $nin: [null, ""] } },
                { "pricing.couponDiscount": { $gt: 0 } },
                { "pricing.discount": { $gt: 0 } },
                { "couponDiscount": { $gt: 0 } }
            ]
        }).select("pricing appliedCoupon couponCode couponDiscount").lean();

        (couponOrders || []).forEach(ord => {
            const code = (
                ord.pricing?.couponCode ||
                ord.pricing?.appliedCoupon?.code ||
                ord.appliedCoupon?.code ||
                ord.couponCode ||
                ""
            ).trim().toUpperCase();

            if (code) {
                usageByCodeMap.set(code, (usageByCodeMap.get(code) || 0) + 1);
            }
        });
    } catch {
        // Fallback gracefully
    }

    const offers = list.map((o, index) => {
        const now = Date.now();
        const startTs = o.startDate ? new Date(o.startDate).getTime() : null;
        const endTs = o.endDate ? new Date(o.endDate).getTime() : null;

        const isScheduled = Boolean(startTs && now < startTs);
        const isExpired = Boolean(endTs && now >= endTs);

        const restaurantName =
            o.restaurantScope === 'selected'
                ? (o.restaurantId?.restaurantName || 'Selected Restaurant')
                : 'All Restaurants';

        const discountPercentage = o.discountType === 'percentage' ? Number(o.discountValue) : 0;
        const originalPrice = o.discountType === 'flat-price' ? Number(o.discountValue) : 0;
        const discountedPrice = 0;

        let status = isExpired ? 'inactive' : (o.status || 'active');
        if (status === 'active' && isScheduled) {
            status = 'scheduled';
        }

        const offerIdStr = String(o._id);
        const codeUpper = String(o.couponCode || "").trim().toUpperCase();
        const usageFromOfferUsage = offerUsageByIdMap.get(offerIdStr) || 0;
        const usageFromOrders = usageByCodeMap.get(codeUpper) || 0;

        const totalUsedCount = Math.max(
            Number(o.usedCount || 0),
            usageFromOfferUsage,
            usageFromOrders
        );

        return {
            sl: index + 1,
            offerId: String(o._id),
            dishId: 'all',
            restaurantName,
            dishName: 'All Items',
            couponCode: o.couponCode,
            customerGroup: o.customerScope === 'first-time' ? 'new' : 'all',
            discountType: o.discountType,
            discountPercentage,
            originalPrice,
            discountedPrice,
            status,
            showInCart: o.showInCart !== false,
            endDate: o.endDate || null,
            // Additional info for admin UI (backward compatible)
            minOrderValue: o.minOrderValue ?? 0,
            maxDiscount: o.maxDiscount ?? null,
            usageLimit: o.usageLimit ?? null,
            usedCount: totalUsedCount,
            restaurantScope: o.restaurantScope,
            discountValue: o.discountValue,
            customerScope: o.customerScope,
            perUserLimit: o.perUserLimit ?? null,
            startDate: o.startDate || null,
            isFirstOrderOnly: Boolean(o.isFirstOrderOnly),
            rawStatus: o.status || 'active'
        };
    });

    return { offers };
}

export async function createAdminOffer(body) {
    const existing = await FoodOffer.findOne({ couponCode: body.couponCode }).lean();
    if (existing) {
        throw new ValidationError('Coupon code already exists');
    }

    const doc = await FoodOffer.create({
        couponCode: body.couponCode,
        discountType: body.discountType,
        discountValue: body.discountValue,
        customerScope: body.customerScope,
        restaurantScope: body.restaurantScope,
        restaurantId: body.restaurantScope === 'selected' ? body.restaurantId : undefined,
        minOrderValue: body.minOrderValue ?? 0,
        maxDiscount: body.maxDiscount ?? null,
        usageLimit: body.usageLimit ?? null,
        perUserLimit: body.perUserLimit ?? null,
        startDate: body.startDate,
        isFirstOrderOnly: body.isFirstOrderOnly ?? false,
        endDate: body.endDate,
        status: body.endDate && new Date(body.endDate).getTime() <= Date.now() ? 'inactive' : 'active',
        showInCart: true
    });

    if (doc.restaurantScope === 'selected' && doc.restaurantId) {
        try {
            const { notifyOwnersSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnersSafely(
                [{ ownerType: 'RESTAURANT', ownerId: doc.restaurantId }],
                {
                    title: 'New Campaign Invitation! 📢',
                    body: `You have been invited to join a new campaign: "${doc.couponCode}". Check it out now!`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'campaign_invitation',
                        offerId: String(doc._id),
                        couponCode: doc.couponCode
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send campaign invitation notification:', e);
        }
    }

    return doc.toObject();
}

export async function updateAdminOfferCartVisibility(offerId, itemId, showInCart) {
    if (!offerId || !mongoose.Types.ObjectId.isValid(offerId)) return null;
    if (!itemId) return null;
    const updated = await FoodOffer.findByIdAndUpdate(
        offerId,
        { $set: { showInCart: Boolean(showInCart) } },
        { new: true }
    ).lean();
    return updated;
}

export async function updateAdminOffer(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const existing = await FoodOffer.findById(id).lean();
    if (!existing) return null;

    const $set = {};
    const editable = ['discountValue', 'customerScope', 'minOrderValue', 'maxDiscount', 'usageLimit', 'perUserLimit', 'isFirstOrderOnly', 'status'];
    for (const key of editable) {
        if (body[key] !== undefined) $set[key] = body[key];
    }
    if (body.minOrderValue === null) $set.minOrderValue = 0;
    if (existing.discountType === 'flat-price') delete $set.maxDiscount;
    if (existing.discountType === 'percentage' && body.maxDiscount === null) {
        throw new ValidationError('maxDiscount is required for percentage coupons');
    }

    const $unset = {};
    for (const key of ['startDate', 'endDate']) {
        if (body[key] === null) $unset[key] = '';
        else if (body[key] !== undefined) $set[key] = body[key];
    }

    if (body.expireNow) {
        $set.endDate = new Date();
        $set.status = 'inactive';
        delete $unset.endDate;
    } else if (body.status === undefined) {
        // Re-derive status when only the expiry date changed, but never re-activate a paused coupon.
        const nextEnd = body.endDate === undefined ? existing.endDate : body.endDate;
        const expired = Boolean(nextEnd && new Date(nextEnd).getTime() <= Date.now());
        if (expired) $set.status = 'inactive';
        else if (body.endDate !== undefined && existing.status === 'inactive') $set.status = 'active';
    }

    const update = {};
    if (Object.keys($set).length) update.$set = $set;
    if (Object.keys($unset).length) update.$unset = $unset;
    if (!Object.keys(update).length) return existing;

    return FoodOffer.findByIdAndUpdate(id, update, { new: true, runValidators: true }).lean();
}

export async function deleteAdminOffer(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodOffer.findByIdAndDelete(id).lean();
    if (!deleted) return null;
    await FoodOfferUsage.deleteMany({ offerId: new mongoose.Types.ObjectId(id) });
    return { id };
}

export async function expireExpiredOffers() {
    const now = new Date();
    await FoodOffer.updateMany(
        { status: 'active', endDate: { $lte: now } },
        { $set: { status: 'inactive' } }
    );
}
// ----- Delivery join requests -----
export async function getDeliveryJoinRequests(query) {
    const { status = 'pending', page = 1, limit = 1000, search, zone, vehicleType } = query;
    const filter = {};
    if (status === 'pending') filter.status = 'pending';
    else if (status === 'denied' || status === 'rejected') filter.status = 'rejected';
    else filter.status = status;

    const andParts = [];
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        andParts.push({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } },
                { email: { $regex: term, $options: 'i' } }
            ]
        });
    }

    // We will do zone filtering in memory since we need to match against polygon zones
    // but we can still apply other filters in DB
    if (andParts.length) filter.$and = andParts;
    if (vehicleType && vehicleType.trim()) {
        filter.vehicleType = { $regex: vehicleType.trim(), $options: 'i' };
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const list = await FoodDeliveryPartner.find(filter)
        .sort({ createdAt: -1 })
        .lean();

    // Fetch all active zones for detection
    const zones = await FoodZone.find({ isActive: true }).lean();

    let requests = list.map((doc) => {
        const detectedZone = detectZoneFromPartner(doc, zones);

        return {
            ...doc,
            detectedZoneName: detectedZone || doc.city || doc.state || 'N/A'
        };
    });

    // Apply zone filter if present
    if (zone && zone.trim()) {
        const zTerm = zone.trim().toLowerCase();
        requests = requests.filter(r => r.detectedZoneName.toLowerCase().includes(zTerm));
    }

    // Pagination
    const totalCount = requests.length;
    const paginatedRequests = requests.slice(skip, skip + limitNum).map((doc, index) => ({
        _id: doc._id,
        sl: skip + index + 1,
        name: doc.name || '',
        email: doc.email || '',
        phone: doc.phone ? doc.phone.split('-vc')[0] : '',
        city: doc.city || '',
        zone: doc.detectedZoneName,
        vehicleType: doc.vehicleType || '',
        status: doc.status === 'rejected' ? 'denied' : doc.status,
        rejectionReason: doc.rejectionReason || undefined,
        profilePhoto: doc.profilePhoto || null,
        profileImage: doc.profilePhoto ? { url: doc.profilePhoto } : null,
        requestType: doc.requestType || 'JOINING',
        vehicleName: doc.vehicleName || '',
        deliveryPartnerId: doc.deliveryPartnerId || null
    }));

    return { requests: paginatedRequests, total: totalCount };
}

export function getDeliveryWalletsStub() {
    return {
        wallets: [],
        pagination: { page: 1, limit: 100, total: 0, pages: 0 }
    };
}

// ----- Support tickets -----
export async function getSupportTicketStats() {
    const [open, inProgress, resolved, closed] = await Promise.all([
        DeliverySupportTicket.countDocuments({ status: 'open' }),
        DeliverySupportTicket.countDocuments({ status: 'in_progress' }),
        DeliverySupportTicket.countDocuments({ status: 'resolved' }),
        DeliverySupportTicket.countDocuments({ status: 'closed' })
    ]);
    return {
        total: open + inProgress + resolved + closed,
        open,
        inProgress,
        resolved,
        closed
    };
}

export async function getDeliverySupportTickets(query = {}) {
    const { status, priority, search, page = 1, limit = 100 } = query;
    const filter = {};
    if (status && String(status).trim()) filter.status = String(status).trim();
    if (priority && String(priority).trim()) filter.priority = String(priority).trim();
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        filter.$or = [
            { subject: { $regex: term, $options: 'i' } },
            { description: { $regex: term, $options: 'i' } },
            { ticketId: { $regex: term, $options: 'i' } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(500, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(500, Number(limit) || 100));

    const [list, total] = await Promise.all([
        DeliverySupportTicket.find(filter)
            .populate('deliveryPartnerId', 'name phone email')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .lean(),
        DeliverySupportTicket.countDocuments(filter)
    ]);

    const tickets = list.map((t) => ({
        _id: t._id,
        ticketId: t.ticketId,
        subject: t.subject,
        description: t.description,
        category: t.category,
        priority: t.priority,
        status: t.status,
        adminResponse: t.adminResponse,
        respondedAt: t.respondedAt,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        deliveryPartner: t.deliveryPartnerId
            ? {
                _id: t.deliveryPartnerId._id,
                name: t.deliveryPartnerId.name || '',
                phone: t.deliveryPartnerId.phone || '',
                email: t.deliveryPartnerId.email || ''
            }
            : null
    }));

    return {
        tickets,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function updateDeliverySupportTicket(id, body = {}) {
    const ticket = await DeliverySupportTicket.findById(id);
    if (!ticket) return null;
    const { status, adminResponse } = body || {};
    if (status !== undefined) {
        const allowed = ['open', 'in_progress', 'resolved', 'closed'];
        if (allowed.includes(String(status))) ticket.status = String(status);
    }
    if (adminResponse !== undefined) {
        ticket.adminResponse = typeof adminResponse === 'string' ? adminResponse.trim() : '';
        if (ticket.adminResponse) ticket.respondedAt = new Date();
    }
    await ticket.save();
    return ticket.toObject();
}

// ----- Delivery partners (approved list) -----
export async function getDeliveryPartners(query) {
    const { page = 1, limit = 1000, search } = query;
    const filter = { status: 'approved', requestType: { $ne: 'VEHICLE_CHANGE' } };
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        filter.$or = [
            { name: { $regex: term, $options: 'i' } },
            { phone: { $regex: term, $options: 'i' } },
            { email: { $regex: term, $options: 'i' } },
            { city: { $regex: term, $options: 'i' } },
            { state: { $regex: term, $options: 'i' } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        FoodDeliveryPartner.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .lean(),
        FoodDeliveryPartner.countDocuments(filter)
    ]);

    const partnerIds = list.map(p => p._id);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const [orderCountsAgg, todayCountsAgg] = await Promise.all([
        FoodOrder.aggregate([
            {
                $match: {
                    'dispatch.deliveryPartnerId': { $in: partnerIds },
                    orderStatus: 'delivered'
                }
            },
            { $group: { _id: '$dispatch.deliveryPartnerId', totalOrders: { $sum: 1 } } }
        ]),
        FoodOrder.aggregate([
            {
                $match: {
                    'dispatch.deliveryPartnerId': { $in: partnerIds },
                    orderStatus: 'delivered',
                    updatedAt: { $gte: startOfToday, $lte: endOfToday }
                }
            },
            { $group: { _id: '$dispatch.deliveryPartnerId', deliveredToday: { $sum: 1 } } }
        ])
    ]);

    const countsMap = new Map(orderCountsAgg.map(item => [item._id.toString(), item.totalOrders]));
    const todayCountsMap = new Map(todayCountsAgg.map(item => [item._id.toString(), item.deliveredToday]));

    // Fetch zones for detection
    const zones = await FoodZone.find({ isActive: true }).lean();

    const deliveryPartners = list.map((doc, index) => {
        const detectedZone = detectZoneFromPartner(doc, zones);
        return {
            _id: doc._id,
            sl: skip + index + 1,
            name: doc.name || '',
            email: doc.email || '',
            phone: doc.phone || '',
            city: doc.city || '',
            deliveryId: doc._id ? `DP-${doc._id.toString().slice(-8).toUpperCase()}` : null,
            zone: detectedZone || doc.city || doc.state || doc.address || 'N/A',
            vehicleType: doc.vehicleType || '',
            vehicleNumber: doc.vehicleNumber || '',
            status: doc.status,
            availabilityStatus: doc.availabilityStatus || 'offline',
            profilePhoto: doc.profilePhoto || null,
            profileImage: doc.profilePhoto ? { url: doc.profilePhoto } : null,
            totalOrders: countsMap.get(doc._id.toString()) || 0,
            deliveredToday: todayCountsMap.get(doc._id.toString()) || 0,
            todayDeliveredOrders: todayCountsMap.get(doc._id.toString()) || 0,
            lastLat: doc.lastLat || null,
            lastLng: doc.lastLng || null
        };
    });

    return {
        deliveryPartners,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

// ----- Delivery partner bonus (admin) -----
function generateBonusTransactionId() {
    const n = Date.now().toString(36).slice(-6).toUpperCase();
    const r = Math.random().toString(36).slice(2, 6).toUpperCase();
    return `BON-${n}${r}`;
}

export async function getDeliveryPartnerBonusTransactions(query = {}) {
    const { page = 1, limit = 1000, search } = query;
    const filter = {};

    // For search (name/phone/email/transactionId) we do a two-step lookup to keep it simple.
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        const partnerIds = await FoodDeliveryPartner.find({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } },
                { email: { $regex: term, $options: 'i' } }
            ]
        }).select('_id').lean();
        filter.$or = [
            { transactionId: { $regex: term, $options: 'i' } },
            { deliveryPartnerId: { $in: partnerIds.map((p) => p._id) } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        DeliveryBonusTransaction.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .populate({ path: 'deliveryPartnerId', select: 'name phone email' })
            .lean(),
        DeliveryBonusTransaction.countDocuments(filter)
    ]);

    const transactions = list.map((t, index) => {
        const partner = t.deliveryPartnerId;
        const partnerId = partner?._id ? String(partner._id) : null;
        return {
            sl: skip + index + 1,
            transactionId: t.transactionId,
            deliveryPartnerId: partnerId,
            deliveryId: partnerId ? `DP-${partnerId.slice(-8).toUpperCase()}` : null,
            deliveryman: partner?.name || '',
            amount: t.amount,
            bonus: t.amount, // legacy compatibility
            reference: t.reference || '',
            createdAt: t.createdAt
        };
    });

    return {
        transactions,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function addDeliveryPartnerBonus(body, adminUser) {
    const partner = await FoodDeliveryPartner.findById(body.deliveryPartnerId).lean();
    if (!partner) {
        throw new ValidationError('Delivery partner not found');
    }
    if (partner.status !== 'approved') {
        throw new ValidationError('Delivery partner must be approved');
    }

    let transactionId = generateBonusTransactionId();
    let exists = await DeliveryBonusTransaction.findOne({ transactionId }).lean();
    while (exists) {
        transactionId = generateBonusTransactionId();
        exists = await DeliveryBonusTransaction.findOne({ transactionId }).lean();
    }

    const created = await DeliveryBonusTransaction.create({
        deliveryPartnerId: body.deliveryPartnerId,
        transactionId,
        amount: body.amount,
        reference: body.reference || '',
        createdByAdminId: adminUser?._id
    });

    const bonusAmount = Math.max(0, Number(body.amount) || 0);
    if (bonusAmount > 0) {
        await FoodDeliveryWallet.findOneAndUpdate(
            { deliveryPartnerId: body.deliveryPartnerId },
            {
                $inc: {
                    balance: bonusAmount,
                    totalBonus: bonusAmount
                }
            },
            { upsert: true }
        );
    }

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: body.deliveryPartnerId },
            {
                title: 'Bonus Credited! 🎉',
                body: `You have received a bonus of \u20B9${body.amount}. ${body.reference || 'Great job!'}`,
                image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                data: {
                    type: 'bonus_credited',
                    amount: String(body.amount),
                    transactionId: created.transactionId
                }
            }
        );
    } catch (e) {
        console.error('Failed to send bonus notification:', e);
    }

    return created.toObject();
}

// ----- Delivery Earnings (admin) -----
export async function getDeliveryEarnings(query = {}) {
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const limit = Math.max(1, Math.min(1000, parseInt(query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const filter = {
        'dispatch.deliveryPartnerId': { $ne: null },
        orderType: 'food'
    };

    // Date range filters
    const createdAtFilter = {};
    if (query.fromDate) {
        const from = new Date(query.fromDate);
        if (!Number.isNaN(from.getTime())) {
            from.setHours(0, 0, 0, 0);
            createdAtFilter.$gte = from;
        }
    }
    if (query.toDate) {
        const to = new Date(query.toDate);
        if (!Number.isNaN(to.getTime())) {
            to.setHours(23, 59, 59, 999);
            createdAtFilter.$lte = to;
        }
    }

    // Period filters (only when explicit date range is not provided)
    if (!createdAtFilter.$gte && !createdAtFilter.$lte) {
        const period = String(query.period || 'all').trim().toLowerCase();
        const now = new Date();
        if (period === 'today') {
            const start = new Date(now);
            start.setHours(0, 0, 0, 0);
            const end = new Date(now);
            end.setHours(23, 59, 59, 999);
            createdAtFilter.$gte = start;
            createdAtFilter.$lte = end;
        } else if (period === 'week') {
            const start = new Date(now);
            start.setHours(0, 0, 0, 0);
            start.setDate(start.getDate() - start.getDay()); // Sunday
            const end = new Date(start);
            end.setDate(start.getDate() + 6);
            end.setHours(23, 59, 59, 999);
            createdAtFilter.$gte = start;
            createdAtFilter.$lte = end;
        } else if (period === 'month') {
            const start = new Date(now.getFullYear(), now.getMonth(), 1);
            start.setHours(0, 0, 0, 0);
            const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
            end.setHours(23, 59, 59, 999);
            createdAtFilter.$gte = start;
            createdAtFilter.$lte = end;
        }
    }

    if (createdAtFilter.$gte || createdAtFilter.$lte) {
        filter.createdAt = createdAtFilter;
    }

    if (query.deliveryPartnerId && mongoose.Types.ObjectId.isValid(query.deliveryPartnerId)) {
        filter['dispatch.deliveryPartnerId'] = new mongoose.Types.ObjectId(query.deliveryPartnerId);
    }

    const search = String(query.search || '').trim();
    if (search) {
        const regex = new RegExp(search, 'i');

        const [partners, restaurants] = await Promise.all([
            FoodDeliveryPartner.find({
                $or: [{ name: regex }, { phone: regex }, { email: regex }]
            }).select('_id').lean(),
            FoodRestaurant.find({
                $or: [{ restaurantName: regex }, { name: regex }]
            }).select('_id').lean()
        ]);

        const partnerIds = partners.map((p) => p._id);
        const restaurantIds = restaurants.map((r) => r._id);

        filter.$or = [
            { orderId: regex },
            { 'dispatch.deliveryPartnerId': { $in: partnerIds } },
            { restaurantId: { $in: restaurantIds } }
        ];
    }

    const [orders, total, earningsAgg, distinctPartners] = await Promise.all([
        FoodOrder.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .select('orderId orderStatus createdAt pricing riderEarning deliveryPartnerSettlement dispatch.deliveryPartnerId restaurantId')
            .populate({ path: 'dispatch.deliveryPartnerId', select: 'name phone' })
            .populate({ path: 'restaurantId', select: 'restaurantName name' })
            .lean(),
        FoodOrder.countDocuments(filter),
        FoodOrder.aggregate([
            { $match: filter },
            {
                $group: {
                    _id: null,
                    totalEarnings: {
                        $sum: {
                            $ifNull: [
                                '$riderEarning',
                                {
                                    $ifNull: [
                                        '$deliveryPartnerSettlement',
                                        { $ifNull: ['$pricing.deliveryFee', 0] }
                                    ]
                                }
                            ]
                        }
                    },
                    totalOrders: { $sum: 1 }
                }
            }
        ]),
        FoodOrder.distinct('dispatch.deliveryPartnerId', filter)
    ]);

    const earnings = orders.map((order) => {
        const partner = order?.dispatch?.deliveryPartnerId;
        const amount = Number(
            order?.riderEarning ??
            order?.deliveryPartnerSettlement ??
            order?.pricing?.deliveryFee ??
            0
        ) || 0;

        return {
            transactionId: String(order._id),
            orderId: order.orderId || 'N/A',
            deliveryPartnerId: partner?._id ? String(partner._id) : null,
            deliveryPartnerName: partner?.name || 'N/A',
            deliveryPartnerPhone: partner?.phone || 'N/A',
            restaurantName: order?.restaurantId?.restaurantName || order?.restaurantId?.name || 'N/A',
            amount,
            orderTotal: Number(order?.pricing?.total || 0) || 0,
            deliveryFee: Number(order?.pricing?.deliveryFee || 0) || 0,
            orderStatus: order?.orderStatus || 'N/A',
            createdAt: order?.createdAt || null
        };
    });

    const agg = earningsAgg?.[0] || {};
    const totalDeliveryPartners = (distinctPartners || []).filter(Boolean).length;

    return {
        earnings,
        summary: {
            totalDeliveryPartners,
            totalEarnings: Number(agg.totalEarnings || 0),
            totalOrders: Number(agg.totalOrders || 0)
        },
        pagination: {
            page,
            limit,
            total,
            pages: Math.ceil(total / limit) || 1
        }
    };
}

// ----- Earning Addon Offers (admin) -----
export async function getEarningAddons() {
    const list = await FoodEarningAddon.find({})
        .sort({ createdAt: -1 })
        .lean();

    const now = Date.now();
    const earningAddons = list.map((a) => {
        const start = a.startDate ? new Date(a.startDate).getTime() : 0;
        const end = a.endDate ? new Date(a.endDate).getTime() : 0;
        const isValid = Boolean(a.status === 'active' && start && end && now >= start && now <= end);
        const isExpired = Boolean(end && now > end);
        const isUpcoming = Boolean(start && now < start);

        let status = a.status || 'inactive';
        if (isExpired) status = 'expired';
        else if (isUpcoming && a.status === 'active') status = 'upcoming';

        return {
            ...a,
            isValid,
            status
        };
    });

    return { earningAddons };
}

export async function createEarningAddon(body) {
    const created = await FoodEarningAddon.create({
        title: body.title,
        requiredOrders: body.requiredOrders,
        earningAmount: body.earningAmount,
        startDate: body.startDate,
        endDate: body.endDate,
        maxRedemptions: body.maxRedemptions ?? null,
        status: 'active'
    });
    return created.toObject();
}

export async function updateEarningAddon(id, body) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const doc = await FoodEarningAddon.findById(id);
    if (!doc) return null;
    doc.title = body.title;
    doc.requiredOrders = body.requiredOrders;
    doc.earningAmount = body.earningAmount;
    doc.startDate = body.startDate;
    doc.endDate = body.endDate;
    doc.maxRedemptions = body.maxRedemptions ?? null;
    await doc.save();
    return doc.toObject();
}

export async function deleteEarningAddon(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const deleted = await FoodEarningAddon.findByIdAndDelete(id).lean();
    return deleted ? { id } : null;
}

export async function toggleEarningAddonStatus(id, status) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    return FoodEarningAddon.findByIdAndUpdate(id, { $set: { status } }, { new: true }).lean();
}

// ----- Earning Addon History (admin) -----
export async function getEarningAddonHistory(query = {}) {
    const { page = 1, limit = 1000, search } = query;
    const filter = {};

    // Optional search by delivery partner name/phone/email or offer title.
    // Keep it simple and fast: only apply when search is provided.
    let partnerIds = null;
    let offerIds = null;
    if (search && typeof search === 'string' && search.trim()) {
        const term = search.trim();
        partnerIds = await FoodDeliveryPartner.find({
            $or: [
                { name: { $regex: term, $options: 'i' } },
                { phone: { $regex: term, $options: 'i' } },
                { email: { $regex: term, $options: 'i' } }
            ]
        }).select('_id').lean();
        offerIds = await FoodEarningAddon.find({ title: { $regex: term, $options: 'i' } }).select('_id').lean();
        filter.$or = [
            { deliveryPartnerId: { $in: (partnerIds || []).map((p) => p._id) } },
            { offerId: { $in: (offerIds || []).map((o) => o._id) } }
        ];
    }

    const skip = Math.max(0, (Number(page) || 1) - 1) * Math.max(1, Math.min(1000, Number(limit) || 100));
    const limitNum = Math.max(1, Math.min(1000, Number(limit) || 100));

    const [list, total] = await Promise.all([
        FoodEarningAddonHistory.find(filter)
            .sort({ completedAt: -1, createdAt: -1 })
            .skip(skip)
            .limit(limitNum)
            .populate({ path: 'deliveryPartnerId', select: 'name phone email' })
            .populate({ path: 'offerId', select: 'title requiredOrders earningAmount' })
            .lean(),
        FoodEarningAddonHistory.countDocuments(filter)
    ]);

    const history = list.map((h, index) => {
        const partner = h.deliveryPartnerId;
        const offer = h.offerId;
        const partnerId = partner?._id ? String(partner._id) : null;
        return {
            _id: h._id,
            sl: skip + index + 1,
            deliveryPartnerId: partnerId,
            deliveryId: partnerId ? `DP-${partnerId.slice(-8).toUpperCase()}` : null,
            deliveryman: partner?.name || '',
            deliveryPhone: partner?.phone || 'N/A',
            offerTitle: offer?.title || '',
            ordersCompleted: h.ordersCompleted ?? 0,
            ordersRequired: h.ordersRequired ?? offer?.requiredOrders ?? 0,
            earningAmount: h.earningAmount ?? offer?.earningAmount ?? 0,
            totalEarning: h.totalEarning ?? h.earningAmount ?? 0,
            status: h.status || 'pending',
            date: h.completedAt || h.createdAt,
            completedAt: h.completedAt || h.createdAt
        };
    });

    return {
        history,
        pagination: {
            page: Number(page) || 1,
            limit: limitNum,
            total,
            pages: Math.ceil(total / limitNum) || 1
        }
    };
}

export async function creditEarningAddonHistory(historyId, notes) {
    if (!historyId || !mongoose.Types.ObjectId.isValid(historyId)) return null;
    const doc = await FoodEarningAddonHistory.findById(historyId).populate('offerId');
    if (!doc) return null;
    if (doc.status !== 'pending') return doc.toObject();

    const amountToCredit = Number(doc.earningAmount || 0);

    // 1. Update history status
    doc.status = 'credited';
    doc.creditedAt = new Date();
    doc.creditedNotes = typeof notes === 'string' ? notes.trim() : '';
    await doc.save();

    // 2. Credit the wallet (increment totalBonus to stay in sync with DeliveryBonusTransaction and prevent double-counting)
    if (amountToCredit > 0) {
        await FoodDeliveryWallet.findOneAndUpdate(
            { deliveryPartnerId: doc.deliveryPartnerId },
            { $inc: { balance: amountToCredit, totalBonus: amountToCredit } },
            { upsert: true }
        );

        // 3. Create a transaction for ledger
        try {
            await DeliveryBonusTransaction.create({
                deliveryPartnerId: doc.deliveryPartnerId,
                transactionId: `ADDON-${String(doc._id).slice(-8).toUpperCase()}-${Date.now().toString().slice(-4)}`,
                amount: amountToCredit,
                reference: `Earning Addon: ${doc.offerId?.title || 'Offer Reward'}`
            });
        } catch (txnError) {
            console.error('Failed to create bonus transaction:', txnError);
            // Non-blocking but should be logged.
        }
    }

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: doc.deliveryPartnerId },
            {
                title: 'Incentive Credited! 🎯',
                body: `Your incentive for "${doc.offerId?.title || 'Earning Addon'}" has been approved and moved to your pocket.`,
                image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                data: {
                    type: 'incentive_credited',
                    historyId: String(doc._id),
                    amount: String(doc.earningAmount || 0)
                }
            }
        );
    } catch (e) {
        console.error('Failed to send incentive credited notification:', e);
    }

    return doc.toObject();
}

export async function cancelEarningAddonHistory(historyId, reason) {
    if (!historyId || !mongoose.Types.ObjectId.isValid(historyId)) return null;
    const doc = await FoodEarningAddonHistory.findById(historyId).populate('offerId');
    if (!doc) return null;
    if (doc.status !== 'pending') return doc.toObject();
    doc.status = 'cancelled';
    doc.cancelledAt = new Date();
    doc.cancelReason = typeof reason === 'string' ? reason.trim() : '';
    await doc.save();

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: doc.deliveryPartnerId },
            {
                title: 'Incentive Update 📋',
                body: `Your incentive request for "${doc.offerId?.title || 'Earning Addon'}" was not approved. Reason: ${doc.cancelReason || 'Ineligible'}`,
                image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                data: {
                    type: 'incentive_rejected',
                    historyId: String(doc._id),
                    reason: doc.cancelReason
                }
            }
        );
    } catch (e) {
        console.error('Failed to send incentive rejection notification:', e);
    }

    return doc.toObject();
}

export async function checkEarningAddonCompletions(deliveryPartnerId, _force = false) {
    const now = new Date();

    // Only search for active offers that are currently running.
    const activeOffers = await FoodEarningAddon.find({
        status: 'active',
        startDate: { $lte: now },
        endDate: { $gte: now }
    }).lean();

    if (activeOffers.length === 0) return { completionsFound: 0 };

    let partnerIds = [];
    if (deliveryPartnerId === 'all') {
        const partners = await FoodDeliveryPartner.find({ status: 'approved', requestType: { $ne: 'VEHICLE_CHANGE' } }).select('_id').lean();
        partnerIds = partners.map(p => p._id);
    } else if (deliveryPartnerId && mongoose.Types.ObjectId.isValid(deliveryPartnerId)) {
        partnerIds = [deliveryPartnerId];
    }

    if (partnerIds.length === 0) return { completionsFound: 0 };

    let globalCompletions = 0;

    for (const pId of partnerIds) {
        for (const offer of activeOffers) {
            // Find existing history so we don't grant it twice for the same offer.
            const existing = await FoodEarningAddonHistory.findOne({
                deliveryPartnerId: pId,
                offerId: offer._id,
                status: { $in: ['pending', 'credited'] }
            }).lean();

            if (existing) continue;

            // Count orders delivered by this partner during the offer period.
            const orderCount = await FoodOrder.countDocuments({
                'dispatch.deliveryPartnerId': pId,
                orderStatus: 'delivered',
                createdAt: { $gte: offer.startDate, $lte: offer.endDate }
            });

            if (orderCount >= (offer.requiredOrders || 1)) {
                // Requirement met!
                await FoodEarningAddonHistory.create({
                    offerId: offer._id,
                    deliveryPartnerId: pId,
                    ordersCompleted: orderCount,
                    ordersRequired: offer.requiredOrders,
                    earningAmount: offer.earningAmount,
                    totalEarning: offer.earningAmount,
                    status: 'pending',
                    completedAt: now
                });

                // Update current redemptions in addon
                await FoodEarningAddon.findByIdAndUpdate(offer._id, { $inc: { currentRedemptions: 1 } });

                globalCompletions++;
            }
        }
    }

    return { completionsFound: globalCompletions };
}

export async function getDeliveryPartnerById(id) {
    const partner = await FoodDeliveryPartner.findById(id).lean();
    if (!partner) return null;

    const zones = await FoodZone.find({ isActive: true }).lean();
    const detectedZone = detectZoneFromPartner(partner, zones);

    const deliveryId = partner._id ? `DP-${partner._id.toString().slice(-8).toUpperCase()}` : null;
    return {
        ...partner,
        phone: partner.phone ? partner.phone.split('-vc')[0] : '',
        requestType: partner.requestType || 'JOINING',
        deliveryPartnerId: partner.deliveryPartnerId || null,
        email: partner.email || null,
        deliveryId,
        detectedZone: detectedZone || partner.city || partner.state || 'N/A',
        status: partner.status === 'rejected' ? 'blocked' : partner.status,
        profileImage: partner.profilePhoto ? { url: partner.profilePhoto } : null,
        documents: {
            aadhar: (partner.aadharPhoto || partner.aadharNumber)
                ? { number: partner.aadharNumber || null, document: partner.aadharPhoto || null }
                : null,
            pan: (partner.panPhoto || partner.panNumber)
                ? { number: partner.panNumber || null, document: partner.panPhoto || null }
                : null,
            drivingLicense: partner.drivingLicensePhoto ? { document: partner.drivingLicensePhoto } : null,
            bankDetails:
                partner.bankAccountHolderName || partner.bankAccountNumber || partner.bankIfscCode || partner.bankName
                    ? {
                        accountHolderName: partner.bankAccountHolderName || null,
                        accountNumber: partner.bankAccountNumber || null,
                        ifscCode: partner.bankIfscCode || null,
                        bankName: partner.bankName || null
                    }
                    : null
        },
        location: (partner.address || partner.city || partner.state)
            ? { addressLine1: partner.address, city: partner.city, state: partner.state }
            : null,
        vehicle: (partner.vehicleType || partner.vehicleName || partner.vehicleNumber)
            ? (() => {
                const name = String(partner.vehicleName || '').trim();
                const parts = name.split(/\s+/);
                const brand = parts[0] || 'N/A';
                const model = parts.length > 1 ? parts.slice(1).join(' ') : 'N/A';
                return {
                    type: partner.vehicleType || 'N/A',
                    brand,
                    model,
                    number: partner.vehicleNumber || 'N/A'
                };
              })()
            : null
    };
}

export async function getDeliverymanReviews(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {
        'ratings.deliveryPartner.rating': { $exists: true, $ne: null },
        orderType: 'food'
    };

    if (query.search && String(query.search).trim()) {
        const term = String(query.search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const searchRegex = new RegExp(term, 'i');

        // Find delivery partners matching search
        const partners = await FoodDeliveryPartner.find({
            $or: [
                { name: searchRegex },
                { phone: searchRegex }
            ]
        }).select('_id').lean();

        // Find customers matching search
        const customers = await FoodUser.find({
            $or: [
                { name: searchRegex },
                { email: searchRegex }
            ]
        }).select('_id').lean();

        filter.$or = [
            { orderId: searchRegex },
            { 'ratings.deliveryPartner.comment': searchRegex },
            { 'dispatch.deliveryPartnerId': { $in: partners.map(p => p._id) } },
            { userId: { $in: customers.map(c => c._id) } }
        ];
    }

    const [docs, total] = await Promise.all([
        FoodOrder.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('userId', 'name email phone')
            .populate('dispatch.deliveryPartnerId', 'name phone')
            .select('orderId userId dispatch.deliveryPartnerId ratings.deliveryPartner createdAt deliveryState.deliveredAt')
            .lean(),
        FoodOrder.countDocuments(filter)
    ]);

    const reviews = docs.map((doc, index) => ({
        sl: skip + index + 1,
        orderId: doc.orderId,
        deliveryman: doc.dispatch?.deliveryPartnerId?.name || 'Unknown',
        deliverymanId: doc.dispatch?.deliveryPartnerId?._id || 'N/A',
        deliverymanPhone: doc.dispatch?.deliveryPartnerId?.phone || 'N/A',
        customer: doc.userId?.name || 'Unknown',
        customerId: doc.userId?._id || 'N/A',
        customerPhone: doc.userId?.phone || 'N/A',
        review: doc.ratings?.deliveryPartner?.comment || '',
        rating: doc.ratings?.deliveryPartner?.rating || 0,
        submittedAt: doc.ratings?.deliveryPartner?.ratedAt || doc.createdAt,
        deliveredAt: doc.deliveryState?.deliveredAt
    }));

    return { reviews, total, page, limit };
}

export async function approveDeliveryPartner(id) {
    const partner = await FoodDeliveryPartner.findById(id);
    if (!partner) return null;

    if (partner.requestType === 'VEHICLE_CHANGE') {
        partner.status = 'approved';
        partner.approvedAt = new Date();
        partner.rejectedAt = undefined;
        partner.rejectionReason = undefined;
        await partner.save();

        if (partner.deliveryPartnerId) {
            const mainPartner = await FoodDeliveryPartner.findById(partner.deliveryPartnerId);
            if (mainPartner) {
                mainPartner.vehicleType = partner.vehicleType;
                mainPartner.vehicleName = partner.vehicleName;
                await mainPartner.save();
            }
        }

        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            const { FoodNotification } = await import('../../../../core/notifications/models/notification.model.js');
            const { getIO, rooms } = await import('../../../../config/socket.js');

            const targetId = partner.deliveryPartnerId || partner._id;

            await notifyOwnerSafely(
                { ownerType: 'DELIVERY_PARTNER', ownerId: targetId },
                {
                    title: 'Vehicle Change Approved! 🚲',
                    body: `Your request to change vehicle details has been approved.`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'vehicle_change_approved',
                        partnerId: String(targetId)
                    }
                }
            );

            await FoodNotification.create({
                ownerId: targetId,
                ownerType: 'DELIVERY_PARTNER',
                title: 'Vehicle Change Approved! 🚲',
                message: 'Your request to change vehicle details has been approved.',
                type: 'vehicle_change_approved',
                isRead: false
            });

            const io = getIO();
            if (io) {
                io.to(rooms.delivery(String(targetId))).emit('application_status_changed', {
                    status: 'approved',
                    requestType: 'VEHICLE_CHANGE',
                    message: 'Your vehicle change request has been approved!'
                });
            }
        } catch (e) {
            console.error('Failed to send vehicle change approval notification:', e);
        }

        return partner.toObject();
    }

    partner.status = 'approved';
    partner.approvedAt = new Date();
    partner.rejectedAt = undefined;
    partner.rejectionReason = undefined;
    await partner.save();

    try {
        const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
        const { FoodNotification } = await import('../../../../core/notifications/models/notification.model.js');
        const { getIO, rooms } = await import('../../../../config/socket.js');

        await notifyOwnerSafely(
            { ownerType: 'DELIVERY_PARTNER', ownerId: partner._id },
            {
                title: 'Welcome Aboard! 🚲',
                body: `Your delivery partner application has been approved. You can now go online and start earning!`,
                image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                data: {
                    type: 'onboarding_approved',
                    partnerId: String(partner._id)
                }
            }
        );

        await FoodNotification.create({
            ownerId: partner._id,
            ownerType: 'DELIVERY_PARTNER',
            title: 'Welcome Aboard! 🚲',
            message: 'Your delivery partner application has been approved. You can now go online and start earning!',
            type: 'onboarding_approved',
            isRead: false
        });

        const io = getIO();
        if (io) {
            io.to(rooms.delivery(String(partner._id))).emit('application_status_changed', {
                status: 'approved',
                message: 'Your application has been approved!'
            });
        }
    } catch (e) {
        console.error('Failed to send delivery partner approval notification:', e);
    }

    // Referral crediting: on approval, credit the referrer and referee partners' pocket balances via DeliveryBonusTransaction.
    try {
        const referrerId = partner.referredBy ? String(partner.referredBy) : '';
        if (referrerId && mongoose.Types.ObjectId.isValid(referrerId)) {
            const already = await FoodReferralLog.findOne({ refereeId: partner._id, role: 'DELIVERY_PARTNER' }).lean();
            if (!already) {
                const settingsDoc = await FoodReferralSettings.findOne({ isActive: true }).sort({ createdAt: -1 }).lean();

                const referrerReward = Math.max(0, Number(settingsDoc?.delivery?.referrerReward) || 0);
                const refereeReward = Math.max(0, Number(settingsDoc?.delivery?.refereeReward) || 0);
                const limit = Number(settingsDoc?.delivery?.limit || 0);

                const referrer = await FoodDeliveryPartner.findById(referrerId).select('_id referralCount status').lean();
                const isLimitSatisfied = limit <= 0 || (Number(referrer?.referralCount || 0) < limit);

                if (referrer && referrer.status === 'approved' && (referrerReward > 0 || refereeReward > 0) && isLimitSatisfied) {
                    const log = await FoodReferralLog.create({
                        referrerId: referrer._id,
                        refereeId: partner._id,
                        role: 'DELIVERY_PARTNER',
                        rewardAmount: referrerReward,
                        referrerRewardAmount: referrerReward,
                        refereeRewardAmount: refereeReward,
                        status: 'credited'
                    });

                    await Promise.all([
                        FoodDeliveryPartner.updateOne({ _id: referrer._id }, { $inc: { referralCount: 1 } }),
                        // Credit Referrer
                        referrerReward > 0 ? addDeliveryPartnerBonus(
                            { deliveryPartnerId: String(referrer._id), amount: referrerReward, reference: `Referral bonus for referring ${partner.name || 'new partner'}` },
                            null
                        ) : Promise.resolve(),
                        // Credit Referee (The approved partner)
                        refereeReward > 0 ? addDeliveryPartnerBonus(
                            { deliveryPartnerId: String(partner._id), amount: refereeReward, reference: `Sign-up referral bonus via ${referrer.name || 'existing partner'}` },
                            null
                        ) : Promise.resolve()
                    ]);
                } else {
                    await FoodReferralLog.create({
                        referrerId: new mongoose.Types.ObjectId(referrerId),
                        refereeId: partner._id,
                        role: 'DELIVERY_PARTNER',
                        rewardAmount: referrerReward,
                        status: 'rejected',
                        reason: !referrer ? 'referrer_not_found' : referrer.status !== 'approved' ? 'referrer_not_approved' : (referrerReward <= 0 && refereeReward <= 0) ? 'reward_disabled' : 'limit_reached'
                    });
                }
            }
        }
    } catch (e) {
        // Never fail approval due to referral errors.
        // eslint-disable-next-line no-console
        console.warn('Referral crediting failed (delivery approval):', e?.message || e);
    }
    return partner.toObject();
}

export async function rejectDeliveryPartner(id, reason) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const updated = await FoodDeliveryPartner.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'rejected',
                rejectedAt: new Date(),
                rejectionReason: typeof reason === 'string' ? reason.trim() : undefined,
                approvedAt: null
            }
        },
        { new: true }
    ).lean();

    if (updated && updated.requestType !== 'VEHICLE_CHANGE') {
        try {
            const { notifyOwnerSafely } = await import('../../../../core/notifications/firebase.service.js');
            await notifyOwnerSafely(
                { ownerType: 'DELIVERY_PARTNER', ownerId: updated._id },
                {
                    title: 'Onboarding Update 📋',
                    body: `Your application to join as a delivery partner was rejected. Reason: ${reason || 'Incomplete documents'}.`,
                    image: 'https://i.ibb.co/3m2Yh7r/SUPERFAST-Brand-Image.png',
                    data: {
                        type: 'onboarding_rejected',
                        partnerId: String(updated._id),
                        reason: reason || ''
                    }
                }
            );
        } catch (e) {
            console.error('Failed to send delivery partner rejection notification:', e);
        }
    }
    return updated;
}

export async function updateDeliveryPartnerById(id, body = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const partner = await FoodDeliveryPartner.findById(id);
    if (!partner) return null;

    const toStr = (v) => (v != null ? String(v).trim() : '');
    const set = {};

    if (body.name !== undefined) {
        const name = toStr(body.name);
        if (!name) throw new ValidationError('Name cannot be empty');
        set.name = name;
    }
    if (body.email !== undefined) set.email = toStr(body.email).toLowerCase();

    if (body.phone !== undefined) {
        const digits = toStr(body.phone).replace(/\D/g, '');
        const national = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
        if (!/^\d{10}$/.test(national)) throw new ValidationError('Phone number must be a valid 10 digit number');
        const clash = await FoodDeliveryPartner.findOne({
            _id: { $ne: partner._id },
            phone: { $regex: new RegExp(`${national}($|-vc)`) }
        }).select('_id').lean();
        if (clash) throw new ValidationError('Another delivery partner already uses this phone number');
        // Keep the "-vc-" suffix of vehicle-change records untouched.
        if (!String(partner.phone || '').includes('-vc')) set.phone = national;
    }

    if (body.aadharNumber !== undefined) {
        const v = toStr(body.aadharNumber).replace(/\s/g, '');
        if (v && !/^\d{12}$/.test(v)) throw new ValidationError('Aadhar number must be 12 digits');
        set.aadharNumber = v;
    }
    if (body.panNumber !== undefined) {
        const v = toStr(body.panNumber).toUpperCase();
        if (v && !/^[A-Z]{5}\d{4}[A-Z]$/.test(v)) throw new ValidationError('PAN number must be in format ABCDE1234F');
        set.panNumber = v;
    }
    if (body.drivingLicenseNumber !== undefined) {
        set.drivingLicenseNumber = toStr(body.drivingLicenseNumber).toUpperCase();
    }

    const getUrl = (v) => (v && typeof v === 'object' ? (v.url || v.secure_url) : v);
    for (const key of ['profilePhoto', 'aadharPhoto', 'panPhoto', 'drivingLicensePhoto']) {
        if (body[key] !== undefined) {
            const url = toStr(getUrl(body[key]));
            if (url && !/^https?:\/\//i.test(url)) throw new ValidationError(`Invalid ${key} URL`);
            set[key] = url;
        }
    }

    if (Object.keys(set).length === 0) return getDeliveryPartnerById(id);

    const phoneChanged = set.phone !== undefined && set.phone !== partner.phone;
    try {
        await FoodDeliveryPartner.updateOne({ _id: partner._id }, { $set: set }, { runValidators: true });
    } catch (e) {
        if (e?.code === 11000) throw new ValidationError('Another delivery partner already uses this phone number');
        throw e;
    }
    // Old number's sessions must not stay logged in after the number changes.
    if (phoneChanged) await FoodRefreshToken.deleteMany({ userId: partner._id });

    return getDeliveryPartnerById(id);
}

export async function deleteDeliveryPartner(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const partner = await FoodDeliveryPartner.findByIdAndUpdate(
        id,
        {
            $set: {
                status: 'suspended',
                availabilityStatus: 'offline',
                isDeactivated: true,
                deactivatedAt: new Date()
            }
        },
        { new: true }
    );
    if (!partner) return null;

    if (partner.phone) {
        await syncBannedNumber(partner.phone, true);
    }
    await FoodRefreshToken.deleteMany({ userId: partner._id });

    return partner.toObject();
}

export async function toggleDeliveryPartnerAccount(id) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const partner = await FoodDeliveryPartner.findById(id);
    if (!partner) return null;

    const isCurrentlyActive = partner.status === 'approved';
    const newStatus = isCurrentlyActive ? 'suspended' : 'approved';
    const newAvailability = isCurrentlyActive ? 'offline' : partner.availabilityStatus || 'offline';

    partner.status = newStatus;
    partner.availabilityStatus = newAvailability;
    if (isCurrentlyActive) {
        partner.isDeactivated = true;
        partner.deactivatedAt = new Date();
        partner.adminForceOffline = true;
        await FoodRefreshToken.deleteMany({ userId: partner._id });
    } else {
        partner.isDeactivated = false;
        partner.deactivatedAt = undefined;
        partner.adminForceOffline = false;
    }
    await partner.save();

    if (partner.phone) {
        await syncBannedNumber(partner.phone, isCurrentlyActive); // if was active, now banning (true); if was suspended, now unbanning (false)
    }

    // Notify partner via socket
    try {
        const { getIO, rooms } = await import('../../../../config/socket.js');
        const io = getIO();
        if (io) {
            io.to(rooms.delivery(String(id))).emit('account_status_changed', {
                status: newStatus,
                message: isCurrentlyActive
                    ? 'Your account has been deactivated by admin.'
                    : 'Your account has been reactivated by admin.'
            });
        }
    } catch (e) {
        // non-critical
    }

    return { ...partner.toObject(), isActive: newStatus === 'approved' };
}

export async function updateDeliveryPartnerStatus(id, availabilityStatus) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) return null;
    const partner = await FoodDeliveryPartner.findById(id);
    if (!partner) return null;

    if (availabilityStatus && ['online', 'offline'].includes(availabilityStatus)) {
        partner.availabilityStatus = availabilityStatus;
        // When admin forces offline, set flag so driver app cannot auto-override.
        // When admin sets back online, clear the flag.
        partner.adminForceOffline = availabilityStatus === 'offline';
        await partner.save();

        try {
            const { getIO, rooms } = await import('../../../../config/socket.js');
            const io = getIO();
            if (io) {
                if (rooms && rooms.delivery) {
                    io.to(rooms.delivery(id)).emit('admin_status_update', {
                        status: availabilityStatus,
                        adminForceOffline: partner.adminForceOffline
                    });
                }
                io.to(rooms.admins()).emit('driver_status_updated', {
                    partnerId: String(id),
                    status: availabilityStatus
                });
            }
        } catch (e) {
            console.error('Failed to emit delivery partner status update:', e);
        }
    }
    return partner.toObject();
}

// ----- Zones CRUD -----
export async function getZones(query) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 100, 1), 1000);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;
    const isActive = query.isActive;
    const search = typeof query.search === 'string' ? query.search.trim() : '';

    const filter = {};
    if (isActive !== undefined && isActive !== '') {
        filter.isActive = isActive === 'true' || isActive === '1';
    }
    if (search) {
        filter.$or = [
            { name: { $regex: search, $options: 'i' } },
            { zoneName: { $regex: search, $options: 'i' } },
            { serviceLocation: { $regex: search, $options: 'i' } },
            { country: { $regex: search, $options: 'i' } }
        ];
    }

    const [zones, total] = await Promise.all([
        FoodZone.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        FoodZone.countDocuments(filter)
    ]);
    return { zones, total, page, limit };
}

export async function getZoneById(id) {
    return FoodZone.findById(id).lean();
}

const normalizeMinOrderAmount = (value) => {
    const amount = Number(value);
    return Number.isFinite(amount) && amount > 0 ? Math.round(amount) : 0;
};

export async function createZone(body) {
    const name = typeof body.name === 'string' ? body.name.trim() : (body.zoneName && body.zoneName.trim()) || '';
    if (!name) return { error: 'Zone name is required' };
    const coordinates = Array.isArray(body.coordinates) ? body.coordinates : [];
    if (coordinates.length < 3) return { error: 'At least 3 coordinates (polygon points) are required' };

    const normalized = coordinates.map((c) => ({
        latitude: Number(c.latitude) || 0,
        longitude: Number(c.longitude) || 0
    }));

    const zone = new FoodZone({
        name,
        zoneName: body.zoneName && body.zoneName.trim() ? body.zoneName.trim() : name,
        country: (body.country && body.country.trim()) || 'India',
        serviceLocation: (body.serviceLocation && body.serviceLocation.trim()) || name,
        unit: body.unit === 'miles' ? 'miles' : 'kilometer',
        coordinates: normalized,
        isActive: body.isActive !== false,
        minOrderAmount: normalizeMinOrderAmount(body.minOrderAmount)
    });
    await zone.save();
    return { zone: zone.toObject() };
}

export async function updateZone(id, body) {
    const zone = await FoodZone.findById(id);
    if (!zone) return null;

    if (body.name !== undefined) zone.name = String(body.name).trim();
    if (body.zoneName !== undefined) zone.zoneName = String(body.zoneName).trim();
    if (body.country !== undefined) zone.country = String(body.country).trim();
    if (body.serviceLocation !== undefined) zone.serviceLocation = String(body.serviceLocation).trim();
    if (body.unit !== undefined) zone.unit = body.unit === 'miles' ? 'miles' : 'kilometer';
    if (body.isActive !== undefined) zone.isActive = body.isActive !== false;
    if (body.minOrderAmount !== undefined) zone.minOrderAmount = normalizeMinOrderAmount(body.minOrderAmount);
    if (Array.isArray(body.coordinates) && body.coordinates.length >= 3) {
        zone.coordinates = body.coordinates.map((c) => ({
            latitude: Number(c.latitude) || 0,
            longitude: Number(c.longitude) || 0
        }));
    }
    if (zone.name) zone.serviceLocation = zone.serviceLocation || zone.name;

    await zone.save();
    return { zone: zone.toObject() };
}

export async function deleteZone(id) {
    const zone = await FoodZone.findByIdAndDelete(id);
    return zone ? { id } : null;
}

// ----- Withdrawals (admin) -----
export async function getWithdrawals(query = {}) {
    const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 500);
    const page = Math.max(parseInt(query.page, 10) || 1, 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.status && String(query.status).toLowerCase() !== 'all') {
        filter.status = String(query.status).trim().toLowerCase().replace(/\s+/g, '_');
    }
    if (query.restaurantId && mongoose.Types.ObjectId.isValid(query.restaurantId)) {
        filter.restaurantId = new mongoose.Types.ObjectId(query.restaurantId);
    }

    const [withdrawals, total] = await Promise.all([
        FoodRestaurantWithdrawal.find(filter)
            .populate('restaurantId', 'restaurantName profileImage ownerName phone ownerPhone accountHolderName accountNumber ifscCode accountType upiId upiQrImage')
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodRestaurantWithdrawal.countDocuments(filter)
    ]);

    const formatWithdrawalStatusLabel = (raw) => {
        const s = String(raw || '').trim().toLowerCase();
        if (s === 'awaiting_restaurant') return 'Awaiting Restaurant';
        if (s === 'accepted_by_restaurant') return 'Accepted By Restaurant';
        return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Pending';
    };

    // UI expects status with first letter capitalized, and data in 'requests' key
    const requests = withdrawals.map((w) => ({
        ...w,
        id: w._id,
        rawStatus: w.status,
        initiatedBy: w.initiatedBy || 'restaurant',
        restaurantName: w.restaurantId?.restaurantName || 'N/A',
        restaurantIdString: w.restaurantId ? `REST${w.restaurantId._id.toString().slice(-6).padStart(6, '0')}` : 'N/A',
        restaurantBankDetails: {
            accountHolderName: w.restaurantId?.accountHolderName || '',
            accountNumber: w.restaurantId?.accountNumber || '',
            ifscCode: w.restaurantId?.ifscCode || '',
            accountType: w.restaurantId?.accountType || '',
            upiId: w.restaurantId?.upiId || '',
            upiQrImage: w.restaurantId?.upiQrImage || ''
        },
        status: formatWithdrawalStatusLabel(w.status)
    }));

    return { requests, total, page, limit };
}

/** Tell the restaurant / rider (push + inbox) that admin approved or rejected their withdrawal. */
async function notifyWithdrawalDecision(ownerType, ownerId, withdrawal, nextStatus, rejectionReason) {
    if (!ownerId) return;
    const approved = nextStatus === 'approved';
    const title = approved ? 'Withdrawal Approved' : 'Withdrawal Rejected';
    const body = approved
        ? `Your withdrawal request for ₹${withdrawal.amount} has been successfully approved.`
        : `Your withdrawal request for ₹${withdrawal.amount} was rejected${rejectionReason ? `: ${rejectionReason}` : '.'}`;
    const type = approved ? 'WITHDRAWAL_APPROVED' : 'WITHDRAWAL_REJECTED';
    try {
        await sendNotificationToOwner({
            ownerType,
            ownerId: String(ownerId),
            payload: { title, body, silent: true, data: { type, withdrawalId: String(withdrawal._id), silent: 'true' } }
        });
    } catch (err) {
        console.error('Failed to send FCM notification for withdrawal decision:', err);
    }
    try {
        await createInboxNotifications({
            notifications: [{
                ownerType,
                ownerId: String(ownerId),
                title,
                message: body,
                category: 'withdrawal',
                metadata: { type, withdrawalId: String(withdrawal._id), amount: withdrawal.amount }
            }]
        });
    } catch (err) {
        console.error('Failed to save inbox notification for withdrawal decision:', err);
    }
}

export async function updateWithdrawalStatus(id, { status, adminNote, rejectionReason, transactionId, paymentMethod }) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid withdrawal ID');

    const requested = String(status || '').trim().toLowerCase();
    const nextStatus = requested === 'processed' ? 'approved' : requested;
    if (!['approved', 'rejected'].includes(nextStatus)) {
        throw new ValidationError('Status must be approved or rejected');
    }

    const allowedFromStatuses = nextStatus === 'approved'
        ? ['pending', 'accepted_by_restaurant']
        : ['pending', 'awaiting_restaurant', 'accepted_by_restaurant'];

    const update = {
        status: nextStatus,
        adminNote,
        rejectionReason,
        transactionId,
        ...(paymentMethod ? { paymentMethod } : {}),
        processedAt: new Date()
    };

    // Atomic claim: only eligible statuses can be decided, and only once.
    const updated = await FoodRestaurantWithdrawal.findOneAndUpdate(
        { _id: id, status: { $in: allowedFromStatuses } },
        { $set: update },
        { new: true, runValidators: true }
    ).populate('restaurantId', 'restaurantName').lean();

    if (!updated) {
        const existing = await FoodRestaurantWithdrawal.findById(id).select('status').lean();
        if (!existing) throw new ValidationError('Withdrawal request not found');
        if (existing.status === 'awaiting_restaurant' && nextStatus === 'approved') {
            throw new ValidationError('Restaurant has not accepted this payout request yet');
        }
        throw new ValidationError(`Withdrawal is already ${existing.status}`);
    }

    const rid = updated.restaurantId?._id || updated.restaurantId;
    if (rid) {
        await FoodNotification.updateMany(
            {
                ownerType: 'RESTAURANT',
                ownerId: new mongoose.Types.ObjectId(String(rid)),
                'metadata.withdrawalId': String(id)
            },
            { $set: { 'metadata.status': nextStatus } }
        ).catch(() => {});
    }

    await notifyWithdrawalDecision(
        'RESTAURANT',
        rid,
        updated,
        nextStatus,
        rejectionReason
    );

    return updated;
}

async function computeRestaurantPayoutSnapshot(restaurantId) {
    const rid = new mongoose.Types.ObjectId(String(restaurantId));
    const [txAgg, wdAgg] = await Promise.all([
        FoodTransaction.aggregate([
            {
                $match: {
                    restaurantId: rid,
                    status: { $in: ['captured', 'authorized'] },
                    'settlement.isRestaurantSettled': { $ne: true }
                }
            },
            { $group: { _id: null, totalEarned: { $sum: '$amounts.restaurantShare' } } }
        ]),
        FoodRestaurantWithdrawal.aggregate([
            { $match: { restaurantId: rid } },
            {
                $group: {
                    _id: { $toLower: { $trim: { input: '$status' } } },
                    total: { $sum: '$amount' }
                }
            }
        ])
    ]);

    const totalEarned = roundMoney(txAgg[0]?.totalEarned || 0);
    let totalPaid = 0;
    let pendingRestaurantWithdrawals = 0;
    let awaitingAcceptanceAmount = 0;
    let readyToPayAmount = 0;

    for (const row of wdAgg) {
        if (row._id === 'approved' || row._id === 'processed') {
            totalPaid += Number(row.total) || 0;
        } else if (row._id === 'pending') {
            pendingRestaurantWithdrawals += Number(row.total) || 0;
        } else if (row._id === 'awaiting_restaurant') {
            awaitingAcceptanceAmount += Number(row.total) || 0;
        } else if (row._id === 'accepted_by_restaurant') {
            readyToPayAmount += Number(row.total) || 0;
        }
    }

    totalPaid = roundMoney(totalPaid);
    pendingRestaurantWithdrawals = roundMoney(pendingRestaurantWithdrawals);
    awaitingAcceptanceAmount = roundMoney(awaitingAcceptanceAmount);
    readyToPayAmount = roundMoney(readyToPayAmount);

    const remainingBalance = Math.max(0, roundMoney(totalEarned - totalPaid));
    const requestableBalance = Math.max(
        0,
        roundMoney(totalEarned - totalPaid - pendingRestaurantWithdrawals - awaitingAcceptanceAmount - readyToPayAmount)
    );

    return {
        totalEarned,
        totalPaid,
        remainingBalance,
        pendingRestaurantWithdrawals,
        awaitingAcceptanceAmount,
        readyToPayAmount,
        requestableBalance
    };
}

export async function getRestaurantPayoutBalances(query = {}) {
    const search = String(query.search || '').trim();
    const filterKey = String(query.filter || 'all').trim().toLowerCase();

    const restaurantFilter = {};
    if (search) {
        const regex = { $regex: search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
        restaurantFilter.$or = [
            { restaurantName: regex },
            { ownerName: regex },
            { ownerPhone: regex },
            { primaryContactNumber: regex },
            { restaurantId: regex }
        ];
    }

    const [restaurants, txTotals, wdTotals, activeAdminRequests, recentWithdrawals] = await Promise.all([
        FoodRestaurant.find(restaurantFilter)
            .select('restaurantName ownerName ownerPhone primaryContactNumber status accountHolderName accountNumber ifscCode accountType upiId upiQrImage payoutAccount createdAt')
            .sort({ createdAt: -1 })
            .lean(),
        FoodTransaction.aggregate([
            {
                $match: {
                    status: { $in: ['captured', 'authorized'] },
                    'settlement.isRestaurantSettled': { $ne: true }
                }
            },
            { $group: { _id: '$restaurantId', totalEarned: { $sum: '$amounts.restaurantShare' }, orderCount: { $sum: 1 } } }
        ]),
        FoodRestaurantWithdrawal.aggregate([
            {
                $group: {
                    _id: {
                        restaurantId: '$restaurantId',
                        status: { $toLower: { $trim: { input: '$status' } } }
                    },
                    total: { $sum: '$amount' }
                }
            }
        ]),
        FoodRestaurantWithdrawal.find({
            initiatedBy: 'admin',
            status: { $in: ['awaiting_restaurant', 'accepted_by_restaurant'] }
        })
            .sort({ createdAt: -1 })
            .lean(),
        FoodRestaurantWithdrawal.find({})
            .sort({ createdAt: -1 })
            .limit(1000)
            .lean()
    ]);

    const earnedMap = new Map(txTotals.map((t) => [String(t._id), { totalEarned: roundMoney(t.totalEarned), orderCount: t.orderCount || 0 }]));
    const wdMap = new Map();
    for (const row of wdTotals) {
        const rid = String(row._id?.restaurantId || '');
        const st = row._id?.status || '';
        if (!rid) continue;
        if (!wdMap.has(rid)) wdMap.set(rid, {});
        wdMap.get(rid)[st] = (wdMap.get(rid)[st] || 0) + (Number(row.total) || 0);
    }

    const activeAdminByRest = new Map();
    for (const reqDoc of activeAdminRequests) {
        const rid = String(reqDoc.restaurantId);
        if (!activeAdminByRest.has(rid)) activeAdminByRest.set(rid, []);
        activeAdminByRest.get(rid).push(reqDoc);
    }

    const historyByRest = new Map();
    for (const w of recentWithdrawals) {
        const rid = String(w.restaurantId);
        if (!historyByRest.has(rid)) historyByRest.set(rid, []);
        const arr = historyByRest.get(rid);
        if (arr.length < 10) arr.push(w);
    }

    let rows = restaurants.map((r) => {
        const rid = String(r._id);
        const earnedInfo = earnedMap.get(rid) || { totalEarned: 0, orderCount: 0 };
        const w = wdMap.get(rid) || {};
        const totalPaid = roundMoney((w.approved || 0) + (w.processed || 0));
        const pendingRestaurantWithdrawals = roundMoney(w.pending || 0);
        const awaitingAcceptanceAmount = roundMoney(w.awaiting_restaurant || 0);
        const readyToPayAmount = roundMoney(w.accepted_by_restaurant || 0);
        const totalEarned = earnedInfo.totalEarned;
        const remainingBalance = Math.max(0, roundMoney(totalEarned - totalPaid));
        const requestableBalance = Math.max(
            0,
            roundMoney(totalEarned - totalPaid - pendingRestaurantWithdrawals - awaitingAcceptanceAmount - readyToPayAmount)
        );
        const activeRequests = activeAdminByRest.get(rid) || [];
        const pa = r.payoutAccount || {};
        const payoutVerified = Boolean(pa.status === 'verified' && pa.confirmed && pa.fundAccountId);

        return {
            _id: r._id,
            id: rid,
            restaurantIdString: `REST${rid.slice(-6).padStart(6, '0')}`,
            restaurantName: r.restaurantName || 'N/A',
            ownerName: r.ownerName || '',
            phone: r.ownerPhone || r.primaryContactNumber || '',
            restaurantStatus: r.status || 'pending',
            orderCount: earnedInfo.orderCount,
            totalEarned,
            totalPaid,
            remainingBalance,
            pendingRestaurantWithdrawals,
            awaitingAcceptanceAmount,
            readyToPayAmount,
            requestableBalance,
            activeAdminRequests: activeRequests,
            recentWithdrawals: historyByRest.get(rid) || [],
            payoutVerified,
            bankDetails: {
                accountHolderName: r.accountHolderName || '',
                accountNumber: r.accountNumber || '',
                ifscCode: r.ifscCode || '',
                accountType: r.accountType || '',
                upiId: r.upiId || '',
                upiQrImage: r.upiQrImage || ''
            }
        };
    });

    const summary = rows.reduce(
        (acc, r) => {
            acc.totalEarned = roundMoney(acc.totalEarned + r.totalEarned);
            acc.totalPaid = roundMoney(acc.totalPaid + r.totalPaid);
            acc.totalRemaining = roundMoney(acc.totalRemaining + r.remainingBalance);
            if (r.remainingBalance > 0) acc.restaurantsWithDue += 1;
            if (r.awaitingAcceptanceAmount > 0) acc.awaitingCount += 1;
            if (r.readyToPayAmount > 0) acc.readyToPayCount += 1;
            return acc;
        },
        {
            totalEarned: 0,
            totalPaid: 0,
            totalRemaining: 0,
            restaurantsWithDue: 0,
            awaitingCount: 0,
            readyToPayCount: 0
        }
    );

    if (filterKey === 'due') {
        rows = rows.filter((r) => r.remainingBalance > 0);
    } else if (filterKey === 'paid') {
        rows = rows.filter((r) => r.totalPaid > 0 && r.remainingBalance <= 0);
    } else if (filterKey === 'awaiting_restaurant') {
        rows = rows.filter((r) => r.awaitingAcceptanceAmount > 0);
    } else if (filterKey === 'accepted_by_restaurant') {
        rows = rows.filter((r) => r.readyToPayAmount > 0);
    }

    rows.sort((a, b) => {
        // Prioritize ready-to-pay & awaiting, then highest remaining balance
        if ((b.readyToPayAmount > 0) !== (a.readyToPayAmount > 0)) {
            return b.readyToPayAmount > 0 ? 1 : -1;
        }
        if ((b.awaitingAcceptanceAmount > 0) !== (a.awaitingAcceptanceAmount > 0)) {
            return b.awaitingAcceptanceAmount > 0 ? 1 : -1;
        }
        return b.remainingBalance - a.remainingBalance;
    });

    return {
        restaurants: rows,
        summary,
        autoPayoutEnabled: isAutoPayoutEnabled()
    };
}

export async function createAdminRestaurantPayoutRequest({ restaurantId, amount, adminNote, adminId } = {}) {
    if (!restaurantId || !mongoose.Types.ObjectId.isValid(String(restaurantId))) {
        throw new ValidationError('Invalid restaurant ID');
    }
    const parsedAmount = roundMoney(Number(amount));
    if (!Number.isFinite(parsedAmount) || parsedAmount < 1) {
        throw new ValidationError('Amount must be at least ₹1');
    }

    const restaurant = await FoodRestaurant.findById(restaurantId)
        .select('restaurantName ownerName ownerPhone accountHolderName accountNumber ifscCode')
        .lean();
    if (!restaurant) {
        throw new ValidationError('Restaurant not found');
    }

    const snapshot = await computeRestaurantPayoutSnapshot(restaurantId);
    if (parsedAmount > snapshot.requestableBalance) {
        throw new ValidationError(`Amount exceeds available requestable balance (₹${snapshot.requestableBalance})`);
    }

    const withdrawal = await FoodRestaurantWithdrawal.create({
        restaurantId,
        amount: parsedAmount,
        status: 'awaiting_restaurant',
        initiatedBy: 'admin',
        requestedByAdminId: adminId && mongoose.Types.ObjectId.isValid(String(adminId)) ? adminId : null,
        adminNote: String(adminNote || '').trim(),
        bankDetails: {
            accountHolderName: restaurant.accountHolderName || '',
            accountNumber: restaurant.accountNumber || '',
            ifscCode: restaurant.ifscCode || '',
            bankName: ''
        }
    });

    // Race check: make sure parallel admin/restaurant requests did not exceed earned balance.
    const after = await computeRestaurantPayoutSnapshot(restaurantId);
    if (after.totalEarned < after.totalPaid + after.pendingRestaurantWithdrawals + after.awaitingAcceptanceAmount + after.readyToPayAmount) {
        await FoodRestaurantWithdrawal.deleteOne({ _id: withdrawal._id, status: 'awaiting_restaurant' });
        throw new ValidationError('Insufficient remaining balance for this payout request');
    }

    const title = '💸 Payout Request from Admin';
    const noteSuffix = withdrawal.adminNote ? ` Note: ${withdrawal.adminNote}` : '';
    const message = `Admin has initiated a payout of ₹${parsedAmount.toLocaleString('en-IN')} for your restaurant. Please accept to receive payment.${noteSuffix}`;

    try {
        await createInboxNotifications({
            notifications: [{
                ownerType: 'RESTAURANT',
                ownerId: String(restaurantId),
                title,
                message,
                link: '/food/restaurant/notifications',
                category: 'payout_request',
                metadata: {
                    type: 'ADMIN_PAYOUT_REQUEST',
                    withdrawalId: String(withdrawal._id),
                    amount: parsedAmount,
                    status: 'awaiting_restaurant',
                    adminNote: withdrawal.adminNote || ''
                }
            }]
        });
    } catch (err) {
        console.error('Failed to create inbox notification for admin payout request:', err);
    }

    try {
        await sendNotificationToOwner({
            ownerType: 'RESTAURANT',
            ownerId: String(restaurantId),
            payload: {
                title,
                body: message,
                silent: true,
                data: {
                    type: 'ADMIN_PAYOUT_REQUEST',
                    withdrawalId: String(withdrawal._id),
                    amount: String(parsedAmount),
                    targetUrl: '/restaurant/notifications',
                    silent: 'true'
                }
            }
        });
    } catch (err) {
        console.error('Failed to send push notification for admin payout request:', err);
    }

    try {
        const io = getIO();
        if (io) {
            io.to(rooms.restaurant(restaurantId)).emit('restaurant_notification', {
                type: 'ADMIN_PAYOUT_REQUEST',
                withdrawalId: String(withdrawal._id),
                amount: parsedAmount,
                title,
                message
            });
        }
    } catch (err) {
        console.error('Failed to emit socket event for admin payout request:', err);
    }

    return withdrawal.toObject();
}

export async function payAcceptedAdminPayoutRequest(id, { transactionId, paymentMethod, adminNote, useAutoPayout } = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new ValidationError('Invalid payout request ID');
    }

    const existing = await FoodRestaurantWithdrawal.findById(id).lean();
    if (!existing) throw new ValidationError('Payout request not found');
    if (existing.status === 'awaiting_restaurant') {
        throw new ValidationError('Restaurant has not accepted this payout request yet');
    }
    if (existing.status !== 'accepted_by_restaurant' && existing.status !== 'pending') {
        throw new ValidationError(`Payout request is already ${existing.status}`);
    }

    if (useAutoPayout && isAutoPayoutEnabled()) {
        const payout = await autoPayWithdrawal('restaurant', id);
        if (payout.paid) {
            const latest = await FoodRestaurantWithdrawal.findById(id).lean();
            await FoodNotification.updateMany(
                {
                    ownerType: 'RESTAURANT',
                    ownerId: new mongoose.Types.ObjectId(String(existing.restaurantId)),
                    'metadata.withdrawalId': String(id)
                },
                { $set: { 'metadata.status': 'approved' } }
            ).catch(() => {});
            await notifyWithdrawalDecision('RESTAURANT', existing.restaurantId, latest || existing, 'approved');
            return latest || existing;
        }
        throw new ValidationError(payout.error || `Auto payout skipped (${payout.skipped || 'not ready'}). Please pay manually with Transaction ID.`);
    }

    const updated = await FoodRestaurantWithdrawal.findOneAndUpdate(
        { _id: id, status: { $in: ['accepted_by_restaurant', 'pending'] } },
        {
            $set: {
                status: 'approved',
                paymentMethod: String(paymentMethod || 'bank_transfer').trim() || 'bank_transfer',
                transactionId: String(transactionId || '').trim(),
                ...(adminNote !== undefined ? { adminNote: String(adminNote).trim() } : {}),
                processedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (!updated) {
        throw new ValidationError('Could not settle payout request');
    }

    await FoodNotification.updateMany(
        {
            ownerType: 'RESTAURANT',
            ownerId: new mongoose.Types.ObjectId(String(updated.restaurantId)),
            'metadata.withdrawalId': String(id)
        },
        { $set: { 'metadata.status': 'approved' } }
    ).catch(() => {});

    const title = '✅ Payout Paid';
    const body = `Your payout of ₹${updated.amount} has been paid${updated.transactionId ? ` (Ref: ${updated.transactionId})` : '.'}`;
    try {
        await sendNotificationToOwner({
            ownerType: 'RESTAURANT',
            ownerId: String(updated.restaurantId),
            payload: { title, body, silent: true, data: { type: 'PAYOUT_PAID', withdrawalId: String(updated._id), silent: 'true' } }
        });
    } catch {}
    try {
        await createInboxNotifications({
            notifications: [{
                ownerType: 'RESTAURANT',
                ownerId: String(updated.restaurantId),
                title,
                message: body,
                category: 'withdrawal',
                metadata: { type: 'PAYOUT_PAID', withdrawalId: String(updated._id), amount: updated.amount, status: 'approved' }
            }]
        });
    } catch {}

    return updated;
}

export async function cancelAdminPayoutRequest(id, { reason } = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new ValidationError('Invalid payout request ID');
    }
    const rejectionReason = String(reason || 'Cancelled by admin').trim();
    const updated = await FoodRestaurantWithdrawal.findOneAndUpdate(
        { _id: id, initiatedBy: 'admin', status: { $in: ['awaiting_restaurant', 'accepted_by_restaurant'] } },
        {
            $set: {
                status: 'rejected',
                rejectionReason,
                processedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (!updated) {
        const existing = await FoodRestaurantWithdrawal.findById(id).select('status').lean();
        if (!existing) throw new ValidationError('Payout request not found');
        throw new ValidationError(`Payout request is already ${existing.status}`);
    }

    await FoodNotification.updateMany(
        {
            ownerType: 'RESTAURANT',
            ownerId: new mongoose.Types.ObjectId(String(updated.restaurantId)),
            'metadata.withdrawalId': String(id)
        },
        { $set: { 'metadata.status': 'rejected' } }
    ).catch(() => {});

    return updated;
}

export async function getDeliveryWithdrawals(query = {}) {
    const limit = parseInt(query.limit, 10) || 100;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const formatDeliveryWithdrawalLabel = (s) => {
        const val = String(s || '').toLowerCase();
        if (val === 'awaiting_delivery') return 'Awaiting Delivery';
        if (val === 'accepted_by_delivery') return 'Accepted By Delivery';
        if (val === 'approved') return 'Approved';
        if (val === 'rejected') return 'Rejected';
        if (val === 'pending') return 'Pending';
        return val ? val.charAt(0).toUpperCase() + val.slice(1) : 'Pending';
    };

    const filter = {};
    if (query.status && query.status !== 'All') {
        const normalizedStatus = String(query.status).trim().toLowerCase().replace(/\s+/g, '_');
        filter.status = normalizedStatus;
    }

    if (query.search) {
        // Search by amount or placeholder for name (name requires join usually)
        if (!isNaN(query.search)) {
            filter.amount = Number(query.search);
        }
    }

    const [withdrawals, total] = await Promise.all([
        FoodDeliveryWithdrawal.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('deliveryPartnerId', 'name phone profilePartnerId upiId upiQrCode')
            .lean(),
        FoodDeliveryWithdrawal.countDocuments(filter)
    ]);

    const requests = withdrawals.map((w) => ({
        ...w,
        id: w._id,
        deliveryName: w.deliveryPartnerId?.name || 'N/A',
        deliveryPhone: w.deliveryPartnerId?.phone || 'N/A',
        deliveryIdString: w.deliveryPartnerId?.profilePartnerId || w.deliveryPartnerId?.phone || 'N/A',
        rawStatus: w.status,
        initiatedBy: w.initiatedBy || 'delivery',
        status: formatDeliveryWithdrawalLabel(w.status)
    }));

    return { requests, total, page, limit };
}

export async function updateDeliveryWithdrawalStatus(id, { status, adminNote, rejectionReason, transactionId }) {
    if (!id || !mongoose.Types.ObjectId.isValid(id)) throw new ValidationError('Invalid withdrawal ID');

    // pending | accepted_by_delivery -> approved | rejected ('processed' is treated as approved).
    const requested = String(status || '').trim().toLowerCase();
    const nextStatus = requested === 'processed' ? 'approved' : requested;
    if (!['approved', 'rejected'].includes(nextStatus)) {
        throw new ValidationError('Status must be approved or rejected');
    }

    const update = {
        status: nextStatus,
        adminNote,
        rejectionReason,
        transactionId,
        processedAt: new Date()
    };

    // Atomic claim FIRST: flips pending/accepted_by_delivery -> decided exactly once, so two admins
    // (or a double click) can never debit the wallet twice.
    const claimed = await FoodDeliveryWithdrawal.findOneAndUpdate(
        { _id: id, status: { $in: ['pending', 'accepted_by_delivery'] } },
        { $set: update },
        { new: false, runValidators: true }
    ).lean();

    if (!claimed) {
        const existing = await FoodDeliveryWithdrawal.findById(id).select('status').lean();
        if (!existing) throw new ValidationError('Withdrawal request not found');
        if (existing.status === 'awaiting_delivery') {
            throw new ValidationError('Delivery partner has not accepted this payout request yet');
        }
        throw new ValidationError(`Withdrawal is already ${existing.status}`);
    }

    if (nextStatus === 'approved') {
        const amount = Number(claimed.amount || 0);
        if (amount > 0) {
            try {
                await debitDeliveryForWithdrawal(claimed, { transactionId });
            } catch (err) {
                // Debit failed: put the request back to previous status so nothing is half-done.
                await FoodDeliveryWithdrawal.updateOne(
                    { _id: id, status: 'approved' },
                    { $set: { status: claimed.status || 'pending' }, $unset: { processedAt: '', transactionId: '' } }
                );
                throw err;
            }
        }
    }

    await FoodNotification.updateMany(
        {
            ownerType: 'DELIVERY_PARTNER',
            ownerId: new mongoose.Types.ObjectId(String(claimed.deliveryPartnerId)),
            'metadata.withdrawalId': String(id)
        },
        { $set: { 'metadata.status': nextStatus } }
    ).catch(() => {});

    await notifyWithdrawalDecision('DELIVERY_PARTNER', claimed.deliveryPartnerId, claimed, nextStatus, rejectionReason);

    return FoodDeliveryWithdrawal.findById(id)
        .populate('deliveryPartnerId', 'name phone profilePartnerId')
        .lean();
}

export async function getDeliveryPayoutBalances(query = {}) {
    const search = typeof query.search === 'string' ? query.search.trim() : '';
    const filterStatus = String(query.filter || 'all').trim().toLowerCase();

    const partnerFilter = { status: 'approved', requestType: { $ne: 'VEHICLE_CHANGE' } };
    if (search) {
        const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        partnerFilter.$or = [
            { name: rx },
            { phone: rx },
            { profilePartnerId: rx }
        ];
    }

    const partners = await FoodDeliveryPartner.find(partnerFilter)
        .select('name phone profilePartnerId bankAccountNumber bankIfscCode bankName bankAccountHolderName upiId upiQrCode payoutAccount')
        .sort({ createdAt: -1 })
        .lean();

    const partnerIds = partners.map((p) => p._id);

    const allWithdrawals = partnerIds.length > 0
        ? await FoodDeliveryWithdrawal.find({ deliveryPartnerId: { $in: partnerIds } })
            .sort({ createdAt: -1 })
            .lean()
        : [];

    const withdrawalsByPartner = new Map();
    for (const w of allWithdrawals) {
        const key = String(w.deliveryPartnerId);
        if (!withdrawalsByPartner.has(key)) withdrawalsByPartner.set(key, []);
        withdrawalsByPartner.get(key).push(w);
    }

    const rows = await Promise.all(partners.map(async (p) => {
        const key = String(p._id);
        const wallet = await getDeliveryPartnerWalletEnhanced(key);
        const list = withdrawalsByPartner.get(key) || [];
        const activeAdminRequests = list.filter(
            (w) => w.initiatedBy === 'admin' && ['awaiting_delivery', 'accepted_by_delivery'].includes(w.status)
        );
        const pa = p.payoutAccount || null;
        const payoutVerified = Boolean(pa?.status === 'verified' && pa?.confirmed && pa?.fundAccountId);

        const cashInHand = roundMoney(wallet?.cashInHand || 0);
        const grossRemainingBalance = roundMoney(wallet?.remainingBalance ?? wallet?.pocketBalance ?? 0);
        const netRemainingBalance = Math.max(0, roundMoney(grossRemainingBalance - cashInHand));
        const netRequestableBalance = Math.max(0, roundMoney((wallet?.pocketBalance || 0) - cashInHand));

        return {
            id: key,
            name: p.name || 'Unnamed Partner',
            phone: p.phone || '',
            partnerIdString: p.profilePartnerId || p.phone || '',
            totalOrderEarnings: roundMoney(wallet?.totalEarned || 0),
            totalBonus: roundMoney(wallet?.totalBonus || 0),
            totalEarned: roundMoney(wallet?.totalEarnedCombined ?? ((wallet?.totalEarned || 0) + (wallet?.totalBonus || 0))),
            totalPaid: roundMoney(wallet?.totalPaid ?? wallet?.totalWithdrawn ?? 0),
            grossRemainingBalance,
            remainingBalance: netRemainingBalance,
            pendingDeliveryWithdrawals: roundMoney(wallet?.pendingWithdrawalsOnly || 0),
            awaitingAcceptanceAmount: roundMoney(wallet?.awaitingAcceptanceAmount || 0),
            readyToPayAmount: roundMoney(wallet?.readyToPayAmount || 0),
            requestableBalance: netRequestableBalance,
            cashInHand,
            totalDeliveries: Number(wallet?.totalDeliveries || 0),
            payoutVerified,
            bankDetails: {
                accountNumber: p.bankAccountNumber || '',
                ifscCode: p.bankIfscCode || '',
                bankName: p.bankName || '',
                accountHolderName: p.bankAccountHolderName || '',
                upiId: p.upiId || '',
                upiQrCode: p.upiQrCode || ''
            },
            activeAdminRequests,
            recentWithdrawals: list.slice(0, 10)
        };
    }));

    const summary = rows.reduce(
        (acc, r) => {
            acc.totalEarned = roundMoney(acc.totalEarned + r.totalEarned);
            acc.totalPaid = roundMoney(acc.totalPaid + r.totalPaid);
            acc.totalCashInHand = roundMoney(acc.totalCashInHand + r.cashInHand);
            acc.totalRemaining = roundMoney(acc.totalRemaining + r.remainingBalance);
            if (r.remainingBalance > 0) acc.partnersWithDue += 1;
            acc.awaitingCount += r.activeAdminRequests.filter((x) => x.status === 'awaiting_delivery').length;
            acc.readyToPayCount += r.activeAdminRequests.filter((x) => x.status === 'accepted_by_delivery').length;
            return acc;
        },
        { totalEarned: 0, totalPaid: 0, totalCashInHand: 0, totalRemaining: 0, partnersWithDue: 0, awaitingCount: 0, readyToPayCount: 0 }
    );

    const filteredRows = rows.filter((r) => {
        if (filterStatus === 'due') return r.remainingBalance > 0;
        if (filterStatus === 'awaiting_delivery') return r.activeAdminRequests.some((x) => x.status === 'awaiting_delivery');
        if (filterStatus === 'accepted_by_delivery') return r.activeAdminRequests.some((x) => x.status === 'accepted_by_delivery');
        if (filterStatus === 'paid') return r.totalPaid > 0 && r.remainingBalance <= 0;
        return true;
    });

    return {
        partners: filteredRows,
        summary,
        autoPayoutEnabled: isAutoPayoutEnabled()
    };
}

export async function createAdminDeliveryPayoutRequest({ deliveryPartnerId, amount, adminNote, adminId } = {}) {
    if (!deliveryPartnerId || !mongoose.Types.ObjectId.isValid(String(deliveryPartnerId))) {
        throw new ValidationError('Invalid delivery partner ID');
    }
    const parsedAmount = roundMoney(Number(amount));
    if (!Number.isFinite(parsedAmount) || parsedAmount < 1) {
        throw new ValidationError('Minimum payout request amount is ₹1');
    }

    const partner = await FoodDeliveryPartner.findById(deliveryPartnerId).lean();
    if (!partner) throw new ValidationError('Delivery partner not found');

    const before = await getDeliveryPartnerWalletEnhanced(deliveryPartnerId);
    const cashInHand = roundMoney(before.cashInHand || 0);
    const maxPayableAfterCash = Math.max(0, roundMoney(before.pocketBalance - cashInHand));
    if (parsedAmount > maxPayableAfterCash) {
        throw new ValidationError(
            cashInHand > 0
                ? `Amount exceeds net payout balance after Cash in Hand of ₹${cashInHand.toFixed(2)} (Max: ₹${maxPayableAfterCash.toFixed(2)})`
                : `Amount exceeds available payout balance (₹${maxPayableAfterCash.toFixed(2)})`
        );
    }

    const withdrawal = await FoodDeliveryWithdrawal.create({
        deliveryPartnerId: partner._id,
        amount: parsedAmount,
        status: 'awaiting_delivery',
        initiatedBy: 'admin',
        requestedByAdminId: adminId && mongoose.Types.ObjectId.isValid(String(adminId)) ? adminId : null,
        paymentMethod: partner.upiId ? 'upi' : 'bank_transfer',
        bankDetails: {
            accountNumber: partner.bankAccountNumber || '',
            ifscCode: partner.bankIfscCode || '',
            bankName: partner.bankName || '',
            accountHolderName: partner.bankAccountHolderName || partner.name || ''
        },
        upiId: partner.upiId || '',
        upiQrCode: partner.upiQrCode || '',
        adminNote: String(adminNote || '').trim()
    });

    // Race guard against parallel admin/rider requests
    const after = await getDeliveryPartnerWalletEnhanced(deliveryPartnerId);
    const afterCashInHand = roundMoney(after.cashInHand || 0);
    if (roundMoney(after.pocketBalanceRaw - afterCashInHand) < 0) {
        await FoodDeliveryWithdrawal.deleteOne({ _id: withdrawal._id, status: 'awaiting_delivery' });
        throw new ValidationError('Insufficient remaining balance after Cash in Hand for this payout request');
    }

    const title = '💸 Payout Request from Admin';
    const message = `Admin has initiated a payout request of ₹${parsedAmount.toFixed(2)}. Please open Notifications or Pocket & accept so admin can release the payment.`;

    try {
        await createInboxNotifications({
            notifications: [{
                ownerType: 'DELIVERY_PARTNER',
                ownerId: partner._id,
                title,
                message,
                link: '/food/delivery/notifications',
                category: 'payout_request',
                metadata: {
                    type: 'ADMIN_PAYOUT_REQUEST',
                    withdrawalId: String(withdrawal._id),
                    amount: parsedAmount,
                    status: 'awaiting_delivery',
                    adminNote: withdrawal.adminNote || ''
                }
            }]
        });
    } catch (err) {
        console.error('Failed to create inbox notification for admin delivery payout request:', err);
    }

    try {
        await sendNotificationToOwner({
            ownerType: 'DELIVERY_PARTNER',
            ownerId: String(deliveryPartnerId),
            payload: {
                title,
                body: message,
                silent: true,
                data: {
                    type: 'ADMIN_PAYOUT_REQUEST',
                    withdrawalId: String(withdrawal._id),
                    amount: String(parsedAmount),
                    targetUrl: '/food/delivery/notifications',
                    silent: 'true'
                }
            }
        });
    } catch (err) {
        console.error('Failed to send push notification for admin delivery payout request:', err);
    }

    try {
        const io = getIO();
        if (io && rooms?.delivery) {
            io.to(rooms.delivery(deliveryPartnerId)).emit('delivery_notification', {
                type: 'ADMIN_PAYOUT_REQUEST',
                withdrawalId: String(withdrawal._id),
                amount: parsedAmount,
                title,
                message
            });
        }
    } catch (err) {
        console.error('Failed to emit socket event for admin delivery payout request:', err);
    }

    return withdrawal.toObject();
}

export async function payAcceptedAdminDeliveryPayoutRequest(id, { transactionId, paymentMethod, adminNote, useAutoPayout } = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new ValidationError('Invalid payout request ID');
    }

    const existing = await FoodDeliveryWithdrawal.findById(id).lean();
    if (!existing) throw new ValidationError('Payout request not found');
    if (existing.status === 'awaiting_delivery') {
        throw new ValidationError('Delivery partner has not accepted this payout request yet');
    }
    if (existing.status !== 'accepted_by_delivery' && existing.status !== 'pending') {
        throw new ValidationError(`Payout request is already ${existing.status}`);
    }

    if (useAutoPayout && isAutoPayoutEnabled()) {
        const payout = await autoPayWithdrawal('delivery', id);
        if (payout.paid) {
            const latest = await FoodDeliveryWithdrawal.findById(id).lean();
            await FoodNotification.updateMany(
                {
                    ownerType: 'DELIVERY_PARTNER',
                    ownerId: new mongoose.Types.ObjectId(String(existing.deliveryPartnerId)),
                    'metadata.withdrawalId': String(id)
                },
                { $set: { 'metadata.status': 'approved' } }
            ).catch(() => {});
            await notifyWithdrawalDecision('DELIVERY_PARTNER', existing.deliveryPartnerId, latest || existing, 'approved');
            return latest || existing;
        }
        throw new ValidationError(payout.error || `Auto payout skipped (${payout.skipped || 'not ready'}). Please pay manually with Transaction ID.`);
    }

    const updated = await FoodDeliveryWithdrawal.findOneAndUpdate(
        { _id: id, status: { $in: ['accepted_by_delivery', 'pending'] } },
        {
            $set: {
                status: 'approved',
                paymentMethod: String(paymentMethod || existing.paymentMethod || 'bank_transfer').trim() || 'bank_transfer',
                transactionId: String(transactionId || '').trim(),
                ...(adminNote !== undefined ? { adminNote: String(adminNote).trim() } : {}),
                processedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (!updated) {
        throw new ValidationError('Could not settle payout request');
    }

    try {
        await debitDeliveryForWithdrawal(updated, { transactionId: updated.transactionId, adminPayout: true });
    } catch (err) {
        await FoodDeliveryWithdrawal.updateOne(
            { _id: id, status: 'approved' },
            { $set: { status: existing.status }, $unset: { processedAt: '', transactionId: '' } }
        );
        throw err;
    }

    await FoodNotification.updateMany(
        {
            ownerType: 'DELIVERY_PARTNER',
            ownerId: new mongoose.Types.ObjectId(String(updated.deliveryPartnerId)),
            'metadata.withdrawalId': String(id)
        },
        { $set: { 'metadata.status': 'approved' } }
    ).catch(() => {});

    const title = '✅ Payout Paid';
    const body = `Your payout of ₹${updated.amount} has been paid${updated.transactionId ? ` (Ref: ${updated.transactionId})` : '.'}`;
    try {
        await sendNotificationToOwner({
            ownerType: 'DELIVERY_PARTNER',
            ownerId: String(updated.deliveryPartnerId),
            payload: { title, body, silent: true, data: { type: 'PAYOUT_PAID', withdrawalId: String(updated._id), targetUrl: '/food/delivery/notifications', silent: 'true' } }
        });
    } catch {}
    try {
        await createInboxNotifications({
            notifications: [{
                ownerType: 'DELIVERY_PARTNER',
                ownerId: new mongoose.Types.ObjectId(String(updated.deliveryPartnerId)),
                title,
                message: body,
                link: '/food/delivery/notifications',
                category: 'withdrawal',
                metadata: { type: 'PAYOUT_PAID', withdrawalId: String(updated._id), amount: updated.amount, status: 'approved' }
            }]
        });
    } catch {}
    try {
        const io = getIO();
        if (io && rooms?.delivery) {
            io.to(rooms.delivery(updated.deliveryPartnerId)).emit('delivery_notification', {
                type: 'PAYOUT_PAID',
                withdrawalId: String(updated._id),
                amount: updated.amount,
                title,
                message: body
            });
        }
    } catch {}

    return updated;
}

export async function cancelAdminDeliveryPayoutRequest(id, { reason } = {}) {
    if (!id || !mongoose.Types.ObjectId.isValid(String(id))) {
        throw new ValidationError('Invalid payout request ID');
    }
    const rejectionReason = String(reason || 'Cancelled by admin').trim();
    const updated = await FoodDeliveryWithdrawal.findOneAndUpdate(
        { _id: id, initiatedBy: 'admin', status: { $in: ['awaiting_delivery', 'accepted_by_delivery'] } },
        {
            $set: {
                status: 'rejected',
                rejectionReason,
                processedAt: new Date()
            }
        },
        { new: true }
    ).lean();

    if (!updated) {
        throw new ValidationError('Active admin delivery payout request not found');
    }

    await FoodNotification.updateMany(
        {
            ownerType: 'DELIVERY_PARTNER',
            ownerId: new mongoose.Types.ObjectId(String(updated.deliveryPartnerId)),
            'metadata.withdrawalId': String(id)
        },
        { $set: { 'metadata.status': 'rejected' } }
    ).catch(() => {});

    try {
        const io = getIO();
        if (io && rooms?.delivery) {
            io.to(rooms.delivery(updated.deliveryPartnerId)).emit('delivery_notification', {
                type: 'PAYOUT_CANCELLED',
                withdrawalId: String(updated._id),
                amount: updated.amount,
                title: 'Payout Request Cancelled',
                message: rejectionReason
            });
        }
    } catch {}

    return updated;
}

/**
 * Fetch delivery partner wallets with financial summary
 */
export async function getDeliveryWallets(query = {}) {
    const limit = parseInt(query.limit, 10) || 20;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const filter = { status: 'approved', requestType: { $ne: 'VEHICLE_CHANGE' } };
    if (query.search) {
        filter.$or = [
            { name: new RegExp(query.search, 'i') },
            { phone: new RegExp(query.search, 'i') }
        ];
    }

    const [partners, total] = await Promise.all([
        FoodDeliveryPartner.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .lean(),
        FoodDeliveryPartner.countDocuments(filter)
    ]);

    const cashLimitSettings = await FoodDeliveryCashLimit.findOne({ isActive: true }).lean();
    const globalLimit = Number(cashLimitSettings?.deliveryCashLimit || 0);

    const wallets = await Promise.all(partners.map(async (p) => {
        const wallet = await getDeliveryPartnerWalletEnhanced(p._id);

        return {
            walletId: wallet?._id,
            deliveryId: p._id,
            name: p.name,
            deliveryIdString: p.phone,
            pocketBalance: Number(wallet?.pocketBalance || 0),
            remainingCashLimit: Number(wallet?.availableCashLimit || 0),
            cashCollected: Number(wallet?.cashInHand || 0),
            totalEarning: Number(wallet?.totalEarned || 0),
            bonus: Number(wallet?.totalBonus || 0),
            totalWithdrawn: Number(wallet?.totalWithdrawn || 0),
            totalDeliveries: Number(wallet?.totalDeliveries || 0)
        };
    }));

    return {
        wallets,
        pagination: {
            total,
            page,
            limit,
            pages: Math.ceil(total / limit) || 1
        }
    };
}

export async function updateDeliveryBoyWallet(dto) {
    const { deliveryId, pocketBalance, cashInHand } = dto;
    const wallet = await getDeliveryPartnerWalletEnhanced(deliveryId);

    // Adjust Pocket Balance via Bonus (>0) or Wallet Debit (<0)
    const pocketDiff = Math.round((Number(pocketBalance) - wallet.pocketBalance) * 100) / 100;
    if (pocketDiff > 0.01) {
        await DeliveryBonusTransaction.create({
            deliveryPartnerId: deliveryId,
            amount: pocketDiff,
            reference: 'Admin manual adjustment',
            transactionId: generateBonusTransactionId()
        });
    } else if (pocketDiff < -0.01) {
        const { debitWallet } = await import('../../../../core/payments/wallet.service.js');
        await debitWallet({
            entityType: 'deliveryBoy',
            entityId: String(deliveryId),
            amount: Math.abs(pocketDiff),
            description: 'Admin manual pocket balance adjustment',
            category: 'adjustment',
            allowNegative: true
        });
    }

    // Adjust Cash In Hand via Deposit/Adjustment (Deposit reduces cashInHand)
    const cashDiff = wallet.cashInHand - Number(cashInHand);
    if (Math.abs(cashDiff) > 0.01) {
        await FoodDeliveryCashDeposit.create({
            deliveryPartnerId: deliveryId,
            amount: cashDiff,
            status: 'Completed',
            paymentMethod: 'cash',
            razorpayOrderId: 'manual_adj_' + Date.now()
        });
    }

    const updated = await getDeliveryPartnerWalletEnhanced(deliveryId);
    return {
        walletId: updated?._id,
        deliveryId: deliveryId,
        pocketBalance: updated.pocketBalance,
        cashInHand: updated.cashInHand,
        remainingCashLimit: updated.availableCashLimit,
        availableCashLimit: updated.availableCashLimit
    };
}

/**
 * Fetch cash limit settlement (deposit) transactions
 */
export async function getCashLimitSettlements(query = {}) {
    const limit = parseInt(query.limit, 10) || 20;
    const page = parseInt(query.page, 10) || 1;
    const skip = (page - 1) * limit;

    const filter = {};
    if (query.search) {
        const term = String(query.search).trim();
        // Search by razorpay ID or find partner IDs to search by partner
        if (term.startsWith('pay_')) {
            filter.razorpayPaymentId = term;
        } else {
            const searchRegex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            const partners = await FoodDeliveryPartner.find({
                $or: [
                    { name: searchRegex },
                    { phone: searchRegex },
                    { profilePartnerId: searchRegex }
                ]
            }).select('_id').lean();

            if (partners.length > 0) {
                filter.deliveryPartnerId = { $in: partners.map(p => p._id) };
            } else {
                // Force empty result if search matches no partners
                filter._id = null;
            }
        }
    }

    const [deposits, total] = await Promise.all([
        FoodDeliveryCashDeposit.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate('deliveryPartnerId', 'name phone')
            .lean(),
        FoodDeliveryCashDeposit.countDocuments(filter)
    ]);

    const transactions = deposits.map((d) => ({
        id: d._id,
        createdAt: d.createdAt,
        deliveryId: d.deliveryPartnerId?._id,
        deliveryName: d.deliveryPartnerId?.name || 'N/A',
        deliveryIdString: d.deliveryPartnerId?.phone || 'N/A',
        amount: Number(d.amount || 0),
        status: d.status,
        razorpayPaymentId: d.razorpayPaymentId || '-'
    }));

    return {
        transactions,
        pagination: {
            total,
            page,
            limit,
            pages: Math.ceil(total / limit) || 1
        }
    };
}

let sidebarBadgesCache = { data: null, timestamp: 0 };
export function invalidateSidebarBadgesCache() {
    sidebarBadgesCache = { data: null, timestamp: 0 };
}

export async function getSidebarBadges() {
    const now = Date.now();
    if (sidebarBadgesCache.data && (now - sidebarBadgesCache.timestamp < 15000)) {
        return sidebarBadgesCache.data;
    }

    try {
        const [
            pendingRestaurants,
            pendingDeliveryPartners,
            pendingFoods,
            pendingAddons,
            pendingOrders,
            pendingOfflinePayments,
            pendingRestaurantWithdrawals,
            pendingDeliveryWithdrawals,
            openUserSupportTickets,
            openDeliverySupportTickets,
            pendingEarningAddons,
            pendingSafetyReports,
            pendingEmergencyHelp,
            pendingRestaurantComplaints,
            pendingCategories,
            orderFacetResult,
        ] = await Promise.all([
            FoodRestaurant.countDocuments({ status: 'pending' }),
            FoodDeliveryPartner.countDocuments({ status: 'pending' }),
            FoodItem.countDocuments({ approvalStatus: 'pending' }),
            FoodAddon.countDocuments({ approvalStatus: 'pending' }),
            FoodOrder.countDocuments({ orderStatus: { $in: ['created', 'placed', 'confirmed'] } }),
            FoodOrder.countDocuments({ 'payment.method': 'cash', orderStatus: { $in: ['created', 'placed', 'confirmed'] } }),
            FoodRestaurantWithdrawal.countDocuments({ status: 'pending' }),
            FoodDeliveryWithdrawal.countDocuments({ status: 'pending' }),
            FoodSupportTicket.countDocuments({ status: 'open', userId: { $exists: true }, restaurantId: { $exists: false } }),
            DeliverySupportTicket.countDocuments({ status: 'open' }),
            FoodEarningAddonHistory.countDocuments({ status: 'pending' }),
            FoodSafetyEmergencyReport.countDocuments({ status: 'pending' }),
            FoodDeliveryEmergencyHelp.countDocuments({ status: 'pending' }),
            FoodSupportTicket.countDocuments({ status: 'open', restaurantId: { $exists: true } }),
            FoodCategory.countDocuments({ approvalStatus: 'pending' }),
            FoodOrder.aggregate([
                {
                    $facet: {
                        foodAll: [{ $match: { orderType: { $ne: 'quick' } } }, { $count: 'c' }],
                        foodScheduled: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: 'scheduled' } }, { $count: 'c' }],
                        foodPending: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: { $in: ['created', 'placed', 'confirmed'] } } }, { $count: 'c' }],
                        foodProcessing: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: { $in: ['preparing', 'ready_for_pickup'] } } }, { $count: 'c' }],
                        foodOnTheWay: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: 'picked_up' } }, { $count: 'c' }],
                        foodDelivered: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: 'delivered' } }, { $count: 'c' }],
                        foodCancelled: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: { $in: ['cancelled_by_admin', 'cancelled_by_user'] } } }, { $count: 'c' }],
                        foodRestaurantCancelled: [{ $match: { orderType: { $ne: 'quick' }, orderStatus: 'cancelled_by_restaurant' } }, { $count: 'c' }],
                        foodPaymentFailed: [{ $match: { orderType: { $ne: 'quick' }, 'payment.status': 'failed' } }, { $count: 'c' }],
                        foodRefunded: [{ $match: { orderType: { $ne: 'quick' }, 'payment.status': 'refunded' } }, { $count: 'c' }],
                        foodOfflinePayments: [{ $match: { orderType: { $ne: 'quick' }, 'payment.method': 'cash' } }, { $count: 'c' }],
                        quickAll: [{ $match: { orderType: 'quick' } }, { $count: 'c' }],
                        quickScheduled: [{ $match: { orderType: 'quick', orderStatus: 'scheduled' } }, { $count: 'c' }],
                        quickPending: [{ $match: { orderType: 'quick', orderStatus: { $in: ['created', 'placed', 'confirmed'] } } }, { $count: 'c' }],
                        quickProcessing: [{ $match: { orderType: 'quick', orderStatus: { $in: ['preparing', 'ready_for_pickup'] } } }, { $count: 'c' }],
                        quickOnTheWay: [{ $match: { orderType: 'quick', orderStatus: 'picked_up' } }, { $count: 'c' }],
                        quickDelivered: [{ $match: { orderType: 'quick', orderStatus: 'delivered' } }, { $count: 'c' }],
                        quickCancelled: [{ $match: { orderType: 'quick', orderStatus: { $in: ['cancelled_by_admin', 'cancelled_by_user'] } } }, { $count: 'c' }],
                        quickRestaurantCancelled: [{ $match: { orderType: 'quick', orderStatus: 'cancelled_by_restaurant' } }, { $count: 'c' }],
                        quickPaymentFailed: [{ $match: { orderType: 'quick', 'payment.status': 'failed' } }, { $count: 'c' }],
                        quickRefunded: [{ $match: { orderType: 'quick', 'payment.status': 'refunded' } }, { $count: 'c' }],
                        quickOfflinePayments: [{ $match: { orderType: 'quick', 'payment.method': 'cash' } }, { $count: 'c' }]
                    }
                }
            ]).catch(() => [{}])
        ]);

        const f = orderFacetResult?.[0] || {};
        const getC = (k) => Number(f[k]?.[0]?.c || 0);

        const orderCountFoodAll = getC('foodAll');
        const orderCountFoodScheduled = getC('foodScheduled');
        const orderCountFoodPending = getC('foodPending');
        const orderCountFoodProcessing = getC('foodProcessing');
        const orderCountFoodOnTheWay = getC('foodOnTheWay');
        const orderCountFoodDelivered = getC('foodDelivered');
        const orderCountFoodCancelled = getC('foodCancelled');
        const orderCountFoodRestaurantCancelled = getC('foodRestaurantCancelled');
        const orderCountFoodPaymentFailed = getC('foodPaymentFailed');
        const orderCountFoodRefunded = getC('foodRefunded');
        const orderCountFoodOfflinePayments = getC('foodOfflinePayments');
        const orderCountFoodReturned = 0;

        const orderCountQuickAll = getC('quickAll');
        const orderCountQuickScheduled = getC('quickScheduled');
        const orderCountQuickPending = getC('quickPending');
        const orderCountQuickProcessing = getC('quickProcessing');
        const orderCountQuickOnTheWay = getC('quickOnTheWay');
        const orderCountQuickDelivered = getC('quickDelivered');
        const orderCountQuickCancelled = getC('quickCancelled');
        const orderCountQuickRestaurantCancelled = getC('quickRestaurantCancelled');
        const orderCountQuickPaymentFailed = getC('quickPaymentFailed');
        const orderCountQuickRefunded = getC('quickRefunded');
        const orderCountQuickOfflinePayments = getC('quickOfflinePayments');
        const orderCountQuickReturned = 0;

        const result = {
            restaurants: pendingRestaurants,
            deliveryPartners: pendingDeliveryPartners,
            foods: pendingFoods + pendingAddons,
            foodApprovals: pendingFoods,
            addons: pendingAddons,
            categories: pendingCategories,
            orders: pendingOrders,
            offlinePayments: pendingOfflinePayments,
            restaurantWithdrawals: pendingRestaurantWithdrawals,
            deliveryWithdrawals: pendingDeliveryWithdrawals,
            userSupportTickets: openUserSupportTickets,
            deliverySupportTickets: openDeliverySupportTickets,
            earningAddons: pendingEarningAddons,
            safetyReports: pendingSafetyReports,
            emergencyHelp: pendingEmergencyHelp,
            restaurantComplaints: pendingRestaurantComplaints,
            // Per-status order counts
            orderCounts: {
                all: orderCountFoodAll + orderCountQuickAll,
                scheduled: orderCountFoodScheduled + orderCountQuickScheduled,
                pending: orderCountFoodPending + orderCountQuickPending,
                processing: orderCountFoodProcessing + orderCountQuickProcessing,
                foodOnTheWay: orderCountFoodOnTheWay + orderCountQuickOnTheWay,
                delivered: orderCountFoodDelivered + orderCountQuickDelivered,
                cancelled: orderCountFoodCancelled + orderCountQuickCancelled,
                restaurantCancelled: orderCountFoodRestaurantCancelled + orderCountQuickRestaurantCancelled,
                paymentFailed: orderCountFoodPaymentFailed + orderCountQuickPaymentFailed,
                refunded: orderCountFoodRefunded + orderCountQuickRefunded,
                offlinePayments: orderCountFoodOfflinePayments + orderCountQuickOfflinePayments,
                returned: orderCountFoodReturned + orderCountQuickReturned,
            },
            foodOrderCounts: {
                all: orderCountFoodAll,
                scheduled: orderCountFoodScheduled,
                pending: orderCountFoodPending,
                processing: orderCountFoodProcessing,
                foodOnTheWay: orderCountFoodOnTheWay,
                delivered: orderCountFoodDelivered,
                cancelled: orderCountFoodCancelled,
                restaurantCancelled: orderCountFoodRestaurantCancelled,
                paymentFailed: orderCountFoodPaymentFailed,
                refunded: orderCountFoodRefunded,
                offlinePayments: orderCountFoodOfflinePayments,
                returned: orderCountFoodReturned,
            },
            quickOrderCounts: {
                all: orderCountQuickAll,
                scheduled: orderCountQuickScheduled,
                pending: orderCountQuickPending,
                processing: orderCountQuickProcessing,
                foodOnTheWay: orderCountQuickOnTheWay,
                delivered: orderCountQuickDelivered,
                cancelled: orderCountQuickCancelled,
                restaurantCancelled: orderCountQuickRestaurantCancelled,
                paymentFailed: orderCountQuickPaymentFailed,
                refunded: orderCountQuickRefunded,
                offlinePayments: orderCountQuickOfflinePayments,
                returned: orderCountQuickReturned,
            },
        };

        sidebarBadgesCache = { data: result, timestamp: Date.now() };
        return result;
    } catch (error) {
        console.error('Error fetching sidebar badges:', error);
        return {};
    }
}

const USER_CANCEL_FULL_REFUND_WINDOW_MS = 30 * 1000;
// Refunds are only issued for restaurant / platform(admin) cancellations - never for user-cancelled orders.
const CANCELLED_ORDER_STATUSES_FOR_REFUND = ['cancelled_by_restaurant', 'cancelled_by_admin'];

function isOnlinePrepaidMethod(method) {
    return ['razorpay', 'razorpay_qr'].includes(String(method || '').trim().toLowerCase());
}

function getUserCancellationElapsedMs(order) {
    const createdAt = order?.createdAt ? new Date(order.createdAt) : null;
    if (!createdAt || Number.isNaN(createdAt.getTime())) return null;

    const history = Array.isArray(order?.statusHistory) ? [...order.statusHistory].reverse() : [];
    const cancelledEntry = history.find((entry) => String(entry?.to || '') === 'cancelled_by_user');
    const cancelledAtCandidate = cancelledEntry?.at || order?.updatedAt || null;
    if (!cancelledAtCandidate) return null;

    const cancelledAt = new Date(cancelledAtCandidate);
    if (Number.isNaN(cancelledAt.getTime())) return null;
    return cancelledAt.getTime() - createdAt.getTime();
}

export async function processRefund(orderId, refundAmount, refundTo) {
    if (!orderId || !mongoose.Types.ObjectId.isValid(String(orderId))) {
        throw new ValidationError('Invalid order id');
    }

    const order = await FoodOrder.findById(orderId);
    if (!order) {
        throw new ValidationError('Order not found');
    }

    if (!CANCELLED_ORDER_STATUSES_FOR_REFUND.includes(String(order.orderStatus || ''))) {
        throw new ValidationError('Refund is only available for orders cancelled by the restaurant or platform');
    }

    if (!['paid', 'refunded'].includes(String(order.payment?.status || '').toLowerCase())) {
        throw new ValidationError('Refund is only available for orders that were paid online');
    }

    if (order.payment?.refund?.status === 'processed' || order.payment?.status === 'refunded') {
        throw new ValidationError('Refund already processed for this order');
    }

    const totalAmount = Number(order?.pricing?.total || 0);
    if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
        throw new ValidationError('No refundable amount found for this order');
    }

    const normalizedAmount =
        refundAmount === null || refundAmount === undefined || refundAmount === ''
            ? totalAmount
            : Number(refundAmount);

    if (!Number.isFinite(normalizedAmount) || normalizedAmount <= 0) {
        throw new ValidationError('Refund amount must be greater than 0');
    }

    if (normalizedAmount > totalAmount) {
        throw new ValidationError(`Refund amount cannot exceed ₹${totalAmount.toFixed(2)}`);
    }

    const paymentMethod = String(order?.payment?.method || '').trim().toLowerCase();
    const isWalletPayment = paymentMethod === 'wallet';
    const isOnlinePayment = isOnlinePrepaidMethod(paymentMethod);

    if (!isWalletPayment && !isOnlinePayment) {
        throw new ValidationError('Refund is only available for prepaid orders');
    }

    const requestedPartial = Math.abs(normalizedAmount - totalAmount) > 0.009;
    const userCancelledOnlineAfterWindow =
        String(order.orderStatus) === 'cancelled_by_user' &&
        isOnlinePayment &&
        (() => {
            const elapsedMs = getUserCancellationElapsedMs(order);
            return elapsedMs !== null && elapsedMs > USER_CANCEL_FULL_REFUND_WINDOW_MS;
        })();

    if (requestedPartial && !userCancelledOnlineAfterWindow) {
        throw new ValidationError(
            'Partial refund is allowed only for user-cancelled online orders after 30 seconds. Admin or restaurant cancellations must be refunded in full.'
        );
    }

    const existingRefund = order.payment?.refund || {};
    const requestedRefundMethod =
        existingRefund?.requestedMethod === 'wallet' || existingRefund?.requestedMethod === 'gateway'
            ? existingRefund.requestedMethod
            : null;
    const normalizedRefundMethod = isWalletPayment
        ? 'wallet'
        : refundTo === 'wallet' || refundTo === 'gateway'
            ? refundTo
            : requestedRefundMethod || 'gateway';
    const processedAt = new Date();

    if (normalizedRefundMethod === 'wallet') {
        await refundWalletBalance(
            order.userId,
            normalizedAmount,
            'Order refund',
            {
                orderId: String(order._id),
                orderReadableId: String(order.orderId || ''),
                source: 'admin_manual_refund'
            }
        );

        order.payment.status = 'refunded';
        order.payment.refund = {
            status: 'processed',
            amount: normalizedAmount,
            refundId: `wallet_refund_${Date.now()}`,
            requestedMethod: requestedRefundMethod || normalizedRefundMethod,
            processedMethod: 'wallet',
            requestedAt: existingRefund?.requestedAt || processedAt,
            requestedByUser: Boolean(existingRefund?.requestedByUser),
            reason: existingRefund?.reason || '',
            processedAt
        };
    } else {
        const paymentId = order.payment?.razorpay?.paymentId;
        if (!paymentId) {
            throw new ValidationError('Original payment reference not found for this online order');
        }

        const refundResult = await initiateRazorpayRefund(paymentId, normalizedAmount);
        if (!refundResult?.success) {
            order.payment.refund = {
                status: 'failed',
                amount: normalizedAmount,
                requestedMethod: requestedRefundMethod || normalizedRefundMethod,
                processedMethod: 'gateway',
                requestedAt: existingRefund?.requestedAt || processedAt,
                requestedByUser: Boolean(existingRefund?.requestedByUser),
                reason: existingRefund?.reason || ''
            };
            await order.save();
            throw new ValidationError(refundResult?.error || 'Failed to process Razorpay refund');
        }

        order.payment.status = 'refunded';
        order.payment.refund = {
            status: 'processed',
            amount: normalizedAmount,
            refundId: refundResult.refundId || '',
            requestedMethod: requestedRefundMethod || normalizedRefundMethod,
            processedMethod: 'gateway',
            requestedAt: existingRefund?.requestedAt || processedAt,
            requestedByUser: Boolean(existingRefund?.requestedByUser),
            reason: existingRefund?.reason || '',
            processedAt
        };
    }

    await order.save();

    try {
        await foodTransactionService.updateTransactionStatus(order._id, 'refunded', {
            status: 'refunded',
            note:
                normalizedAmount < totalAmount
                    ? `Partial refund of ₹${normalizedAmount.toFixed(2)} processed by admin`
                    : `Full refund of ₹${normalizedAmount.toFixed(2)} processed by admin`,
            recordedByRole: 'ADMIN'
        });
    } catch (_err) {
        // Keep the refund completed even if finance history sync needs follow-up.
    }

    // Send user notification when refund is approved and initiated by admin
    try {
        const orderReadableId = order.orderId || String(order._id);
        const refundMethodText = normalizedRefundMethod === 'wallet' ? 'Superfast Wallet' : 'Original Payment Method';
        const notificationTitle = 'Refund Approved & Initiated 💰';
        const notificationMessage = `Your refund of ₹${normalizedAmount.toFixed(2)} for Order #${orderReadableId} has been approved and initiated to your ${refundMethodText}.`;
        const orderLink = `/food/user/orders/${order._id}`;

        // 1. Send FCM Push Notification to User
        if (order.userId) {
            await sendNotificationToOwner({
                ownerType: 'USER',
                ownerId: String(order.userId),
                payload: {
                    title: notificationTitle,
                    body: notificationMessage,
                    data: {
                        type: 'REFUND_APPROVED',
                        orderId: String(order._id),
                        orderReadableId,
                        amount: String(normalizedAmount),
                        refundMethod: normalizedRefundMethod,
                        link: orderLink
                    }
                }
            });

            // 2. Save User Notification to Inbox
            const { createInboxNotifications } = await import('../../../../core/notifications/notification.service.js');
            await createInboxNotifications({
                notifications: [{
                    ownerType: 'USER',
                    ownerId: String(order.userId),
                    title: notificationTitle,
                    message: notificationMessage,
                    link: orderLink,
                    category: 'order',
                    metadata: {
                        type: 'REFUND_APPROVED',
                        orderId: String(order._id),
                        orderReadableId,
                        amount: normalizedAmount,
                        refundMethod: normalizedRefundMethod
                    }
                }]
            });

            // 3. Emit real-time socket event to user
            const { getIO, rooms } = await import('../../../../config/socket.js');
            const io = getIO();
            if (io && rooms?.user) {
                io.to(rooms.user(order.userId)).emit('order_refund_approved', {
                    orderId: String(order._id),
                    orderReadableId,
                    amount: normalizedAmount,
                    refundMethod: normalizedRefundMethod,
                    message: notificationMessage
                });
                io.to(rooms.user(order.userId)).emit('order_status_update', {
                    orderId: String(order._id),
                    orderReadableId,
                    status: order.orderStatus,
                    paymentStatus: 'refunded'
                });
            }
        }
    } catch (notifErr) {
        console.error(`Failed to send refund notification for Order ${orderId}:`, notifErr);
    }

    return order.toObject();
}

// ----- Delivery Target Rules (admin) -----
export async function getDeliveryTargetRulesAdmin() {
  const { DeliveryTargetRule } = await import('../models/deliveryTargetRule.model.js');
  let rule = await DeliveryTargetRule.findOne({ period: 'daily' }).lean();
  if (!rule) {
    rule = await DeliveryTargetRule.create({
      title: 'Daily Target Bonus',
      period: 'daily',
      tiers: [
        { ordersCount: 5, bonusAmount: 50, title: 'Tier 1' },
        { ordersCount: 10, bonusAmount: 120, title: 'Tier 2' },
        { ordersCount: 15, bonusAmount: 200, title: 'Tier 3' },
      ],
      isActive: true,
      description: 'Complete orders today to earn extra bonus rewards!'
    });
    rule = rule.toObject();
  }
  return rule;
}

export async function saveDeliveryTargetRuleAdmin(body) {
  const { DeliveryTargetRule } = await import('../models/deliveryTargetRule.model.js');
  const title = body.title ? String(body.title).trim() : 'Daily Target Bonus';
  const description = body.description ? String(body.description).trim() : '';
  const isActive = body.isActive !== false;
  const tiers = Array.isArray(body.tiers)
    ? body.tiers.map((t, idx) => ({
        ordersCount: Math.max(1, Number(t.ordersCount) || 1),
        bonusAmount: Math.max(0, Number(t.bonusAmount) || 0),
        title: t.title ? String(t.title).trim() : `Tier ${idx + 1}`
      })).sort((a, b) => a.ordersCount - b.ordersCount)
    : [];

  const updated = await DeliveryTargetRule.findOneAndUpdate(
    { period: 'daily' },
    { $set: { title, description, isActive, tiers } },
    { upsert: true, new: true }
  ).lean();

  return updated;
}

