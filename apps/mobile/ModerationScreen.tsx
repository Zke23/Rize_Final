import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { apiRequest, apiUrl, errorMessage, isRecord } from "./api";

interface PendingVideo {
  id: string;
  caption: string;
  reason: "uncertain" | "analysis_unavailable";
  createdAt: string;
  uploaderEmail: string;
  streamPath: string;
}

function parsePendingVideos(value: unknown): PendingVideo[] {
  if (!isRecord(value) || !Array.isArray(value.videos)) {
    throw new Error("The API returned an invalid moderation queue.");
  }
  return value.videos.map((video): PendingVideo => {
    if (
      !isRecord(video) ||
      typeof video.id !== "string" ||
      typeof video.caption !== "string" ||
      (video.reason !== "uncertain" && video.reason !== "analysis_unavailable") ||
      typeof video.createdAt !== "string" ||
      typeof video.uploaderEmail !== "string" ||
      typeof video.streamPath !== "string"
    ) {
      throw new Error("The API returned an invalid moderation item.");
    }
    return {
      id: video.id,
      caption: video.caption,
      reason: video.reason,
      createdAt: video.createdAt,
      uploaderEmail: video.uploaderEmail,
      streamPath: video.streamPath,
    };
  });
}

export default function ModerationScreen({ token }: { token: string }) {
  const [videos, setVideos] = useState<PendingVideo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const loadQueue = useCallback(async (): Promise<void> => {
    setError("");
    try {
      setVideos(
        parsePendingVideos(
          await apiRequest("/api/admin/moderation/videos", { token }),
        ),
      );
    } catch (loadError) {
      setError(errorMessage(loadError));
    } finally {
      setIsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  async function review(videoId: string, decision: "approve" | "reject"): Promise<void> {
    setReviewingId(videoId);
    setError("");
    try {
      await apiRequest(`/api/admin/moderation/videos/${videoId}`, {
        token,
        method: "POST",
        body: { decision },
      });
      setVideos((currentVideos) =>
        currentVideos.filter((video) => video.id !== videoId),
      );
    } catch (reviewError) {
      setError(errorMessage(reviewError));
    } finally {
      setReviewingId(null);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.screen}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.eyebrow}>PLATFORM ADMIN</Text>
          <Text style={styles.title}>Clip review</Text>
          <Text style={styles.subtitle}>
            Uncertain or unanalyzed clips stay private until you decide.
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          disabled={isLoading}
          onPress={() => void loadQueue()}
          style={styles.refreshButton}
        >
          <Text style={styles.refreshButtonText}>Refresh</Text>
        </Pressable>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {isLoading ? (
        <ActivityIndicator color="#f3a64a" />
      ) : videos.length === 0 ? (
        <Text style={styles.empty}>No clips are waiting for review.</Text>
      ) : (
        <View style={styles.list}>
          {videos.map((video) => (
            <ModerationItem
              key={video.id}
              video={video}
              token={token}
              disabled={reviewingId !== null}
              onReview={review}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function ModerationItem({
  video,
  token,
  disabled,
  onReview,
}: {
  video: PendingVideo;
  token: string;
  disabled: boolean;
  onReview: (videoId: string, decision: "approve" | "reject") => Promise<void>;
}) {
  const source = useMemo(
    () => ({
      uri: `${apiUrl}${video.streamPath}`,
      headers: { Authorization: `Bearer ${token}` },
    }),
    [token, video.streamPath],
  );
  const player = useVideoPlayer(source);

  return (
    <View style={styles.card}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls
      />
      <Text style={styles.caption}>
        {video.caption || "No caption"}
      </Text>
      <Text style={styles.meta}>Uploaded by {video.uploaderEmail}</Text>
      <Text style={styles.meta}>
        {new Date(video.createdAt).toLocaleString()}
      </Text>
      <Text style={styles.reason}>
        {video.reason === "uncertain"
          ? "AI could not confidently determine whether this clip is related."
          : "AI analysis was unavailable when this clip was uploaded."}
      </Text>
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => void onReview(video.id, "reject")}
          style={[styles.rejectButton, disabled && styles.disabled]}
        >
          <Text style={styles.rejectText}>Reject</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => void onReview(video.id, "approve")}
          style={[styles.approveButton, disabled && styles.disabled]}
        >
          <Text style={styles.approveText}>Approve and publish</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flexGrow: 1,
    padding: 20,
    paddingBottom: 28,
    gap: 16,
    backgroundColor: "#101214",
  },
  header: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  headerText: {
    flex: 1,
    gap: 5,
  },
  eyebrow: {
    color: "#f3a64a",
    fontSize: 11,
    fontWeight: "900",
    letterSpacing: 1.4,
  },
  title: {
    color: "#f4f4f1",
    fontSize: 26,
    fontWeight: "800",
  },
  subtitle: {
    color: "#b1b5b8",
    fontSize: 13,
    lineHeight: 19,
  },
  refreshButton: {
    minHeight: 38,
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#70532e",
    paddingHorizontal: 11,
  },
  refreshButtonText: {
    color: "#f3a64a",
    fontSize: 12,
    fontWeight: "800",
  },
  list: {
    gap: 12,
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#303438",
    backgroundColor: "#191c1f",
    padding: 14,
    gap: 8,
  },
  video: {
    width: "100%",
    height: 210,
    backgroundColor: "#08090a",
  },
  caption: {
    color: "#f4f4f1",
    fontSize: 15,
    fontWeight: "700",
  },
  meta: {
    color: "#8e9397",
    fontSize: 11,
  },
  reason: {
    color: "#e5e6e3",
    fontSize: 12,
    lineHeight: 18,
  },
  actions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 4,
  },
  rejectButton: {
    flex: 1,
    minHeight: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "#8f4643",
  },
  rejectText: {
    color: "#ff8b82",
    fontSize: 13,
    fontWeight: "800",
  },
  approveButton: {
    flex: 1.4,
    minHeight: 42,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    backgroundColor: "#f3a64a",
    paddingHorizontal: 8,
  },
  approveText: {
    color: "#151515",
    fontSize: 13,
    fontWeight: "800",
  },
  disabled: {
    opacity: 0.6,
  },
  empty: {
    color: "#b1b5b8",
    fontSize: 14,
  },
  error: {
    color: "#ff8b82",
    fontSize: 13,
    lineHeight: 19,
  },
});
