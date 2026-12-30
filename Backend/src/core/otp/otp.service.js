import crypto from 'crypto';
import ms from 'ms';
import { FoodOtp } from './otp.model.js';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { ValidationError } from '../auth/errors.js';
import { GlobalSettings } from '../../modules/common/models/settings.model.js';

const generateOtpCode = () => {
    const code = crypto.randomInt(1000, 9999);
    return String(code);
};

const normalizePhoneForOtp = (phone) => String(phone || '').replace(/\D/g, '');

const getPhoneCandidates = (phone) => {
    const raw = String(phone || '').trim();
    const digits = normalizePhoneForOtp(phone);
    const last10 = digits.slice(-10);

    return Array.from(new Set([
        raw,
        digits,
        last10,
        digits ? `+${digits}` : '',
        last10 ? `+91 ${last10}` : '',
        last10 ? `+91${last10}` : '',
        last10 ? `91${last10}` : '',
    ].filter(Boolean)));
};

const SMS_FAILED_MESSAGE = 'We could not send the OTP. Please try again.';

/**
 * Sends SMS via SMS India Hub API, or through the relay set in SMS_INDIA_HUB_URL.
 * Throws when the SMS is not accepted, so the app never says "OTP sent" for a failed SMS.
 * @param {string} phone - 10-digit mobile number (will be prefixed with 91)
 * @param {string} otp
 */
const sendSmsViaIndiaHub = async (phone, otp) => {
    // Normalize phone: extract last 10 digits and prefix with 91 country code
    const last10 = String(phone || '').replace(/\D/g, '').slice(-10);
    if (last10.length < 10) {
        logger.error('[SMS] Invalid phone number provided');
        throw new ValidationError('Enter a valid 10-digit mobile number');
    }
    const msisdn = `91${last10}`;
    const maskedPhone = `******${last10.slice(-4)}`;

    try {
        // Exact Approved DLT Template (Template ID: 1077469120018685234):
        // DLT pattern: "Your##var##,OTP for Login verification is ##var##. Please do not share this OTP with anyone.BGADEC"
        const message = `Your Superfast,OTP for Login verification is ${otp}. Please do not share this OTP with anyone.BGADEC`;

        // Direct address by default; SMS_INDIA_HUB_URL points to the Cloudflare Worker relay
        const baseUrl = String(process.env.SMS_INDIA_HUB_URL || '').trim() || 'https://cloud.smsindiahub.in';
        const url = new URL('/vendorsms/pushsms.aspx', baseUrl);
        url.searchParams.append('APIKey', config.smsApiKey);
        url.searchParams.append('sid', config.smsSenderId);
        url.searchParams.append('msisdn', msisdn);
        url.searchParams.append('msg', message);
        url.searchParams.append('gwid', '2');
        url.searchParams.append('fl', '0');
        if (config.smsIndiaHubUsername) {
            url.searchParams.append('uname', config.smsIndiaHubUsername);
        }
        if (config.smsPeId) {
            url.searchParams.append('peid', config.smsPeId);
            url.searchParams.append('PE_ID', config.smsPeId);
        }
        if (config.smsDltTemplateId) {
            url.searchParams.append('templateid', config.smsDltTemplateId);
            url.searchParams.append('DLT_TE_ID', config.smsDltTemplateId);
        }

        // No automatic retry: after a timeout the SMS may still arrive, and a retry would send it twice.
        const response = await fetch(url.toString(), { signal: AbortSignal.timeout(15000) });
        const resultText = await response.text();

        // SMS India Hub returns HTTP 200 even for refused SMS. Only ErrorCode 000 means accepted.
        let parsed = null;
        try { parsed = JSON.parse(resultText); } catch (_) { /* plain text means an error */ }

        if (!response.ok || parsed?.ErrorCode !== '000') {
            throw new Error(`not accepted: HTTP ${response.status}, code ${parsed?.ErrorCode || 'none'}`);
        }
        logger.info(`[SMS] Accepted for ${maskedPhone}`);
    } catch (error) {
        // Never log the request URL or the whole error: they can contain the API key and the OTP.
        const reason = error.message?.startsWith('not accepted:') ? error.message : (error.cause?.code || error.name);
        logger.error(`[SMS] Failed for ${maskedPhone}: ${reason}`);
        throw new ValidationError(SMS_FAILED_MESSAGE);
    }
};

// Always-on test login for payment-gateway/app-store reviewers. Works without Developer Mode.
const HARDCODED_TEST_PHONES = ['9111111111', '7354126134', '8989931140', '0987654356'];
const HARDCODED_TEST_OTP = '1234'; // app OTP screen has 4 boxes
const isHardcodedTestPhone = (phoneCandidates = []) =>
    HARDCODED_TEST_PHONES.some((p) => phoneCandidates.includes(p));

export const createOrUpdateOtp = async (phone, options = {}) => {
    const forceRandom = options?.forceRandom === true;
    const phoneCandidates = getPhoneCandidates(phone);
    const normalizedPhone = normalizePhoneForOtp(phone) || String(phone || '').trim();

    // Check if number is banned
    const settings = await GlobalSettings.findOne().lean();
    const isBanned = settings?.bannedNumbers?.some(banned => {
        const bannedLast10 = String(banned).replace(/\D/g, '').slice(-10);
        return phoneCandidates.includes(banned) || (bannedLast10 && phoneCandidates.includes(bannedLast10));
    });

    if (isBanned) {
        logger.warn(`OTP request blocked for banned phone number: ${phone}`);
        throw new ValidationError('This phone number is banned. Please contact support.');
    }

    // Check Developer Mode Demo Numbers
    const devMode = settings?.developerMode;
    const isDevDemoPhone = isHardcodedTestPhone(phoneCandidates) || (devMode?.enabled && devMode?.demoPhoneNumbers?.some(demo => {
        const demoLast10 = String(demo).replace(/\D/g, '').slice(-10);
        return phoneCandidates.includes(demo) || (demoLast10 && phoneCandidates.includes(demoLast10));
    }));

    const existing =await FoodOtp.findOne({ phone: { $in: phoneCandidates } });
    const now = new Date();

    // Rate Limiting Logic (Bypassed for Dev Demo Numbers)
    if (existing && !isDevDemoPhone) {
        const windowMs = (config.otpRateWindow || 600) * 1000;
        const isInWindow = now - existing.lastRequestAt < windowMs;

        if (isInWindow) {
            if (existing.requestCount >= (config.otpRateLimit || 3)) {
                logger.warn(`Rate limit exceeded for phone ${phone}`);
                throw new ValidationError(`Too many OTP requests. Please try again after ${Math.ceil(windowMs / 60000)} minutes.`);
            }
            existing.requestCount += 1;
        } else {
            // Reset count if window has passed
            existing.requestCount = 1;
        }
    }

    const shouldUseDefaultOtp = (config.useDefaultOtp || isDevDemoPhone) && !forceRandom;

    let otp;
    if (isDevDemoPhone) {
        otp = isHardcodedTestPhone(phoneCandidates) ? HARDCODED_TEST_OTP : (devMode?.demoOtp || '123456');
        logger.info(`Developer Reviewer Mode enabled – Fixed OTP is ${otp} for phone ${phone}`);
    } else if (shouldUseDefaultOtp) {
        otp = '1234';
        logger.info(`Default OTP mode enabled – OTP is ${otp} for phone ${phone}`);
    } else {
        otp = generateOtpCode();
    }

    // Expiry calculation: prioritize seconds, then minutes, then fallback to MS string
    let ttlMs;
    if (config.otpExpirySeconds) {
        ttlMs = config.otpExpirySeconds * 1000;
    } else if (config.otpExpiryMinutes) {
        ttlMs = config.otpExpiryMinutes * 60 * 1000;
    } else {
        ttlMs = ms(config.otpExpiry || '5m');
    }
    const expiresAt = new Date(now.getTime() + ttlMs);

    if (existing) {
        existing.phone = normalizedPhone;
        existing.otp = otp;
        existing.expiresAt = expiresAt;
        existing.attempts = 0;
        existing.lastRequestAt = now;
        await existing.save();
    } else {
        await FoodOtp.create({
            phone: normalizedPhone,
            otp,
            expiresAt,
            requestCount: 1,
            lastRequestAt: now
        });
    }

    // Only send SMS if not in demo/default mode and credentials exist.
    if (!isDevDemoPhone && !shouldUseDefaultOtp && config.smsApiKey && config.smsSenderId) {
        await sendSmsViaIndiaHub(phone, otp);
    } else if (!isDevDemoPhone && !shouldUseDefaultOtp) {
        logger.warn(`OTP generated for ${phone}, but SMS delivery is skipped because SMS India Hub credentials are missing.`);
    }

    return otp;
};

export const verifyOtp = async (phone, otp) => {
    const phoneCandidates = getPhoneCandidates(phone);
    const settings = await GlobalSettings.findOne().lean();
    const devMode = settings?.developerMode;
    const isDevDemoPhone = isHardcodedTestPhone(phoneCandidates) || (devMode?.enabled && devMode?.demoPhoneNumbers?.some(demo => {
        const demoLast10 = String(demo).replace(/\D/g, '').slice(-10);
        return phoneCandidates.includes(demo) || (demoLast10 && phoneCandidates.includes(demoLast10));
    }));

    const record = await FoodOtp.findOne({ phone: { $in: phoneCandidates } });

    if (isDevDemoPhone) {
        const fixedOtp = isHardcodedTestPhone(phoneCandidates) ? HARDCODED_TEST_OTP : (devMode?.demoOtp || '123456');
        if (otp === fixedOtp || (record && record.otp === otp)) {
            if (record) await record.deleteOne();
            return { valid: true };
        }
    }

    if (!record) {
        return { valid: false, reason: 'OTP not found' };
    }

    if (record.expiresAt < new Date()) {
        return { valid: false, reason: 'OTP expired' };
    }

    if (record.attempts >= config.otpMaxAttempts) {
        return { valid: false, reason: 'Max attempts exceeded' };
    }

    record.attempts += 1;

    if (record.otp !== otp) {
        await record.save();
        return { valid: false, reason: 'Invalid OTP' };
    }

    await record.deleteOne();
    return { valid: true };
};

