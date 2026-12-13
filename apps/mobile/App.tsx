import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ApiError, apiRequest, errorMessage, isRecord } from "./api";
import ModerationScreen from "./ModerationScreen";
import * as secureStorage from "./secureStorage";
import VideoFeedScreen from "./VideoFeedScreen";

const sessionStorageKey = "matroom.session";
const navigationDockStorageKey = "matroom.navigation-dock";

type AuthMode = "register" | "login";
type NavigationDock = "top" | "bottom" | "left" | "right";
type MainTab =
  | "feed"
  | "community"
  | "notifications"
  | "moderation"
  | "messages"
  | "profile";

const navigationDockOptions: { value: NavigationDock; label: string }[] = [
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
];

function isNavigationDock(value: string): value is NavigationDock {
  return (
    value === "top" ||
    value === "bottom" ||
    value === "left" ||
    value === "right"
  );
}

interface Profile {
  weightClass: string;
  school: string;
  seasonRecord: string;
}

interface ProfileResponse {
  profile: Profile | null;
  kingOfHillBadgeCount: number;
  followerCount: number;
  followingCount: number;
  isAdmin: boolean;
}

interface WrestlerSummary {
  userId: string;
  school: string;
  weightClass: string;
  seasonRecord: string;
  followerCount: number;
  followingCount: number;
  isFollowing: boolean;
}

interface BlockedWrestler {
  userId: string;
  school: string;
  weightClass: string | null;
}

interface SessionResponse {
  token: string;
  email: string;
}

interface ProfileVideo {
  id: string;
  caption: string;
  createdAt: string;
}

interface InAppNotification {
  id: string;
  type: "daily_top_three" | "king_of_hill";
  videoCaption: string;
  createdAt: string;
  readAt: string | null;
}

interface NotificationsResponse {
  notifications: InAppNotification[];
  unreadCount: number;
}

function parseNotifications(value: unknown): NotificationsResponse {
  if (
    !isRecord(value) ||
    !Array.isArray(value.notifications) ||
    typeof value.unreadCount !== "number" ||
    !Number.isSafeInteger(value.unreadCount) ||
    value.unreadCount < 0
  ) {
    throw new Error("The API returned an invalid notifications response.");
  }
  const notifications = value.notifications.map((notification): InAppNotification => {
    if (
      !isRecord(notification) ||
      typeof notification.id !== "string" ||
      (notification.type !== "daily_top_three" &&
        notification.type !== "king_of_hill") ||
      typeof notification.videoCaption !== "string" ||
      typeof notification.createdAt !== "string" ||
      (notification.readAt !== null && typeof notification.readAt !== "string")
    ) {
      throw new Error("The API returned an invalid notification.");
    }
    return {
      id: notification.id,
      type: notification.type,
      videoCaption: notification.videoCaption,
      createdAt: notification.createdAt,
      readAt: notification.readAt,
    };
  });
  return { notifications, unreadCount: value.unreadCount };
}

function parseSession(value: unknown): SessionResponse {
  if (
    !isRecord(value) ||
    typeof value.token !== "string" ||
    typeof value.email !== "string"
  ) {
    throw new Error("The API returned an invalid sign-in response.");
  }
  return { token: value.token, email: value.email };
}

function parseProfile(value: unknown): ProfileResponse {
  if (!isRecord(value) || !("profile" in value)) {
    throw new Error("The API returned an invalid profile response.");
  }

  const kingOfHillBadgeCount = value.kingOfHillBadgeCount;
  const followerCount = value.followerCount;
  const followingCount = value.followingCount;
  if (
    typeof kingOfHillBadgeCount !== "number" ||
    !Number.isSafeInteger(kingOfHillBadgeCount) ||
    kingOfHillBadgeCount < 0 ||
    typeof followerCount !== "number" ||
    !Number.isSafeInteger(followerCount) ||
    followerCount < 0 ||
    typeof followingCount !== "number" ||
    !Number.isSafeInteger(followingCount) ||
    followingCount < 0 ||
    typeof value.isAdmin !== "boolean"
  ) {
    throw new Error("The API returned invalid profile counts.");
  }

  const profile = value.profile;
  if (profile === null) {
    return {
      profile: null,
      kingOfHillBadgeCount,
      followerCount,
      followingCount,
      isAdmin: value.isAdmin,
    };
  }
  if (
    !isRecord(profile) ||
    typeof profile.weightClass !== "string" ||
    typeof profile.school !== "string" ||
    typeof profile.seasonRecord !== "string"
  ) {
    throw new Error("The API returned an invalid profile.");
  }
  return {
    profile: {
      weightClass: profile.weightClass,
      school: profile.school,
      seasonRecord: profile.seasonRecord,
    },
    kingOfHillBadgeCount,
    followerCount,
    followingCount,
    isAdmin: value.isAdmin,
  };
}

function parseWrestlerSummary(value: unknown): WrestlerSummary {
  if (
    !isRecord(value) ||
    typeof value.userId !== "string" ||
    typeof value.school !== "string" ||
    typeof value.weightClass !== "string" ||
    typeof value.seasonRecord !== "string" ||
    typeof value.followerCount !== "number" ||
    !Number.isSafeInteger(value.followerCount) ||
    value.followerCount < 0 ||
    typeof value.followingCount !== "number" ||
    !Number.isSafeInteger(value.followingCount) ||
    value.followingCount < 0 ||
    typeof value.isFollowing !== "boolean"
  ) {
    throw new Error("The API returned an invalid wrestler.");
  }
  return {
    userId: value.userId,
    school: value.school,
    weightClass: value.weightClass,
    seasonRecord: value.seasonRecord,
    followerCount: value.followerCount,
    followingCount: value.followingCount,
    isFollowing: value.isFollowing,
  };
}

function parseWrestlers(value: unknown): WrestlerSummary[] {
  if (!isRecord(value) || !Array.isArray(value.wrestlers)) {
    throw new Error("The API returned an invalid wrestler list.");
  }
  return value.wrestlers.map(parseWrestlerSummary);
}

function parseBlockedWrestlers(value: unknown): BlockedWrestler[] {
  if (!isRecord(value) || !Array.isArray(value.users)) {
    throw new Error("The API returned an invalid blocked-user list.");
  }
  return value.users.map((user): BlockedWrestler => {
    if (
      !isRecord(user) ||
      typeof user.userId !== "string" ||
      typeof user.school !== "string" ||
      (user.weightClass !== null && typeof user.weightClass !== "string")
    ) {
      throw new Error("The API returned an invalid blocked user.");
    }
    return {
      userId: user.userId,
      school: user.school,
      weightClass: user.weightClass,
    };
  });
}

function parseWrestlerFollowResponse(value: unknown): WrestlerSummary {
  if (!isRecord(value) || !("wrestler" in value)) {
    throw new Error("The API returned an invalid follow response.");
  }
  return parseWrestlerSummary(value.wrestler);
}

function parseProfileVideos(value: unknown): ProfileVideo[] {
  if (!isRecord(value) || !Array.isArray(value.videos)) {
    throw new Error("The API returned an invalid uploads response.");
  }

  return value.videos.map((video): ProfileVideo => {
    if (
      !isRecord(video) ||
      typeof video.id !== "string" ||
      typeof video.caption !== "string" ||
      typeof video.createdAt !== "string"
    ) {
      throw new Error("The API returned an invalid uploaded video.");
    }
    return {
      id: video.id,
      caption: video.caption,
      createdAt: video.createdAt,
    };
  });
}

export default function App() {
  const [authMode, setAuthMode] = useState<AuthMode>("register");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<MainTab>("feed");
  const [navigationDock, setNavigationDock] =
    useState<NavigationDock>("bottom");
  const [navigationDockError, setNavigationDockError] = useState("");
  const [navigationDockNotice, setNavigationDockNotice] = useState("");
  const [isSavingNavigationDock, setIsSavingNavigationDock] = useState(false);
  const [notificationUnreadCount, setNotificationUnreadCount] = useState(0);
  const [isAdmin, setIsAdmin] = useState(false);
  const [profile, setProfile] = useState<Profile>({
    weightClass: "",
    school: "",
    seasonRecord: "",
  });
  const [kingOfHillBadgeCount, setKingOfHillBadgeCount] = useState(0);
  const [followerCount, setFollowerCount] = useState(0);
  const [followingCount, setFollowingCount] = useState(0);
  const [hasProfile, setHasProfile] = useState(false);
  const [profileReady, setProfileReady] = useState(false);
  const [isStarting, setIsStarting] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadProfile = useCallback(async (token: string): Promise<void> => {
    setError("");
    try {
      const profileResponse = parseProfile(
        await apiRequest("/api/profile", { token }),
      );
      setProfile(
        profileResponse.profile ?? { weightClass: "", school: "", seasonRecord: "" },
      );
      setKingOfHillBadgeCount(profileResponse.kingOfHillBadgeCount);
      setFollowerCount(profileResponse.followerCount);
      setFollowingCount(profileResponse.followingCount);
      setIsAdmin(profileResponse.isAdmin);
      setHasProfile(profileResponse.profile !== null);
      setProfileReady(true);
    } catch (loadError) {
      if (loadError instanceof ApiError && loadError.status === 401) {
        await secureStorage.deleteItemAsync(sessionStorageKey);
        setSessionToken(null);
        setProfileReady(false);
        setError("Your session expired. Please sign in again.");
      } else {
        setError(errorMessage(loadError));
      }
    }
  }, []);

  useEffect(() => {
    let active = true;
    const restoreSession = async (): Promise<void> => {
      try {
        try {
          const savedDock = await secureStorage.getItemAsync(
            navigationDockStorageKey,
          );
          if (active && savedDock !== null) {
            if (isNavigationDock(savedDock)) {
              setNavigationDock(savedDock);
            } else {
              setNavigationDockError(
                "The saved navigation position is invalid. Choose a new position in your profile.",
              );
            }
          }
        } catch (restoreError) {
          if (active) {
            setNavigationDockError(
              `Could not load the saved navigation position: ${errorMessage(restoreError)}`,
            );
          }
        }
        if (!active) {
          return;
        }
        const token = await secureStorage.getItemAsync(sessionStorageKey);
        if (!active) {
          return;
        }
        if (token) {
          setSessionToken(token);
          await loadProfile(token);
        }
      } catch (restoreError) {
        if (active) {
          setError(errorMessage(restoreError));
        }
      } finally {
        if (active) {
          setIsStarting(false);
        }
      }
    };

    void restoreSession();
    return () => {
      active = false;
    };
  }, [loadProfile]);

  useEffect(() => {
    if (sessionToken && activeTab === "profile") {
      void loadProfile(sessionToken);
    }
  }, [activeTab, loadProfile, sessionToken]);

  useEffect(() => {
    if (sessionToken && activeTab === "profile") {
      void loadProfile(sessionToken);
    }
  }, [activeTab, loadProfile, sessionToken]);

  async function submitAuthentication(): Promise<void> {
    setError("");
    setNotice("");
    if (authMode === "register" && password !== confirmPassword) {
      setError("Your passwords do not match.");
      return;
    }

    setIsBusy(true);
    try {
      const session = parseSession(
        await apiRequest(`/api/auth/${authMode}`, {
          method: "POST",
          body: { email, password },
        }),
      );
      await secureStorage.setItemAsync(sessionStorageKey, session.token);
      setSessionToken(session.token);
      setEmail(session.email);
      setPassword("");
      setConfirmPassword("");
      await loadProfile(session.token);
    } catch (authError) {
      setError(errorMessage(authError));
    } finally {
      setIsBusy(false);
    }
  }

  async function saveProfile(): Promise<void> {
    if (!sessionToken) {
      return;
    }
    setError("");
    setNotice("");
    setIsBusy(true);
    try {
      const savedProfile = parseProfile(
        await apiRequest("/api/profile", {
          token: sessionToken,
          method: "PUT",
          body: profile,
        }),
      );
      if (!savedProfile.profile) {
        throw new Error("The API did not return the saved profile.");
      }
      setProfile(savedProfile.profile);
      setKingOfHillBadgeCount(savedProfile.kingOfHillBadgeCount);
      setFollowerCount(savedProfile.followerCount);
      setFollowingCount(savedProfile.followingCount);
      setIsAdmin(savedProfile.isAdmin);
      setHasProfile(true);
      setNotice("Profile saved.");
    } catch (saveError) {
      setError(errorMessage(saveError));
    } finally {
      setIsBusy(false);
    }
  }

  async function signOut(): Promise<void> {
    if (!sessionToken) {
      return;
    }
    setError("");
    setNotice("");
    setIsBusy(true);
    try {
      await apiRequest("/api/auth/logout", {
        token: sessionToken,
        method: "POST",
      });
      await secureStorage.deleteItemAsync(sessionStorageKey);
      setSessionToken(null);
      setProfileReady(false);
      setHasProfile(false);
      setProfile({ weightClass: "", school: "", seasonRecord: "" });
      setKingOfHillBadgeCount(0);
      setFollowerCount(0);
      setFollowingCount(0);
      setNotificationUnreadCount(0);
      setIsAdmin(false);
      setAuthMode("login");
      setActiveTab("feed");
    } catch (signOutError) {
      setError(errorMessage(signOutError));
    } finally {
      setIsBusy(false);
    }
  }

  function updateProfile(field: keyof Profile, value: string): void {
    setProfile((currentProfile) => ({ ...currentProfile, [field]: value }));
  }

  async function saveNavigationDock(dock: NavigationDock): Promise<void> {
    setNavigationDockError("");
    setNavigationDockNotice("");
    setIsSavingNavigationDock(true);
    try {
      await secureStorage.setItemAsync(navigationDockStorageKey, dock);
      setNavigationDock(dock);
      setNavigationDockNotice(`Navigation moved to the ${dock} edge.`);
    } catch (saveError) {
      setNavigationDockError(
        `Could not save the navigation position: ${errorMessage(saveError)}`,
      );
    } finally {
      setIsSavingNavigationDock(false);
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="light" />
      {isStarting ? (
        <ScrollView contentContainerStyle={styles.content}>
          <BrandHeader />
          <View style={styles.card}>
            <ActivityIndicator color="#f3a64a" />
            <Text style={styles.description}>Loading your account...</Text>
          </View>
        </ScrollView>
      ) : sessionToken && !profileReady ? (
        <ScrollView contentContainerStyle={styles.content}>
          <BrandHeader />
          <View style={styles.card}>
            <Text style={styles.title}>Connecting to your profile</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            <ActionButton
              label="Try again"
              disabled={isBusy}
              onPress={() => void loadProfile(sessionToken)}
            />
            <Pressable
              disabled={isBusy}
              onPress={() => void signOut()}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>Sign out</Text>
            </Pressable>
          </View>
        </ScrollView>
      ) : sessionToken ? (
        <View
          style={[
            styles.dashboard,
            (navigationDock === "left" || navigationDock === "right") &&
              styles.dashboardHorizontal,
          ]}
        >
          {navigationDock === "top" || navigationDock === "left" ? (
            <BottomNavigation
              activeTab={activeTab}
              dock={navigationDock}
              isAdmin={isAdmin}
              unreadCount={notificationUnreadCount}
              onChange={setActiveTab}
            />
          ) : null}
          <View style={styles.dashboardContent}>
            {activeTab === "feed" ? (
              <VideoFeedScreen token={sessionToken} />
            ) : activeTab === "community" ? (
              <CommunityScreen token={sessionToken} />
            ) : activeTab === "notifications" ? (
              <NotificationsScreen
                token={sessionToken}
                onUnreadCountChange={setNotificationUnreadCount}
              />
            ) : activeTab === "moderation" && isAdmin ? (
              <ModerationScreen token={sessionToken} />
            ) : activeTab === "messages" ? (
              <MessagesScreen />
            ) : (
              <ProfileScreen
                token={sessionToken}
                profile={profile}
                kingOfHillBadgeCount={kingOfHillBadgeCount}
                followerCount={followerCount}
                followingCount={followingCount}
                hasProfile={hasProfile}
                isBusy={isBusy}
                error={error}
                notice={notice}
                navigationDock={navigationDock}
                navigationDockError={navigationDockError}
                navigationDockNotice={navigationDockNotice}
                isSavingNavigationDock={isSavingNavigationDock}
                onUpdate={updateProfile}
                onSave={() => void saveProfile()}
                onChangeNavigationDock={saveNavigationDock}
                onSignOut={() => void signOut()}
              />
            )}
          </View>
          {navigationDock === "bottom" || navigationDock === "right" ? (
            <BottomNavigation
              activeTab={activeTab}
              dock={navigationDock}
              isAdmin={isAdmin}
              unreadCount={notificationUnreadCount}
              onChange={setActiveTab}
            />
          ) : null}
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          <BrandHeader />
          <View style={styles.card}>
            <Text style={styles.eyebrow}>WRESTLER PROFILE</Text>
            <Text style={styles.title}>
              {authMode === "register" ? "Create your account" : "Welcome back"}
            </Text>
            <Text style={styles.description}>
              {authMode === "register"
                ? "Sign up to save your wrestling profile."
                : "Sign in to view and update your profile."}
            </Text>

            <FormField
              label="Email"
              value={email}
              placeholder="you@example.com"
              keyboardType="email-address"
              autoCapitalize="none"
              onChangeText={setEmail}
            />
            <FormField
              label="Password"
              value={password}
              placeholder="At least 8 characters"
              secureTextEntry
              autoCapitalize="none"
              onChangeText={setPassword}
            />
            {authMode === "register" ? (
              <FormField
                label="Confirm password"
                value={confirmPassword}
                placeholder="Enter your password again"
                secureTextEntry
                autoCapitalize="none"
                onChangeText={setConfirmPassword}
              />
            ) : null}

            {error ? <Text style={styles.error}>{error}</Text> : null}
            <ActionButton
              label={
                isBusy
                  ? "Please wait..."
                  : authMode === "register"
                    ? "Create account"
                    : "Sign in"
              }
              disabled={isBusy}
              onPress={() => void submitAuthentication()}
            />
            <Pressable
              disabled={isBusy}
              onPress={() => {
                setError("");
                setAuthMode(authMode === "register" ? "login" : "register");
              }}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>
                {authMode === "register"
                  ? "Already have an account? Sign in"
                  : "New to Matroom? Create an account"}
              </Text>
            </Pressable>
          </View>
          <Text style={styles.footer}>YOUR PROFILE. YOUR MATROOM.</Text>
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function BrandHeader() {
  return (
    <View style={styles.header}>
      <Text style={styles.wordmark}>MATROOM</Text>
      <Text style={styles.subtitle}>Wrestling, in the spotlight.</Text>
    </View>
  );
}

interface ProfileScreenProps {
  token: string;
  profile: Profile;
  kingOfHillBadgeCount: number;
  followerCount: number;
  followingCount: number;
  hasProfile: boolean;
  isBusy: boolean;
  error: string;
  notice: string;
  navigationDock: NavigationDock;
  navigationDockError: string;
  navigationDockNotice: string;
  isSavingNavigationDock: boolean;
  onUpdate: (field: keyof Profile, value: string) => void;
  onSave: () => void;
  onChangeNavigationDock: (dock: NavigationDock) => Promise<void>;
  onSignOut: () => void;
}

function ProfileScreen({
  token,
  profile,
  kingOfHillBadgeCount,
  followerCount,
  followingCount,
  hasProfile,
  isBusy,
  error,
  notice,
  navigationDock,
  navigationDockError,
  navigationDockNotice,
  isSavingNavigationDock,
  onUpdate,
  onSave,
  onChangeNavigationDock,
  onSignOut,
}: ProfileScreenProps) {
  const [videos, setVideos] = useState<ProfileVideo[]>([]);
  const [areVideosLoading, setAreVideosLoading] = useState(true);
  const [videosError, setVideosError] = useState("");
  const [deletingVideoId, setDeletingVideoId] = useState<string | null>(null);

  const loadVideos = useCallback(async (): Promise<void> => {
    setVideosError("");
    setAreVideosLoading(true);
    try {
      setVideos(parseProfileVideos(await apiRequest("/api/profile/videos", { token })));
    } catch (loadError) {
      setVideosError(errorMessage(loadError));
    } finally {
      setAreVideosLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadVideos();
  }, [loadVideos]);

  async function takeDownVideo(videoId: string): Promise<void> {
    setVideosError("");
    setDeletingVideoId(videoId);
    try {
      await apiRequest(`/api/videos/${encodeURIComponent(videoId)}`, {
        token,
        method: "DELETE",
      });
      setVideos((currentVideos) =>
        currentVideos.filter((video) => video.id !== videoId),
      );
    } catch (deleteError) {
      setVideosError(errorMessage(deleteError));
    } finally {
      setDeletingVideoId(null);
    }
  }

  function confirmTakeDown(video: ProfileVideo): void {
    Alert.alert(
      "Take down this video?",
      "It will be removed from your profile and the feed.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Take down",
          style: "destructive",
          onPress: () => void takeDownVideo(video.id),
        },
      ],
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.profileContent}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.card}>
        <Text style={styles.eyebrow}>WRESTLER PROFILE</Text>
        <Text style={styles.title}>{hasProfile ? "Your profile" : "Create your profile"}</Text>
        <Text style={styles.description}>
          Add your school, weight class, and season record.
        </Text>
        <View
          accessibilityLabel={`King of the Hill badges: ${kingOfHillBadgeCount}`}
          style={styles.achievementCard}
        >
          <View style={styles.achievementMedal}>
            <Text style={styles.achievementMedalText}>K</Text>
          </View>
          <View style={styles.achievementDetails}>
            <Text style={styles.achievementTitle}>King of the Hill</Text>
            <Text style={styles.achievementDescription}>
              {kingOfHillBadgeCount === 0
                ? "Earn your first badge by reaching the top spot."
                : `${kingOfHillBadgeCount} ${kingOfHillBadgeCount === 1 ? "badge" : "badges"} earned`}
            </Text>
          </View>
          {kingOfHillBadgeCount > 0 ? (
            <View style={styles.achievementCount}>
              <Text style={styles.achievementCountText}>×{kingOfHillBadgeCount}</Text>
            </View>
          ) : null}
        </View>
        <View
          accessibilityLabel={`${followerCount} followers, following ${followingCount} wrestlers`}
          style={styles.profileFollowCounts}
        >
          <Text style={styles.profileFollowCount}>
            <Text style={styles.profileFollowNumber}>{followerCount}</Text> followers
          </Text>
          <Text style={styles.profileFollowCount}>
            Following <Text style={styles.profileFollowNumber}>{followingCount}</Text>
          </Text>
        </View>
        <FormField
          label="Weight class"
          value={profile.weightClass}
          placeholder="Example: 125 lb"
          onChangeText={(value) => onUpdate("weightClass", value)}
        />
        <FormField
          label="School"
          value={profile.school}
          placeholder="Your school"
          onChangeText={(value) => onUpdate("school", value)}
        />
        <FormField
          label="Season record (W-L or W-L-T)"
          value={profile.seasonRecord}
          placeholder="Example: 18-2"
          onChangeText={(value) => onUpdate("seasonRecord", value)}
          autoCapitalize="none"
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {notice ? <Text style={styles.notice}>{notice}</Text> : null}
        <ActionButton
          label={isBusy ? "Saving..." : "Save profile"}
          disabled={isBusy}
          onPress={onSave}
        />
        <Pressable
          disabled={isBusy}
          onPress={onSignOut}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>Sign out</Text>
        </Pressable>
      </View>
      <NavigationDockSettings
        selectedDock={navigationDock}
        error={navigationDockError}
        notice={navigationDockNotice}
        isSaving={isSavingNavigationDock}
        onChange={onChangeNavigationDock}
      />
      <BlockedUsersSection token={token} />
      <View style={styles.card}>
        <Text style={styles.eyebrow}>YOUR VIDEOS</Text>
        <Text style={styles.title}>Uploads</Text>
        {areVideosLoading ? (
          <ActivityIndicator color="#f3a64a" />
        ) : videosError && videos.length === 0 ? (
          <>
            <Text style={styles.error}>{videosError}</Text>
            <ActionButton
              label="Retry"
              disabled={areVideosLoading}
              onPress={() => void loadVideos()}
            />
          </>
        ) : videos.length === 0 ? (
          <Text style={styles.description}>Your uploaded clips will appear here.</Text>
        ) : (
          <View style={styles.uploadList}>
            {videos.map((video) => (
              <View key={video.id} style={styles.uploadRow}>
                <View style={styles.uploadDetails}>
                  <Text style={styles.uploadCaption} numberOfLines={2}>
                    {video.caption || "Wrestling clip"}
                  </Text>
                  <Text style={styles.uploadDate}>
                    {new Date(video.createdAt).toLocaleDateString()}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Take down ${video.caption || "video"}`}
                  disabled={deletingVideoId !== null}
                  onPress={() => confirmTakeDown(video)}
                  style={[
                    styles.takeDownButton,
                    deletingVideoId !== null && styles.disabledButton,
                  ]}
                >
                  <Text style={styles.takeDownText}>
                    {deletingVideoId === video.id ? "Taking down..." : "Take down"}
                  </Text>
                </Pressable>
              </View>
            ))}
          </View>
        )}
        {videosError && videos.length > 0 ? (
          <Text style={styles.error}>{videosError}</Text>
        ) : null}
      </View>
    </ScrollView>
  );
}

function BlockedUsersSection({ token }: { token: string }) {
  const [users, setUsers] = useState<BlockedWrestler[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);

  const loadBlockedUsers = useCallback(async (): Promise<void> => {
    setIsLoading(true);
    setError("");
    try {
      setUsers(
        parseBlockedWrestlers(await apiRequest("/api/blocks", { token })),
      );
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadBlockedUsers();
  }, [loadBlockedUsers]);

  async function unblockUser(user: BlockedWrestler): Promise<void> {
    setUpdatingUserId(user.userId);
    setError("");
    try {
      await apiRequest(`/api/blocks/${encodeURIComponent(user.userId)}`, {
        token,
        method: "DELETE",
      });
      setUsers((currentUsers) =>
        currentUsers.filter((currentUser) => currentUser.userId !== user.userId),
      );
    } catch (unblockError) {
      setError(errorMessage(unblockError));
    } finally {
      setUpdatingUserId(null);
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.eyebrow}>SAFETY</Text>
      <Text style={styles.title}>Blocked users</Text>
      <Text style={styles.description}>
        Blocking hides each other’s profiles and clips and removes follows.
      </Text>
      {isLoading ? (
        <ActivityIndicator color="#f3a64a" />
      ) : error ? (
        <>
          <Text style={styles.error}>{error}</Text>
          <ActionButton
            label="Retry"
            disabled={updatingUserId !== null}
            onPress={() => void loadBlockedUsers()}
          />
        </>
      ) : users.length === 0 ? (
        <Text style={styles.description}>You haven’t blocked anyone.</Text>
      ) : (
        <View style={styles.blockedUserList}>
          {users.map((user) => (
            <View key={user.userId} style={styles.blockedUserRow}>
              <View style={styles.communityWrestlerDetails}>
                <Text style={styles.communityWrestlerSchool}>
                  {user.school === "Matroom user"
                    ? `Matroom user · ${user.userId.slice(0, 8)}`
                    : user.school}
                </Text>
                {user.weightClass ? (
                  <Text style={styles.communityWrestlerMeta}>
                    {user.weightClass}
                  </Text>
                ) : null}
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Unblock ${user.school}`}
                disabled={updatingUserId !== null}
                onPress={() => void unblockUser(user)}
                style={[
                  styles.unblockButton,
                  updatingUserId !== null && styles.disabledButton,
                ]}
              >
                <Text style={styles.unblockButtonText}>
                  {updatingUserId === user.userId ? "..." : "Unblock"}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function CommunityScreen({ token }: { token: string }) {
  const [search, setSearch] = useState("");
  const [wrestlers, setWrestlers] = useState<WrestlerSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [updatingWrestlerId, setUpdatingWrestlerId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const timeout = setTimeout(() => {
      const loadWrestlers = async (): Promise<void> => {
        setIsLoading(true);
        setError("");
        try {
          const query = encodeURIComponent(search.trim());
          const result = await apiRequest(`/api/wrestlers?search=${query}`, { token });
          if (active) {
            setWrestlers(parseWrestlers(result));
          }
        } catch (loadError) {
          if (active) {
            setError(errorMessage(loadError));
          }
        } finally {
          if (active) {
            setIsLoading(false);
          }
        }
      };
      void loadWrestlers();
    }, 250);

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [search, token]);

  async function toggleFollow(wrestler: WrestlerSummary): Promise<void> {
    setError("");
    setNotice("");
    setUpdatingWrestlerId(wrestler.userId);
    try {
      const result = await apiRequest(
        `/api/wrestlers/${encodeURIComponent(wrestler.userId)}/follow`,
        {
          token,
          method: wrestler.isFollowing ? "DELETE" : "POST",
        },
      );
      const updatedWrestler = parseWrestlerFollowResponse(result);
      setWrestlers((currentWrestlers) =>
        currentWrestlers.map((currentWrestler) =>
          currentWrestler.userId === updatedWrestler.userId
            ? updatedWrestler
            : currentWrestler,
        ),
      );
    } catch (followError) {
      setError(errorMessage(followError));
    } finally {
      setUpdatingWrestlerId(null);
    }
  }

  async function blockWrestler(wrestler: WrestlerSummary): Promise<void> {
    setError("");
    setNotice("");
    setUpdatingWrestlerId(wrestler.userId);
    try {
      const result = await apiRequest(
        `/api/blocks/${encodeURIComponent(wrestler.userId)}`,
        { token, method: "POST" },
      );
      if (!isRecord(result) || result.blocked !== true) {
        throw new Error("The API returned an invalid block response.");
      }
      setWrestlers((currentWrestlers) =>
        currentWrestlers.filter(
          (currentWrestler) => currentWrestler.userId !== wrestler.userId,
        ),
      );
      setNotice("User blocked. You can unblock them from your profile.");
    } catch (blockError) {
      setError(errorMessage(blockError));
    } finally {
      setUpdatingWrestlerId(null);
    }
  }

  function confirmBlock(wrestler: WrestlerSummary): void {
    Alert.alert(
      "Block this wrestler?",
      "You won’t see each other’s profiles or clips, and follows will be removed. They won’t be notified.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Block",
          style: "destructive",
          onPress: () => void blockWrestler(wrestler),
        },
      ],
    );
  }

  return (
    <ScrollView
      contentContainerStyle={styles.communityContent}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.communityHeader}>
        <Text style={styles.eyebrow}>MATROOM COMMUNITY</Text>
        <Text style={styles.title}>Find wrestlers</Text>
        <Text style={styles.description}>
          Follow wrestlers by school or weight class and stay connected.
        </Text>
        <TextInput
          accessibilityLabel="Search wrestlers by school or weight class"
          style={styles.input}
          value={search}
          placeholder="Search school or weight class"
          placeholderTextColor="#71777b"
          onChangeText={setSearch}
          maxLength={100}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
        />
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
      {isLoading && wrestlers.length === 0 ? (
        <ActivityIndicator color="#f3a64a" />
      ) : wrestlers.length === 0 ? (
        <Text style={styles.description}>
          No wrestler profiles found. Try another school or weight class.
        </Text>
      ) : (
        <View style={styles.communityList}>
          {wrestlers.map((wrestler) => (
            <View key={wrestler.userId} style={styles.communityWrestlerCard}>
              <View style={styles.communityWrestlerDetails}>
                <Text style={styles.communityWrestlerSchool}>{wrestler.school}</Text>
                <Text style={styles.communityWrestlerMeta}>
                  {wrestler.weightClass} · {wrestler.seasonRecord}
                </Text>
                <Text style={styles.communityWrestlerCounts}>
                  {wrestler.followerCount} followers · following {wrestler.followingCount}
                </Text>
              </View>
              <View style={styles.communityActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${wrestler.isFollowing ? "Unfollow" : "Follow"} ${wrestler.school}`}
                  disabled={updatingWrestlerId !== null}
                  onPress={() => void toggleFollow(wrestler)}
                  style={[
                    styles.followButton,
                    wrestler.isFollowing && styles.followingButton,
                    updatingWrestlerId !== null && styles.disabledButton,
                  ]}
                >
                  <Text
                    style={[
                      styles.followButtonText,
                      wrestler.isFollowing && styles.followingButtonText,
                    ]}
                  >
                    {updatingWrestlerId === wrestler.userId
                      ? "..."
                      : wrestler.isFollowing
                        ? "Following"
                        : "Follow"}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Block ${wrestler.school}`}
                  disabled={updatingWrestlerId !== null}
                  onPress={() => confirmBlock(wrestler)}
                  style={[
                    styles.communityBlockButton,
                    updatingWrestlerId !== null && styles.disabledButton,
                  ]}
                >
                  <Text style={styles.communityBlockButtonText}>Block</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function NotificationsScreen({
  token,
  onUnreadCountChange,
}: {
  token: string;
  onUnreadCountChange: (count: number) => void;
}) {
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [isMarkingRead, setIsMarkingRead] = useState(false);
  const [error, setError] = useState("");

  const loadNotifications = useCallback(async (): Promise<void> => {
    setError("");
    try {
      const result = parseNotifications(
        await apiRequest("/api/notifications", { token }),
      );
      setNotifications(result.notifications);
      setUnreadCount(result.unreadCount);
      onUnreadCountChange(result.unreadCount);
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [onUnreadCountChange, token]);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  async function markAllAsRead(): Promise<void> {
    setError("");
    setIsMarkingRead(true);
    try {
      await apiRequest("/api/notifications/read", {
        token,
        method: "POST",
      });
      await loadNotifications();
    } catch (markError) {
      setError(errorMessage(markError));
    } finally {
      setIsMarkingRead(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.notificationsScreen}>
      <View style={styles.notificationsHeader}>
        <View>
          <Text style={styles.eyebrow}>MATROOM</Text>
          <Text style={styles.title}>Alerts</Text>
          <Text style={styles.description}>
            Updates when your clips reach the daily top three or win King of the Hill.
          </Text>
        </View>
        {unreadCount > 0 ? (
          <Pressable
            accessibilityRole="button"
            disabled={isMarkingRead}
            onPress={() => void markAllAsRead()}
            style={[styles.markReadButton, isMarkingRead && styles.disabledButton]}
          >
            <Text style={styles.markReadButtonText}>
              {isMarkingRead ? "Saving..." : "Mark all read"}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {isLoading ? (
        <ActivityIndicator color="#f3a64a" />
      ) : notifications.length === 0 ? (
        <Text style={styles.description}>You do not have any alerts yet.</Text>
      ) : (
        <View style={styles.notificationList}>
          {notifications.map((notification) => (
            <View
              key={notification.id}
              style={[
                styles.notificationCard,
                notification.readAt === null && styles.notificationCardUnread,
              ]}
            >
              <View style={styles.notificationCardHeader}>
                <Text style={styles.notificationType}>
                  {notification.type === "daily_top_three"
                    ? "DAILY TOP 3"
                    : "KING OF THE HILL"}
                </Text>
                {notification.readAt === null ? (
                  <Text style={styles.unreadLabel}>NEW</Text>
                ) : null}
              </View>
              <Text style={styles.notificationMessage}>
                {notification.type === "daily_top_three"
                  ? "Your clip entered today's top three."
                  : "Your clip won King of the Hill."}
              </Text>
              {notification.videoCaption ? (
                <Text style={styles.notificationCaption} numberOfLines={2}>
                  {notification.videoCaption}
                </Text>
              ) : null}
              <Text style={styles.notificationDate}>
                {new Date(notification.createdAt).toLocaleString()}
              </Text>
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function MessagesScreen() {
  return (
    <View style={styles.messagesScreen}>
      <Text style={styles.eyebrow}>MATROOM</Text>
      <Text style={styles.title}>Messages</Text>
      <Text style={styles.description}>
        Your personal messages will appear here. Messaging is coming soon.
      </Text>
    </View>
  );
}

interface BottomNavigationProps {
  activeTab: MainTab;
  dock: NavigationDock;
  isAdmin: boolean;
  unreadCount: number;
  onChange: (tab: MainTab) => void;
}

function BottomNavigation({
  activeTab,
  dock,
  isAdmin,
  unreadCount,
  onChange,
}: BottomNavigationProps) {
  const isVertical = dock === "left" || dock === "right";
  const tabs: { id: MainTab; label: string }[] = [
    { id: "feed", label: "Feed" },
    { id: "community", label: "Community" },
    {
      id: "notifications",
      label: unreadCount > 0 ? `Alerts (${unreadCount})` : "Alerts",
    },
    ...(isAdmin ? [{ id: "moderation" as const, label: "Review" }] : []),
    { id: "messages", label: "Messages" },
    { id: "profile", label: "Profile" },
  ];

  return (
    <View
      style={[
        styles.bottomNavigation,
        isVertical && styles.verticalNavigation,
        dock === "top" && styles.topNavigation,
        dock === "left" && styles.leftNavigation,
        dock === "right" && styles.rightNavigation,
      ]}
    >
      {tabs.map((tab) => (
        <Pressable
          key={tab.id}
          accessibilityRole="button"
          accessibilityState={{ selected: activeTab === tab.id }}
          onPress={() => onChange(tab.id)}
          style={[
            styles.navigationButton,
            isVertical && styles.verticalNavigationButton,
          ]}
        >
          <Text
            style={[
              styles.navigationLabel,
              isVertical && styles.verticalNavigationLabel,
              activeTab === tab.id && styles.navigationLabelActive,
            ]}
          >
            {tab.label}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

interface NavigationDockSettingsProps {
  selectedDock: NavigationDock;
  error: string;
  notice: string;
  isSaving: boolean;
  onChange: (dock: NavigationDock) => Promise<void>;
}

function NavigationDockSettings({
  selectedDock,
  error,
  notice,
  isSaving,
  onChange,
}: NavigationDockSettingsProps) {
  return (
    <View style={styles.card}>
      <Text style={styles.eyebrow}>UI SETTINGS</Text>
      <Text style={styles.title}>Navigation position</Text>
      <Text style={styles.description}>
        Choose which edge of your screen holds the navigation bar.
      </Text>
      <View style={styles.navigationDockOptions}>
        {navigationDockOptions.map((option) => {
          const isSelected = selectedDock === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`Dock navigation to the ${option.label.toLowerCase()} edge`}
              accessibilityState={{ checked: isSelected, disabled: isSaving }}
              disabled={isSaving}
              onPress={() => void onChange(option.value)}
              style={[
                styles.navigationDockOption,
                isSelected && styles.navigationDockOptionSelected,
                isSaving && styles.disabledButton,
              ]}
            >
              <Text
                style={[
                  styles.navigationDockOptionText,
                  isSelected && styles.navigationDockOptionTextSelected,
                ]}
              >
                {option.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {notice ? <Text style={styles.notice}>{notice}</Text> : null}
    </View>
  );
}

interface FormFieldProps {
  label: string;
  value: string;
  placeholder: string;
  onChangeText: (value: string) => void;
  autoCapitalize?: "none" | "sentences" | "words" | "characters";
  keyboardType?: "default" | "email-address";
  secureTextEntry?: boolean;
}

function FormField({
  label,
  value,
  placeholder,
  onChangeText,
  autoCapitalize = "words",
  keyboardType = "default",
  secureTextEntry = false,
}: FormFieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={styles.input}
        value={value}
        placeholder={placeholder}
        placeholderTextColor="#71777b"
        onChangeText={onChangeText}
        autoCapitalize={autoCapitalize}
        autoCorrect={false}
        keyboardType={keyboardType}
        secureTextEntry={secureTextEntry}
      />
    </View>
  );
}

interface ActionButtonProps {
  label: string;
  disabled: boolean;
  onPress: () => void;
}

function ActionButton({ label, disabled, onPress }: ActionButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={[styles.primaryButton, disabled && styles.disabledButton]}
    >
      <Text style={styles.primaryButtonText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#101214",
  },
  content: {
    flexGrow: 1,
    justifyContent: "space-between",
    paddingHorizontal: 24,
    paddingTop: 24,
    paddingBottom: 18,
    gap: 32,
  },
  dashboard: {
    flex: 1,
  },
  dashboardHorizontal: {
    flexDirection: "row",
  },
  dashboardContent: {
    flex: 1,
  },
  profileContent: {
    flexGrow: 1,
    padding: 20,
    paddingBottom: 28,
    gap: 16,
  },
  communityContent: {
    flexGrow: 1,
    padding: 20,
    paddingBottom: 28,
    gap: 16,
  },
  communityHeader: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    gap: 14,
  },
  communityList: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    gap: 12,
  },
  communityWrestlerCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#303438",
    backgroundColor: "#191c1f",
    padding: 16,
    gap: 12,
  },
  communityWrestlerDetails: {
    flex: 1,
    gap: 5,
  },
  communityActions: {
    gap: 8,
  },
  communityWrestlerSchool: {
    color: "#f4f4f1",
    fontSize: 17,
    fontWeight: "800",
  },
  communityWrestlerMeta: {
    color: "#b1b5b8",
    fontSize: 14,
  },
  communityWrestlerCounts: {
    color: "#8e9397",
    fontSize: 12,
  },
  followButton: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: "#f3a64a",
    paddingHorizontal: 13,
  },
  followingButton: {
    borderWidth: 1,
    borderColor: "#555b60",
    backgroundColor: "#25292d",
  },
  followButtonText: {
    color: "#191c1f",
    fontSize: 13,
    fontWeight: "800",
  },
  followingButtonText: {
    color: "#f4f4f1",
  },
  communityBlockButton: {
    minHeight: 40,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#70532e",
    paddingHorizontal: 13,
  },
  communityBlockButtonText: {
    color: "#f3a64a",
    fontSize: 13,
    fontWeight: "800",
  },
  blockedUserList: {
    gap: 10,
  },
  blockedUserRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#303438",
    paddingVertical: 8,
  },
  unblockButton: {
    minHeight: 38,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#555b60",
    paddingHorizontal: 12,
  },
  unblockButtonText: {
    color: "#f4f4f1",
    fontSize: 12,
    fontWeight: "700",
  },
  profileFollowCounts: {
    flexDirection: "row",
    gap: 20,
  },
  profileFollowCount: {
    color: "#b1b5b8",
    fontSize: 14,
  },
  profileFollowNumber: {
    color: "#f4f4f1",
    fontWeight: "800",
  },
  messagesScreen: {
    flex: 1,
    justifyContent: "center",
    padding: 28,
    gap: 14,
  },
  notificationsScreen: {
    flexGrow: 1,
    padding: 20,
    paddingBottom: 28,
    gap: 16,
  },
  notificationsHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  markReadButton: {
    minHeight: 36,
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#70532e",
    paddingHorizontal: 10,
  },
  markReadButtonText: {
    color: "#f3a64a",
    fontSize: 11,
    fontWeight: "800",
  },
  notificationList: {
    gap: 10,
  },
  notificationCard: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#303438",
    backgroundColor: "#191c1f",
    padding: 15,
    gap: 7,
  },
  notificationCardUnread: {
    borderColor: "#70532e",
  },
  notificationCardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  notificationType: {
    color: "#f3a64a",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1,
  },
  unreadLabel: {
    color: "#f3a64a",
    fontSize: 10,
    fontWeight: "900",
  },
  notificationMessage: {
    color: "#f4f4f1",
    fontSize: 14,
    fontWeight: "700",
  },
  notificationCaption: {
    color: "#b1b5b8",
    fontSize: 13,
  },
  notificationDate: {
    color: "#8e9397",
    fontSize: 11,
  },
  bottomNavigation: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    borderTopWidth: 1,
    borderTopColor: "#303438",
    backgroundColor: "#101214",
  },
  topNavigation: {
    borderTopWidth: 0,
    borderBottomWidth: 1,
    borderBottomColor: "#303438",
  },
  verticalNavigation: {
    width: 88,
    minHeight: 0,
    flexDirection: "column",
    justifyContent: "space-evenly",
    borderTopWidth: 0,
  },
  leftNavigation: {
    borderRightWidth: 1,
    borderRightColor: "#303438",
  },
  rightNavigation: {
    borderLeftWidth: 1,
    borderLeftColor: "#303438",
  },
  navigationButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 62,
  },
  verticalNavigationButton: {
    minHeight: 48,
    paddingHorizontal: 4,
  },
  navigationLabel: {
    color: "#8e9397",
    fontSize: 12,
    fontWeight: "700",
  },
  verticalNavigationLabel: {
    fontSize: 10,
    textAlign: "center",
  },
  navigationLabelActive: {
    color: "#f3a64a",
  },
  navigationDockOptions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 8,
  },
  navigationDockOption: {
    width: "48%",
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#303438",
    backgroundColor: "#101214",
  },
  navigationDockOptionSelected: {
    borderColor: "#f3a64a",
    backgroundColor: "#282018",
  },
  navigationDockOptionText: {
    color: "#b1b5b8",
    fontSize: 13,
    fontWeight: "700",
  },
  navigationDockOptionTextSelected: {
    color: "#f3a64a",
  },
  header: {
    gap: 6,
  },
  wordmark: {
    color: "#f4f4f1",
    fontSize: 22,
    fontWeight: "900",
    letterSpacing: 2,
  },
  subtitle: {
    color: "#9b9fa3",
    fontSize: 14,
  },
  card: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    borderRadius: 22,
    borderWidth: 1,
    borderColor: "#303438",
    backgroundColor: "#191c1f",
    padding: 24,
    gap: 16,
  },
  achievementCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#70532e",
    backgroundColor: "#211d17",
    padding: 14,
    gap: 12,
  },
  achievementMedal: {
    width: 42,
    height: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 21,
    borderWidth: 2,
    borderColor: "#f3a64a",
    backgroundColor: "#342719",
  },
  achievementMedalText: {
    color: "#f3a64a",
    fontSize: 18,
    fontWeight: "900",
  },
  achievementDetails: {
    flex: 1,
    gap: 4,
  },
  achievementTitle: {
    color: "#f4f4f1",
    fontSize: 15,
    fontWeight: "800",
  },
  achievementDescription: {
    color: "#b1b5b8",
    fontSize: 13,
  },
  achievementCount: {
    borderRadius: 12,
    backgroundColor: "#f3a64a",
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  achievementCountText: {
    color: "#191c1f",
    fontSize: 14,
    fontWeight: "900",
  },
  eyebrow: {
    color: "#f3a64a",
    fontSize: 12,
    fontWeight: "800",
    letterSpacing: 1.5,
  },
  title: {
    color: "#f4f4f1",
    fontSize: 27,
    fontWeight: "800",
  },
  description: {
    color: "#b1b5b8",
    fontSize: 15,
    lineHeight: 22,
  },
  field: {
    gap: 8,
  },
  label: {
    color: "#e5e6e3",
    fontSize: 13,
    fontWeight: "700",
  },
  input: {
    minHeight: 48,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#3a3f43",
    backgroundColor: "#101214",
    color: "#f4f4f1",
    paddingHorizontal: 14,
    fontSize: 15,
  },
  primaryButton: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
    backgroundColor: "#f3a64a",
    paddingHorizontal: 16,
  },
  disabledButton: {
    opacity: 0.6,
  },
  primaryButtonText: {
    color: "#151515",
    fontSize: 15,
    fontWeight: "800",
  },
  secondaryButton: {
    alignItems: "center",
    paddingVertical: 8,
  },
  secondaryButtonText: {
    color: "#f3a64a",
    fontSize: 13,
    fontWeight: "700",
    textAlign: "center",
  },
  error: {
    color: "#ff8b82",
    fontSize: 13,
    lineHeight: 19,
  },
  notice: {
    color: "#9ce3b0",
    fontSize: 13,
  },
  uploadList: {
    gap: 10,
  },
  uploadRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    borderBottomWidth: 1,
    borderBottomColor: "#303438",
    paddingVertical: 8,
  },
  uploadDetails: {
    flex: 1,
    gap: 4,
  },
  uploadCaption: {
    color: "#f4f4f1",
    fontSize: 14,
    fontWeight: "700",
  },
  uploadDate: {
    color: "#9b9fa3",
    fontSize: 12,
  },
  takeDownButton: {
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#7a3d38",
    backgroundColor: "#30201f",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  takeDownText: {
    color: "#ff8b82",
    fontSize: 12,
    fontWeight: "800",
  },
  footer: {
    color: "#8e9397",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1,
    textAlign: "center",
  },
});
