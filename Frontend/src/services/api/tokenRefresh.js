import axios from "axios";

const refreshPromises = new Map();

export function resolveApiBaseURL() {
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    const isLocalHost = host === "localhost" || host === "127.0.0.1";
    const envVal =
      typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE_URL
        ? String(import.meta.env.VITE_API_BASE_URL).replace(/\/$/, "")
        : "";

    if (!isLocalHost && (!envVal || envVal.includes("localhost") || envVal.includes("127.0.0.1"))) {
      return "/api/v1";
    }

    if (envVal) return envVal;
    return isLocalHost ? "http://localhost:5000/api/v1" : "/api/v1";
  }

  return typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE_URL
    ? String(import.meta.env.VITE_API_BASE_URL).replace(/\/$/, "")
    : "/api/v1";
}

export function normalizeAuthModule(module) {
  const m = String(module || "").toLowerCase().trim();
  if (m === "customer") return "user";
  if (m === "admin" || m === "restaurant" || m === "delivery" || m === "seller" || m === "user") {
    return m;
  }
  return "user";
}

export function getEffectiveClientPath() {
  if (typeof window === "undefined") return "/";
  const pathname = window.location.pathname || "/";
  const hash = (window.location.hash || "").replace(/^#\/?/, "/");
  return hash !== "/" && hash ? hash : pathname;
}

export function getAccessTokenForModule(module) {
  const mod = normalizeAuthModule(module);
  try {
    const moduleToken = localStorage.getItem(`${mod}_accessToken`);
    if (moduleToken) return moduleToken;

    if (mod === "admin") {
      return (
        localStorage.getItem("adminToken") ||
        localStorage.getItem("auth_admin") ||
        localStorage.getItem("accessToken") ||
        null
      );
    }
    if (mod === "seller") {
      return localStorage.getItem("auth_seller") || localStorage.getItem("accessToken") || null;
    }
    if (mod === "delivery") {
      return localStorage.getItem("auth_delivery") || localStorage.getItem("accessToken") || null;
    }
    if (mod === "user") {
      return (
        localStorage.getItem("auth_customer") ||
        localStorage.getItem("accessToken") ||
        localStorage.getItem("token") ||
        null
      );
    }
    return localStorage.getItem("accessToken") || null;
  } catch {
    return null;
  }
}

export function getRefreshTokenForModule(module) {
  const mod = normalizeAuthModule(module);
  try {
    const moduleRefreshToken = localStorage.getItem(`${mod}_refreshToken`);
    if (moduleRefreshToken) return moduleRefreshToken;

    if (mod !== "admin") {
      return localStorage.getItem("refreshToken") || null;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearModuleAuthStorage(module) {
  const mod = normalizeAuthModule(module);
  try {
    localStorage.removeItem(`${mod}_accessToken`);
    localStorage.removeItem(`${mod}_refreshToken`);
    localStorage.removeItem(`${mod}_authenticated`);
    localStorage.removeItem(`${mod}_user`);
    if (mod === "admin") {
      localStorage.removeItem("auth_admin");
      localStorage.removeItem("adminToken");
      localStorage.removeItem("adminInfo");
    } else if (mod === "seller") {
      localStorage.removeItem("auth_seller");
      localStorage.removeItem("seller_accessToken");
    } else if (mod === "delivery") {
      localStorage.removeItem("auth_delivery");
      localStorage.removeItem("accessToken");
      localStorage.removeItem("token");
    } else if (mod === "user") {
      localStorage.removeItem("auth_customer");
      localStorage.removeItem("accessToken");
      localStorage.removeItem("token");
    } else if (mod === "restaurant") {
      localStorage.removeItem("accessToken");
      localStorage.removeItem("token");
    }
    sessionStorage.removeItem(`${mod}AuthData`);
  } catch {
    // Ignore storage errors
  }
}

function syncRefreshedTokens(mod, newAccessToken, newRefreshToken, previousRefreshToken) {
  try {
    localStorage.setItem(`${mod}_accessToken`, newAccessToken);
    // Sliding session: backend hands out a fresh refresh token as the old one nears expiry.
    if (newRefreshToken && newRefreshToken !== previousRefreshToken) {
      localStorage.setItem(`${mod}_refreshToken`, newRefreshToken);
    }

    // Keep legacy, AuthContext (auth_*), and global keys in sync so no client sends stale tokens.
    if (mod === "admin") {
      localStorage.setItem("adminToken", newAccessToken);
      localStorage.setItem("auth_admin", newAccessToken);
    } else if (mod === "seller") {
      localStorage.setItem("auth_seller", newAccessToken);
      localStorage.setItem("accessToken", newAccessToken);
    } else if (mod === "delivery") {
      localStorage.setItem("auth_delivery", newAccessToken);
      localStorage.setItem("accessToken", newAccessToken);
    } else if (mod === "user") {
      localStorage.setItem("auth_customer", newAccessToken);
      localStorage.setItem("accessToken", newAccessToken);
      localStorage.setItem("token", newAccessToken);
    } else {
      localStorage.setItem("accessToken", newAccessToken);
    }

    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("authRefreshed", {
          detail: { module: mod, token: newAccessToken },
        }),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

function failModuleAuth(mod, message = "Session expired") {
  clearModuleAuthStorage(mod);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("authRefreshFailed", { detail: { module: mod } }));
  }
  const err = new Error(message);
  err.isAuthInvalid = true;
  return err;
}

/**
 * Refresh the access token for a specific module with per-module deduplication.
 * - Concurrent 401s for the same module share a single in-flight refresh call.
 * - Different modules refresh independently without cross-contaminating tokens.
 * - Only clears stored auth when the refresh endpoint explicitly rejects the refresh token (401/403).
 *   Network/timeout/5xx failures reject without logging the user out.
 */
export function refreshAccessTokenForModule(module) {
  const mod = normalizeAuthModule(module);
  const refreshToken = getRefreshTokenForModule(mod);

  if (!refreshToken) {
    return Promise.reject(failModuleAuth(mod, "Refresh token missing"));
  }

  const existing = refreshPromises.get(mod);
  if (existing) {
    return existing;
  }

  const baseURL = resolveApiBaseURL();
  const refreshUrl = baseURL
    ? `${baseURL}/food/auth/refresh-token`
    : "/api/v1/food/auth/refresh-token";

  const promise = axios
    .post(refreshUrl, { refreshToken }, { timeout: 10000 })
    .then(({ data }) => {
      const newAccessToken = data?.data?.accessToken || data?.accessToken;
      const newRefreshToken = data?.data?.refreshToken || data?.refreshToken;
      if (!newAccessToken) {
        throw failModuleAuth(mod, "Refresh response missing access token");
      }
      syncRefreshedTokens(mod, newAccessToken, newRefreshToken, refreshToken);
      return newAccessToken;
    })
    .catch((refreshErr) => {
      if (refreshErr?.isAuthInvalid) {
        throw refreshErr;
      }
      const status = refreshErr?.response?.status;
      if (status === 401 || status === 403) {
        throw failModuleAuth(mod, "Refresh token rejected");
      }
      // Network/timeout/5xx error: do NOT clear auth, let caller handle transient failure
      throw refreshErr;
    })
    .finally(() => {
      refreshPromises.delete(mod);
    });

  refreshPromises.set(mod, promise);
  return promise;
}
