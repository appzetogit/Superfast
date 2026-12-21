import { FoodRestaurant } from '../models/restaurant.model.js';
import { ValidationError } from '../../../../core/auth/errors.js';

export const PHONE_ALREADY_REGISTERED_MESSAGE =
    'A restaurant is already registered with this phone number. Please use a different number or log in with the existing restaurant.';

const toLast10 = (value) => String(value ?? '').replace(/\D/g, '').slice(-10);

/**
 * OTP login finds a restaurant by phone, so one number must belong to exactly one restaurant.
 * Throws a ValidationError when another restaurant already uses this number as its owner phone
 * (or as its primary contact number, which login also matches).
 *
 * @param {string} phone - any format (with/without 91, spaces, dashes)
 * @param {string|import('mongoose').Types.ObjectId} [excludeId] - restaurant being edited (ignored in the check)
 */
export async function assertRestaurantPhoneAvailable(phone, excludeId = null) {
    const last10 = toLast10(phone);
    if (last10.length !== 10) return;

    // Stored numbers can contain spaces/dashes, so allow non-digits between digits.
    const loose = new RegExp(last10.split('').join('\\D*') + '\\D*$');
    const filter = {
        $or: [
            { ownerPhoneLast10: last10 },
            { ownerPhoneDigits: { $in: [last10, `91${last10}`] } },
            { ownerPhone: { $regex: loose } },
            { primaryContactNumber: { $regex: loose } },
        ],
    };
    if (excludeId) {
        filter._id = { $ne: excludeId };
    }

    const existing = await FoodRestaurant.findOne(filter).select('_id').lean();
    if (existing) {
        throw new ValidationError(PHONE_ALREADY_REGISTERED_MESSAGE);
    }
}
