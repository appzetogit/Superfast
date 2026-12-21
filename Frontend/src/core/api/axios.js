import axios from 'axios';
import { sanitizeApiError } from '../../services/api/friendlyError';
import {
    resolveApiBaseURL,
    normalizeAuthModule,
    getEffectiveClientPath,
    getAccessTokenForModule,
    getRefreshTokenForModule,
    clearModuleAuthStorage,
    refreshAccessTokenForModule,
} from '../../services/api/tokenRefresh';

const axiosInstance = axios.create({
    baseURL: resolveApiBaseURL(),
    headers: {
        'Content-Type': 'application/json',
    },
});

function detectModuleFromPath(path = '') {
    const p = String(path || '').toLowerCase();
    if (p.startsWith('/seller')) return 'seller';
    if (p.startsWith('/admin') || p.startsWith('/food/admin')) return 'admin';
    if ((p.startsWith('/food/restaurant') || p.startsWith('/restaurant')) && !p.startsWith('/food/restaurants')) {
        return 'restaurant';
    }
    if (p.startsWith('/delivery') || p.startsWith('/food/delivery')) return 'delivery';
    if (p.startsWith('/customer') || p.startsWith('/food/user') || p.startsWith('/quick')) return 'user';
    return null;
}

function detectModuleFromRequestUrl(url = '') {
    const u = String(url || '').toLowerCase();
    if (u.startsWith('/seller')) return 'seller';
    if (u.startsWith('/admin') || u.startsWith('/food/admin')) return 'admin';
    if ((u.startsWith('/food/restaurant') || u.startsWith('/restaurant')) && !u.startsWith('/food/restaurants')) {
        return 'restaurant';
    }
    if (u.startsWith('/delivery') || u.startsWith('/food/delivery')) return 'delivery';
    if (
        u.startsWith('/user') ||
        u.startsWith('/customer') ||
        u.startsWith('/cart') ||
        u.startsWith('/wishlist') ||
        u.startsWith('/categories') ||
        u.startsWith('/products') ||
        u.startsWith('/quick-commerce') ||
        u.startsWith('/auth') ||
        u.startsWith('/food/auth')
    ) {
        return 'user';
    }
    return null;
}

function getLoginPathForModule(module) {
    const mod = normalizeAuthModule(module);
    if (mod === 'seller') return '/seller/auth';
    if (mod === 'admin') return '/admin/login';
    if (mod === 'delivery') return '/food/delivery/login';
    if (mod === 'restaurant') return '/food/restaurant/login';
    return '/user/auth/login';
}

function shouldRedirectToLogin(module, effectivePath) {
    const mod = normalizeAuthModule(module);
    if (mod === 'seller' || mod === 'admin' || mod === 'delivery' || mod === 'restaurant') {
        return true;
    }
    const p = String(effectivePath || '').toLowerCase();
    return p !== '/' && !p.startsWith('/quick') && !p.startsWith('/user/auth');
}

// Request interceptor for API calls
axiosInstance.interceptors.request.use(
    (config) => {
        const url = config.url || '';
        const pagePath = getEffectiveClientPath();

        // Determination strategy:
        // 1. Explicit contextModule passed by caller (e.g. AuthContext)
        // 2. Module-specific page path (hash-aware for WebView/APK HashRouter)
        // 3. Request URL prefix fallback
        const moduleFromConfig = config.contextModule ? normalizeAuthModule(config.contextModule) : null;
        const moduleFromPage = detectModuleFromPath(pagePath);
        const moduleFromUrl = detectModuleFromRequestUrl(url);
        const resolvedModule = moduleFromConfig || moduleFromPage || moduleFromUrl || 'user';
        config.contextModule = resolvedModule;

        const token = getAccessTokenForModule(resolvedModule);

        // If sending FormData, let the browser set proper multipart boundary.
        if (config.data instanceof FormData) {
            if (config.headers) {
                if (typeof config.headers.delete === 'function') {
                    config.headers.delete('Content-Type');
                    config.headers.delete('content-type');
                }
                delete config.headers['Content-Type'];
                delete config.headers['content-type'];
            }
        }

        if (token) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => {
        return Promise.reject(error);
    }
);

// Response interceptor for API calls
axiosInstance.interceptors.response.use(
    (response) => response,
    async (error) => {
        const originalRequest = error.config;
        if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
            const path = getEffectiveClientPath();
            const requestUrl = String(originalRequest?.url || '');
            const currentModule =
                detectModuleFromPath(path) ||
                detectModuleFromRequestUrl(requestUrl) ||
                (localStorage.getItem('auth_seller') ? 'seller' : 'user');
            const requestModule = detectModuleFromRequestUrl(requestUrl);

            // Prevent cross-module 401s from logging out the active session
            // (e.g. seller page accidentally calling an admin endpoint).
            if (requestModule && requestModule !== currentModule && !originalRequest.contextModule) {
                return Promise.reject(sanitizeApiError(error));
            }

            const targetModule = normalizeAuthModule(
                originalRequest.contextModule || requestModule || currentModule
            );

            const hasAccess = Boolean(getAccessTokenForModule(targetModule));
            const hasRefresh = Boolean(getRefreshTokenForModule(targetModule));
            if (!hasAccess && !hasRefresh) {
                return Promise.reject(sanitizeApiError(error));
            }

            originalRequest._retry = true;

            if (hasRefresh) {
                try {
                    const newAccessToken = await refreshAccessTokenForModule(targetModule);
                    originalRequest.headers = originalRequest.headers || {};
                    originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
                    return axiosInstance(originalRequest);
                } catch (refreshErr) {
                    if (refreshErr?.isAuthInvalid && shouldRedirectToLogin(targetModule, path)) {
                        window.location.href = getLoginPathForModule(targetModule);
                    }
                    return Promise.reject(sanitizeApiError(error));
                }
            }

            clearModuleAuthStorage(targetModule);
            if (shouldRedirectToLogin(targetModule, path)) {
                window.location.href = getLoginPathForModule(targetModule);
            }
        }
        return Promise.reject(sanitizeApiError(error));
    }
);

export default axiosInstance;
