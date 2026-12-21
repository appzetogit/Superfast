import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useProfile } from "@food/context/ProfileContext";
import { clearModuleAuth, isModuleAuthenticated, isProfileNameComplete } from "@food/utils/auth";

function readCachedUserProfile() {
  try {
    const raw = localStorage.getItem("user_user") || localStorage.getItem("user") || localStorage.getItem("userProfile");
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * OnboardingGuard checks if preferences have been set and profile name is complete.
 * @param {string} mode - 'requirePreferences' (for /home) or 'preventPreferences' (for /preferences)
 */
export default function OnboardingGuard({ children, mode }) {
  const { userProfile, loading } = useProfile();
  const location = useLocation();

  // Retrieve token status from localStorage synchronously (supports valid refresh token)
  const hasFlag = localStorage.getItem("user_authenticated") === "true";
  const hasValidSession = hasFlag && isModuleAuthenticated("user");

  // Allow already-onboarded users to revisit preferences via ?edit=true
  const isEditMode = new URLSearchParams(location.search).get("edit") === "true";

  if (loading && !userProfile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-white dark:bg-[#0a0a0a]">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--primary-theme,#49AB14)]" />
      </div>
    );
  }

  const effectiveProfile = userProfile || readCachedUserProfile();

  if (!hasValidSession) {
    return <Navigate to="/user/auth/login" state={{ from: location.pathname }} replace />;
  }

  // Only clear auth & redirect if a profile was actually loaded and its name is genuinely incomplete.
  // Never wipe a valid session just because /me failed transiently (network/timeout/429).
  if (effectiveProfile && !isProfileNameComplete(effectiveProfile)) {
    clearModuleAuth("user");
    return <Navigate to="/user/auth/login" state={{ from: location.pathname }} replace />;
  }

  // Check preferences status from reactive userProfile (or cached profile)
  const profileId = effectiveProfile?._id || effectiveProfile?.id;
  let skippedLocally = false;
  try {
    skippedLocally = Boolean(profileId) && localStorage.getItem(`prefs_skipped:${profileId}`) === "true";
  } catch (e) { }
  const hasSetPrefs = effectiveProfile?.hasSetPreferences === true || skippedLocally;

  if (mode === "requirePreferences" && effectiveProfile && !hasSetPrefs) {
    // User hasn't finished onboarding: send them to preferences
    return <Navigate to="/food/user/preferences" replace />;
  }

  if (mode === "preventPreferences" && hasSetPrefs && !isEditMode) {
    // User already finished onboarding and not in edit mode: send them to home
    return <Navigate to="/food/user" replace />;
  }

  return children;
}
