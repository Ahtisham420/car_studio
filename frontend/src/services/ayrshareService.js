/**
 * Ayrshare Social Publishing Service
 *
 * Calls the backend proxy to post content and upload media.
 */

const DEFAULT_API = "https://autovision-api-42fxwf4hka-uc.a.run.app";

function normalizeApiEnv(raw) {
  return String(raw ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .replace(/\/$/, "");
}

function apiBase() {
  const fromEnv = normalizeApiEnv(import.meta.env.VITE_API_BASE_URL);
  if (fromEnv === "local") return "";
  if (fromEnv) return fromEnv;
  if (import.meta.env.DEV) return "";
  return DEFAULT_API;
}

// ─── Publish to Ayrshare ──────────────────────────────────────────────────────

/**
 * Post content to one or more social platforms via Ayrshare backend proxy.
 *
 * @param {Object}   opts
 * @param {string}   opts.post       - The post text / caption.
 * @param {string[]} opts.platforms  - Ayrshare platform identifiers, e.g. ["facebook", "instagram"].
 * @param {string[]} [opts.mediaUrls] - Array of public image URLs.
 * @returns {Promise<Object>}        - Ayrshare API response.
 */
async function publishToAyrshare({ post, platforms, mediaUrls }) {
  const base = apiBase();
  const payload = {
    post,
    platforms,
  };

  // Only include mediaUrls if we actually have valid entries
  if (Array.isArray(mediaUrls) && mediaUrls.length > 0) {
    payload.mediaUrls = mediaUrls;
  }

  const response = await fetch(`${base}/api/social/post`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json();

  if (!response.ok || (data && typeof data === "object" && data.error)) {
    const message =
      data?.error_message ||
      data?.message ||
      data?.error ||
      data?.errors?.map((e) => e.message).join("; ") ||
      `Social publishing failed (HTTP ${response.status})`;
    throw new Error(message);
  }

  return data;
}

// ─── Upload media to Ayrshare ─────────────────────────────────────────────────

/**
 * Upload a base64-encoded image to Ayrshare's media endpoint via backend proxy.
 * Returns the public URL that Ayrshare can use for posting.
 *
 * @param {string} dataUri - A full data URI (data:image/...;base64,...).
 * @returns {Promise<string>} - The public URL of the uploaded image.
 */
async function uploadMediaToAyrshare(dataUri) {
  const base = apiBase();
  const response = await fetch(`${base}/api/social/media-upload`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ file: dataUri }),
  });

  const data = await response.json();

  if (!response.ok || (data && typeof data === "object" && data.error)) {
    const message =
      data?.error_message ||
      data?.message ||
      data?.error ||
      `Media upload failed (HTTP ${response.status})`;
    throw new Error(message);
  }

  // Ayrshare returns { url: "https://..." } on success
  const publicUrl = data?.url;
  if (!publicUrl) {
    throw new Error("Media upload succeeded but no URL was returned.");
  }

  return publicUrl;
}

// ─── Get Social Media URLs (with auto-upload) ──────────────────────────────────

/**
 * Returns an array of publicly-accessible image URLs for social publishing.
 * Ayrshare requires public URLs — blob:, data:, and localhost URLs
 * cannot be used directly.
 *
 * Strategy:
 *   1. If enhanced images exist → upload/resolve all to Ayrshare and return the public URLs.
 *   2. If no enhanced images exist, fallback to original photos → upload/resolve all.
 *   3. Return the array of valid public URLs.
 *
 * @param {string[]|null} enhancedUrls - Array of enhanced image URLs (often data: URIs).
 * @param {Object[]|null} photos       - Array of photo objects with { previewUrl, base64, mimeType }.
 * @returns {Promise<string[]>}        - Array of valid public URLs.
 */
async function getSocialMediaUrls(enhancedUrls, photos) {
  const urls = [];
  const uploadErrors = [];

  // ── 1. Check enhanced images first ──
  if (Array.isArray(enhancedUrls) && enhancedUrls.length > 0) {
    for (const url of enhancedUrls) {
      if (!url || typeof url !== "string") continue;

      // Already a public URL — use directly
      if (isPublicUrl(url)) {
        urls.push(url);
      }
      // data: URI — upload to Ayrshare
      else if (url.startsWith("data:")) {
        try {
          const publicUrl = await uploadMediaToAyrshare(url);
          urls.push(publicUrl);
        } catch (err) {
          console.warn("Failed to upload enhanced image to Ayrshare:", err.message);
          uploadErrors.push(err.message);
        }
      }
    }
  }

  // ── 2. If no enhanced images were successfully resolved, fallback to original photos ──
  if (urls.length === 0 && Array.isArray(photos)) {
    for (const photo of photos) {
      if (!photo) continue;

      // If photo has base64 data, build a data URI and upload
      if (photo.base64 && photo.mimeType) {
        const dataUri = `data:${photo.mimeType};base64,${photo.base64}`;
        try {
          const publicUrl = await uploadMediaToAyrshare(dataUri);
          urls.push(publicUrl);
        } catch (err) {
          console.warn("Failed to upload original photo to Ayrshare:", err.message);
          uploadErrors.push(err.message);
        }
        continue;
      }

      // If photo has a public URL, use directly
      const photoUrl = photo.previewUrl || photo.url || photo;
      if (typeof photoUrl === "string") {
        if (isPublicUrl(photoUrl)) {
          urls.push(photoUrl);
        }
        // If photo has a blob: URL, convert to base64 and upload
        else if (photoUrl.startsWith("blob:")) {
          try {
            const dataUri = await blobUrlToDataUri(photoUrl);
            const publicUrl = await uploadMediaToAyrshare(dataUri);
            urls.push(publicUrl);
          } catch (err) {
            console.warn("Failed to convert and upload blob URL:", err.message);
            uploadErrors.push(err.message);
          }
        }
      }
    }
  }

  // If no URLs could be resolved and we encountered upload/conversion errors, propagate the error.
  if (urls.length === 0 && uploadErrors.length > 0) {
    throw new Error(uploadErrors[0]);
  }

  return urls;
}

/**
 * Convert a blob: URL to a data: URI.
 */
async function blobUrlToDataUri(blobUrl) {
  const response = await fetch(blobUrl);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * Check if a URL is a valid public URL that Ayrshare can fetch.
 * Rejects blob:, data:, localhost, and empty strings.
 */
function isPublicUrl(url) {
  if (!url || typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;

  // Reject non-public URL schemes
  if (trimmed.startsWith("blob:")) return false;
  if (trimmed.startsWith("data:")) return false;

  // Reject localhost / 127.0.0.1
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "0.0.0.0"
    ) {
      return false;
    }
    // Must be http or https
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

export { publishToAyrshare, getSocialMediaUrls };
