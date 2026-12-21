import { toast } from "sonner";
import { userAPI, restaurantAPI, deliveryAPI, adminAPI } from "@food/api";
import { sellerApi } from "../../seller/services/sellerApi";
import { initializeApp, getApp, getApps } from "firebase/app";
import fallbackNotificationSound from "@food/assets/audio/alert.mp3";

const pushNotificationSoundPath = "/zomato_sms.mp3";

const DEFAULT_FIREBASE_CONFIG = {
  apiKey: "AIzaSyBM6_j3q46mziCe31PzLhxYvgxUVXAZ-yg",
  authDomain: "superfast-1c0d2.firebaseapp.com",
  projectId: "superfast-1c0d2",
  storageBucket: "superfast-1c0d2.firebasestorage.app",
  messagingSenderId: "429602583301",
  appId: "1:429602583301:web:ad419bdcd2ef139311fd6c",
  measurementId: "G-RZMWCFRN29",
  vapidKey: "BIwoSjtwv48UEjf87IB1yYU3UTEskPMWp98nkHDH5ALxIEf31WoJQDcrfi4asK1Hnoxoxeu2dpobctkBLuVHj14",
};

const tokenCachePrefix = "fcm_web_registered_token_";
const pushSoundEnabledStorageKey = "push_sound_enabled";
const pendingNativeTokenKey = "pending_native_fcm_token";
let publicEnvPromise = null;
let foregroundListenerAttached = false;
let registrationInFlight = null;
let serviceWorkerMessageListenerAttached = false;
let nativeTokenListenersAttached = false;
let nativeRetryTimeouts = [];
const MESSAGING_APP_NAME = "web-push-app";
const recentForegroundNotifications = new Map();
let pushSoundAudio = null;
let pushSoundUnlocked = false;
let pushSoundContext = null;
const activePlaybackAudios = new Set();
const PUSH_DEBUG_PREFIX = "[push-debug]";
const notificationDedupWindowMs = 8000;
const pushDebugLog = () => {};
const pushDebugWarn = () => {};

function getCurrentAppPath(pathname = "") {
  const fromArg = String(pathname || "");
  if (
    fromArg.includes("restaurant") ||
    fromArg.includes("delivery") ||
    fromArg.includes("seller") ||
    fromArg.includes("admin") ||
    fromArg.includes("food") ||
    fromArg.includes("user")
  ) {
    return fromArg;
  }
  if (typeof window === "undefined") return fromArg;
  const hash = String(window.location.hash || "").replace(/^#/, "").split("?")[0];
  if (
    hash.includes("restaurant") ||
    hash.includes("delivery") ||
    hash.includes("seller") ||
    hash.includes("admin") ||
    hash.includes("food") ||
    hash.includes("user")
  ) {
    return hash;
  }
  return String(window.location.pathname || fromArg || "");
}

function normalizeModuleFromPath(pathname = window.location.pathname) {
  const path = getCurrentAppPath(pathname);
  if (path.includes("restaurant") && !path.includes("restaurants")) return "restaurant";
  if (path.includes("seller")) return "seller";
  if (path.includes("delivery")) return "delivery";
  if (path.includes("admin")) return "admin";
  return "user";
}

function getModuleAccessToken(moduleName) {
  if (moduleName === "admin") {
    return (
      localStorage.getItem("admin_accessToken") ||
      localStorage.getItem("adminToken") ||
      localStorage.getItem("auth_admin") ||
      ""
    );
  }
  if (moduleName === "restaurant") {
    return (
      localStorage.getItem("restaurant_accessToken") ||
      localStorage.getItem("auth_restaurant") ||
      ""
    );
  }
  if (moduleName === "delivery") {
    return (
      localStorage.getItem("delivery_accessToken") ||
      localStorage.getItem("auth_delivery") ||
      ""
    );
  }
  if (moduleName === "seller") {
    return (
      localStorage.getItem("seller_accessToken") ||
      localStorage.getItem("auth_seller") ||
      ""
    );
  }
  return (
    localStorage.getItem("user_accessToken") ||
    localStorage.getItem("auth_customer") ||
    localStorage.getItem("accessToken") ||
    ""
  );
}

function resolvePushModule(pathname) {
  const fromPath = normalizeModuleFromPath(pathname);
  if (fromPath === "admin") return "admin";
  const fromPathToken = getModuleAccessToken(fromPath);
  if (fromPathToken) return fromPath;
  for (const moduleName of ["admin", "restaurant", "delivery", "seller", "user"]) {
    if (getModuleAccessToken(moduleName) || localStorage.getItem(`${moduleName}_authenticated`) === "true") {
      return moduleName;
    }
  }
  return fromPath;
}

function readAnyAccessToken(moduleName) {
  return (
    getModuleAccessToken(moduleName) ||
    localStorage.getItem("auth_customer") ||
    localStorage.getItem("auth_seller") ||
    localStorage.getItem("auth_restaurant") ||
    localStorage.getItem("auth_delivery") ||
    localStorage.getItem("auth_admin") ||
    localStorage.getItem("accessToken") ||
    localStorage.getItem("token") ||
    ""
  );
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getPushSoundSources(moduleName = normalizeModuleFromPath()) {
  // Delivery and restaurant should always use the alert tone for FCM pushes.
  if (moduleName === "delivery" || moduleName === "restaurant" || moduleName === "seller") {
    return [fallbackNotificationSound];
  }
  return [pushNotificationSoundPath, fallbackNotificationSound];
}

function isSupportedBrowser() {
  return (
    typeof window !== "undefined" &&
    "Notification" in window &&
    "serviceWorker" in navigator &&
    "PushManager" in window
  );
}

function isFlutterWebView() {
  if (typeof window === "undefined") return false;
  return Boolean(
    (window.flutter_inappwebview && typeof window.flutter_inappwebview.callHandler === "function") ||
    (window.MobileApp && typeof window.MobileApp.getFcmToken === "function"),
  );
}

function isNativeAppShell() {
  if (typeof window === "undefined") return false;
  if (isFlutterWebView()) return true;
  const protocol = String(window.location?.protocol || "").toLowerCase();
  const userAgent = String(window.navigator?.userAgent || "").toLowerCase();
  return (
    Boolean(window.ReactNativeWebView) ||
    protocol === "file:" ||
    userAgent.includes(" wv") ||
    userAgent.includes("; wv")
  );
}

function extractFcmTokenCandidate(value) {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim().replace(/^['"]|['"]$/g, "");
    if (!trimmed || trimmed.startsWith("eyJ") || trimmed === "[object Object]") return "";
    return trimmed;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = extractFcmTokenCandidate(item);
      if (nested) return nested;
    }
    return "";
  }
  if (typeof value === "object") {
    return extractFcmTokenCandidate(
      value.token || value.fcmToken || value.data || value.result || value.value,
    );
  }
  return "";
}

async function callFlutterHandler(handlerName, payload) {
  if (!window.flutter_inappwebview || typeof window.flutter_inappwebview.callHandler !== "function") {
    return null;
  }
  try {
    if (payload !== undefined) {
      return await window.flutter_inappwebview.callHandler(handlerName, payload);
    }
    return await window.flutter_inappwebview.callHandler(handlerName);
  } catch {
    if (payload !== undefined) {
      try {
        return await window.flutter_inappwebview.callHandler(handlerName);
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function requestNativeNotificationPermission() {
  for (const handlerName of [
    "requestNotificationPermission",
    "requestPushPermission",
    "askNotificationPermission",
  ]) {
    const result = await callFlutterHandler(handlerName, { module: "push" });
    if (result !== null) return result;
  }
  return null;
}

export async function getNativeFcmToken(moduleName = normalizeModuleFromPath()) {
  if (typeof window === "undefined") return "";

  await requestNativeNotificationPermission();

  const handlerNames = ["getFcmToken", "getFCMToken", "getPushToken", "getFirebaseToken"];
  for (const handlerName of handlerNames) {
    const raw = await callFlutterHandler(handlerName, { module: moduleName });
    const token = extractFcmTokenCandidate(raw);
    if (token.length >= 20) return token;
  }

  try {
    if (window.MobileApp && typeof window.MobileApp.getFcmToken === "function") {
      const token = extractFcmTokenCandidate(await window.MobileApp.getFcmToken());
      if (token.length >= 20) return token;
    }
  } catch {
    // Ignore native bridge failures.
  }

  return "";
}

function isSecureContextForPush() {
  if (typeof window === "undefined") return false;
  if (window.isSecureContext) return true;
  const h = window.location.hostname;
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h.startsWith("192.168.") ||
    h.startsWith("10.") ||
    h.startsWith("172.") ||
    h.endsWith(".local")
  );
}

function sanitize(value) {
  return String(value || "").trim().replace(/^['"]|['"]$/g, "");
}

function getNotificationKey(payload = {}) {
  return (
    payload?.data?.notificationId ||
    payload?.data?.messageId ||
    payload?.messageId ||
    [
      payload?.notification?.title || "",
      payload?.notification?.body || "",
      payload?.data?.orderId || "",
      payload?.data?.targetUrl || "",
    ].join("::")
  );
}

function wasRecentlyHandled(notificationKey) {
  if (!notificationKey) return false;
  const now = Date.now();

  for (const [key, timestamp] of recentForegroundNotifications.entries()) {
    if (now - timestamp > notificationDedupWindowMs) {
      recentForegroundNotifications.delete(key);
    }
  }

  if (recentForegroundNotifications.has(notificationKey)) {
    pushDebugLog(PUSH_DEBUG_PREFIX, "Duplicate notification skipped", { notificationKey });
    return true;
  }

  recentForegroundNotifications.set(notificationKey, now);
  return false;
}

function ensurePushSoundAudio() {
  if (typeof window === "undefined") return null;
  if (!pushSoundAudio) {
    const [primarySource] = getPushSoundSources();
    const audioUrl = primarySource.startsWith("/")
      ? new URL(primarySource, window.location.origin).toString()
      : primarySource;
    pushDebugLog(PUSH_DEBUG_PREFIX, "Creating primary push audio", { audioUrl });
    pushSoundAudio = new Audio(audioUrl);
    pushSoundAudio.preload = "auto";
    pushSoundAudio.volume = 1;
    pushSoundAudio.load();
  }
  return pushSoundAudio;
}

function createPushPlaybackAudio() {
  const moduleName = normalizeModuleFromPath();
  const audioSources = getPushSoundSources(moduleName).map((source) =>
    typeof window === "undefined" || !source.startsWith("/")
      ? source
      : new URL(source, window.location.origin).toString(),
  );
  pushDebugLog(PUSH_DEBUG_PREFIX, "Preparing push playback sources", { audioSources });
  return audioSources.map((source) => {
    const playbackAudio = new Audio(source);
    playbackAudio.preload = "auto";
    playbackAudio.volume = 1;
    playbackAudio.load();
    return playbackAudio;
  });
}

function getAudioContext() {
  if (typeof window === "undefined") return null;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;

  if (!pushSoundContext) {
    pushSoundContext = new AudioContextClass();
  }

  return pushSoundContext;
}

async function playSynthNotificationBeep() {
  const ctx = getAudioContext();
  if (!ctx) return false;
  pushDebugLog(PUSH_DEBUG_PREFIX, "Playing synth notification beep");

  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  const now = ctx.currentTime;
  const pulses = [
    { start: 0, duration: 0.11, frequency: 880 },
    { start: 0.16, duration: 0.11, frequency: 988 },
    { start: 0.34, duration: 0.18, frequency: 1046 },
  ];

  pulses.forEach(({ start, duration, frequency }) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, now + start);
    gain.gain.setValueAtTime(0.0001, now + start);
    gain.gain.exponentialRampToValueAtTime(0.18, now + start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + start + duration);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(now + start);
    oscillator.stop(now + start + duration);
  });

  return true;
}

export function isPushSoundEnabled() {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(pushSoundEnabledStorageKey) === "true";
}

async function triggerWebViewNativeNotification(payload = {}) {
  if (typeof window === "undefined") return false;

  const bridgePayload = {
    title: payload?.notification?.title || payload?.data?.title || "New notification",
    body: payload?.notification?.body || payload?.data?.body || "",
    notificationId: payload?.data?.notificationId || payload?.messageId || "",
    targetUrl: payload?.data?.targetUrl || payload?.data?.link || "",
    imageUrl: payload?.notification?.image || payload?.data?.image || payload?.data?.imageUrl || "",
  };

  try {
    if (
      window.flutter_inappwebview &&
      typeof window.flutter_inappwebview.callHandler === "function"
    ) {
      const handlerNames = [
        "showLocalNotification",
        "onPushNotification",
        "playNotificationSound",
        "triggerNotificationFeedback",
      ];

      for (const handlerName of handlerNames) {
        try {
          pushDebugLog(PUSH_DEBUG_PREFIX, "Trying native notification handler", { handlerName, bridgePayload });
          await window.flutter_inappwebview.callHandler(handlerName, bridgePayload);
          pushDebugLog(PUSH_DEBUG_PREFIX, "Native notification handler succeeded", { handlerName });
          return true;
        } catch {
          // Try the next available handler name.
        }
      }
    }
  } catch {
    // Ignore bridge failures.
  }

  return false;
}

export function stopPushNotificationSound() {
  if (typeof window === "undefined") return;
  try {
    if (pushSoundAudio) {
      pushSoundAudio.pause();
      pushSoundAudio.currentTime = 0;
    }
  } catch {
    // ignore
  }
  activePlaybackAudios.forEach((audio) => {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch {
      // ignore
    }
  });
  activePlaybackAudios.clear();
  try {
    window.flutter_inappwebview?.callHandler?.("stopNotificationSound")?.catch?.(() => {});
  } catch {
    // ignore
  }
}

export async function closeDeliveryNotificationsInTray({ orderIds = [], keepIds = null } = {}) {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;
    const swTarget = reg.active || navigator.serviceWorker.controller;

    const normalizedOrderIds = (orderIds || [])
      .map((v) => (v == null ? "" : String(v).trim()))
      .filter(Boolean);

    if (normalizedOrderIds.length > 0) {
      const idSet = new Set(normalizedOrderIds);
      const shown = (await reg.getNotifications?.()) || [];
      shown.forEach((n) => {
        const d = n?.data || {};
        const tag = String(n?.tag || "");
        const nIds = [d.orderMongoId, d.order_mongo_id, d.orderId, d.order_id, d.returnId, d._id, d.id]
          .map((v) => (v == null ? "" : String(v).trim()))
          .filter(Boolean);
        if (
          nIds.some((id) => idSet.has(id)) ||
          normalizedOrderIds.some(
            (id) => tag === `delivery-order-${id}` || tag === `delivery-return-${id}` || tag === `delivery:${id}`,
          )
        ) {
          n.close();
        }
      });
      swTarget?.postMessage?.({
        type: "order-handled",
        ids: normalizedOrderIds,
      });
      return;
    }

    if (Array.isArray(keepIds)) {
      const keepSet = new Set(keepIds.map((v) => (v == null ? "" : String(v).trim())).filter(Boolean));
      const shown = (await reg.getNotifications?.()) || [];
      const closedIds = [];
      const offerTypes = ["new_order", "new_order_available", "reassignment_request", "return_pickup"];
      shown.forEach((n) => {
        const d = n?.data || {};
        const tag = String(n?.tag || "");
        const type = String(d.type || "").toLowerCase();
        const role = String(d.role || d.ownerType || d.targetRole || "").toLowerCase();
        const link = String(d.link || d.click_action || d.targetUrl || "");
        const isDeliveryOffer =
          tag.startsWith("delivery-order-") ||
          tag.startsWith("delivery-return-") ||
          tag.startsWith("delivery:") ||
          (offerTypes.includes(type) && (role === "delivery" || role === "delivery_partner" || link.includes("/delivery")));
        if (!isDeliveryOffer) return;
        const nIds = [d.orderMongoId, d.order_mongo_id, d.orderId, d.order_id, d.returnId, d._id, d.id]
          .map((v) => (v == null ? "" : String(v).trim()))
          .filter(Boolean);
        const matchesKeep =
          nIds.some((id) => keepSet.has(id)) ||
          [...keepSet].some((id) => tag === `delivery-order-${id}` || tag === `delivery-return-${id}` || tag === `delivery:${id}`);
        if (!matchesKeep) {
          closedIds.push(...nIds);
          n.close();
        }
      });
      swTarget?.postMessage?.({
        type: "close-stale-delivery-notifications",
        keepIds: [...keepSet],
      });
      if (closedIds.length > 0) {
        swTarget?.postMessage?.({
          type: "order-handled",
          ids: [...new Set(closedIds)],
        });
      }
    }
  } catch {
    // ignore
  }
}

const SILENT_PUSH_TYPES = new Set([
  "test",
  "admin_payout_request",
  "payout_paid",
  "payout_cancelled",
  "withdrawal_approved",
  "withdrawal_rejected",
]);

function isSilentPushPayload(payload = {}, title = "") {
  const type = String(payload?.data?.type || payload?.type || "").trim().toLowerCase();
  return (
    type === "test" ||
    String(payload?.data?.isTest) === "true" ||
    String(payload?.data?.silent) === "true" ||
    SILENT_PUSH_TYPES.has(type) ||
    String(title || "").toLowerCase().includes("test")
  );
}

async function playPushSound(payload = {}) {
  try {
    if (isSilentPushPayload(payload, payload?.notification?.title || payload?.data?.title)) {
      pushDebugLog(PUSH_DEBUG_PREFIX, "Skipping push sound for silent/payout notification", {
        type: payload?.data?.type,
        notificationKey: getNotificationKey(payload),
      });
      return;
    }

    pushDebugLog(PUSH_DEBUG_PREFIX, "playPushSound called", {
      notificationKey: getNotificationKey(payload),
      pushSoundUnlocked,
      notificationPermission: typeof Notification !== "undefined" ? Notification.permission : "unsupported",
      payload,
    });
    const usedNativeBridge = await triggerWebViewNativeNotification(payload);

    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      pushDebugLog(PUSH_DEBUG_PREFIX, "Triggering vibration");
      navigator.vibrate([200, 100, 200, 100, 300]);
    }

    if (usedNativeBridge) {
      pushDebugLog(PUSH_DEBUG_PREFIX, "Push sound handled by native bridge");
      return;
    }

    if (!pushSoundUnlocked) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Push sound blocked because sound is not enabled/unlocked");
      return;
    }

    const players = createPushPlaybackAudio();
    for (const audio of players) {
      try {
        activePlaybackAudios.forEach((existing) => {
          try {
            existing.pause();
            existing.currentTime = 0;
          } catch {
            // ignore
          }
        });
        activePlaybackAudios.clear();
        activePlaybackAudios.add(audio);
        const cleanup = () => activePlaybackAudios.delete(audio);
        audio.addEventListener("ended", cleanup, { once: true });
        audio.addEventListener("error", cleanup, { once: true });
        audio.currentTime = 0;
        await audio.play();
        pushDebugLog(PUSH_DEBUG_PREFIX, "Audio playback succeeded", { source: audio.src });
        return;
      } catch (error) {
        activePlaybackAudios.delete(audio);
        pushDebugWarn(PUSH_DEBUG_PREFIX, "Audio playback failed", {
          source: audio.src,
          error: error?.message || error,
        });
        // Try next fallback sound source.
      }
    }

    await playSynthNotificationBeep();
  } catch (error) {
    pushDebugWarn(PUSH_DEBUG_PREFIX, "playPushSound failed", { error: error?.message || error });
  }
}

function setupPushSoundUnlock() {
  if (typeof window === "undefined" || pushSoundUnlocked) return;

  const unlock = async () => {
    let audio = null;
    try {
      audio = ensurePushSoundAudio();
      if (!audio) return;
      pushDebugLog(PUSH_DEBUG_PREFIX, "Attempting passive push sound unlock");
      audio.muted = true;
      await audio.play();
      audio.pause();
      audio.currentTime = 0;
      pushSoundUnlocked = true;
      localStorage.setItem(pushSoundEnabledStorageKey, "true");
      pushDebugLog(PUSH_DEBUG_PREFIX, "Passive push sound unlock succeeded");
      window.dispatchEvent(new CustomEvent("push-sound-enabled"));
    } catch (error) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Passive push sound unlock failed", {
        error: error?.message || error,
      });
    } finally {
      if (audio) {
        audio.muted = false;
      }
    }

    if (pushSoundUnlocked) {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("touchstart", unlock);
    }
  };

  window.addEventListener("pointerdown", unlock, { passive: true });
  window.addEventListener("keydown", unlock, { passive: true });
  window.addEventListener("touchstart", unlock, { passive: true });
}

export async function enablePushNotificationSound() {
  if (typeof window === "undefined") return false;

  let audio = null;
  try {
    audio = ensurePushSoundAudio();
    if (!audio) return false;
    pushDebugLog(PUSH_DEBUG_PREFIX, "Manual push sound enable started");
    audio.muted = true;
    await audio.play();
    audio.pause();
    audio.currentTime = 0;
    pushSoundUnlocked = true;
    localStorage.setItem(pushSoundEnabledStorageKey, "true");
    window.dispatchEvent(new CustomEvent("push-sound-enabled"));

    const players = createPushPlaybackAudio();
    for (const previewAudio of players) {
      try {
        previewAudio.currentTime = 0;
        await previewAudio.play();
        pushDebugLog(PUSH_DEBUG_PREFIX, "Manual sound preview succeeded", { source: previewAudio.src });
        return true;
      } catch (error) {
        pushDebugWarn(PUSH_DEBUG_PREFIX, "Manual sound preview failed", {
          source: previewAudio.src,
          error: error?.message || error,
        });
        // Try next preview source.
      }
    }

    await playSynthNotificationBeep();
    return true;
  } catch (error) {
    pushDebugWarn(PUSH_DEBUG_PREFIX, "Manual push sound enable failed, trying synth beep", {
      error: error?.message || error,
    });
    try {
      await playSynthNotificationBeep();
      pushSoundUnlocked = true;
      localStorage.setItem(pushSoundEnabledStorageKey, "true");
      window.dispatchEvent(new CustomEvent("push-sound-enabled"));
    }
    catch (beepError) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Synth beep fallback failed", {
        error: beepError?.message || beepError,
      });
      return false;
    }
    return true;
  } finally {
    if (audio) {
      audio.muted = false;
    }
  }
}

async function getFirebasePublicEnv() {
  if (publicEnvPromise) return publicEnvPromise;

  publicEnvPromise = (async () => {
    let jsonConfig = {};
    try {
      if (typeof window !== "undefined") {
        const res = await fetch("/firebase-web-config.json", { cache: "no-store" }).catch(() => null);
        if (res && res.ok) {
          jsonConfig = await res.json().catch(() => ({}));
        }
      }
    } catch (_) { }

    return {
      apiKey: sanitize(import.meta.env.VITE_FIREBASE_API_KEY) || sanitize(jsonConfig.VITE_FIREBASE_API_KEY) || DEFAULT_FIREBASE_CONFIG.apiKey,
      authDomain: sanitize(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || sanitize(jsonConfig.VITE_FIREBASE_AUTH_DOMAIN) || DEFAULT_FIREBASE_CONFIG.authDomain,
      projectId: sanitize(import.meta.env.VITE_FIREBASE_PROJECT_ID) || sanitize(jsonConfig.VITE_FIREBASE_PROJECT_ID) || DEFAULT_FIREBASE_CONFIG.projectId,
      appId: sanitize(import.meta.env.VITE_FIREBASE_APP_ID) || sanitize(jsonConfig.VITE_FIREBASE_APP_ID) || DEFAULT_FIREBASE_CONFIG.appId,
      messagingSenderId:
        sanitize(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID) || sanitize(jsonConfig.VITE_FIREBASE_MESSAGING_SENDER_ID) || DEFAULT_FIREBASE_CONFIG.messagingSenderId,
      storageBucket: sanitize(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET) || sanitize(jsonConfig.VITE_FIREBASE_STORAGE_BUCKET) || DEFAULT_FIREBASE_CONFIG.storageBucket,
      measurementId: sanitize(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID) || sanitize(jsonConfig.VITE_FIREBASE_MEASUREMENT_ID) || DEFAULT_FIREBASE_CONFIG.measurementId,
      vapidKey: sanitize(import.meta.env.VITE_FIREBASE_VAPID_KEY) || sanitize(jsonConfig.VITE_FIREBASE_VAPID_KEY) || DEFAULT_FIREBASE_CONFIG.vapidKey,
    };
  })();

  return publicEnvPromise;
}

function getMessagingFirebaseApp(config) {
  const appConfig = {
    apiKey: config.apiKey,
    authDomain: config.authDomain,
    projectId: config.projectId,
    appId: config.appId,
    messagingSenderId: config.messagingSenderId,
    ...(config.storageBucket ? { storageBucket: config.storageBucket } : {}),
    ...(config.measurementId ? { measurementId: config.measurementId } : {}),
  };

  if (!appConfig.apiKey || !appConfig.projectId || !appConfig.appId || !appConfig.messagingSenderId) {
    return null;
  }

  if (getApps().length > 0) {
    return getApp();
  }

  try {
    return initializeApp(appConfig);
  } catch {
    return getApp();
  }
}

function getSavedToken(moduleName) {
  return localStorage.getItem(`${tokenCachePrefix}${moduleName}`) || "";
}

function setSavedToken(moduleName, token) {
  localStorage.setItem(`${tokenCachePrefix}${moduleName}`, token);
}

async function saveTokenByModule(moduleName, token, platform = "web") {
  pushDebugLog(PUSH_DEBUG_PREFIX, "saveTokenByModule starting", { moduleName, platform, tokenPreview: `${token?.slice(0, 10)}...` });
  if (moduleName === "restaurant") {
    await restaurantAPI.saveFcmToken(token, platform);
    return;
  }
  if (moduleName === "seller") {
    await sellerApi.saveFcmToken(token, platform);
    return;
  }
  if (moduleName === "delivery") {
    await deliveryAPI.saveFcmToken(token, platform);
    return;
  }
  if (moduleName === "user") {
    await userAPI.saveFcmToken(token, { platform });
    return;
  }
  if (moduleName === "admin") {
    await adminAPI.saveFcmToken(token, platform);
  }
}

async function persistNativeFcmToken(moduleName, token) {
  const normalizedToken = extractFcmTokenCandidate(token);
  if (!normalizedToken) return false;

  if (!readAnyAccessToken(moduleName)) {
    localStorage.setItem(
      pendingNativeTokenKey,
      JSON.stringify({ token: normalizedToken, at: Date.now() }),
    );
    pushDebugLog(PUSH_DEBUG_PREFIX, "Cached native FCM token until login", { moduleName });
    return false;
  }

  if (getSavedToken(moduleName) !== normalizedToken) {
    await saveTokenByModule(moduleName, normalizedToken, "mobile");
    setSavedToken(moduleName, normalizedToken);
  }

  localStorage.removeItem(pendingNativeTokenKey);
  pushDebugLog(PUSH_DEBUG_PREFIX, "Registered native WebView FCM token", {
    moduleName,
    tokenPreview: `${normalizedToken.slice(0, 12)}...`,
  });
  return true;
}

async function savePendingNativeToken(moduleName) {
  try {
    const raw = localStorage.getItem(pendingNativeTokenKey);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return persistNativeFcmToken(moduleName, parsed?.token);
  } catch {
    return false;
  }
}

async function registerNativeWebViewFcmToken(moduleName) {
  const pendingSaved = await savePendingNativeToken(moduleName).catch(() => false);
  if (pendingSaved) return true;

  const normalizedToken = await getNativeFcmToken(moduleName);
  if (!normalizedToken) {
    pushDebugWarn(PUSH_DEBUG_PREFIX, "Native FCM token not available yet", {
      moduleName,
      flutterReady: isFlutterWebView(),
    });
    return false;
  }

  return persistNativeFcmToken(moduleName, normalizedToken);
}

function clearNativeTokenRetries() {
  nativeRetryTimeouts.forEach((id) => clearTimeout(id));
  nativeRetryTimeouts = [];
}

function scheduleNativeTokenRetries(moduleName) {
  clearNativeTokenRetries();
  [0, 800, 2000, 5000, 10000, 20000].forEach((delay) => {
    nativeRetryTimeouts.push(
      setTimeout(() => {
        registerNativeWebViewFcmToken(moduleName).catch(() => { });
      }, delay),
    );
  });
}

function attachNativeTokenListeners() {
  if (nativeTokenListenersAttached || typeof window === "undefined") return;
  nativeTokenListenersAttached = true;

  const retry = () => {
    const moduleName = resolvePushModule();
    registerNativeWebViewFcmToken(moduleName).catch(() => { });
  };

  window.addEventListener("flutterInAppWebViewPlatformReady", retry);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") retry();
  });
  window.addEventListener("focus", retry);

  const receiveToken = (token, module) => {
    persistNativeFcmToken(module || resolvePushModule(), token).catch(() => { });
  };
  window.SuperfastReceiveFcmToken = receiveToken;
  window.onNativeFcmToken = receiveToken;

  window.addEventListener("message", (event) => {
    const data = event?.data;
    if (!data || typeof data !== "object") return;
    const type = String(data.type || data.event || "").toLowerCase();
    if (type !== "fcm_token" && type !== "native-fcm-token" && type !== "fcm-token") return;
    const token = extractFcmTokenCandidate(data.token || data.fcmToken || data.payload);
    persistNativeFcmToken(resolvePushModule(), token).catch(() => { });
  });
}

function showForegroundNotification(payload = {}) {
  if (!isRecord(payload)) {
    pushDebugWarn(PUSH_DEBUG_PREFIX, "Ignoring malformed foreground notification payload", { payload });
    return;
  }
  const notificationKey = getNotificationKey(payload);
  pushDebugLog(PUSH_DEBUG_PREFIX, "showForegroundNotification received", { notificationKey, payload });
  if (wasRecentlyHandled(notificationKey)) {
    return;
  }

  const title =
    payload?.notification?.title ||
    payload?.data?.title ||
    "New notification";
  const body =
    payload?.notification?.body ||
    payload?.data?.body ||
    "";
  const image =
    payload?.notification?.image ||
    payload?.notification?.imageUrl ||
    payload?.data?.image ||
    payload?.data?.imageUrl ||
    undefined;

  const notificationType = String(payload?.data?.type || '').toLowerCase();
  const orderStatus = String(payload?.data?.orderStatus || payload?.data?.status || '').toLowerCase();
  const moduleName = normalizeModuleFromPath();
  const payloadRole = String(
    payload?.data?.role || payload?.data?.ownerType || payload?.data?.targetRole || ''
  ).toLowerCase().trim();

  // STRICT AUDIENCE GUARD:
  // If notification was generated specifically for a different role (e.g. sent to 'user' or 'restaurant'),
  // do NOT render toast/sound on tabs of other roles!
  if (payloadRole) {
    if (moduleName === 'delivery' && !['delivery', 'delivery_partner'].includes(payloadRole)) {
      pushDebugLog(PUSH_DEBUG_PREFIX, `Dropping notification meant for ${payloadRole} on delivery tab`, { notificationKey });
      return;
    }
    if (moduleName === 'restaurant' && !['restaurant', 'seller'].includes(payloadRole)) {
      pushDebugLog(PUSH_DEBUG_PREFIX, `Dropping notification meant for ${payloadRole} on restaurant tab`, { notificationKey });
      return;
    }
    if (moduleName === 'user' && payloadRole !== 'user') {
      pushDebugLog(PUSH_DEBUG_PREFIX, `Dropping notification meant for ${payloadRole} on user tab`, { notificationKey });
      return;
    }
  }

  // Admin reassignment offers carry no orderStatus (the order can be at any stage).
  const isReassignmentOffer =
    notificationType === 'reassignment_request' || String(payload?.data?.isReassignment) === 'true';

  // FCM delivery popup MUST ONLY be dispatched if orderStatus is explicitly ready_for_pickup, return_pickup or an admin reassignment!
  const isNewOrderOffer =
    moduleName === 'delivery' &&
    (
      payload?.data?.type === 'RETURN_PICKUP' ||
      isReassignmentOffer ||
      ['ready_for_pickup', 'ready'].includes(orderStatus) ||
      // Rider offer sent as soon as the restaurant accepts the order.
      (['new_order', 'new_order_available'].includes(notificationType) &&
        ['confirmed', 'preparing'].includes(orderStatus))
    );

  if (isNewOrderOffer && payload?.data) {
    if (typeof window !== 'undefined') {
      window.__fcmPendingDeliveryPopup = payload.data;
    }
    window.dispatchEvent(new CustomEvent('fcm-delivery-popup', { detail: payload.data }));
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('fcm-order-update', {
      detail: {
        ...(payload?.data || {}),
        title,
        body,
        notificationKey,
        rawPayload: payload
      }
    }));
  }

  const isTestNotification =
    notificationType === "test" ||
    payload?.data?.type === "test" ||
    String(payload?.data?.isTest) === "true" ||
    title.toLowerCase().includes("test");
  const isSilentNotification = isSilentPushPayload(payload, title);

  if (
    moduleName === "restaurant" &&
    ["admin_payout_request", "payout_paid", "payout_cancelled"].includes(notificationType) &&
    typeof window !== "undefined"
  ) {
    window.dispatchEvent(new CustomEvent("restaurantPayoutRequestsRefresh"));
  }
  if (
    moduleName === "delivery" &&
    ["admin_payout_request", "payout_paid", "payout_cancelled"].includes(notificationType) &&
    typeof window !== "undefined"
  ) {
    window.dispatchEvent(new CustomEvent("deliveryPayoutRequestsRefresh"));
  }

  if (!isTestNotification && !isSilentNotification) {
    // 2. Delivery app: ONLY process notifications/sounds/toasts when order is explicitly ready_for_pickup, return pickup, or cancelled for this driver!
    if (moduleName === "delivery") {
      const isActionableForDelivery =
        notificationType === "new_order" ||
        notificationType === "return_pickup" ||
        isReassignmentOffer ||
        ["ready_for_pickup", "ready"].includes(orderStatus) ||
        (String(orderStatus).includes("cancel") && payloadRole === "delivery");

      if (!isActionableForDelivery) {
        pushDebugLog(PUSH_DEBUG_PREFIX, "Ignoring delivery FCM notification because order is not ready_for_pickup", { orderStatus, notificationType });
        return;
      }
    }

    // 3. Restaurant app: ONLY play sound for initial new unaccepted order notifications (NEVER ring for driver actions!).
    if (moduleName === "restaurant") {
      const isNewOrderType = notificationType === "new_order" || payload?.data?.type === "new_order";
      const isUnacceptedStatus = ["placed", "created", "pending", "placed_pending"].includes(orderStatus);
      const isDriverAction =
        ["delivery_accepted", "rider_arrived", "picked_up", "order_status_update", "reached_pickup", "reached_drop", "delivered"].includes(notificationType) ||
        ["delivery_accepted", "rider_arrived", "picked_up", "order_status_update", "reached_pickup", "reached_drop", "delivered"].includes(String(payload?.data?.type || '').toLowerCase()) ||
        ["preparing", "ready_for_pickup", "ready", "picked_up", "on_the_way", "delivered"].includes(orderStatus);

      if (!isNewOrderType || isDriverAction || !isUnacceptedStatus) {
        pushDebugLog(PUSH_DEBUG_PREFIX, "Ignoring restaurant push sound for driver action / non-new-order", { orderStatus, notificationType });
        return;
      }
    }
  }

  const deliveryHookOwnsSound =
    moduleName === "delivery" &&
    isNewOrderOffer &&
    typeof window !== "undefined" &&
    Boolean(window.__deliveryNotificationsHookActive);

  if (!isTestNotification && !isSilentNotification && !deliveryHookOwnsSound) {
    playPushSound(payload);
  }

  const isVisibleDeliveryOffer =
    moduleName === "delivery" &&
    isNewOrderOffer &&
    typeof document !== "undefined" &&
    document.visibilityState === "visible";

  // Force system notification even when the tab is in focus (skip for visible delivery offers so
  // unclicked requireInteraction notifications don't linger in the tray after the rider handles them).
  if (!isVisibleDeliveryOffer && typeof Notification !== "undefined" && Notification.permission === "granted") {
    try {
      pushDebugLog(PUSH_DEBUG_PREFIX, "Showing browser notification from page", {
        title,
        body,
        image,
        notificationKey,
      });

      const iconUrl = image || "/favicon.ico";

      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.ready
          .then((registration) => {
            if (registration && typeof registration.showNotification === 'function') {
              registration.showNotification(title, {
                body,
                icon: iconUrl,
                image: image || undefined,
                tag: notificationKey || undefined,
                data: payload?.data || {},
                silent: isSilentNotification,
                requireInteraction: !isSilentNotification,
                vibrate: isSilentNotification ? undefined : [200, 100, 200, 100, 300]
              });
            }
          })
          .catch((err) => {
            pushDebugWarn(PUSH_DEBUG_PREFIX, "SW showNotification failed", { error: err?.message || err });
          });
      } else {
        try {
          new Notification(title, {
            body,
            icon: iconUrl,
            image: image || undefined,
            tag: notificationKey || undefined,
            silent: isSilentNotification,
          });
        } catch (_) {
          // Chrome Android throws on new Notification(); silently catch
        }
      }
    } catch (error) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Browser notification creation failed", {
        error: error?.message || error,
      });
    }
  }

  // Still show in-app toast for immediate context if we are in focus
  if (typeof document !== "undefined" && document.visibilityState === "visible") {
    if (body) {
      toast.success(`${title}: ${body}`);
    } else {
      toast.success(title);
    }
  }
}

function attachServiceWorkerMessageListener() {
  if (serviceWorkerMessageListenerAttached || typeof window === "undefined") {
    return;
  }

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event) => {
      const data = isRecord(event?.data) ? event.data : null;
      if (!data || data.type !== "push-notification-received") return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        pushDebugLog(PUSH_DEBUG_PREFIX, "Skipping page notification render for SW relay because tab is hidden");
        return;
      }
      if (!isRecord(data.payload)) {
        pushDebugWarn(PUSH_DEBUG_PREFIX, "Ignoring malformed SW push relay payload", { payload: data.payload });
        return;
      }
      pushDebugLog(PUSH_DEBUG_PREFIX, "Received service worker message in page", { payload: data.payload });
      scheduleForegroundNotification(data.payload);
    });
  }

  window.addEventListener("native-push-notification", (event) => {
    const payload = isRecord(event?.detail) ? event.detail : null;
    if (!payload) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Ignoring malformed native push event", { payload: event?.detail });
      return;
    }
    pushDebugLog(PUSH_DEBUG_PREFIX, "Received native push event", { payload });
    scheduleForegroundNotification(payload);
  });

  window.addEventListener("message", (event) => {
    const data = isRecord(event?.data) ? event.data : null;
    if (!data) return;
    if (data.type !== "native-push-notification") return;
    if (!isRecord(data.payload)) {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Ignoring malformed native postMessage payload", { payload: data.payload });
      return;
    }
    pushDebugLog(PUSH_DEBUG_PREFIX, "Received native postMessage push event", { payload: data.payload });
    scheduleForegroundNotification(data.payload);
  });

  serviceWorkerMessageListenerAttached = true;
}

function scheduleForegroundNotification(payload) {
  // Keep message handlers fast to avoid Chrome [Violation] warnings.
  // Defer heavier work (toast, audio) to idle time / next tick.
  const run = () => showForegroundNotification(payload);
  try {
    if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(run, { timeout: 1000 });
      return;
    }
  } catch {
    // ignore
  }
  setTimeout(run, 0);
}

// The service worker appends fcm_* params to the URL when a push notification is tapped.
// Turn them back into the same events a foreground push would fire, so the rider offer
// popup / restaurant order alert opens straight away after a cold start from the lock screen.
function consumeNotificationClickParams(moduleName) {
  if (typeof window === "undefined") return;
  let params;
  try {
    params = new URLSearchParams(window.location.search);
  } catch {
    return;
  }
  const type = params.get("fcm_type");
  const orderId = params.get("fcm_orderId");
  const orderMongoId = params.get("fcm_orderMongoId");
  if (!type && !orderId && !orderMongoId) return;

  const data = {
    type: type || "",
    orderId: orderId || orderMongoId || "",
    orderMongoId: orderMongoId || orderId || "",
    orderStatus: params.get("fcm_orderStatus") || "",
    isReassignment: params.get("fcm_isReassignment") || "",
    // Rider tapped the notification: show this order even if a trip is already running.
    fromClick: true,
  };

  ["type", "orderId", "orderMongoId", "orderStatus", "isReassignment"].forEach((key) =>
    params.delete(`fcm_${key}`),
  );
  try {
    const qs = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`,
    );
  } catch {
    // ignore
  }

  const kind = String(type || "").toLowerCase();
  if (moduleName === "delivery" && (kind === "new_order" || kind === "reassignment_request" || kind === "return_pickup")) {
    window.__fcmPendingDeliveryPopup = data;
    window.dispatchEvent(new CustomEvent("fcm-delivery-popup", { detail: data }));
  } else if (moduleName === "restaurant") {
    window.dispatchEvent(new CustomEvent("ordersRefresh"));
  }
}

export function initPushNotificationClient() {
  if (typeof window === "undefined") return;
  const moduleName = resolvePushModule();
  consumeNotificationClickParams(moduleName);
  pushDebugLog(PUSH_DEBUG_PREFIX, "Initializing push notification client", {
    path: getCurrentAppPath(),
    moduleName,
    soundEnabled: isPushSoundEnabled(),
    nativeShell: isNativeAppShell(),
  });

  if (isPushSoundEnabled()) {
    pushSoundUnlocked = true;
  }

  setupPushSoundUnlock();
  attachServiceWorkerMessageListener();
  attachNativeTokenListeners();
}

async function attachForegroundListener(firebaseAppInstance) {
  if (foregroundListenerAttached) return;

  const { getMessaging, onMessage, isSupported } = await import("firebase/messaging");
  const supported = await isSupported().catch(() => false);
  if (!supported) return;

  const messaging = getMessaging(firebaseAppInstance);
  setupPushSoundUnlock();
  attachServiceWorkerMessageListener();

  onMessage(messaging, (payload) => {
    pushDebugLog(PUSH_DEBUG_PREFIX, "Received Firebase foreground message", { payload });
    scheduleForegroundNotification(payload);
  });

  foregroundListenerAttached = true;
}

async function safeGetFcmToken(messaging, options) {
  try {
    const { getToken } = await import("firebase/messaging");
    const realToken = await getToken(messaging, {
      vapidKey: options?.vapidKey,
      serviceWorkerRegistration: options?.serviceWorkerRegistration,
    }).catch((err) => {
      console.warn("FCM getToken error:", err?.message || err);
      return null;
    });

    if (realToken && typeof realToken === "string" && realToken.length > 20 && !realToken.startsWith("eyJ") && !realToken.startsWith("fcm_web_")) {
      return realToken;
    }
  } catch (err) {
    console.warn("FCM messaging import error:", err?.message || err);
  }

  // Remove any stale dummy fallback tokens from localStorage
  try {
    localStorage.removeItem("fcm_web_fallback_token");
  } catch (_) {}

  return "";
}

export async function registerWebPushForCurrentModule(pathname = window.location.pathname, options = {}) {
  const moduleName = resolvePushModule(pathname);
  initPushNotificationClient();

  const accessToken = readAnyAccessToken(moduleName);
  if (!accessToken) {
    if (isNativeAppShell()) {
      scheduleNativeTokenRetries(moduleName);
    }
    return { success: false, reason: "no_access_token" };
  }

  if (isNativeAppShell() || isFlutterWebView()) {
    const registered = await registerNativeWebViewFcmToken(moduleName).catch((error) => {
      pushDebugWarn(PUSH_DEBUG_PREFIX, "Native WebView FCM registration failed", {
        moduleName,
        error: error?.message || error,
      });
      return false;
    });
    if (!registered) {
      scheduleNativeTokenRetries(moduleName);
    }
    return { success: registered, reason: registered ? "native_registered" : "native_waiting" };
  }

  const supportsBrowserPush = isSupportedBrowser() && isSecureContextForPush();

  if (supportsBrowserPush) {
    if (registrationInFlight && !options?.forceRefresh) {
      const timeoutInFlight = new Promise((resolve) =>
        setTimeout(() => resolve({ success: false, reason: "in_flight_timeout" }), 8000)
      );
      return Promise.race([registrationInFlight, timeoutInFlight]);
    }

    registrationInFlight = (async () => {
      const savedToken = getSavedToken(moduleName);
      if (savedToken && !options?.forceRefresh) {
        saveTokenByModule(moduleName, savedToken).catch(() => { });
        return { success: true, token: savedToken, permission: "granted" };
      }

      const firebasePublicEnv = await getFirebasePublicEnv();
      if (!firebasePublicEnv?.vapidKey) {
        console.warn("FCM web registration skipped: FIREBASE_VAPID_KEY is missing in env setup.");
        return { success: false, reason: "missing_vapid_key" };
      }

      const app = getMessagingFirebaseApp(firebasePublicEnv);
      if (!app) {
        console.warn("FCM web registration skipped: Firebase public web config is incomplete.");
        return { success: false, reason: "incomplete_firebase_config" };
      }

      if (typeof Notification !== "undefined" && Notification.permission === "denied") {
        console.warn("FCM web registration skipped: Notification permission is blocked/denied.");
        return { success: false, reason: "permission_denied", permission: "denied" };
      }

      const permission =
        typeof Notification !== "undefined" && Notification.permission === "default"
          ? await Notification.requestPermission()
          : typeof Notification !== "undefined" ? Notification.permission : "granted";

      if (permission !== "granted") {
        console.warn("FCM web registration skipped: Notification permission not granted.", permission);
        return { success: false, reason: "permission_not_granted", permission };
      }

      const { getMessaging, isSupported } = await import("firebase/messaging");
      const supported = await isSupported().catch(() => false);
      if (!supported) return { success: false, reason: "messaging_unsupported" };

      const registration = await Promise.race([
        navigator.serviceWorker.register("/firebase-messaging-sw.js"),
        new Promise((_, reject) => setTimeout(() => reject(new Error("SW registration timeout")), 4000))
      ]).catch((err) => {
        console.warn("SW registration warning:", err?.message || err);
        return null;
      });

      if (!registration) {
        return { success: false, reason: "sw_registration_failed" };
      }

      if (options?.forceRefresh && registration?.pushManager) {
        try {
          const existingSub = await registration.pushManager.getSubscription().catch(() => null);
          if (existingSub) {
            await existingSub.unsubscribe().catch(() => false);
            pushDebugLog(PUSH_DEBUG_PREFIX, "Unsubscribed stale browser push subscription for forceRefresh");
          }
        } catch (_) {}
      }

      const messaging = getMessaging(app);

      let token = await safeGetFcmToken(messaging, {
        vapidKey: firebasePublicEnv.vapidKey,
        serviceWorkerRegistration: registration,
        forceRefresh: Boolean(options?.forceRefresh),
      });

      if (!token) {
        token = getSavedToken(moduleName);
      }

      if (!token) return { success: false, reason: "failed_to_get_token" };
      pushDebugLog(PUSH_DEBUG_PREFIX, "FCM token resolved", {
        moduleName,
        tokenPreview: `${token.slice(0, 12)}...`,
      });

      try {
        pushDebugLog(PUSH_DEBUG_PREFIX, "Synchronizing FCM token with backend database", { moduleName, tokenPreview: `${token?.slice(0, 10)}...` });
        await saveTokenByModule(moduleName, token);
        pushDebugLog(PUSH_DEBUG_PREFIX, "FCM token synchronized with backend successfully");
      } catch (e) {
        pushDebugWarn(PUSH_DEBUG_PREFIX, "Failed to synchronize FCM token to backend", { error: e?.message || e, stack: e?.stack });
        return { success: false, reason: "backend_save_failed", token, error: e?.message };
      }

      await attachForegroundListener(app);
      return { success: true, token, permission: "granted" };
    })()
      .catch((e) => {
        console.error("FCM web registration failed:", e);
        return { success: false, reason: "exception", error: e?.message || String(e) };
      })
      .finally(() => {
        registrationInFlight = null;
      });

    return registrationInFlight;
  }

  return { success: false, reason: "unsupported_browser_or_insecure_context" };
}
